import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { BrowserError } from "./errors";

const PageSchema = z.object({
  pageId: z.string(),
  targetId: z.string(),
  url: z.string().optional(),
  title: z.string().optional(),
});
const SessionSchema = z.object({
  agentId: z.string(),
  spaceId: z.string(),
  state: z.enum(["ready", "running", "pausing", "paused", "lost", "blocked"]),
  controlEpoch: z.number().int().nonnegative(),
  defaultPageId: z.string().optional(),
  pages: z.array(PageSchema),
});
const IntentSchema = z.object({
  requestId: z.string(),
  agentId: z.string(),
  spaceId: z.string(),
  pageId: z.string(),
  browserGeneration: z.string(),
  nonce: z.string(),
});
export const StateSchema = z.object({
  version: z.literal(1),
  browserGeneration: z.string().optional(),
  sessions: z.array(SessionSchema),
  intents: z.array(IntentSchema),
});
export type BrowserState = z.infer<typeof StateSchema>;
export type BrowserSession = z.infer<typeof SessionSchema>;
export type BrowserPage = z.infer<typeof PageSchema>;
export type CreationIntent = z.infer<typeof IntentSchema>;

export async function readJson(file: string): Promise<unknown | undefined> {
  try {
    return JSON.parse(await readFile(file, "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw new BrowserError(
      "STATE_INVALID",
      `Cannot read ${path.basename(file)}. Preserve the file and repair it before continuing.`,
    );
  }
}

export async function atomicJson(file: string, value: unknown): Promise<void> {
  const temporary = `${file}.${randomUUID()}.tmp`;
  await writeFile(temporary, JSON.stringify(value, null, 2) + "\n", {
    encoding: "utf8",
    mode: 0o600,
  });
  try {
    await rename(temporary, file);
  } finally {
    await unlink(temporary).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
    });
  }
}

/** Only the controller mutates state; writes are serialized atomic replacements. */
export class StateStore {
  private writes: Promise<void> = Promise.resolve();
  private failure?: unknown;
  private constructor(
    readonly file: string,
    readonly state: BrowserState,
  ) {}

  static async open(root: string): Promise<StateStore> {
    await mkdir(root, { recursive: true });
    const file = path.join(root, "state.json");
    const raw = await readJson(file);
    const parsed = StateSchema.safeParse(
      raw ?? { version: 1, sessions: [], intents: [] },
    );
    if (!parsed.success)
      throw new BrowserError(
        "STATE_INVALID",
        "state.json has an invalid or unsupported schema. It was not reset.",
      );
    const store = new StateStore(file, parsed.data);
    for (const session of store.state.sessions) {
      if (session.state === "running") session.state = "ready";
      if (session.state === "pausing") session.state = "paused";
      session.controlEpoch += 1;
    }
    return store;
  }

  save(): Promise<void> {
    if (this.failure) return Promise.reject(this.failure);
    const snapshot = structuredClone(this.state);
    const write = this.writes.then(() => atomicJson(this.file, snapshot));
    this.writes = write.catch((error: unknown) => {
      this.failure = error;
    });
    return write;
  }

  async flush(): Promise<void> {
    await this.writes;
    if (this.failure) throw this.failure;
  }
}
