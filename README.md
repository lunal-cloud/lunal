<div align="center">

<img alt="Lunal" src="web/public/logo.png" width="120">

# Lunal

Run your coding agents in the cloud, on your own subscriptions.

[Website](https://lunal.cloud) · [App](https://app.lunal.cloud) · [Changelog](https://lunal.cloud/changelog) · [Discord](https://discord.gg/3jJSy3HWX9) · [X](https://x.com/uselunal)

</div>

Start a task, close your laptop, and come back to the changes. Each task runs in a cloud sandbox on your own provider account, with the agents you already pay for.

## What you get

- **Your agents:** Claude Code, Codex, Gemini CLI, GitHub Copilot, OpenCode and more.
- **Your sandboxes:** Modal, Daytona, Vercel, CodeSandbox and many other providers, with your own key. Or [your own machine](#your-own-machine).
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

## Your own machine

Tasks can run on a Linux machine you own instead of a sandbox provider, each in its own Docker container. It needs an x64 processor, 4 GB of memory, Docker and Node.js 20 or newer.

In Sandboxes, choose **Add machine** and run the command it shows on the machine. The machine only makes outgoing connections, so there are no ports to open.

```sh
npx lunal-cli worker start    # run it again later (--service keeps it running in the background)
npx lunal-cli worker status   # what it's paired with, and its containers
npx lunal-cli worker remove   # delete its containers and unpair it
```

- **Use a machine without sensitive data.** Agents have full control of their container, which isolates less than a virtual machine, and can reach your network.
- **On a cloud server, close off its metadata address.** Containers can reach `169.254.169.254`, which on many clouds hands out the server's own credentials. Use a server with no role attached, or block it: `sudo iptables -I DOCKER-USER -d 169.254.169.254 -p tcp --dport 80 -j DROP` (again after each restart).
- The worker needs access to Docker, which is as good as root on the machine. Containers never get that access, and Lunal can only ask the worker to manage its own containers.
- Only Lunal's own sandbox image runs there. To allow others already on the machine or from a registry, start the worker with `--any-image`.
- Containers nobody uses are stopped and keep their files. While the machine is off, its tasks wait for it.
- Reinstalled it, or got a new one? Use **Pair again** in the machine's menu, so its tasks stay with it.

## What's in this repo

| Folder | What it is |
| --- | --- |
| [`web`](web) | The web app |
| [`mobile`](mobile) | The iOS and Android app |
| [`core`](core) | The API server |
| [`daemon`](daemon) | Runs inside each sandbox and drives the agents |
| [`cli`](cli) | `lunal-cli`, signs agents in with your own plans and runs tasks on your own machine |
| [`landing`](landing) | The website |
| [`shared`](shared) | Code the others share |

## License

[FSL-1.1-MIT](LICENSE.md). You can use, change and self-host Lunal, but not offer it as a competing product. Each version becomes MIT after two years.

Icons by [Jiggicons](https://jiggicons.com) and [Material Icon Theme](https://github.com/material-extensions/vscode-material-icon-theme).
