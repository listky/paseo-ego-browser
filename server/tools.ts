import {
  defineAgentTool,
  type AgentToolDefinition,
  type AgentToolResult,
} from "@getpaseo/plugin/server";
import { z } from "zod";
import {
  BrowserResultSchema,
  HandoffInputSchema,
  OperationSchemas,
  ResumeInputSchema,
  type BrowserOperation,
  type BrowserResult,
  type OperationInput,
} from "../shared/browser";
import type { BrowserSettings } from "../shared/settings";

export interface ControllerLike {
  execute(
    agentId: string,
    operation: BrowserOperation,
    input: OperationInput,
    signal?: AbortSignal,
  ): Promise<BrowserResult>;
  status(agentId?: string): Promise<BrowserResult>;
  handoff(agentId: string): Promise<BrowserResult>;
  resume(
    agentId: string,
    pageId?: string,
    signal?: AbortSignal,
  ): Promise<BrowserResult>;
  dispose(): void | Promise<void>;
}

export const browserInstructions =
  "Use ego_* for this plugin's browser. Start with ego_status and a fresh ego_snapshot. " +
  "Use only pageId, snapshotId and action/region locators returned by these tools; copy unique locator objects exactly from the text or candidates. " +
  "For a click's read-only waitFor condition, a new target is allowed; it does not authorize actions on that target. " +
  "Use snapshot scope main, viewport or an observed region to focus content; check truncation metadata. " +
  "Pages belong to this Paseo agent. Login state is shared across agents using the plugin profile. " +
  "Before a person operates the browser call ego_handoff and wait until it reports paused. " +
  "Call ego_resume only after the user explicitly asks to continue; choose pageId when several pages exist. " +
  "If actionState is unknown, observe before deciding whether to retry; never blindly repeat a submission. " +
  "WAIT_TIMEOUT with actionState completed means the click happened: observe again, never repeat the click to repair the wait. " +
  "Navigation defaults to domcontentloaded; dynamic content may still need observation or a condition. For NAVIGATION_TIMEOUT, inspect the returned snapshot and committed status before any further action; never blindly replay navigation or tab creation.";

const descriptions: Record<BrowserOperation, string> = {
  navigate:
    "Navigate this agent's selected browser page to an HTTP(S) URL. Defaults to domcontentloaded so delayed images do not block reading; use waitUntil load only when full loading is required. Returns page identity, navigation status and observation. NAVIGATION_TIMEOUT can retain a committed navigation and snapshot; observe instead of replaying. Creates the first owned page when appropriate.",
  snapshot:
    "Observe this agent's page, optionally scoped to main, viewport, or region. Region requires a fresh snapshotId and exact observed locator. Returns structured locators beside content with matchCount/unique, plus candidates and explicit truncation. Copy a unique candidate exactly into actions. Old snapshots expire after navigation, actions or handoff; no bare refs.",
  page_info:
    "Read this agent's selected page URL, title and identity without changing it.",
  click:
    "Click one uniquely matched element from a fresh ego_snapshot using its snapshotId and exact locator. Optional waitFor waits for an element state or URL after the click; its read-only target may be new. waitTimeoutMs defaults to 5000, bounded by the whole timeoutMs budget. WAIT_TIMEOUT with actionState completed means the click happened; do not repeat it. Observe an unknown result before retrying.",
  fill: "Fill one input identified by a fresh snapshotId and exact locator candidate. Text is not echoed in the result. Use only values authorized by the user's task.",
  wait: "Wait for an exact/containing URL or an element state on this agent's page. An element condition requires snapshotId and its observed locator. Does not silently select a different target.",
  press:
    "Press a supported key on one element identified by a fresh snapshotId and exact locator candidate. Enter may submit a form; use only within the user's requested task.",
  select:
    "Select a native dropdown option by its exact value or label, using a fresh snapshotId and observed locator candidate. Supply one option form.",
  scroll:
    "Scroll an observed region by bounded pixel deltas. Supply its fresh snapshotId and exact locator candidate so scrolling targets the intended region. A new observation is required for the next action.",
  tabs: "List only this agent's managed pages and their pageIds. Does not claim, close or switch other pages.",
  new_tab:
    "Create a new page owned by this agent, optionally navigating it to an HTTP(S) URL. Navigation defaults to domcontentloaded; explicit waitUntil load waits for full loading. A navigation timeout may still return the created page and snapshot. Use only when a separate page is needed; never blindly retry creation.",
  close_tab:
    "Close the explicitly specified pageId owned by this agent. Use only when the user requested closing it or completing the task calls for closing that agent-created page.",
};

export function createBrowserTools(
  controller: ControllerLike,
  readSettings: () => Promise<BrowserSettings>,
): AgentToolDefinition[] {
  function tool<Input extends z.ZodType>(
    name: string,
    input: Input,
    description: string,
    run: (
      agentId: string,
      data: z.output<Input>,
      signal: AbortSignal,
    ) => Promise<BrowserResult>,
  ): AgentToolDefinition {
    return defineAgentTool({
      name,
      description,
      input,
      async execute(data, { agent, signal }) {
        let settings: BrowserSettings;
        try {
          settings = await readSettings();
        } catch {
          return toAgentResult(
            failure(
              "SETTINGS_INVALID",
              "Browser settings are invalid or unavailable. Open Ego browser settings and correct them.",
              "not_started",
            ),
          );
        }
        if (agent.background && !settings.includeBackgroundAgents) {
          return toAgentResult(
            failure(
              "AGENT_DISABLED",
              "Browser access for background agents is disabled in this plugin's settings.",
              "not_started",
            ),
          );
        }
        if (signal.aborted)
          return toAgentResult(
            failure(
              "CANCELED",
              "The call was canceled before starting.",
              "not_started",
            ),
          );
        const parsed = input.safeParse(data);
        if (!parsed.success)
          return toAgentResult(
            failure(
              "INPUT_INVALID",
              "The tool input does not match its schema. Use a fresh snapshot and the documented parameters.",
              "not_started",
            ),
          );
        try {
          return toAgentResult(await run(agent.id, parsed.data, signal));
        } catch {
          return toAgentResult(
            failure(
              signal.aborted ? "CANCELED" : "OPERATION_FAILED",
              signal.aborted
                ? "The operation was canceled. Its last action may already have happened."
                : "The browser operation could not finish. Check browser status before retrying.",
              "unknown",
            ),
          );
        }
      },
    });
  }

  const tools = (Object.keys(OperationSchemas) as BrowserOperation[]).map(
    (operation) =>
      tool(
        `ego_${operation}`,
        OperationSchemas[operation],
        descriptions[operation],
        (agentId, input, signal) =>
          controller.execute(agentId, operation, input, signal),
      ),
  );
  return [
    tool(
      "ego_status",
      z.strictObject({}),
      "Check this plugin's Node/browser dependencies and this agent's browser state without starting a browser or creating pages. An unavailable tool catalog must be diagnosed in the plugin settings.",
      (agentId) => controller.status(agentId),
    ),
    ...tools,
    tool(
      "ego_handoff",
      HandoffInputSchema,
      "Pause this agent's browser automation and hand control to the user. Wait for a confirmed paused result before asking the user to operate the daemon host's browser. Other agents retain their own pages.",
      (agentId) => controller.handoff(agentId),
    ),
    tool(
      "ego_resume",
      ResumeInputSchema,
      "Resume this agent's original browser space only after the user explicitly asks to continue. Specify pageId when multiple managed pages exist. Returns a fresh observation for an existing page. An empty space becomes ready without creating a page; explicitly use ego_new_tab afterward. Does not replay canceled actions.",
      (agentId, input, signal) =>
        controller.resume(agentId, input.pageId, signal),
    ),
  ];
}

export function failure(
  code: string,
  message: string,
  actionState: BrowserResult["actionState"],
): BrowserResult {
  return { ok: false, actionState, error: { code, message } };
}

export function toAgentResult(result: BrowserResult): AgentToolResult {
  const parsed = BrowserResultSchema.safeParse(result);
  const value = parsed.success
    ? parsed.data
    : failure(
        "OUTPUT_INVALID",
        "The browser returned an invalid result. Its last action may already have happened; check status before retrying.",
        "unknown",
      );
  return {
    text:
      value.ok || value.data
        ? JSON.stringify(value)
        : `${value.error?.code}: ${value.error?.message}${value.error?.nextStep ? ` ${value.error.nextStep}` : ""}\nAction state: ${value.actionState}.`,
    structuredContent: value,
    isError: !value.ok,
  };
}
