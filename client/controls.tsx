import {
  useAgent,
  useRpc,
  useTranslation,
  type PluginAgentPanelProps,
  type PluginSurfaceProps,
} from "@getpaseo/plugin/client";
import { ScrollView } from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import {
  SessionSummarySchema,
  type BrowserResult,
  type SessionSummary,
} from "../shared/browser";
import { handoffRpc, resumeRpc, statusRpc } from "../shared/rpc";
import { controlMessages } from "./control-translations";

export type Theme = PluginSurfaceProps["theme"];

export function Button({
  theme,
  label,
  onPress,
  disabled = false,
  secondary = false,
}: {
  theme: Theme;
  label: string;
  onPress: () => void;
  disabled?: boolean;
  secondary?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={{
        paddingHorizontal: 14,
        paddingVertical: 10,
        borderRadius: 8,
        alignSelf: "flex-start",
        opacity: disabled ? 0.45 : 1,
        backgroundColor: secondary
          ? theme.colors.surface2
          : theme.colors.accent,
      }}
    >
      <Text
        style={{
          color: secondary
            ? theme.colors.foreground
            : theme.colors.accentForeground,
          fontWeight: "600",
        }}
      >
        {label}
      </Text>
    </Pressable>
  );
}

function ResultNotice({
  result,
  theme,
}: {
  result?: BrowserResult;
  theme: Theme;
}) {
  const { t } = useTranslation(controlMessages);
  if (!result) return null;
  const lastOperation = result.data?.lastOperation;
  const inputUnconfirmed =
    lastOperation !== null &&
    typeof lastOperation === "object" &&
    "inputReleased" in lastOperation &&
    lastOperation.inputReleased === false;
  const handoffMessage =
    result.ok && result.data?.state === "paused"
      ? inputUnconfirmed
        ? t("handoffUnconfirmed")
        : t("handoffReady")
      : null;
  const emptyResumeMessage =
    result.ok && result.data?.state === "ready" ? t("emptyResume") : null;
  return (
    <Text
      accessibilityLiveRegion="polite"
      style={{
        color: result.ok
          ? inputUnconfirmed
            ? theme.colors.statusWarning
            : theme.colors.statusSuccess
          : theme.colors.statusDanger,
      }}
    >
      {result.ok
        ? (handoffMessage ??
          emptyResumeMessage ??
          (typeof result.data?.message === "string"
            ? result.data.message
            : t("complete")))
        : `${result.error?.message ?? t("incomplete")}${result.error?.nextStep ? ` ${result.error.nextStep}` : ""}`}
      {result.actionState === "unknown" ? ` ${t("actionUnknown")}` : ""}
    </Text>
  );
}

function AgentControls({
  session,
  theme,
  hostId,
}: {
  session: SessionSummary;
  theme: Theme;
  hostId: string;
}) {
  const { t } = useTranslation(controlMessages);
  const agentTitle = useAgent(session.agentId, (agent) => agent.title);
  const handoff = useRpc(handoffRpc);
  const resume = useRpc(resumeRpc);
  const queries = useQueryClient();
  const [selected, setSelected] = useState("");
  const refresh = () =>
    queries.invalidateQueries({ queryKey: ["ego-browser", hostId] });
  const pauseAction = useMutation({
    mutationFn: () => handoff({ agentId: session.agentId }),
    onSettled: refresh,
  });
  const resumeAction = useMutation({
    mutationFn: (pageId?: string) =>
      resume({ agentId: session.agentId, ...(pageId ? { pageId } : {}) }),
    onSettled: refresh,
  });
  const selectedPage =
    session.pages.length === 1
      ? session.pages[0]?.pageId
      : session.pages.some((page) => page.pageId === selected)
        ? selected
        : "";
  const canResume = session.state === "paused";
  const stateMessages = controlMessages.resources.en.state;
  const state = Object.hasOwn(stateMessages, session.state)
    ? t(`state.${session.state as keyof typeof stateMessages}`)
    : session.state;

  return (
    <View
      style={{
        borderWidth: 1,
        borderColor: theme.colors.border,
        borderRadius: 12,
        padding: 16,
        gap: 12,
        backgroundColor: theme.colors.surface1,
      }}
    >
      <Text
        style={{
          fontSize: 16,
          fontWeight: "600",
          color: theme.colors.foreground,
        }}
      >
        {agentTitle || t("agentName", { id: session.agentId.slice(0, 12) })}
      </Text>
      <Text selectable style={{ color: theme.colors.foregroundMuted }}>
        {state} · {t("pageCount", { count: session.pages.length })}
      </Text>
      {session.pages.map((page) => {
        const checked = selectedPage === page.pageId;
        return (
          <Pressable
            key={page.pageId}
            accessibilityRole="radio"
            accessibilityState={{ checked }}
            accessibilityLabel={t("selectPage", {
              page: page.title || page.pageId,
            })}
            onPress={() => setSelected(page.pageId)}
            style={{
              padding: 12,
              gap: 4,
              borderWidth: 1,
              borderColor: checked ? theme.colors.accent : theme.colors.border,
              borderRadius: 8,
              backgroundColor: checked
                ? theme.colors.surface2
                : theme.colors.surface0,
            }}
          >
            <Text style={{ color: theme.colors.foreground }}>
              {checked ? "● " : "○ "}
              {page.title || t("untitledPage")}
              {session.defaultPageId === page.pageId
                ? ` · ${t("currentPage")}`
                : ""}
            </Text>
            <Text
              numberOfLines={2}
              selectable
              style={{ color: theme.colors.foregroundMuted }}
            >
              {page.url || page.pageId}
            </Text>
          </Pressable>
        );
      })}
      {session.pages.length === 0 && (
        <Text style={{ color: theme.colors.foregroundMuted }}>
          {t(canResume ? "noPagesPaused" : "noPages")}
        </Text>
      )}
      {session.pages.length > 1 && canResume && !selectedPage && (
        <Text style={{ color: theme.colors.foregroundMuted }}>
          {t("selectBeforeResume")}
        </Text>
      )}
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 10 }}>
        <Button
          theme={theme}
          label={
            pauseAction.isPending || session.state === "pausing"
              ? t("pausing")
              : t("pause")
          }
          secondary
          disabled={
            pauseAction.isPending ||
            session.state === "paused" ||
            session.state === "pausing" ||
            session.state === "lost"
          }
          onPress={() => {
            resumeAction.reset();
            pauseAction.mutate();
          }}
        />
        <Button
          theme={theme}
          label={
            resumeAction.isPending
              ? t("resuming")
              : session.pages.length === 0
                ? t("resumeEmpty")
                : t("resume")
          }
          disabled={
            !canResume ||
            (session.pages.length > 0 && !selectedPage) ||
            resumeAction.isPending
          }
          onPress={() => {
            pauseAction.reset();
            resumeAction.mutate(selectedPage || undefined);
          }}
        />
      </View>
      <ResultNotice theme={theme} result={pauseAction.data} />
      <ResultNotice theme={theme} result={resumeAction.data} />
      {(pauseAction.error || resumeAction.error) && (
        <Text style={{ color: theme.colors.statusDanger }}>
          {t("connectionError")}
        </Text>
      )}
    </View>
  );
}

type DiagnosticLabel =
  `diagnostic.${keyof typeof controlMessages.resources.en.diagnostic}`;

function describeDiagnostic(
  value: unknown,
  t: (key: DiagnosticLabel) => string,
): string {
  if (typeof value === "string") return value;
  if (typeof value === "boolean")
    return t(value ? "diagnostic.available" : "diagnostic.unavailable");
  if (!value || typeof value !== "object") return t("diagnostic.notChecked");
  const item = value as Record<string, unknown>;
  const fields = [
    item.state,
    item.status,
    item.version,
    item.message,
    item.path,
    item.executable,
  ];
  const summary = fields
    .filter((part): part is string => typeof part === "string")
    .join(" · ");
  if (summary) return summary;
  if (
    item.error &&
    typeof item.error === "object" &&
    "message" in item.error &&
    typeof item.error.message === "string"
  )
    return item.error.message;
  if (typeof item.available === "boolean")
    return t(
      item.available ? "diagnostic.available" : "diagnostic.unavailable",
    );
  if (typeof item.ok === "boolean")
    return t(item.ok ? "diagnostic.available" : "diagnostic.unavailable");
  return t("diagnostic.checked");
}

export function BrowserControls({
  theme,
  host,
  agentId,
}: Pick<PluginSurfaceProps, "theme" | "host"> & { agentId?: string }) {
  const { t } = useTranslation(controlMessages);
  const status = useRpc(statusRpc);
  const query = useQuery({
    queryKey: ["ego-browser", host.id, agentId ?? "all"],
    queryFn: () => status(agentId ? { agentId } : {}),
    refetchInterval: 10_000,
    refetchOnWindowFocus: false,
    retry: false,
  });
  const data = query.data?.data;
  const sessions = SessionSummarySchema.array().safeParse(data?.sessions ?? []);
  const dependencies =
    data?.dependencies && typeof data.dependencies === "object"
      ? (data.dependencies as Record<string, unknown>)
      : {};
  return (
    <View style={{ gap: 16 }}>
      <Text
        style={{
          fontSize: 20,
          fontWeight: "600",
          color: theme.colors.foreground,
        }}
      >
        {t("browserStatus")}
      </Text>
      <Text style={{ color: theme.colors.foregroundMuted }}>
        {t("browserHost", { host: host.label })}
      </Text>
      <View
        style={{
          gap: 8,
          padding: 16,
          backgroundColor: theme.colors.surface1,
          borderRadius: 12,
          borderWidth: 1,
          borderColor: theme.colors.border,
        }}
      >
        <Text selectable style={{ color: theme.colors.foreground }}>
          {t("nodeDiagnostic", {
            details: describeDiagnostic(dependencies.node, t),
          })}
        </Text>
        <Text selectable style={{ color: theme.colors.foreground }}>
          {t("browserDependency", {
            details: describeDiagnostic(dependencies.browser, t),
          })}
        </Text>
        <Text style={{ color: theme.colors.foreground }}>
          {t("browserInstance", {
            details: describeDiagnostic(data?.browser, t),
          })}
        </Text>
        <Button
          theme={theme}
          label={t(query.isFetching ? "checking" : "refreshDiagnostics")}
          disabled={query.isFetching}
          secondary
          onPress={() => {
            void query.refetch();
          }}
        />
      </View>
      {query.isPending && (
        <Text style={{ color: theme.colors.foregroundMuted }}>
          {t("loadingStatus")}
        </Text>
      )}
      {query.error && (
        <Text style={{ color: theme.colors.statusDanger }}>
          {t("statusUnavailable")}
        </Text>
      )}
      {query.data && !query.data.ok && (
        <ResultNotice result={query.data} theme={theme} />
      )}
      {data?.restartRequired === true && (
        <Text style={{ color: theme.colors.statusWarning }}>
          {t("restartRequired")}
        </Text>
      )}
      {sessions.success &&
        sessions.data.map((session) => (
          <AgentControls
            key={session.agentId}
            session={session}
            theme={theme}
            hostId={host.id}
          />
        ))}
      {query.data?.ok && sessions.success && sessions.data.length === 0 && (
        <Text style={{ color: theme.colors.foregroundMuted }}>
          {t("noSessions")}
        </Text>
      )}
      {!sessions.success && (
        <Text style={{ color: theme.colors.statusDanger }}>
          {t("invalidSessions")}
        </Text>
      )}
      <Text style={{ color: theme.colors.foregroundMuted }}>
        {t("sharedLogin")}
      </Text>
    </View>
  );
}

export function BrowserAgentPanel({
  theme,
  host,
  layout,
  params,
}: PluginAgentPanelProps) {
  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: theme.colors.surface0 }}
      contentContainerStyle={{ padding: layout.compact ? 16 : 24 }}
    >
      <BrowserControls theme={theme} host={host} agentId={params.agentId} />
    </ScrollView>
  );
}
