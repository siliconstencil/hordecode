import path from "path"
import { Effect, Option } from "effect"
import { AppFileSystem } from "@opencode-ai/shared/filesystem"
import { Path as GlobalPath } from "@opencode-ai/global"
import { InstallationVersion } from "@opencode-ai/core/installation/version"
import { Hash } from "@opencode-ai/core/util/hash"
import { Log } from "@opencode-ai/core/util"
import { markVersionUsed, pruneStaleVersions } from "../prune"
import { bundleMode } from "../bundle-mode"
import { loadHarnessBundle } from "./bundle.macro" with { type: "macro" }
import { loadHarnessBundle as loadHarnessBundleDev } from "./bundle.macro"

/// Bun macros only resolve in the static import graph of an entry point.
/// In dynamic import() chains (e.g. plugin tests), the macro is unavailable --
/// fall back to a normal runtime import of the same function.
/// `typeof loadHarnessBundle` is always "undefined" even after macro expansion
/// (Bun replaces the call site, not the binding), so use try/catch instead.
function safeLoadHarnessBundle() {
  try {
    return loadHarnessBundle()
  } catch(e) {
    if (e instanceof ReferenceError) {
      return loadHarnessBundleDev()
    }
    throw e
  }
}
const HARNESS_BUNDLE = safeLoadHarnessBundle()

const log = Log.create({ service: "skill.harness" })

// Content hash of the bundle written below. The marker includes it so dev/test/
// local builds (InstallationLocal, which used to skip the marker entirely)
// extract once per data root instead of once per Skill layer build, and still
// re-extract when the embedded bundle changes.
const BUNDLE_IDENTITY = Hash.sha256(
  JSON.stringify(
    Object.entries(HARNESS_BUNDLE)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([skillName, files]) => [
        skillName,
        Object.keys(files)
          .sort()
          .map((relPath) => [relPath, files[relPath]]),
      ]),
  ),
).slice(0, 16)

// F7: the write lock stops an in-place edit, but a file changed before the lock
// existed (or through a path the lock cannot see) must not survive a restart.
// A file untouched since extraction is left alone; one modified after it is read
// and, if its content differs, restored and named in one warning. Comparing
// content only for newer files keeps every cached Skill layer build cheap.
const verified = new Set<string>()

const restoreHarnessBundle = Effect.fn("Skill.restoreHarnessBundle")(function* (
  fsys: AppFileSystem.Interface,
  harnessRoot: string,
  markerTime: number | undefined,
) {
  yield* Effect.forEach(
    Object.entries(HARNESS_BUNDLE),
    ([skillName, files]) =>
      Effect.forEach(
        Object.entries(files),
        ([relPath, content]) =>
          Effect.gen(function* () {
            const file = path.join(harnessRoot, "skills", skillName, relPath)
            const info = yield* fsys.stat(file).pipe(Effect.orElseSucceed(() => undefined))
            const mtime = info && Option.getOrUndefined(info.mtime)
            if (mtime && markerTime !== undefined && mtime.getTime() <= markerTime) return
            const current = yield* fsys.readFileString(file).pipe(Effect.orElseSucceed(() => undefined))
            if (current === content) return
            yield* fsys.writeWithDirs(file, content, bundleMode(content))
            log.warn("restored installed skill from bundle", { file })
          }),
        { concurrency: 16, discard: true },
      ),
    { concurrency: 4, discard: true },
  )
})

export const extractHarnessBundle = Effect.fn("Skill.extractHarnessBundle")(function* (
  fsys: AppFileSystem.Interface,
) {
  const harnessRoot = path.join(GlobalPath.data, "harness", InstallationVersion)
  const marker = path.join(harnessRoot, `.extracted-${BUNDLE_IDENTITY}`)

  // F7: verify a pre-existing tree once per marker inode per process. A fresh
  // extraction just wrote every file from the bundle, and later instances skip
  // the scan. A stub filesystem without an inode is always verified.
  if (yield* fsys.existsSafe(marker)) {
    const info = yield* fsys.stat(marker).pipe(Effect.orElseSucceed(() => undefined))
    const ino = info?.ino ? Option.getOrUndefined(info.ino) : undefined
    const key = info && ino !== undefined ? `${marker}:${info.dev}:${ino}` : undefined
    if (!key || !verified.has(key)) {
      yield* restoreHarnessBundle(fsys, harnessRoot, info && Option.getOrUndefined(info.mtime)?.getTime())
      if (key) verified.add(key)
    }
    yield* Effect.promise(() => markVersionUsed(harnessRoot))
    return harnessRoot
  }

  yield* Effect.forEach(
    Object.entries(HARNESS_BUNDLE),
    ([skillName, files]) =>
      Effect.forEach(
        Object.entries(files),
        ([relPath, content]) => fsys.writeWithDirs(path.join(harnessRoot, "skills", skillName, relPath), content, bundleMode(content)),
        { concurrency: 16, discard: true },
      ),
    { concurrency: 4, discard: true },
  )
  yield* fsys.writeWithDirs(marker, InstallationVersion)
  log.info("extracted harness skills", { harnessRoot })
  yield* Effect.promise(() => markVersionUsed(harnessRoot))
  yield* Effect.promise(() => pruneStaleVersions(path.dirname(harnessRoot), InstallationVersion))
  return harnessRoot
})
