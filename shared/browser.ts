import { z } from "zod";

export const IdSchema = z
  .string()
  .min(1)
  .max(256)
  .regex(/^[A-Za-z0-9_-]+$/u);
const timeoutMs = z.number().int().min(100).max(60_000).optional();
const pageId = IdSchema.optional();
const observedText = z.string().min(1).max(16_384);

export const HttpUrlSchema = z
  .string()
  .min(1)
  .max(8192)
  .refine((value) => {
    try {
      const url = new URL(value);
      return (
        (url.protocol === "http:" || url.protocol === "https:") &&
        !url.username &&
        !url.password
      );
    } catch {
      return false;
    }
  }, "Use an HTTP(S) URL without embedded credentials.");

export const LocatorSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("css"), selector: observedText }),
  z.strictObject({
    kind: z.literal("role"),
    role: z.string().min(1).max(100),
    name: observedText,
  }),
  z.strictObject({ kind: z.literal("text"), text: observedText }),
  z.strictObject({ kind: z.literal("label"), text: observedText }),
  z.strictObject({ kind: z.literal("testId"), value: observedText }),
]);
export type Locator = z.output<typeof LocatorSchema>;

export const WaitConditionSchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("element"),
    locator: LocatorSchema,
    state: z.enum(["attached", "detached", "visible", "hidden"]),
  }),
  z.strictObject({
    kind: z.literal("url"),
    value: z.string().min(1).max(8192),
    match: z.enum(["exact", "contains"]).default("exact"),
  }),
]);

export const SnapshotScopeSchema = z.enum([
  "full_page",
  "main",
  "viewport",
  "region",
]);

const elementTarget = {
  pageId,
  snapshotId: IdSchema,
  locator: LocatorSchema,
  timeoutMs,
};
export const OperationSchemas = {
  navigate: z.strictObject({
    pageId,
    url: HttpUrlSchema,
    waitUntil: z.enum(["load", "domcontentloaded"]).optional(),
    timeoutMs,
  }),
  snapshot: z
    .strictObject({
      pageId,
      timeoutMs,
      scope: SnapshotScopeSchema.optional(),
      snapshotId: IdSchema.optional(),
      locator: LocatorSchema.optional(),
    })
    .superRefine((value, context) => {
      if (value.scope === "region") {
        if (!value.snapshotId || !value.locator)
          context.addIssue({
            code: "custom",
            message:
              "Region snapshots require snapshotId and an observed locator.",
          });
      } else if (value.snapshotId || value.locator) {
        context.addIssue({
          code: "custom",
          message: "snapshotId and locator are only used with scope: region.",
        });
      }
    }),
  page_info: z.strictObject({ pageId, timeoutMs }),
  click: z
    .strictObject({
      ...elementTarget,
      waitFor: WaitConditionSchema.optional(),
      waitTimeoutMs: timeoutMs,
    })
    .superRefine((value, context) => {
      if (value.waitTimeoutMs !== undefined && !value.waitFor)
        context.addIssue({
          code: "custom",
          path: ["waitTimeoutMs"],
          message: "waitTimeoutMs requires a waitFor condition.",
        });
    }),
  fill: z.strictObject({ ...elementTarget, text: z.string().max(100_000) }),
  press: z.strictObject({
    ...elementTarget,
    key: z.enum([
      "Enter",
      "Tab",
      "Escape",
      "Backspace",
      "Delete",
      "ArrowUp",
      "ArrowDown",
      "ArrowLeft",
      "ArrowRight",
      "Home",
      "End",
      "PageUp",
      "PageDown",
      "Space",
    ]),
  }),
  select: z.strictObject({
    ...elementTarget,
    option: z.union([
      z.strictObject({ value: z.string().max(16_384) }),
      z.strictObject({ label: observedText }),
    ]),
  }),
  scroll: z.strictObject({
    ...elementTarget,
    deltaX: z.number().int().min(-2000).max(2000).default(0),
    deltaY: z.number().int().min(-2000).max(2000),
  }),
  wait: z
    .strictObject({
      pageId,
      snapshotId: IdSchema.optional(),
      timeoutMs,
      condition: WaitConditionSchema,
    })
    .superRefine((value, context) => {
      if (value.condition.kind === "element" && !value.snapshotId) {
        context.addIssue({
          code: "custom",
          path: ["snapshotId"],
          message:
            "Element waits require the snapshot that supplied the locator.",
        });
      }
    }),
  tabs: z.strictObject({}),
  new_tab: z
    .strictObject({
      url: HttpUrlSchema.optional(),
      waitUntil: z.enum(["load", "domcontentloaded"]).optional(),
      timeoutMs,
    })
    .superRefine((value, context) => {
      if (value.waitUntil && !value.url)
        context.addIssue({
          code: "custom",
          path: ["waitUntil"],
          message: "waitUntil requires a URL to navigate to.",
        });
    }),
  close_tab: z.strictObject({ pageId: IdSchema, timeoutMs }),
} as const;

export type BrowserOperation = keyof typeof OperationSchemas;
export type OperationInput = Record<string, unknown>;
export const HandoffInputSchema = z.strictObject({
  reason: z.string().min(1).max(500).optional(),
});
export const ResumeInputSchema = z.strictObject({ pageId });

export const BrowserResultSchema = z
  .strictObject({
    ok: z.boolean(),
    actionState: z.enum(["not_started", "completed", "unknown"]),
    requestId: z.string().max(256).optional(),
    pageId: z.string().max(256).optional(),
    snapshotId: z.string().max(256).optional(),
    data: z.record(z.string(), z.unknown()).optional(),
    error: z
      .strictObject({
        code: z.string().min(1).max(100),
        message: z.string().min(1).max(4000),
        nextStep: z.string().max(4000).optional(),
      })
      .optional(),
    truncated: z.boolean().optional(),
  })
  .superRefine((value, context) => {
    if (!value.ok && !value.error)
      context.addIssue({
        code: "custom",
        path: ["error"],
        message: "Failed operations need an error.",
      });
    if (value.data && !isJsonValue(value.data))
      context.addIssue({
        code: "custom",
        path: ["data"],
        message: "Results must contain only JSON values.",
      });
  });

export type BrowserResult = z.output<typeof BrowserResultSchema>;

function isJsonValue(
  value: unknown,
  seen = new Set<object>(),
  depth = 0,
): boolean {
  if (value === null || typeof value === "string" || typeof value === "boolean")
    return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (typeof value !== "object" || depth > 40 || seen.has(value)) return false;
  if (
    !Array.isArray(value) &&
    Object.getPrototypeOf(value) !== Object.prototype &&
    Object.getPrototypeOf(value) !== null
  )
    return false;
  seen.add(value);
  const valid = Object.values(value).every((item) =>
    isJsonValue(item, seen, depth + 1),
  );
  seen.delete(value);
  return valid;
}

export const SessionSummarySchema = z.object({
  agentId: z.string(),
  spaceId: z.string().optional(),
  state: z.string(),
  defaultPageId: z.string().nullable().optional(),
  pages: z.array(
    z.object({
      pageId: z.string(),
      title: z.string().optional(),
      url: z.string().optional(),
    }),
  ),
});
export type SessionSummary = z.output<typeof SessionSummarySchema>;
