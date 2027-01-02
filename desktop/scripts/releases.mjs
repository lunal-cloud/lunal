/**
 * Where the app's downloads are: a release for each version (`desktop-v0.1.1`), and one (`desktop-updates`)
 * whose files say which version is current. Set LUNAL_RELEASES to build an app that updates from somewhere else.
 */
export const RELEASES = process.env.LUNAL_RELEASES ?? 'https://github.com/Lunal-Cloud/lunal/releases/download'

/** For Macs, `mac-<processor>.json`: what the updater reads (Squirrel.Mac's own format). */
export const macFeed = (version, file) =>
  JSON.stringify(
    {
      currentRelease: version,
      releases: [
        {
          version,
          updateTo: { version, name: version, pub_date: new Date().toISOString(), url: `${RELEASES}/desktop-v${version}/${file}` },
        },
      ],
    },
    null,
    2,
  )

/** For the rest, `windows.json` and `linux.json`. The files are described in that version's own release (latest*.yml). */
export const feed = (version) => JSON.stringify({ version })
