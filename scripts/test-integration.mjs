import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
for (const args of [
  ["--import", "tsx", "--test", "server/integration.test.ts"],
  ["--test", "runtime/lifecycle.integration.test.mjs"],
]) {
  const run = spawnSync(process.execPath, args, {
    cwd: root,
    env: { ...process.env, PASEO_EGO_INTEGRATION: "1" },
    stdio: "inherit",
    windowsHide: true,
  });
  if (run.error) throw run.error;
  if (run.status !== 0) {
    process.exitCode = run.status ?? 1;
    break;
  }
}
