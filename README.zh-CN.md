# Paseo ego browser

<img src="docs/images/ego-browser-icon.png" width="96" height="96" alt="Ego 浏览器图标">

[English](README.md) · 简体中文

为 Paseo Agent 提供浏览器工具。插件内置基于 ego-lite MIT 代码的 JavaScript 运行时，使用执行任务的 daemon 主机上的 Chrome 或 Edge。**不需要安装独立 ego lite 应用，也不需要 DSH。**

每个 Paseo Agent 管理自己的标签页，操作按队列串行执行。浏览器使用独立用户目录；插件重载保留浏览器和登录状态。主 Agent、Paseo 创建的子 Agent 和后台 Agent 使用相同的工具接口。

## 安装

- Paseo daemon 和客户端均为 **0.19.2 或更新版本**。
- daemon 主机有独立 **Node.js 22+** 和 **Chrome / Edge**。
- 首版面向 Windows 桌面；macOS/Linux 有路径发现逻辑，需要额外实机验证。
- 在 Paseo 设置中启用插件及 Agent 工具。插件属于可访问主机文件和进程的受信任代码。

开发或从 GitHub 下载源码后，在项目目录执行：

```sh
npm ci --ignore-scripts
npm run check
paseo plugin install /absolute/path/to/paseo-ego-browser
paseo plugin ls
```

Windows 示例路径为 `E:/dev/paseo-ego-browser`。仓库发布后也可安装 Git 来源：

```sh
paseo plugin install github:listky/paseo-ego-browser --ref v0.1.2
```

项目不要求安装时下载浏览器，不使用 `postinstall`。运行时资产已嵌入服务端源码，安装包不依赖原始工作目录。

源码版插件界面跟随 Paseo 的语言设置。打开 **设置 → 语言**，选择 English 或简体中文。

## 使用

让 Agent “打开指定网站并完成任务”即可。先调用 `ego_status` 可检查依赖，再调用 `ego_navigate`。

插件设置页和 Agent 面板提供诊断、暂停和继续。需要登录、验证码或人工处理时：

1. 点击“暂停浏览器操作”，等待确认停止。
2. 在 **daemon 主机**上的专用浏览器窗口完成操作。
3. 多标签时选择对应页面，再点击继续；也可在对话中明确要求 Agent 继续该页面。

点击普通 Chrome 窗口不会自动暂停 Agent。手机或远程客户端可以控制任务，但首版不提供浏览器直播或远程鼠标键盘。

### 工具

| 工具                                         | 用途                                            |
| -------------------------------------------- | ----------------------------------------------- |
| `ego_status`                                 | 检查依赖、浏览器和当前 Agent 状态，不启动浏览器 |
| `ego_navigate`                               | 打开 HTTP(S) 页面，返回快照                     |
| `ego_snapshot` / `ego_page_info`             | 读取页面内容和信息                              |
| `ego_click` / `ego_fill` / `ego_press`       | 点击、填写、按键                                |
| `ego_select` / `ego_scroll`                  | 选择下拉项、滚动                                |
| `ego_wait`                                   | 等待 URL 或已观察元素的条件                     |
| `ego_tabs` / `ego_new_tab` / `ego_close_tab` | 管理当前 Agent 的标签页                         |
| `ego_handoff` / `ego_resume`                 | 暂停交给用户；从指定页面恢复                    |

元素操作必须携带当前 `pageId`、`snapshotId`，并完整复制快照返回的 locator。支持唯一匹配的 CSS、角色和名称、精确文本、标签和 testId；不提供任意 JavaScript、裸 CDP、坐标或自动选第一个匹配项的工具。导航、写操作和继续后使用新快照。

`actionState` 为 `not_started`、`completed` 或 `unknown`。取消可能发生在网页已收到动作之后；遇到 `unknown` 应先观察，不能自动重复提交。动作完成但快照失败时，单独报告观察错误。

`ego_navigate` 和带 `url` 的 `ego_new_tab` 默认使用 `waitUntil: "domcontentloaded"`，正文解析及延迟脚本执行完成后即可返回，不要求图片等资源全部加载。如确实需要完整加载，可指定 `waitUntil: "load"`；该选项不会降级为等待正文。导航除监听生命周期事件外，还会核对本次导航的顶层文档身份并读取就绪状态；`interactive` 状态须同时确认 `DOMContentLoaded` 已开始，不能仅凭 URL 变化或旧页面已经加载完成就判定成功。

导航返回 `data.navigation: {status, waitUntil, committed, timeoutMs}`，其中 `status` 为 `ready` 或 `timed_out`，`timeoutMs` 是为快照预留时间后的实际等待预算。就绪超时返回 `NAVIGATION_TIMEOUT`，并尽可能附带当前快照。`committed: true` 表示已确认本次导航提交，保留 `actionState: "completed"`；已经发送但无法确认提交时为 `committed: false`、`actionState: "unknown"`。这两种情况都应先查看快照或调用 `ego_snapshot`，**不能为了修复等待超时而重复导航或新建标签页**。整次调用超时、取消和导航发送前失败仍保留各自的错误及动作状态。

`ego_click` 可选传入 `waitFor`，等目标内容出现后再返回快照。例如，点击目标仍需复制当前快照中的定位器，等待目标可以是尚未出现的搜索框：

```json
{
  "pageId": "returned-page-id",
  "snapshotId": "returned-snapshot-id",
  "locator": { "kind": "role", "role": "link", "name": "Repositories 34" },
  "waitFor": {
    "kind": "element",
    "locator": {
      "kind": "role",
      "role": "searchbox",
      "name": "Find a repository…"
    },
    "state": "visible"
  },
  "waitTimeoutMs": 5000
}
```

示例中的点击定位器和搜索框角色、名称取决于实际页面。`waitFor` 也支持 `{ "kind": "url", "value": "?tab=repositories", "match": "contains" }`；URL 变化不能保证正文已加载。元素状态支持 `attached`、`detached`、`visible`、`hidden`。等待条件只用于读取，不会授权后续操作该目标。

`waitTimeoutMs` 默认 5000 毫秒，受整个调用的 `timeoutMs` 约束，并为返回快照预留时间。正常等待结束会返回 `data.wait.status: "satisfied"`。目标等待超时则返回 `WAIT_TIMEOUT`、`actionState: "completed"` 和 `data.wait.status: "timed_out"`，并尽可能附带当前快照；**点击已执行，不能因等待超时重试点击**。整个调用超时或取消仍使用原有错误码和动作状态。不传 `waitFor` 保留立即观察的行为。

`ego_snapshot` 支持以下范围；先选择范围，再应用长度限制：

| `scope`             | 范围                                                   |
| ------------------- | ------------------------------------------------------ |
| `full_page`（默认） | 整页                                                   |
| `main`              | 唯一的主内容区域                                       |
| `viewport`          | 当前可见视口                                           |
| `region`            | 已观察区域；同时传入当前 `snapshotId` 和完整 `locator` |

快照正文在对应节点旁标注结构化 `locator`、`matchCount` 和 `unique`。唯一定位器仍保留在 `candidates` 中，可直接复制使用；非唯一定位器只是提示，不能执行操作。唯一性按整个顶层文档计算，缩小快照范围不会让原本重复的目标变成唯一目标。`truncated` 和 `truncation` 会说明正文、候选是否被截断及省略数量，正文也会提示截断；可进一步缩小范围后重新读取。

## 设置与存储

| 设置                      | 默认值               | 说明                                        |
| ------------------------- | -------------------- | ------------------------------------------- |
| `runtimeKey`              | `default`            | 专用实例名称；同一 key 只由一个插件实例拥有 |
| `nodeExecutable`          | 自动发现             | 独立 Node 绝对路径；显式路径无效即报错      |
| `browserExecutable`       | Chrome 优先，再 Edge | 浏览器绝对路径                              |
| `includeBackgroundAgents` | `true`               | 向后台 Agent 提供工具                       |
| `defaultTimeoutMs`        | `30000`              | 操作超时，上限 60 秒                        |
| `maxSnapshotChars`        | `24000`              | 快照正文长度                                |

实例名称、Node 和浏览器路径在重载后生效。更换浏览器路径前先关闭插件专用浏览器；不要在任务执行中更换 profile。

Windows 数据目录：`%LOCALAPPDATA%/paseo-ego-browser/<runtimeKey>/`。其中 `profile/` 是浏览器资料，`state.json` 是页面归属，`browser.json` 是浏览器身份，`runtime/<hash>/` 是解包后的运行时。移除插件不会主动删除专用浏览器资料。

所有 Agent 共享这个浏览器的 cookie 和登录态，页面隔离不等于账号隔离。插件不导入日常浏览器 cookie。网页内容会作为工具结果进入所选 Agent 的模型上下文。插件日志不记录表单值或页面全文。

关闭最后一页后空间保持为空，必须显式新建页才能继续。浏览器重启后旧页面和快照失效，不按 URL 认领。手工新开的标签页保持未管理。创建结果不明时仅按专用随机标记恢复，不重复创建或重放导航。

## 开发与验证

```sh
npm ci --ignore-scripts
npm run build:runtime
npm run check
npm run test:integration
npm run test:package
npm pack --ignore-scripts
```

`check` 包括 TypeScript、格式、单元与进程协议测试以及内嵌资产一致性检查。`test:integration` 在临时 profile 中启动真实有界面浏览器；`test:package` 使用独立 Paseo 测试 daemon，不修改日常 daemon 配置。测试结束关闭自己的浏览器和 daemon。

修改 `runtime/` 后执行 `build:runtime`，并提交 `server/generated/runtime-assets.ts`。运行时仅依赖 Node 内置模块。来源见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) 和 [runtime/PATCHES.md](runtime/PATCHES.md)。

- `server/controller.ts`：页面归属、快照有效期、暂停与恢复。
- `server/browser-owner.ts`、`worker-runner.ts`：浏览器和操作进程的生命周期。
- `runtime/`：固定操作协议、CDP、ego-lite 语义快照和严格定位。
- `shared/`、`server/tools.ts`：设置、RPC 和 Agent 工具合同。
- `client/`：React Native 诊断和控制界面。

## 当前边界

首版不包含截图视觉输入、文件上传下载、任意脚本、无头切换和远程桥接。iframe 内的交互不开放；不能证明属于顶层文档的目标会明确失败。网页原生对话框需暂停后人工处理。

Provider 内部创建、且没有独立 Paseo Agent ID 的子任务，不能获得独立页面空间。Provider 需要允许 Paseo 工具：检查 `daemon.tools.enabled` 及 provider 的 `paseoTools` 策略。`daemon.tools.groups.browser` 控制 Paseo 自带工具，不代表本插件开关。

实测范围见 [docs/VALIDATION.md](docs/VALIDATION.md)。接口单测不等同于真实模型端兼容性验证。

## 许可

本项目自有代码采用 MIT。ego-lite 快照代码保留原 MIT 版权声明，Paseo 生成模板的改写片段保留 Apache-2.0 条款与归属；详见 [NOTICE](NOTICE)、[第三方声明](THIRD_PARTY_NOTICES.md) 和 [许可核查记录](docs/LICENSE_AUDIT.md)。参考 DSH 插件的 GPL 插件层、UI 和工具包装未包含在本项目中。
