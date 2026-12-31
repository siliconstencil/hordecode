import { readFileSync, realpathSync, statSync } from "fs"
import path from "path"

// Hordecode-own: the runtime's isolation worktrees live under the data directory, so the trust record of the
// repository they were added from does not cover their path. Their configuration applies like the main checkout's.
// Only worktrees under that directory count (a worktree made elsewhere, say to review a branch, needs its own trust),
// and a `.git` file alone proves nothing: the main repository's own record must point back at it. The code trust
// gate is not touched, so project code in such a worktree is still refused where it would run.

function mainCheckout(source: string) {
  try {
    const real = realpathSync(source)
    let directory = statSync(real).isDirectory() ? real : path.dirname(real)
    while (true) {
      const dotGit = path.join(directory, ".git")
      const stat = statSync(dotGit, { throwIfNoEntry: false })
      if (!stat) {
        if (path.dirname(directory) === directory) return
        directory = path.dirname(directory)
        continue
      }
      if (!stat.isFile()) return
      const link = /^gitdir: (.+?)\s*$/.exec(readFileSync(dotGit, "utf8"))?.[1]
      if (!link) return
      const gitdir = realpathSync(path.resolve(directory, link))
      const common = path.dirname(path.dirname(gitdir))
      if (path.basename(path.dirname(gitdir)) !== "worktrees" || path.basename(common) !== ".git") return
      const back = readFileSync(path.join(gitdir, "gitdir"), "utf8").trim()
      if (realpathSync(path.resolve(gitdir, back)) !== dotGit) return
      return path.dirname(common)
    }
  } catch {
    return
  }
}

function inside(target: string, root: string) {
  try {
    const real = realpathSync(root)
    return target === real || target.startsWith(real + path.sep)
  } catch {
    return false
  }
}

/** Whether `source` lies in a linked worktree under `home` whose main checkout is inside one of the trusted roots. */
export function inTrustedCheckout(source: string, roots: readonly string[], home: string) {
  const main = mainCheckout(source)
  if (!main || !inside(realpathSync(source), home)) return false
  return roots.some((root) => inside(main, root))
}
