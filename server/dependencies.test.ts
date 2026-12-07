import assert from "node:assert/strict";
import test from "node:test";
import {
  resolveNodeExecutable,
  resolveBrowserExecutable,
  runtimeEnvironment,
} from "./dependencies";

test("runtime environment removes inherited overrides without dropping normal settings", () => {
  const env = runtimeEnvironment({
    PATH: "bin",
    HOME: "/user",
    HTTPS_PROXY: "proxy",
    NODE_OPTIONS: "--require attacker",
    NODE_PATH: "modules",
    EGO_CDP_ENDPOINT: "remote",
    ego_profile: "other",
    ELECTRON_RUN_AS_NODE: "1",
  });
  assert.deepEqual(env, { PATH: "bin", HOME: "/user", HTTPS_PROXY: "proxy" });
});

test("explicit dependency paths fail rather than silently falling back", async () => {
  await assert.rejects(resolveNodeExecutable("node"), {
    code: "INVALID_EXECUTABLE",
  });
  await assert.rejects(resolveBrowserExecutable("chrome"), {
    code: "INVALID_EXECUTABLE",
  });
  await assert.rejects(
    resolveNodeExecutable(
      process.platform === "win32"
        ? "C:\\missing-ego-test\\node.exe"
        : "/missing-ego-test/node",
    ),
    { code: "EXECUTABLE_NOT_FOUND" },
  );
});

test("Node discovery resolves and probes an independent runtime", async () => {
  const node = await resolveNodeExecutable();
  assert.ok(Number(node.version.split(".")[0]) >= 22);
  assert.match(node.path, /node(?:\.exe)?$/i);
});
