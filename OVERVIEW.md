# Browser tools for Paseo agents

Paseo ego browser gives agents tools to navigate, read, click, fill forms, manage tabs, and pause for manual interaction. Each Paseo agent owns its tabs. Operations run one at a time in a dedicated Chrome or Edge profile with shared login state.

The plugin includes its JavaScript runtime. It requires standalone Node.js 22 or newer, Chrome or Edge on the daemon host, and Paseo 0.19.2 or newer on both daemon and client. The initial desktop target is Windows. No separate ego lite application is required. The plugin does not download a browser or Node.js.

Use the plugin settings or agent panel to check dependencies and pause an agent before using its browser window. Resume after manual work, selecting a page when the agent has multiple tabs. The browser runs on the daemon host; remote and mobile clients do not receive a live browser view.

Settings select the runtime name, Node and browser paths, background-agent coverage, operation timeout, and snapshot size. Tools must also be enabled by the host and provider's Paseo tool policy.

Browser profiles and page ownership are stored on the daemon host. All agents using the same runtime share cookies and logins. Page content returned by tools enters the agent's context and may be sent to its provider. The plugin does not import cookies from everyday browser profiles.

Actions use locators returned by current snapshots and reject stale or ambiguous targets. Cancellation stops the worker but cannot undo actions already received by a website. This version does not provide arbitrary scripts, iframe interaction, file transfer, image input, or a remote browser bridge.
