# Releasing Lunal

## Web

For a new web release, set the same version in the root, web, core, daemon, and shared package manifests. Add release notes under a matching `## web <version> - YYYY-MM-DD` heading in `CHANGELOG.md`. Start them with a short `### Title` line: the landing page's changelog cards show it. Open the production PR and wait for its CI result. After deployment, the web release workflow checks the live site's `/version.json` before creating the tag and release. If a run already created the tag, rerun it on the same commit to finish the release.

## CLI

Before the first automated publish, an npm maintainer must configure a trusted publisher on the existing `lunal-cli` package. Select GitHub Actions, set the organization to `lunal-cloud`, the repository to `lunal`, and the workflow filename to `release-cli.yml`. Use the `npm-publish` environment. A repository admin should configure it with a required reviewer or restrict `cli-v*` tag creation to release maintainers. See [npm Trusted Publishing](https://docs.npmjs.com/trusted-publishers/).

Set the version in `cli/package.json` and add a matching `## cli <version> - YYYY-MM-DD` section in `CHANGELOG.md`. Once the change is on `main`, push a `cli-v<version>` tag at the release commit. The workflow installs and smoke-tests the packed tarball, then publishes with provenance. Stable releases use npm's `latest` tag and prereleases use `next`. A rerun checks the published tarball's integrity before finishing the GitHub release. An existing version with different contents requires a new version.

## Sandbox

Deploy core with versioned-manifest support to production before setting the repository variable `R2_VERSIONED_DAEMON=true`. Until then, the workflow uses the legacy R2 layout. After enabling it, dispatch the sandbox workflow on current `main`. The sandbox workflow publishes daemon binaries under `daemon/<commit>/` and updates `daemon/manifest-v2.json` after all targets are present. Core uses the manifest's build ID to download the matching binary. The original manifest and binary paths remain readable for older deployments and installations that have yet to publish a versioned bundle.
