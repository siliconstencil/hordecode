declare global {
  const HORDECODE_VERSION: string
  const HORDECODE_CHANNEL: string
}

export const InstallationVersion = typeof HORDECODE_VERSION === "string" ? HORDECODE_VERSION : "local"
export const InstallationChannel = typeof HORDECODE_CHANNEL === "string" ? HORDECODE_CHANNEL : "local"
export const InstallationLocal = InstallationChannel === "local"

// The published `@opencode-ai/plugin` version whose interface this plugin loader carries: the opencode
// base of the code (`hordecodeBase` in packages/opencode/package.json; a test keeps the two equal).
// Both background installs use it (config/config.ts, config/tui.ts). It is not the product version,
// which does not exist on npm under that package name.
export const OpenCodePluginApiVersion = "1.19.6"

// True when `v` looks like something npm can resolve as a concrete package
// version (strict semver X.Y.Z with optional pre-release/build, or a known
// dist-tag). Used to gate background `@opencode-ai/plugin` installs so that
// dev/worktree boots whose build-time define never landed (`"local"` fallback)
// and any future misconfigured production build (e.g. pinning a version that
// has not been published) cannot trip `npm install @opencode-ai/plugin@<bogus>`
// -- a fire-and-forget failure that pollutes every boot's log without any
// user-visible value.
const SEMVER_RE = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)*$/
const DIST_TAG_RE = /^(?:latest|next|beta|rc|alpha)$/
export function isPublishableVersion(v: string): boolean {
  return SEMVER_RE.test(v) || DIST_TAG_RE.test(v)
}

// Pinned version for the background `@opencode-ai/plugin` install. `undefined`
// makes npm resolve to `@latest`. We deliberately drop the pin when the build
// either is a local channel (dev worktrees have no published package) or
// injected an unpublishable version string (see isPublishableVersion).
export const InstallationPluginVersion = InstallationLocal || !isPublishableVersion(InstallationVersion)
  ? undefined
  : InstallationVersion
