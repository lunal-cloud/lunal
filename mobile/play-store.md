# Google Play listing

What goes in each field of Play Console, as `app-store.md` has it for the App Store.

## Pictures

`play-store/render.sh` draws them into `play-store/out/`: `1.png` to `8.png` (1080 × 1920, upload them in number order), `feature.png` (1024 × 500) and `icon.png` (512 × 512). The screenshots are the App Store's, from the same `app-store/slides.html`, without the intro (Play takes eight), on an Android phone.

The screens in `play-store/raw/` (1320 px wide, without the status bar, which is drawn) are the app's own on the App Store's demo data, taken from its web build, which has Android's icons and headers. To use ones from a phone, crop off the status bar, save them under the same names and draw again.

## Store listing

| Field | Value |
| --- | --- |
| App name | Lunal: Cloud Coding Agents |
| Package name | cloud.lunal.app |
| App or game | App |
| Free or paid | Free |
| Category | Tools |
| Website | https://lunal.cloud |
| Privacy policy | https://lunal.cloud/privacy/ |

**Short description** (80 characters at most)

> Run your coding agents in the cloud, and follow them from your phone.

**Full description:** the App Store's, word for word (`app-store.md`). Its line about the in-app purchase is only true once the product below is active.

## The Self-host plan

Play Console → Monetize with Play → Products → One-time products. It can only be made once a build is uploaded and the payments profile is set up.

| Field | Value |
| --- | --- |
| Product ID | cloud.lunal.app.selfhost |
| Name | Self-host plan |
| Description | Unlimited tasks. Pay once, yours for good. |
| Purchase option | Buy, available in every country the app is in |

**The server** checks each purchase with Google, so core needs a service account:

1. Google Cloud → a project → turn on the Google Play Android Developer API → IAM & Admin → Service accounts → make one, with no roles → Keys → a JSON key.
2. Play Console → Users and permissions → invite its email, with "View financial data, orders, and cancellation survey responses" and "Manage orders and subscriptions" for Lunal. It can take a day to work.
3. Core: `GOOGLE_PLAY_SERVICE_ACCOUNT` is the JSON key, on one line. Until it's set, the Android app doesn't sell the plan.

**Refunds:** Play Console → Order management → the order → Refund, and tick **Remove entitlement**. Without it Google doesn't report the refund, and they keep the plan. Core looks every hour.

**Testing:** Play Console → Settings → License testing → add your testers' Google Accounts. They buy without paying, and get the plan for real.

**Coupon codes:** "Use a coupon code" opens Google Play's page for one. Make them in Play Console → Monetize with Play → Promo codes. They give the plan free: Play has no part-off codes for one-time products.

## Notifications

1. Firebase → a project → add an Android app, `cloud.lunal.app` → download `google-services.json`.
2. expo.dev → the project → Environment variables → add `GOOGLE_SERVICES_JSON`, a file, for production and preview. For a build on your computer, put the file in `mobile/`; git ignores it.
3. Firebase → Project settings → Service accounts → generate a private key. expo.dev → Credentials → Android → `cloud.lunal.app` → FCM V1 service account key → upload it.

## App content

| Form | Answer |
| --- | --- |
| Ads | No |
| Advertising ID | Not used |
| App access | Some of it is restricted: give an account's email and password (below) |
| Target audience | 18 and over |
| News, health, financial, government | No to each |

**App access:** an account of its own, not Apple's. It needs an agent and a sandbox provider connected, a finished task and **the plan**, as Google's reviewers don't buy. Keep it out of this file.

> Sign in with the email and password. Open the menu (top left) and tap a thread to see a finished task: its steps, changes, files and terminal. To start one, open New task, leave "Empty project" picked, type "Make a simple to-do list page" and send. The first reply takes about a minute while the sandbox starts.

**Data safety**

- Encrypted in transit: yes. People can ask for their data to be deleted: yes, https://lunal.cloud/delete-account/
- Shared with others: no (services that work for us, and what people send to accounts of their own, don't count).
- Collected, for app functionality and account management. Photos, files and purchases are optional, the rest is required:

| Google's type | What it is |
| --- | --- |
| Name, Email address, User IDs | The account |
| Approximate location | Country and city of the sign-in |
| Photos, Files and docs | What's attached to a task |
| Other user-generated content | Tasks, messages, environments, feedback |
| Purchase history | Whether the plan was bought |
| Device or other IDs | The phone's notification token, if they allow notifications |

## Releasing

1. `eas build -p android --profile production`, in `mobile/`.
2. The first `.aab` goes in by hand: Play Console → Testing → Closed testing → Create release. Later, `eas submit -p android` puts a draft on that track (`eas.json`), once a service account's key is in expo.dev → Credentials → Android.
3. A personal developer account made after November 13, 2023 needs 12 testers who stay opted in for 14 days in a row before it can apply for production. An organization's doesn't.
4. Once in production, change `track` in `eas.json` to `production`.
