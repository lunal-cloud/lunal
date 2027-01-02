# Lunal for Mac, Windows and Linux

The web app (`web/`) in a small Electron shell. It has no UI of its own: what you change in `web/` changes here.

```sh
pnpm dev                          # web and core, then in another terminal:
pnpm dev:desktop                  # the app on the dev server (sign in with email: Google, Apple and GitHub need the packaged app)
pnpm --filter desktop run app     # the packaged app for this computer, in release/
pnpm --filter desktop dist        # what people download, for this system
pnpm --filter desktop dist --mac --win --linux   # for all three, from a Mac
pnpm --filter desktop measure     # its memory and startup time
```

## What differs by system

| | Mac | Windows | Linux |
| --- | --- | --- | --- |
| Download | `.dmg` | installer (`.exe`), for one user | `.AppImage` or `.deb` |
| Title bar | the page's own | the system's | the system's |
| Menu | the menu bar | Alt shows it | Alt shows it |
| Closing the window | keeps the app in the Dock | quits | quits |
| Session's key | keychain | Windows' own encryption (DPAPI) | GNOME's or KDE's keyring |
| Editors | `src/editors.ts` asks macOS | `src/known-editors.ts` looks where they install | the same |

On a Linux without a keyring, the session isn't saved: you sign in again each time. An AppImage adds itself to the apps menu when it starts (`src/linux.ts`), so links from the browser find it. On Ubuntu 24.04 and later it runs without Chromium's sandbox, which Ubuntu only lets installed apps have: there, the `.deb` is the one to recommend.

## Before sign-in works

Clerk refuses requests from origins it doesn't know. Once per Clerk instance:

1. Turn on the Native API (Clerk dashboard → Native applications). The mobile app needs it too.
2. Add `lunal-desktop://app` to the instance's `allowed_origins` ([how](https://clerk.com/docs/guides/configure/auth-strategies/oauth-deep-links)). The call replaces the whole list, so include what's already there.

Core allows the app's origin by itself (`core/src/lib/origins.ts`); it only has to be deployed. For your own server, set its address and Clerk key in `web/.env.desktop` before building, and its preview domain in `src/previews.ts`.

## How it stays small and quick

- The page, its code and its fonts come with the app, served from `lunal-desktop://app`: nothing waits on the network to paint, and V8 keeps the compiled code.
- One window. On a Mac, closing it ends its process and the app waits in the Dock; elsewhere it quits. Opening it goes back to the same page.
- Main and the preload script are one small file each, with no `node_modules`.
- No translucency, tray or background windows. Chromium flags were measured and made no difference, so there are none.

Run `measure` before and after a change that could affect this.

## Security

Files and pages open in the user's own editor and browser, so the build has no editor, file tree, file search, git tools or browser view (`*.desktop.tsx` in web, swapped in by `web/vite.config.ts`). A task's side panel has what changed since the last commit, as diffs to read, and terminals. A task's files are in its sandbox: one opened in an editor is a copy in the app's data folder (`src/files.ts`), and each save goes back to the task through the page (`web/src/components/shared/FileSync.tsx`), which asks first if the task's version changed. A `localhost` link opens through its preview link.

The window holds the session, so only the app itself loads in it: other addresses open in the browser, a content security policy keeps other sites' scripts out, and pages get a short list of permissions. The session is encrypted with a key the system keeps. `lunal-desktop://` links open tasks and GitHub's answer, nothing else.

## Releasing

electron-builder picks up certificates from [its environment variables](https://www.electron.build/code-signing). A Mac needs a Developer ID certificate and notarization, or the app won't open or update. Windows needs a code signing certificate, or SmartScreen warns whoever installs it. Linux needs none.

1. Raise `version` in `package.json`.
2. `pnpm --filter desktop dist --mac --win --linux`
3. Publish the downloads, then point installed apps at them:

```sh
cd desktop/release && V=0.1.1
gh release create desktop-v$V --title "Desktop v$V" --latest=false Lunal-$V-*.{dmg,zip,exe,exe.blockmap,AppImage,deb} latest*.yml
gh release upload desktop-updates mac-arm64.json mac-x64.json windows.json linux.json --clobber
```

(The first time: `gh release create desktop-updates --title "Desktop updates" --latest=false --notes "What installed apps read to find a new version."`)

Installed apps look for a new version every four hours, download it, and offer to restart (`src/updates.ts`). macOS only installs one signed by the same developer as the app that's running, and so does Windows once the app is signed. A `.deb` asks for a password to install it. Apps never go back to an older version: to undo a bad one, release the old code with a higher number.
