import { execFile } from "node:child_process";
import { access, realpath, stat } from "node:fs/promises";
import { constants } from "node:fs";
import { delimiter, isAbsolute, join } from "node:path";
import { homedir } from "node:os";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

function dependencyError(code: string, message: string): Error {
  return Object.assign(new Error(message), { code });
}

/** Keep the ordinary host environment, but never inherit runtime or Node injection overrides. */
export function runtimeEnvironment(
  source: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(source).filter(([key]) => {
      const name = key.toUpperCase();
      return (
        !name.startsWith("EGO_") &&
        ![
          "NODE_OPTIONS",
          "NODE_PATH",
          "ELECTRON_RUN_AS_NODE",
          "NODE_INSPECT_RESUME_ON_START",
        ].includes(name)
      );
    }),
  );
}

async function executablePath(path: string): Promise<string | undefined> {
  try {
    if (!(await stat(path)).isFile()) return undefined;
    await access(
      path,
      process.platform === "win32" ? constants.F_OK : constants.X_OK,
    );
    return await realpath(path);
  } catch {
    return undefined;
  }
}

async function firstExecutable(paths: string[]): Promise<string | undefined> {
  for (const path of paths) {
    const found = await executablePath(path);
    if (found) return found;
  }
  return undefined;
}

function pathCandidates(names: string[], env: NodeJS.ProcessEnv): string[] {
  const pathValue =
    Object.entries(env).find(([key]) => key.toUpperCase() === "PATH")?.[1] ??
    "";
  return pathValue
    .split(delimiter)
    .filter(Boolean)
    .flatMap((directory) =>
      names.map((name) => join(directory.replace(/^"|"$/g, ""), name)),
    );
}

async function explicitExecutable(
  value: string,
  kind: "Node" | "Browser",
): Promise<string> {
  if (!isAbsolute(value))
    throw dependencyError(
      "INVALID_EXECUTABLE",
      `${kind} executable must be an absolute path.`,
    );
  const path = await executablePath(value);
  if (!path)
    throw dependencyError(
      "EXECUTABLE_NOT_FOUND",
      `${kind} executable was not found: ${value}`,
    );
  return path;
}

export async function resolveNodeExecutable(
  explicit?: string,
): Promise<{ path: string; version: string }> {
  const env = runtimeEnvironment();
  const path = explicit?.trim()
    ? await explicitExecutable(explicit.trim(), "Node")
    : await firstExecutable(
        pathCandidates(
          process.platform === "win32" ? ["node.exe"] : ["node"],
          env,
        ),
      );
  if (!path)
    throw dependencyError(
      "NODE_NOT_FOUND",
      "Install Node.js 22 or newer on the daemon host, or set its absolute executable path in plugin settings.",
    );
  try {
    const { stdout } = await execFileAsync(
      path,
      [
        "-e",
        "process.stdout.write(JSON.stringify({version:process.versions.node,electron:!!process.versions.electron,bun:!!process.versions.bun,websocket:typeof WebSocket,fetch:typeof fetch}))",
      ],
      { env, windowsHide: true, timeout: 10_000, maxBuffer: 16_384 },
    );
    const probe = JSON.parse(stdout) as {
      version?: string;
      electron?: boolean;
      bun?: boolean;
      websocket?: string;
      fetch?: string;
    };
    if (
      !probe.version ||
      Number(probe.version.split(".")[0]) < 22 ||
      probe.electron ||
      probe.bun ||
      probe.websocket !== "function" ||
      probe.fetch !== "function"
    ) {
      throw new Error(
        "A standalone Node.js 22+ runtime with WebSocket and fetch is required.",
      );
    }
    return { path, version: probe.version };
  } catch (error) {
    throw dependencyError(
      "UNSUPPORTED_NODE",
      `Cannot use Node executable ${path}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

export async function resolveBrowserExecutable(
  explicit?: string,
): Promise<{ path: string }> {
  if (explicit?.trim())
    return { path: await explicitExecutable(explicit.trim(), "Browser") };
  const env = process.env;
  const candidates =
    process.platform === "win32"
      ? [
          join(
            env.PROGRAMFILES ?? "C:\\Program Files",
            "Google",
            "Chrome",
            "Application",
            "chrome.exe",
          ),
          join(
            env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local"),
            "Google",
            "Chrome",
            "Application",
            "chrome.exe",
          ),
          join(
            env["PROGRAMFILES(X86)"] ?? "C:\\Program Files (x86)",
            "Google",
            "Chrome",
            "Application",
            "chrome.exe",
          ),
          join(
            env["PROGRAMFILES(X86)"] ?? "C:\\Program Files (x86)",
            "Microsoft",
            "Edge",
            "Application",
            "msedge.exe",
          ),
          join(
            env.PROGRAMFILES ?? "C:\\Program Files",
            "Microsoft",
            "Edge",
            "Application",
            "msedge.exe",
          ),
          ...pathCandidates(["chrome.exe", "msedge.exe"], env),
        ]
      : process.platform === "darwin"
        ? [
            "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
            "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
            ...pathCandidates(["google-chrome", "microsoft-edge"], env),
          ]
        : pathCandidates(
            [
              "google-chrome",
              "google-chrome-stable",
              "chromium",
              "chromium-browser",
              "microsoft-edge",
              "microsoft-edge-stable",
            ],
            env,
          );
  const path = await firstExecutable(candidates);
  if (!path)
    throw dependencyError(
      "BROWSER_NOT_FOUND",
      "Install Chrome or Edge on the daemon host, or set its absolute executable path in plugin settings.",
    );
  return { path };
}
