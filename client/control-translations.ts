import { defineTranslations } from "@getpaseo/plugin/client";

export const controlMessages = defineTranslations({
  resources: {
    en: {
      browserStatus: "Browser status",
      browserHost:
        "The browser runs on {{host}}. Pause and wait for confirmation before using the browser window on that host. Select the page when you resume.",
      nodeDiagnostic: "Node: {{details}}",
      browserDependency: "Browser dependency: {{details}}",
      browserInstance: "Browser instance: {{details}}",
      checking: "Checking…",
      refreshDiagnostics: "Refresh diagnostics",
      loadingStatus: "Reading host status…",
      statusUnavailable:
        "Could not read browser status. Check the host connection and plugin logs.",
      restartRequired:
        "The browser path or runtime name changed. Finish the current browser task, then reload the plugin to apply the settings.",
      noSessions:
        "No browser tasks yet. Ask the agent to open a page with ego_navigate.",
      invalidSessions:
        "The host returned an invalid page list. Check the plugin version.",
      sharedLogin:
        "Agents manage separate pages and share the plugin browser's login state. Use the browser window on the host for sign-in.",
      agentName: "Agent {{id}}",
      pageCount_one: "{{count}} page",
      pageCount_other: "{{count}} pages",
      selectPage: "Select page {{page}}",
      untitledPage: "Untitled page",
      currentPage: "Current task page",
      noPages:
        "This browser session has no managed pages. Ask the agent to create a page.",
      noPagesPaused:
        "This browser session has no managed pages. Resume, then ask the agent to create a page.",
      selectBeforeResume: "Select the page you worked on before resuming.",
      pausing: "Pausing…",
      pause: "Pause browser operations",
      resuming: "Resuming…",
      resumeEmpty: "Resume and allow new pages",
      resume: "Resume on selected page",
      connectionError:
        "Could not connect to the host. Refresh to check the operation status.",
      handoffUnconfirmed:
        "The browser worker has stopped. Check that keys and mouse buttons have been released before using the browser window. Actions already sent and page scripts may still finish.",
      handoffReady:
        "The browser worker has stopped. You can use the browser window for this task. Actions already sent and page scripts may still finish.",
      emptyResume:
        "The browser session can resume. Ask the agent to create a page.",
      complete: "Operation complete. Status refreshed.",
      incomplete: "Operation incomplete.",
      actionUnknown: "The last action may have run. Check the page first.",
      state: {
        ready: "Ready for agent control",
        running: "Agent operating",
        paused: "Paused for manual control",
        pausing: "Pausing browser operations",
        blocked: "Pause or resume failed",
        lost: "Browser or page lost",
      },
      diagnostic: {
        available: "Available",
        unavailable: "Unavailable",
        notChecked: "Unchecked",
        checked: "Checked",
      },
    },
    "zh-CN": {
      browserStatus: "浏览器状态",
      browserHost:
        "浏览器运行在 {{host}} 主机。先暂停并等待确认，再操作该主机上的窗口；完成后选择页面继续。",
      nodeDiagnostic: "Node：{{details}}",
      browserDependency: "浏览器依赖：{{details}}",
      browserInstance: "浏览器实例：{{details}}",
      checking: "检查中…",
      refreshDiagnostics: "刷新诊断",
      loadingStatus: "正在读取主机状态…",
      statusUnavailable: "无法读取浏览器状态。请检查目标主机连接和插件日志。",
      restartRequired:
        "浏览器路径或实例名称已变更。请先结束当前浏览器任务，再重载插件使设置生效。",
      noSessions:
        "尚无浏览器任务。让 Agent 使用 ego_navigate 开始；诊断不会启动浏览器。",
      invalidSessions: "主机返回的页面列表无效，请检查插件版本。",
      sharedLogin:
        "各 Agent 管理各自页面，但共享此插件浏览器的登录态。手机或远程客户端不能在这里代替操作主机上的登录窗口。",
      agentName: "Agent {{id}}",
      pageCount_other: "{{count}} 个页面",
      selectPage: "选择页面 {{page}}",
      untitledPage: "未命名页面",
      currentPage: "当前任务页",
      noPages: "此空间没有管理页面。可让 Agent 明确创建新页面。",
      noPagesPaused: "此空间没有管理页面。先继续，再让 Agent 明确创建新页面。",
      selectBeforeResume: "选择你刚刚操作的页面，再继续。",
      pausing: "正在停止…",
      pause: "暂停浏览器操作",
      resuming: "正在继续…",
      resumeEmpty: "继续并允许创建页面",
      resume: "已完成，继续所选页面",
      connectionError: "无法连接主机。操作结果尚未确认，请刷新状态。",
      handoffUnconfirmed:
        "浏览器操作进程已停止，但尚未确认按键和鼠标按钮均已释放。请先检查是否仍有按键或鼠标按钮处于按下状态，再手动操作窗口。已发送的动作和网页脚本仍可能继续完成。",
      handoffReady:
        "浏览器操作进程已停止，可以手动操作此任务的页面。已发送的动作和网页脚本仍可能继续完成。",
      emptyResume: "此空间已允许继续操作。请让 Agent 明确创建新页面。",
      complete: "操作已完成，状态已刷新。",
      incomplete: "操作未完成",
      actionUnknown: "最后一个动作可能已经发生，请先观察页面。",
      state: {
        ready: "可继续自动操作",
        running: "正在操作",
        paused: "已暂停，可手动操作",
        pausing: "正在停止，请稍候",
        blocked: "停止或恢复失败",
        lost: "浏览器或页面已丢失",
      },
      diagnostic: {
        available: "可用",
        unavailable: "不可用",
        notChecked: "尚未检测",
        checked: "已检测",
      },
    },
  },
});
