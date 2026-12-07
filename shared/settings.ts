import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

const executablePath = z
  .string()
  .trim()
  .max(4096)
  .refine(
    (value) =>
      value === "" ||
      /^(?:[A-Za-z]:[\\/]|\\\\[^\\]+[\\][^\\]+|\/)/u.test(value),
    "Use an absolute executable path, or leave it empty for automatic discovery.",
  );

export const BrowserSettingsSchema = z.strictObject({
  runtimeKey: z
    .string()
    .trim()
    .regex(/^[a-z0-9][a-z0-9_-]{0,63}$/u)
    .default("default"),
  nodeExecutable: executablePath.default(""),
  browserExecutable: executablePath.default(""),
  includeBackgroundAgents: z.boolean().default(true),
  defaultTimeoutMs: z.number().int().min(1000).max(60_000).default(30_000),
  maxSnapshotChars: z.number().int().min(1000).max(100_000).default(24_000),
});

export type BrowserSettings = z.output<typeof BrowserSettingsSchema>;

export const browserSettings = defineSettings({
  id: "browser",
  scope: "host",
  version: 1,
  schema: BrowserSettingsSchema,
});
