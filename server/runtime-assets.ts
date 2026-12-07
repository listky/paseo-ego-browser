import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { gunzipSync } from "node:zlib";
import { runtimeAssets } from "./generated/runtime-assets";

interface RuntimeFile {
  path: string;
  sha256: string;
  content: string;
}

function sha256(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

async function verify(directory: string, files: RuntimeFile[]): Promise<void> {
  for (const file of files) {
    if (sha256(await readFile(join(directory, file.path))) !== file.sha256) {
      throw new Error(
        `Runtime asset is corrupt: ${file.path}. Remove this runtime version while the plugin is stopped, then reload it.`,
      );
    }
  }
}

/** Assets are embedded in the server bundle, so this never depends on Paseo's working directory. */
export async function ensureRuntimeAssets(
  dataRoot: string,
): Promise<{ directory: string; hash: string }> {
  const bytes = gunzipSync(Buffer.from(runtimeAssets.archive, "base64"));
  if (runtimeAssets.version !== 1 || sha256(bytes) !== runtimeAssets.hash)
    throw new Error("Embedded runtime checksum failed.");
  const files = JSON.parse(bytes.toString("utf8")) as RuntimeFile[];
  const root = resolve(dataRoot, "runtime");
  const directory = join(root, runtimeAssets.hash);
  await mkdir(root, { recursive: true });
  try {
    await verify(directory, files);
    return { directory, hash: runtimeAssets.hash };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const temporary = join(root, `.extract-${randomUUID()}`);
  await mkdir(temporary);
  try {
    for (const file of files) {
      const destination = resolve(temporary, file.path);
      const within = relative(temporary, destination);
      if (!within || within.startsWith("..") || isAbsolute(within))
        throw new Error("Invalid embedded runtime path.");
      const content = Buffer.from(file.content, "base64");
      if (sha256(content) !== file.sha256)
        throw new Error(`Embedded runtime checksum failed: ${file.path}`);
      await mkdir(dirname(destination), { recursive: true });
      await writeFile(destination, content, { flag: "wx" });
    }
    try {
      await rename(temporary, directory);
    } catch (error) {
      if (
        !["EEXIST", "ENOTEMPTY", "EPERM"].includes(
          (error as NodeJS.ErrnoException).code ?? "",
        )
      )
        throw error;
      await verify(directory, files);
    }
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
  return { directory, hash: runtimeAssets.hash };
}
