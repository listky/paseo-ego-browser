import {
  useAgent,
  useRpc,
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
        ? "浏览器操作进程已停止，但尚未确认按键和鼠标按钮均已释放。请先检查是否仍有按键或鼠标按钮处于按下状态，再手动操作窗口。已发送的动作和网页脚本仍可能继续完成。"
        : "浏览器操作进程已停止，可以手动操作此任务的页面。已发送的动作和网页脚本仍可能继续完成。"
      : null;
  const emptyResumeMessage =
    result.ok && result.data?.state === "ready"
      ? "此空间已允许继续操作。请让 Agent 明确创建新页面。"
      : null;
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
            : "操作已完成，状态已刷新。"))
        : `${result.error?.message ?? "操作未完成"}${result.error?.nextStep ? ` ${result.error.nextStep}` : ""}`}
      {result.actionState === "unknown"
        ? " 最后一个动作可能已经发生，请先观察页面。"
        : ""}
    </Text>
  );
}

const states: Record<string, string> = {
  ready: "可继续自动操作",
  running: "正在操作",
  paused: "已暂停，可手动操作",
  pausing: "正在停止，请稍候",
  blocked: "停止或恢复失败",
  lost: "浏览器或页面已丢失",
};

function AgentControls({
  session,
  theme,
  hostId,
}: {
  session: SessionSummary;
  theme: Theme;
  hostId: string;
}) {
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
        {agentTitle || `Agent ${session.agentId.slice(0, 12)}`}
      </Text>
      <Text selectable style={{ color: theme.colors.foregroundMuted }}>
        {states[session.state] ?? session.state} · {session.pages.length} 个页面
      </Text>
      {session.pages.map((page) => {
        const checked = selectedPage === page.pageId;
        return (
          <Pressable
            key={page.pageId}
            accessibilityRole="radio"
            accessibilityState={{ checked }}
            accessibilityLabel={`选择页面 ${page.title || page.pageId}`}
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
              {page.title || "未命名页面"}
              {session.defaultPageId === page.pageId ? " · 当前任务页" : ""}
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
          {canResume
            ? "此空间没有管理页面。先继续，再让 Agent 明确创建新页面。"
            : "此空间没有管理页面。可让 Agent 明确创建新页面。"}
        </Text>
      )}
      {session.pages.length > 1 && canResume && !selectedPage && (
        <Text style={{ color: theme.colors.foregroundMuted }}>
          选择你刚刚操作的页面，再继续。
        </Text>
      )}
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 10 }}>
        <Button
          theme={theme}
          label={
            pauseAction.isPending || session.state === "pausing"
              ? "正在停止…"
              : "暂停浏览器操作"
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
              ? "正在继续…"
              : session.pages.length === 0
                ? "继续并允许创建页面"
                : "已完成，继续所选页面"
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
          无法连接主机。操作结果尚未确认，请刷新状态。
        </Text>
      )}
    </View>
  );
}

function describeDiagnostic(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "boolean") return value ? "可用" : "不可用";
  if (!value || typeof value !== "object") return "尚未检测";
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
    return item.available ? "可用" : "不可用";
  if (typeof item.ok === "boolean") return item.ok ? "可用" : "不可用";
  return "已检测";
}

export function BrowserControls({
  theme,
  host,
  agentId,
}: Pick<PluginSurfaceProps, "theme" | "host"> & { agentId?: string }) {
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
        浏览器状态
      </Text>
      <Text style={{ color: theme.colors.foregroundMuted }}>
        浏览器运行在 {host.label}{" "}
        主机。先暂停并等待确认，再操作该主机上的窗口；完成后选择页面继续。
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
          Node：{describeDiagnostic(dependencies.node)}
        </Text>
        <Text selectable style={{ color: theme.colors.foreground }}>
          浏览器依赖：{describeDiagnostic(dependencies.browser)}
        </Text>
        <Text style={{ color: theme.colors.foreground }}>
          浏览器实例：{describeDiagnostic(data?.browser)}
        </Text>
        <Button
          theme={theme}
          label={query.isFetching ? "检查中…" : "刷新诊断"}
          disabled={query.isFetching}
          secondary
          onPress={() => {
            void query.refetch();
          }}
        />
      </View>
      {query.isPending && (
        <Text style={{ color: theme.colors.foregroundMuted }}>
          正在读取主机状态…
        </Text>
      )}
      {query.error && (
        <Text style={{ color: theme.colors.statusDanger }}>
          无法读取浏览器状态。请检查目标主机连接和插件日志。
        </Text>
      )}
      {query.data && !query.data.ok && (
        <ResultNotice result={query.data} theme={theme} />
      )}
      {data?.restartRequired === true && (
        <Text style={{ color: theme.colors.statusWarning }}>
          浏览器路径或实例名称已变更。请先结束当前浏览器任务，再重载插件使设置生效。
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
          尚无浏览器任务。让 Agent 使用 ego_navigate 开始；诊断不会启动浏览器。
        </Text>
      )}
      {!sessions.success && (
        <Text style={{ color: theme.colors.statusDanger }}>
          主机返回的页面列表无效，请检查插件版本。
        </Text>
      )}
      <Text style={{ color: theme.colors.foregroundMuted }}>
        各 Agent
        管理各自页面，但共享此插件浏览器的登录态。手机或远程客户端不能在这里代替操作主机上的登录窗口。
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
