import { defineTranslations } from "@getpaseo/plugin/client";

export const settingsLabels = defineTranslations({
  resources: {
    en: {
      title: "Browser settings",
      instanceName: "Instance name",
      instanceHint:
        "Use lowercase letters, numbers, underscores, or hyphens. Each instance has its own browser data directory.",
      nodeExecutable: "Node executable",
      nodeHint:
        "Leave blank to find a standalone Node.js 22 or later installation automatically. Enter an absolute path to choose one.",
      browserExecutable: "Chrome / Edge executable",
      browserHint:
        "Leave blank to search the standard locations on the host. The plugin uses a dedicated browser profile.",
      includeBackgroundAgents: "Allow background agents to use the browser",
      timeout: "Default operation timeout (ms)",
      timeoutHint: "1,000–60,000. The default is 30,000.",
      snapshotLimit: "Maximum snapshot length",
      snapshotLimitHint: "1,000–100,000 characters. The default is 24,000.",
      saving: "Saving…",
      save: "Save settings",
      loadSaved: "Load saved settings",
      saved:
        "Settings saved. Finish active browser tasks and reload the plugin to apply changes to paths, the instance name, or agent access. The host can keep running.",
      revisionConflict:
        "Another client changed the saved settings. Your draft is still available. Load the latest settings before editing again.",
      requestError:
        "Could not reach the host to confirm the settings. Check the connection and try again.",
      loading: "Loading settings…",
      retry: "Reload settings",
      resetInvalid: "Reset invalid settings to defaults",
    },
    "zh-CN": {
      title: "浏览器配置",
      instanceName: "实例名称",
      instanceHint:
        "使用小写字母、数字、下划线或短横线。不同实例使用不同浏览器数据目录。",
      nodeExecutable: "Node 可执行文件",
      nodeHint: "留空自动查找独立 Node ≥22；手动设置需填写绝对路径。",
      browserExecutable: "Chrome / Edge 可执行文件",
      browserHint: "留空在主机标准位置自动查找。插件使用专用 profile。",
      includeBackgroundAgents: "允许后台助手使用浏览器",
      timeout: "默认操作超时（毫秒）",
      timeoutHint: "1,000–60,000，默认 30,000。",
      snapshotLimit: "快照最大字符数",
      snapshotLimitHint: "1,000–100,000，默认 24,000。",
      saving: "保存中…",
      save: "保存设置",
      loadSaved: "读取已保存设置",
      saved:
        "设置已保存。路径、实例名称或 Agent 覆盖范围变化需重载插件后生效；请先结束当前浏览器任务。无需重启主机。",
      revisionConflict:
        "已保存设置在另一端发生变化。当前草稿保留；请读取最新设置后再编辑。",
      requestError: "无法连接主机，设置未确认。请检查连接后重试。",
      loading: "正在读取设置…",
      retry: "重新读取设置",
      resetInvalid: "将无效设置重置为默认值",
    },
  },
});
