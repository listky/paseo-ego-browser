import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { BrowserResultSchema, IdSchema } from "./browser";

export const statusRpc = defineRpc({
  name: "browser.status",
  input: z.strictObject({ agentId: IdSchema.optional() }),
  output: BrowserResultSchema,
});
export const handoffRpc = defineRpc({
  name: "browser.handoff",
  input: z.strictObject({ agentId: IdSchema }),
  output: BrowserResultSchema,
});
export const resumeRpc = defineRpc({
  name: "browser.resume",
  input: z.strictObject({ agentId: IdSchema, pageId: IdSchema.optional() }),
  output: BrowserResultSchema,
});
