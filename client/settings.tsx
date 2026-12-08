import {
  useSettings,
  useTranslation,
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
import { settingsLabels } from "./settings-translations";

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
  const { t } = useTranslation(settingsLabels);
  const [draft, setDraft] = useState(() => ({
    ...settings.values,
    defaultTimeoutMs: String(settings.values.defaultTimeoutMs),
    maxSnapshotChars: String(settings.values.maxSnapshotChars),
  }));
  const [revision, setRevision] = useState(settings.revision);
  const [savedValues, setSavedValues] = useState<BrowserSettings | null>(null);
  const [saved, setSaved] = useState(false);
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
    setSaved(false);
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
    if (await settings.save(parsed.data, revision)) {
      setSavedValues(parsed.data);
      setSaved(true);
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
    setSaved(false);
  }
  return (
    <View style={{ gap: 16 }}>
      <Field
        theme={theme}
        label={t("instanceName")}
        value={draft.runtimeKey}
        onChangeText={(value) => update("runtimeKey", value)}
        hint={t("instanceHint")}
      />
      <Field
        theme={theme}
        label={t("nodeExecutable")}
        value={draft.nodeExecutable}
        onChangeText={(value) => update("nodeExecutable", value)}
        hint={t("nodeHint")}
      />
      <Field
        theme={theme}
        label={t("browserExecutable")}
        value={draft.browserExecutable}
        onChangeText={(value) => update("browserExecutable", value)}
        hint={t("browserHint")}
      />
      <SettingsCard>
        <SettingsSwitch
          label={t("includeBackgroundAgents")}
          value={draft.includeBackgroundAgents}
          onValueChange={(value) => update("includeBackgroundAgents", value)}
        />
      </SettingsCard>
      <Field
        theme={theme}
        label={t("timeout")}
        value={draft.defaultTimeoutMs}
        numeric
        onChangeText={(value) => update("defaultTimeoutMs", value)}
        hint={t("timeoutHint")}
      />
      <Field
        theme={theme}
        label={t("snapshotLimit")}
        value={draft.maxSnapshotChars}
        numeric
        onChangeText={(value) => update("maxSnapshotChars", value)}
        hint={t("snapshotLimitHint")}
      />
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 10 }}>
        <Button
          theme={theme}
          label={t(settings.saving ? "saving" : "save")}
          disabled={settings.saving || saved}
          onPress={() => {
            void save();
          }}
        />
        <Button
          theme={theme}
          label={t("loadSaved")}
          secondary
          disabled={settings.saving}
          onPress={loadSaved}
        />
      </View>
      {revision !== settings.revision && !saved && (
        <Text style={{ color: theme.colors.statusWarning }}>
          {t("revisionConflict")}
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
      {saved && (
        <Text
          accessibilityLiveRegion="polite"
          style={{ color: theme.colors.statusSuccess }}
        >
          {t("saved")}
        </Text>
      )}
    </View>
  );
}

export function BrowserSettingsScreen(props: PluginSurfaceProps) {
  const { t } = useTranslation(settingsLabels);
  const settings = useSettings(browserSettings);
  const [requestFailed, setRequestFailed] = useState(false);
  async function recover(reset = false) {
    setRequestFailed(false);
    try {
      if (reset) await settings.reset();
      else await settings.reload();
    } catch {
      setRequestFailed(true);
    }
  }
  return (
    <View style={{ gap: 28 }}>
      <SettingsSection title={t("title")}>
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
              {settings.status === "loading" ? t("loading") : settings.error}
            </Text>
            {settings.status !== "loading" && (
              <Button
                theme={props.theme}
                label={t("retry")}
                secondary
                onPress={() => {
                  void recover();
                }}
              />
            )}
            {settings.status === "invalid" && (
              <Button
                theme={props.theme}
                label={t("resetInvalid")}
                disabled={settings.saving}
                onPress={() => {
                  void recover(true);
                }}
              />
            )}
            {(requestFailed || settings.saveError) && (
              <Text style={{ color: props.theme.colors.statusDanger }}>
                {requestFailed ? t("requestError") : settings.saveError}
              </Text>
            )}
          </View>
        )}
      </SettingsSection>
      <BrowserControls theme={props.theme} host={props.host} />
    </View>
  );
}
