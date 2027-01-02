<div align="center">

<img alt="Lunal" src="web/public/logo.png" width="120">

# Lunal

Run your coding agents in the cloud, on your own subscriptions.

[Website](https://lunal.cloud) · [App](https://app.lunal.cloud) · [Changelog](https://lunal.cloud/changelog) · [Discord](https://discord.gg/3jJSy3HWX9) · [X](https://x.com/uselunal)

</div>

Start a task, close your laptop, and come back to the changes. Each task runs in a cloud sandbox on your own provider account, with the agents you already pay for.

## What you get

- **Your agents:** Claude Code, Codex, Gemini CLI, GitHub Copilot, OpenCode and more.
- **Your sandboxes:** Modal, Daytona, Vercel, CodeSandbox and many other providers, with your own key.
- **Environments:** your repos, setup scripts and variables, ready for every task.
- **A full workspace:** editor, terminal, files and Git, with pull requests on GitHub.
- **Browser and desktop:** open your running app with DevTools, or watch the agent use a Linux desktop.
- **Saved work:** idle sandboxes pause, and snapshots bring your changes back.

## Get started

1. Sign in at [app.lunal.cloud](https://app.lunal.cloud).
2. Connect a sandbox provider and GitHub.
3. Sign in to your agents with an API key or your subscription.
4. Pick your repos and start a task.

Setup is free, and you pay once to run unlimited tasks ([pricing](https://lunal.cloud/pricing)). To run it on your own servers, see [Self-hosting](SELF_HOSTING.md).

## What's in this repo

| Folder | What it is |
| --- | --- |
| [`web`](web) | The web app |
| [`mobile`](mobile) | The iOS and Android app |
| [`desktop`](desktop) | The app for Mac, Windows and Linux |
| [`core`](core) | The API server |
| [`daemon`](daemon) | Runs inside each sandbox and drives the agents |
| [`cli`](cli) | `lunal` in your terminal: the app, and signing agents in with your own plans |
| [`landing`](landing) | The website |
| [`shared`](shared) | Code the others share |

## License

[FSL-1.1-MIT](LICENSE.md). You can use, change and self-host Lunal, but not offer it as a competing product. Each version becomes MIT after two years.

Icons by [Jiggicons](https://jiggicons.com) and [Material Icon Theme](https://github.com/material-extensions/vscode-material-icon-theme).
