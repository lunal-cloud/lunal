# App Store listing

What goes in each field of App Store Connect. The nine screenshots are drawn by `app-store/render.sh` into `app-store/out/` (1320 × 2868), with the 1206 × 2622 ones App Store Connect asks for in `out/medium/`; upload them in number order. They lead with what Lunal is (agents in the cloud, a sandbox per task), in the landing page's look: its dark sky and pink clouds, which run on from one to the next. The titles and the layout are in `app-store/slides.html`. The app's screens in `app-store/raw/` are real ones on made-up demo data; only the lock screen is drawn, with the notifications' real wording.

## App information

| Field | Value |
| --- | --- |
| Name | Lunal: Cloud Coding Agents |
| Subtitle | Run them from your phone |
| Bundle ID | cloud.lunal.app |
| Primary category | Developer Tools |
| Secondary category | Productivity |
| Price | Free |
| Support URL | https://lunal.cloud |
| Marketing URL | https://lunal.cloud |
| Privacy Policy URL | https://lunal.cloud/privacy/ |
| Copyright | 2026 Lunal |

**Promotional text**

> Hand a task to your coding agent, put your phone away, and come back to the changes.

**Keywords**

> ai,developer,code,programming,github,git,terminal,devops,remote,sandbox,pull request,ide

**Description**

> Lunal runs your coding agents in the cloud, on the accounts you already have. Start a task from your phone, close the app, and come back to the changes.
>
> YOUR AGENTS
> Connect the coding agents you use, with your own subscription or API key. Pick the agent, the model and the effort for each task.
>
> YOUR SANDBOXES
> Every task runs in its own cloud sandbox, on your own provider account. Your repos, setup scripts and variables are ready each time.
>
> EVERYTHING ON YOUR PHONE
> • Follow the agent step by step, and steer it while it works
> • Get a notification when it finishes
> • Read the changes as a diff, then commit, push and open a pull request
> • Browse and edit files
> • Use a real terminal
> • Open your running app, or the sandbox's desktop
> • See how much of your agents' usage limits is left
>
> The same tasks are in the web app, so you can start in one and finish in the other.
>
> Setting up is free. Starting tasks takes the Self-host plan, a single in-app purchase with no subscription. You need your own accounts with a coding agent and a sandbox provider, and GitHub to work on your repos; what they charge is between you and them.
>
> Terms: https://lunal.cloud/terms/
> Privacy: https://lunal.cloud/privacy/

## In-app purchase

| Field | Value |
| --- | --- |
| Type | Non-Consumable |
| Reference name | Self-host |
| Product ID | cloud.lunal.app.selfhost |
| Display name | Self-host plan |
| Description | Unlimited tasks. Pay once, yours for good. |
| Family Sharing | Off |
| Review screenshot | `app-store/plan.png` |

Submit it together with the app's first version: Apple reviews a first purchase only with a build.

**Coupon codes:** "Use a coupon code" on the plan's sheet opens Apple's sheet, which takes offer codes for this purchase. Make them in the purchase's own page → Offer Codes, once the app is released and the purchase is approved: a custom code (one word for everyone, like LAUNCH50) or one-time codes. Sandbox codes are for testing before that. The web's codes are Polar discounts, and the two don't work in each other's place.

App Information → App Store Server Notifications, Version 2, production and sandbox: `https://api.lunal.cloud/api/webhooks/apple`

## App privacy

Tracking: no. Everything below is linked to the user and used for App Functionality only.

| Data | What it is |
| --- | --- |
| Name, Email Address | The account |
| User ID | The account |
| Coarse Location | Country and city of the sign-in |
| Photos or Videos | Pictures attached to a task |
| Other User Content | Tasks, messages, files, environments |
| Customer Support | Feedback and bug reports |
| Purchase History | Whether the plan was bought |
| Device ID | The phone's notification token, if they allow notifications |

## Review notes

Fill in the account and leave it out of this file. It needs a finished task, an agent and a sandbox provider connected, and no plan, so the purchase can be tested. GitHub isn't needed: its tasks start in an empty project.

> Lunal is a client for coding agents that run in the user's own cloud sandboxes. It needs accounts with other services, so the demo account already has a coding agent and a sandbox provider connected. GitHub is optional: without it, a task starts in an empty project.
>
> 1. Sign in with the email and password above.
> 2. Open the menu (top left) and tap a thread to see a finished task: its steps, changes, files and terminal.
> 3. Self-host plan: Settings → Plan, or start a new task. "Restore purchase" is on the same sheet.
> 4. New task: leave "Empty project" picked, type "Make a simple to-do list page" and send. This needs the plan from step 3. The first reply takes about a minute while the sandbox starts.
> 5. Delete account: Settings, at the bottom. For someone who signs in with Apple it asks for the Apple Account again, to revoke the token.
>
> No code is downloaded into or run by the app: agents run on remote machines, and the app shows their output. Sign in with Apple is offered beside Google and GitHub.
