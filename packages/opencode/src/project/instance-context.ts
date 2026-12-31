export { context } from "@opencode-ai/project/instance"
export type { InstanceContext } from "@opencode-ai/project/instance"
import { PathCase } from "@opencode-ai/core/util/path-case"
import path from "path"
import { realpathSync } from "fs"
import { FSUtil } from "@opencode-ai/core/fs-util"
import type { InstanceContext } from "@opencode-ai/project/instance"

/**
 * Check if a path is within the project boundary.
 * Returns true if path is inside ctx.directory OR ctx.worktree.
 * Paths within the worktree but outside the working directory should not trigger external_directory permission.
 */
export function containsPath(filepath: string, ctx: InstanceContext): boolean {
  if (FSUtil.contains(ctx.directory, filepath)) return true
  // Non-git projects set worktree to "/" which would match ANY absolute path.
  // Skip worktree check in this case to preserve external_directory permissions.
  if (ctx.worktree === "/") return false
  return FSUtil.contains(ctx.worktree, filepath)
}

/**
 * The forms of `filepath` a permission rule is compared with; one denied form stops the tool.
 * Hordecode-own: opencode 1.19.6 tool/edit.ts:104 compares only the path from the worktree, which is "/" without
 * git, so a rule such as `"secret/**": "deny"` never matched there. The old form stays, so no rule gets weaker.
 */
export function permissionPaths(filepath: string, ctx: InstanceContext): string[] {
  const fromRoot = path.relative(ctx.worktree, filepath)
  if (ctx.worktree !== "/" || !FSUtil.contains(ctx.directory, filepath)) return [fromRoot]
  return [path.relative(ctx.directory, filepath), fromRoot]
}

/**
 * Real path of `p`; for a path that does not exist yet, the real path of its nearest existing
 * ancestor joined with the rest. Falls back to `p` itself.
 */
export function realpathBestEffort(p: string) {
  let cur = p
  let suffix = ""
  while (true) {
    try {
      return path.join(realpathSync.native(cur), suffix)
    } catch {
      suffix = suffix ? path.join(path.basename(cur), suffix) : path.basename(cur)
      const parent = path.dirname(cur)
      if (parent === cur) return p
      cur = parent
    }
  }
}

// Hordecode R7: containment on both the given and the real path, so a symlink inside the project
// that points outside is external. Departs from opencode project/instance-context.ts containsPath
// (lexical only; upstream issue #58638 open); same check tool/shell.ts insideProject used before.
export function containsRealPath(filepath: string, ctx: InstanceContext): boolean {
  if (!containsPath(filepath, ctx)) return false
  return containsPath(realpathBestEffort(filepath), {
    ...ctx,
    directory: realpathBestEffort(ctx.directory),
    worktree: ctx.worktree === "/" ? "/" : realpathBestEffort(ctx.worktree),
  })
}

/** True when `filepath` is inside `base` both lexically and after resolving symlinks. */
// Hordecode-own: also folds case on Windows and macOS (core util/path-case.ts), so the exemptions agree
// with the memory path guard.
const inside = (base: string, filepath: string) => FSUtil.contains(base, filepath) || PathCase.within(base, filepath)

export function containsReal(base: string, filepath: string): boolean {
  return inside(base, filepath) && inside(realpathBestEffort(base), realpathBestEffort(filepath))
}
