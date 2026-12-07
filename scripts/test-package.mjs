import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { createServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createHostClient } from "@getpaseo/client/node";

const project = dirname(dirname(fileURLToPath(import.meta.url)));
const runId = randomUUID();
const testHome = join(project, ".test-paseo", runId);
const temporary = await mkdtemp(join(tmpdir(), "paseo-ego-package-"));
const runtimeKey = `package-test-${runId}`;
const base =
  process.platform === "win32"
    ? (process.env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local"))
    : process.platform === "darwin"
      ? join(homedir(), "Library", "Application Support")
      : (process.env.XDG_DATA_HOME ?? join(homedir(), ".local", "share"));
const runtimeRoot = resolve(base, "paseo-ego-browser", runtimeKey);
const pluginId = "paseo-ego-browser";
let daemonStarted = false;
let client;

function run(command, args, { cwd = project, timeout = 90_000 } = {}) {
  // .cmd shims cannot be passed to execFile on Windows. Single-quoted PowerShell
  // arguments preserve paths without interpreting dollar signs or backticks.
  const quote = (value) => `'${String(value).replaceAll("'", "''")}'`;
  if (process.platform === "win32" && ["npm", "paseo"].includes(command))
    command += ".cmd";
  const executable = process.platform === "win32" ? "pwsh.exe" : command;
  const parameters =
    process.platform === "win32"
      ? [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          `& ${[command, ...args].map(quote).join(" ")}; exit $LASTEXITCODE`,
        ]
      : args;
  return new Promise((resolveCommand, reject) => {
    const child = spawn(executable, parameters, {
      cwd,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`${command} exceeded ${timeout} ms.`));
    }, timeout);
    child.stdout.on("data", (data) => {
      stdout += data;
    });
    child.stderr.on("data", (data) => {
      stderr += data;
    });
    child.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once("exit", (code) => {
      clearTimeout(timer);
      child.stdout.destroy();
      child.stderr.destroy();
      if (code === 0) resolveCommand(stdout);
      else
        reject(
          new Error(
            `${command} ${args.join(" ")} failed (${code}):\n${stdout}\n${stderr}`,
          ),
        );
    });
  });
}

async function availablePort() {
  const server = createServer();
  await new Promise((resolveListen, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolveListen);
  });
  const port = server.address().port;
  await new Promise((resolveClose) => server.close(resolveClose));
  return port;
}

async function assertRuntimeStarts(nodeExecutable) {
  const versions = await readdir(join(runtimeRoot, "runtime"));
  assert.equal(versions.length, 1);
  const worker = join(runtimeRoot, "runtime", versions[0], "worker.mjs");
  await new Promise((resolveWorker, reject) => {
    const child = spawn(nodeExecutable, [worker, "--identity", runId], {
      cwd: temporary,
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error("Extracted worker did not exit."));
    }, 5000);
    let output = "";
    child.stdout.on("data", (data) => {
      output += data;
      child.stdin.end();
    });
    child.once("error", reject);
    child.once("close", (code) => {
      clearTimeout(timer);
      try {
        const ready = JSON.parse(output.trim());
        assert.equal(code, 0);
        assert.equal(ready.type, "ready");
        assert.equal(ready.identity, runId);
        resolveWorker();
      } catch (error) {
        reject(error);
      }
    });
  });
}

try {
  await run("npm", ["run", "typecheck"]);
  await run(process.execPath, [
    join(project, "scripts", "build-runtime.mjs"),
    "--check",
  ]);
  const pack = JSON.parse(
    await run("npm", [
      "pack",
      "--ignore-scripts",
      "--json",
      "--pack-destination",
      temporary,
    ]),
  );
  const archive = join(temporary, pack[0].filename);
  await run("tar", ["-xzf", archive, "-C", temporary]);
  const installedPath = join(temporary, "package");
  const packageFiles = await readdir(installedPath);
  assert.ok(
    !packageFiles.includes("runtime"),
    "This test exercises only the embedded runtime.",
  );
  assert.ok(!packageFiles.includes("node_modules"));
  const port = await availablePort();
  await mkdir(testHome, { recursive: true });
  await writeFile(
    join(testHome, "config.json"),
    JSON.stringify(
      {
        pluginsEnabled: true,
        daemon: {
          listen: `127.0.0.1:${port}`,
          relay: { enabled: false },
          tools: { enabled: true },
        },
        features: {
          dictation: { enabled: false },
          voiceMode: { enabled: false },
          webUi: { enabled: false },
        },
      },
      null,
      2,
    ),
  );
  console.log("Starting a separate Paseo daemon for the packed artifact.");
  daemonStarted = true;
  await run(
    "paseo",
    ["--home", testHome, "daemon", "start", "--timeout", "60", "--json"],
    { cwd: temporary },
  );
  const installation = JSON.parse(
    await run(
      "paseo",
      ["--home", testHome, "plugin", "install", installedPath, "--json"],
      { cwd: temporary },
    ),
  );
  console.log("Installed packed plugin into the isolated test daemon.");
  client = createHostClient(`ws://127.0.0.1:${port}/ws`, {
    clientId: `paseo-ego-package-${runId}`,
    clientType: "cli",
    appVersion: "0.19.2",
    reconnect: { enabled: false },
    localCredential: async () =>
      (await readFile(join(testHome, "local-credential"), "utf8")).trim(),
  });
  await client.connect();
  const plugins = await client.listPlugins();
  const plugin = plugins.find((entry) => entry.id === pluginId);
  assert.ok(plugin, "Installed plugin must be listed.");
  assert.equal(plugin.status, "running", JSON.stringify(plugin));
  const settings = await client.invokePluginRpc(
    pluginId,
    "settings.browser.read",
    {},
  );
  assert.equal(settings.status, "ready");
  const saved = await client.invokePluginRpc(
    pluginId,
    "settings.browser.write",
    {
      revision: settings.revision,
      values: {
        ...settings.values,
        runtimeKey,
        nodeExecutable: process.execPath,
      },
    },
  );
  assert.equal(saved.status, "saved", JSON.stringify(saved));
  const status = await client.invokePluginRpc(pluginId, "browser.status", {});
  assert.equal(status.ok, true, JSON.stringify(status));
  assert.equal(status.data.browser.state, "stopped");
  assert.deepEqual(status.data.sessions, []);
  await assertRuntimeStarts(status.data.dependencies.node.path);
  const missingSpace = await client.invokePluginRpc(
    pluginId,
    "browser.resume",
    { agentId: "no-browser-space" },
  );
  assert.equal(missingSpace.ok, false);
  assert.equal(missingSpace.error.code, "SPACE_NOT_FOUND");
  const catalog = await client.getPluginCatalog();
  const listing = catalog.find((entry) => entry.id === pluginId);
  assert.ok(
    listing?.clientBundle,
    "Paseo must compile the client bundle as well as the server.",
  );
  const reloaded = await client.reloadPlugin(pluginId);
  assert.equal(reloaded.status, "running", JSON.stringify(reloaded));
  const afterReload = await client.invokePluginRpc(
    pluginId,
    "browser.status",
    {},
  );
  assert.equal(afterReload.ok, true, JSON.stringify(afterReload));
  const version = (await run("paseo", ["--version"])).trim();
  await writeFile(
    join(testHome, "result.json"),
    JSON.stringify(
      {
        version,
        package: pack[0].filename,
        installation,
        passed: [
          "packed artifact",
          "server compilation",
          "client compilation",
          "settings RPC",
          "status RPC",
          "error RPC",
          "embedded worker from unrelated cwd",
          "reload",
        ],
        providerCallsTested: false,
      },
      null,
      2,
    ),
  );
  console.log(
    `Package validation passed on Paseo ${version}. Report: ${join(testHome, "result.json")}`,
  );
} finally {
  await client?.close();
  if (daemonStarted)
    await run("paseo", ["--home", testHome, "daemon", "stop", "--json"], {
      cwd: project,
    });
  // Both directories were allocated by this run, never supplied by a user.
  await rm(temporary, {
    recursive: true,
    force: true,
    maxRetries: 5,
    retryDelay: 200,
  });
  await rm(runtimeRoot, { recursive: true, force: true });
}
