import { writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { flipFuses, FuseV1Options, FuseVersion } from '@electron/fuses'
import { feed, macFeed, RELEASES } from './scripts/releases.mjs'

// Puts the updater's settings in the app. Where it looks is set as it runs (src/updates.ts).
const publish = { provider: 'generic', url: `${RELEASES}/desktop-updates` }

/** @type {import('electron-builder').Configuration} */
export default {
  appId: 'cloud.lunal.desktop',
  productName: 'Lunal',
  // Names its folders on Windows and Linux. (The workspace calls this package desktop.)
  extraMetadata: { name: 'lunal' },
  copyright: 'Lunal',
  directories: { output: 'release', buildResources: 'build' },
  // Main and preload are bundled, so there's no node_modules to ship.
  files: ['dist/**', 'package.json', '!node_modules'],
  electronLanguages: ['en', 'en-US'],
  npmRebuild: false,
  protocols: [{ name: 'Lunal', schemes: ['lunal-desktop'] }],
  artifactName: 'Lunal-${version}-${arch}.${ext}',
  icon: 'build/icon.png',
  mac: {
    category: 'public.app-category.developer-tools',
    target: [
      { target: 'dmg', arch: ['arm64', 'x64'] },
      { target: 'zip', arch: ['arm64', 'x64'] },
    ],
    hardenedRuntime: true,
    darkModeSupport: true,
    publish: null,
  },
  win: {
    target: [{ target: 'nsis', arch: ['x64', 'arm64'] }],
    publish,
  },
  // For this user, with no questions: it needs no administrator, and neither do its updates.
  nsis: { oneClick: true, perMachine: false, buildUniversalInstaller: false, artifactName: 'Lunal-${version}-windows-${arch}.${ext}' },
  linux: {
    target: [
      { target: 'AppImage', arch: ['x64', 'arm64'] },
      { target: 'deb', arch: ['x64', 'arm64'] },
    ],
    executableName: 'lunal',
    category: 'Development',
    synopsis: 'Coding agents in the cloud',
    description: 'Runs coding agents in the background, each in its own cloud sandbox.',
    maintainer: 'Lunal <noreply@lunal.cloud>',
    vendor: 'Lunal',
    artifactName: 'Lunal-${version}-linux-${arch}.${ext}',
    publish,
  },
  deb: { packageName: 'lunal' },
  // Newer than the builder's own pick. AppImage: Chromium's sandbox stays on where the
  // system lets any program make one (Ubuntu 24.04 and later don't), and it runs without libfuse2.
  // NSIS: builds on Apple silicon without Rosetta.
  toolsets: { appimage: '1.0.3', nsis: '1.2.1' },
  // Turns off ways to run other code as Lunal (and reach its session). Before signing, which seals them.
  afterPack: async ({ appOutDir, packager, electronPlatformName }) => {
    const name = packager.appInfo.productFilename
    const binary = { darwin: `${name}.app`, win32: `${name}.exe`, linux: packager.executableName }[electronPlatformName]
    await flipFuses(join(appOutDir, binary), {
      version: FuseVersion.V1,
      resetAdHocDarwinSignature: electronPlatformName === 'darwin',
      [FuseV1Options.RunAsNode]: false,
      [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
      [FuseV1Options.EnableNodeCliInspectArguments]: false,
      [FuseV1Options.OnlyLoadAppFromAsar]: true,
      // Electron doesn't have this one on Linux.
      [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: electronPlatformName !== 'linux',
      [FuseV1Options.GrantFileProtocolExtraPrivileges]: false,
    })
  },
  // The files that tell installed apps which version is current.
  afterAllArtifactBuild: ({ outDir, artifactPaths }) => {
    const feeds = new Map()
    for (const file of artifactPaths.map((path) => basename(path))) {
      const [, version, system, arch] = /^Lunal-(\d+\.\d+\.\d+)-(?:(windows|linux)-)?(\w+)\.(?:zip|exe|AppImage)$/.exec(file) ?? []
      if (system) feeds.set(`${system}.json`, feed(version))
      else if (version) feeds.set(`mac-${arch}.json`, macFeed(version, file))
    }
    return [...feeds].map(([name, text]) => {
      const path = join(outDir, name)
      writeFileSync(path, text)
      return path
    })
  },
}
