import {
  useSettings,
  type PluginSurfaceProps,
  type SettingsState,
} from "@getpaseo/plugin/client";
import {
  SettingsCard,
  SettingsSection,
  SettingsSwitch,
} from "@getpaseo/plugin/client/ui";
import { useEffect, useState } from "react";
import { Text, TextInput, View } from "react-native";
import {
  BrowserSettingsSchema,
  browserSettings,
  type BrowserSettings,
} from "../shared/settings";
import { BrowserControls, Button, type Theme } from "./controls";

type ReadySettings = Extract<
  SettingsState<typeof BrowserSettingsSchema>,
  { status: "ready" }
>;

function Field({
  theme,
  label,
  value,
  onChangeText,
  hint,
  numeric = false,
}: {
  theme: Theme;
  label: string;
  value: string;
  onChangeText: (value: string) => void;
  hint?: string;
  numeric?: boolean;
}) {
  return (
    <View style={{ gap: 6 }}>
      <Text style={{ fontWeight: "500", color: theme.colors.foreground }}>
        {label}
      </Text>
      {hint && (
        <Text style={{ color: theme.colors.foregroundMuted }}>{hint}</Text>
      )}
      <TextInput
        accessibilityLabel={label}
        value={value}
        onChangeText={onChangeText}
        autoCapitalize="none"
        autoCorrect={false}
        keyboardType={numeric ? "numeric" : "default"}
        style={{
          color: theme.colors.foreground,
          borderColor: theme.colors.border,
          backgroundColor: theme.colors.surface0,
          borderWidth: 1,
          borderRadius: 8,
          padding: 12,
        }}
      />
    </View>
  );
}

function SettingsEditor({
  settings,
  theme,
}: {
  settings: ReadySettings;
  theme: Theme;
}) {
  const [draft, setDraft] = useState(() => ({
    ...settings.values,
    defaultTimeoutMs: String(settings.values.defaultTimeoutMs),
    maxSnapshotChars: String(settings.values.maxSnapshotChars),
  }));
  const [revision, setRevision] = useState(settings.revision);
  const [savedValues, setSavedValues] = useState<BrowserSettings | null>(null);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    // Adopt our own successful revision without replacing a newer local draft.
    // An unrelated remote update must still produce a revision conflict.
    if (
      savedValues &&
      JSON.stringify(savedValues) === JSON.stringify(settings.values)
    ) {
      setRevision(settings.revision);
      setSavedValues(null);
    }
  }, [savedValues, settings.revision, settings.values]);
  const update = (key: keyof typeof draft, value: string | boolean) => {
    setDraft((current) => ({ ...current, [key]: value }));
    setMessage("");
    setError("");
  };
  async function save() {
    const parsed = BrowserSettingsSchema.safeParse({
      ...draft,
      defaultTimeoutMs: Number(draft.defaultTimeoutMs),
      maxSnapshotChars: Number(draft.maxSnapshotChars),
    });
    if (!parsed.success) {
      setError(
        parsed.error.issues
          .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
          .join("\n"),
      );
      return;
    }
    const saved = await settings.save(parsed.data, revision);
    if (saved) {
      setSavedValues(parsed.data);
      setMessage(
        "设置已保存。路径、实例名称或 Agent 覆盖范围变化需重载插件后生效；请先结束当前浏览器任务。无需重启主机。",
      );
      setError("");
    }
  }
  function loadSaved() {
    setDraft({
      ...settings.values,
      defaultTimeoutMs: String(settings.values.defaultTimeoutMs),
      maxSnapshotChars: String(settings.values.maxSnapshotChars),
    });
    setRevision(settings.revision);
    setSavedValues(null);
    setError("");
    setMessage("");
  }
  return (
    <View style={{ gap: 16 }}>
      <Field
        theme={theme}
        label="实例名称"
        value={draft.runtimeKey}
        onChangeText={(value) => update("runtimeKey", value)}
        hint="使用小写字母、数字、下划线或短横线。不同实例使用不同浏览器数据目录。"
      />
      <Field
        theme={theme}
        label="Node 可执行文件"
        value={draft.nodeExecutable}
        onChangeText={(value) => update("nodeExecutable", value)}
        hint="留空自动查找独立 Node ≥22；手动设置需填写绝对路径。"
      />
      <Field
        theme={theme}
        label="Chrome / Edge 可执行文件"
        value={draft.browserExecutable}
        onChangeText={(value) => update("browserExecutable", value)}
        hint="留空在主机标准位置自动查找。插件使用专用 profile。"
      />
      <SettingsCard>
        <SettingsSwitch
          label="允许后台助手使用浏览器"
          value={draft.includeBackgroundAgents}
          onValueChange={(value) => update("includeBackgroundAgents", value)}
        />
      </SettingsCard>
      <Field
        theme={theme}
        label="默认操作超时（毫秒）"
        value={draft.defaultTimeoutMs}
        numeric
        onChangeText={(value) => update("defaultTimeoutMs", value)}
        hint="1,000–60,000，默认 30,000。"
      />
      <Field
        theme={theme}
        label="快照最大字符数"
        value={draft.maxSnapshotChars}
        numeric
        onChangeText={(value) => update("maxSnapshotChars", value)}
        hint="1,000–100,000，默认 24,000。"
      />
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 10 }}>
        <Button
          theme={theme}
          label={settings.saving ? "保存中…" : "保存设置"}
          disabled={settings.saving || !!message}
          onPress={() => {
            void save();
          }}
        />
        <Button
          theme={theme}
          label="读取已保存设置"
          secondary
          disabled={settings.saving}
          onPress={loadSaved}
        />
      </View>
      {revision !== settings.revision && !message && (
        <Text style={{ color: theme.colors.statusWarning }}>
          已保存设置在另一端发生变化。当前草稿保留；请读取最新设置后再编辑。
        </Text>
      )}
      {(error || settings.saveError) && (
        <Text
          accessibilityLiveRegion="polite"
          style={{ color: theme.colors.statusDanger }}
        >
          {error || settings.saveError}
        </Text>
      )}
      {!!message && (
        <Text
          accessibilityLiveRegion="polite"
          style={{ color: theme.colors.statusSuccess }}
        >
          {message}
        </Text>
      )}
    </View>
  );
}

export function BrowserSettingsScreen(props: PluginSurfaceProps) {
  const settings = useSettings(browserSettings);
  const [requestError, setRequestError] = useState("");
  async function recover(reset = false) {
    setRequestError("");
    try {
      if (reset) await settings.reset();
      else await settings.reload();
    } catch {
      setRequestError("无法连接主机，设置未确认。请检查连接后重试。");
    }
  }
  return (
    <View style={{ gap: 28 }}>
      <SettingsSection title="浏览器配置">
        {settings.status === "ready" ? (
          <SettingsEditor settings={settings} theme={props.theme} />
        ) : (
          <View style={{ gap: 10 }}>
            <Text
              style={{
                color:
                  settings.status === "loading"
                    ? props.theme.colors.foregroundMuted
                    : props.theme.colors.statusDanger,
              }}
            >
              {settings.status === "loading" ? "正在读取设置…" : settings.error}
            </Text>
            {settings.status !== "loading" && (
              <Button
                theme={props.theme}
                label="重新读取设置"
                secondary
                onPress={() => {
                  void recover();
                }}
              />
            )}
            {settings.status === "invalid" && (
              <Button
                theme={props.theme}
                label="将无效设置重置为默认值"
                disabled={settings.saving}
                onPress={() => {
                  void recover(true);
                }}
              />
            )}
            {(requestError || settings.saveError) && (
              <Text style={{ color: props.theme.colors.statusDanger }}>
                {requestError || settings.saveError}
              </Text>
            )}
          </View>
        )}
      </SettingsSection>
      <BrowserControls theme={props.theme} host={props.host} />
    </View>
  );
}
