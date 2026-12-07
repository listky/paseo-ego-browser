import type { PluginServerContext } from "@getpaseo/plugin/server";
import { BrowserController } from "./server/controller";
import { browserInstructions, createBrowserTools } from "./server/tools";
import { handoffRpc, resumeRpc, statusRpc } from "./shared/rpc";
import { browserSettings, type BrowserSettings } from "./shared/settings";

export default function contribute(server: PluginServerContext) {
  const settings = server.registerSettings(browserSettings);
  const readSettings = async (): Promise<BrowserSettings> => {
    const state = await settings.read();
    if (state.status !== "ready")
      throw new Error(
        "Browser settings are invalid. Correct them in the plugin settings.",
      );
    return state.values;
  };
  const controller = new BrowserController(readSettings);
  const tools = createBrowserTools(controller, readSettings);
  server.addHook("agent.open.before", async ({ request }) => {
    if (request.purpose === "history") return;
    // Invalid settings must not prevent unrelated agent sessions from opening.
    // Attached tools then report SETTINGS_INVALID without starting any operation.
    const current = await readSettings().catch(() => null);
    if (request.background && current?.includeBackgroundAgents === false)
      return;
    return {
      ...request,
      tools: [...request.tools, ...tools],
      appendSystemPrompt: [
        ...(request.appendSystemPrompt ?? []),
        browserInstructions,
      ],
    };
  });
  server.handle(statusRpc, ({ agentId }) => controller.status(agentId));
  server.handle(handoffRpc, ({ agentId }) => controller.handoff(agentId));
  server.handle(resumeRpc, ({ agentId, pageId }) =>
    controller.resume(agentId, pageId),
  );
  return () => controller.dispose();
}
