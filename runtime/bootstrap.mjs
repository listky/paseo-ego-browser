import { spawn } from "node:child_process";
import {
  access,
  mkdir,
  readFile,
  writeFile,
  rename,
  unlink,
  open,
} from "node:fs/promises";
import { constants } from "node:fs";
import { join, resolve, isAbsolute, delimiter } from "node:path";
import { homedir } from "node:os";
import { randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { serve } from "./protocol.mjs";
import { connectBrowser, validateEndpoint } from "./cdp.mjs";
import { RuntimeError, fail } from "./errors.mjs";

async function jsonFile(path) {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return null;
    fail("STATE_CORRUPT", "Browser identity file is unreadable or corrupt.");
  }
}

async function atomicJson(path, value) {
  const temporary = `${path}.${randomUUID()}.tmp`;
  await writeFile(temporary, JSON.stringify(value), { flag: "wx" });
  try {
    await rename(temporary, path);
  } finally {
    await unlink(temporary).catch(() => {});
  }
}

function alive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error.code === "ESRCH") return false;
    throw error;
  }
}

export async function discoverBrowser(
  explicit,
  platform = process.platform,
  environment = process.env,
) {
  if (explicit !== undefined) {
    if (typeof explicit !== "string" || !isAbsolute(explicit))
      fail("BROWSER_NOT_FOUND", "Browser executable must be an absolute path.");
    try {
      await access(explicit, constants.F_OK);
    } catch {
      fail(
        "BROWSER_NOT_FOUND",
        "Configured browser executable does not exist.",
      );
    }
    return explicit;
  }
  let candidates;
  if (platform === "win32") {
    const roots = [
      environment.ProgramFiles || "C:\\Program Files",
      environment["ProgramFiles(x86)"] || "C:\\Program Files (x86)",
      environment.LOCALAPPDATA || join(homedir(), "AppData", "Local"),
    ];
    candidates = roots
      .map((root) =>
        join(root, "Google", "Chrome", "Application", "chrome.exe"),
      )
      .concat(
        roots.map((root) =>
          join(root, "Microsoft", "Edge", "Application", "msedge.exe"),
        ),
      );
  } else if (platform === "darwin") {
    candidates = [
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    ];
  } else
    candidates = [
      "/usr/bin/google-chrome",
      "/usr/bin/microsoft-edge",
      "/usr/bin/chromium",
      "/usr/bin/chromium-browser",
    ];
  for (const folder of String(environment.PATH || "").split(delimiter)) {
    if (folder)
      for (const name of platform === "win32"
        ? ["chrome.exe", "msedge.exe"]
        : ["google-chrome", "microsoft-edge", "chromium"])
        candidates.push(join(folder, name));
  }
  for (const candidate of candidates) {
    try {
      await access(candidate, constants.F_OK);
      return resolve(candidate);
    } catch {
      /* Try the next documented location. */
    }
  }
  fail(
    "BROWSER_NOT_FOUND",
    "Install Chrome or Edge, or configure its absolute executable path.",
  );
}

async function activeEndpoint(profileDir, signal) {
  let lines;
  while (true) {
    signal.throwIfAborted();
    try {
      lines = (await readFile(join(profileDir, "DevToolsActivePort"), "utf8"))
        .trim()
        .split(/\r?\n/);
      break;
    } catch (error) {
      if (error.code === "ENOENT") return null;
      if (error.code !== "EBUSY") throw error;
      // Chrome can briefly lock this file while writing its endpoint on
      // Windows. Keep the original startup deadline and permission errors.
      await delay(100, undefined, { signal }).catch((delayError) => {
        throw signal.aborted ? signal.reason : delayError;
      });
    }
  }
  const port = Number(lines[0]);
  const browserId = /^\/devtools\/browser\/([A-Za-z0-9-]+)$/.exec(
    lines[1] || "",
  )?.[1];
  if (!Number.isInteger(port) || port < 1 || port > 65535 || !browserId)
    return null;
  try {
    const response = await fetch(`http://127.0.0.1:${port}/json/version`, {
      signal: AbortSignal.any([signal, AbortSignal.timeout(1500)]),
    });
    if (!response.ok) return null;
    const data = await response.json();
    validateEndpoint(data.webSocketDebuggerUrl, browserId);
    return {
      wsUrl: data.webSocketDebuggerUrl,
      browserId,
      version: String(data.Browser || ""),
    };
  } catch (error) {
    if (signal.aborted) throw signal.reason;
    return null;
  }
}

async function verifyIdentity(identity, profileDir, executable, control) {
  if (
    identity.profileDir !== profileDir ||
    typeof identity.generation !== "string" ||
    !identity.generation ||
    !Number.isInteger(identity.pid) ||
    typeof identity.executable !== "string"
  )
    fail("STATE_CORRUPT", "Browser identity does not match this profile.");
  if (!alive(identity.pid)) return null;
  if (executable && resolve(identity.executable) !== resolve(executable))
    fail(
      "BROWSER_CONFIG_CHANGED",
      "Stop the managed browser before changing its executable.",
    );
  const endpoint = await activeEndpoint(profileDir, control.abort.signal);
  if (
    !endpoint ||
    endpoint.browserId !== identity.browserId ||
    endpoint.wsUrl !== identity.wsUrl
  )
    fail(
      "BROWSER_IDENTITY_UNKNOWN",
      "A recorded browser process is alive but its endpoint cannot be verified.",
    );
  const cdp = await connectBrowser(identity, control, { management: true });
  try {
    const command = await cdp.call("Browser.getBrowserCommandLine");
    if (!command.arguments?.includes(`--user-data-dir=${profileDir}`))
      fail(
        "BROWSER_IDENTITY_UNKNOWN",
        "Browser endpoint belongs to a different profile.",
      );
  } finally {
    cdp.close();
  }
  return { ...identity, version: endpoint.version };
}

export async function bootstrap(payload, control) {
  if (
    Number(process.versions.node.split(".")[0]) < 22 ||
    process.versions.electron ||
    process.versions.bun
  )
    fail("NODE_UNAVAILABLE", "An independent Node.js 22 or newer is required.");
  if (
    !payload ||
    typeof payload.dataRoot !== "string" ||
    !isAbsolute(payload.dataRoot)
  )
    fail("INVALID_INPUT", "Bootstrap needs an absolute managed data root.");
  const dataRoot = resolve(payload.dataRoot);
  const profileDir = join(dataRoot, "profile");
  if (
    payload.profileDir !== undefined &&
    resolve(payload.profileDir) !== profileDir
  )
    fail(
      "INVALID_INPUT",
      "The browser profile must be inside the managed data root.",
    );
  await mkdir(profileDir, { recursive: true });
  const lockPath = join(dataRoot, "launch.lock");
  let lock;
  try {
    lock = await open(lockPath, "wx");
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
    const old = await jsonFile(lockPath);
    if (!old || !Number.isInteger(old.pid) || alive(old.pid))
      fail("STATE_BUSY", "Another bootstrap owns the browser launch lock.");
    // A dead lock owner does not authorize launching over an unidentified browser.
    await unlink(lockPath);
    try {
      lock = await open(lockPath, "wx");
    } catch {
      fail(
        "STATE_BUSY",
        "Browser launch lock was acquired by another controller.",
      );
    }
  }
  await lock.writeFile(
    JSON.stringify({ pid: process.pid, identity: randomUUID() }),
  );
  try {
    control.assert();
    const statePath = join(dataRoot, "browser.json");
    const old = await jsonFile(statePath);
    if (old) {
      const verified = await verifyIdentity(
        old,
        profileDir,
        payload.browserExecutable,
        control,
      );
      if (verified) {
        control.completed();
        return verified;
      }
    }
    const startingPath = join(dataRoot, "browser-starting.json");
    const starting = await jsonFile(startingPath);
    if (starting && alive(starting.pid)) {
      const endpoint = await activeEndpoint(profileDir, control.abort.signal);
      if (!endpoint || starting.profileDir !== profileDir)
        fail(
          "BROWSER_IDENTITY_UNKNOWN",
          "An incomplete browser launch is still alive.",
        );
      const restored = { ...starting, ...endpoint };
      await verifyIdentity(
        restored,
        profileDir,
        payload.browserExecutable,
        control,
      );
      await atomicJson(statePath, restored);
      await unlink(startingPath).catch(() => {});
      control.completed();
      return restored;
    }
    if (await activeEndpoint(profileDir, control.abort.signal))
      fail(
        "BROWSER_IDENTITY_UNKNOWN",
        "The managed profile has a live endpoint without a provable launch identity.",
      );
    const executable = await discoverBrowser(payload.browserExecutable);
    const generation = randomUUID();
    const startedAt = new Date().toISOString();
    const child = spawn(
      executable,
      [
        `--user-data-dir=${profileDir}`,
        "--remote-debugging-address=127.0.0.1",
        "--remote-debugging-port=0",
        "--enable-automation",
        "--no-first-run",
        "--no-default-browser-check",
        "--disable-default-apps",
        "about:blank",
      ],
      { detached: true, stdio: "ignore", shell: false },
    );
    let launchError;
    child.once("error", (error) => {
      launchError = error;
    });
    await new Promise((resolveSpawn) => {
      child.once("spawn", resolveSpawn);
      child.once("error", resolveSpawn);
    });
    if (launchError || !child.pid)
      fail(
        "BROWSER_UNAVAILABLE",
        "The configured browser could not be launched.",
      );
    child.unref();
    control.dispatched();
    const identity = {
      pid: child.pid,
      generation,
      profileDir,
      executable,
      startedAt,
    };
    await atomicJson(startingPath, identity);
    while (true) {
      control.assert();
      const endpoint = await activeEndpoint(profileDir, control.abort.signal);
      if (endpoint) {
        const complete = { ...identity, ...endpoint };
        await verifyIdentity(complete, profileDir, executable, control);
        await atomicJson(statePath, complete);
        await unlink(startingPath).catch(() => {});
        control.completed();
        return complete;
      }
      if (!alive(child.pid))
        fail(
          "BROWSER_UNAVAILABLE",
          "Browser exited before its debugging endpoint became available.",
        );
      await new Promise((resolveDelay) => setTimeout(resolveDelay, 100));
    }
  } finally {
    await lock.close();
    await unlink(lockPath).catch(() => {});
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  await serve(bootstrap, { bootstrap: true });
}
