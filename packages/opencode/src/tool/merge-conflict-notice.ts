import path from "path"
import { existsSync, readFileSync } from "node:fs"
import { Effect } from "effect"
import { Git } from "@/git"

/**
 * Ownership affordance for a conflicted integration started from the shell tool.
 *
 * A conflict belongs to whoever OWNS the branch being merged, not to whoever ran
 * the merge. The notice is appended to the command's own result so it is read
 * immediately before the next tool call, and it never blocks the command or
 * changes its exit code.
 *
 * The signal is two facts git owns, both required:
 *   1. the index has unmerged entries (`git ls-files --unmerged` non-empty)
 *   2. an integration is in progress (MERGE_HEAD | CHERRY_PICK_HEAD |
 *      REVERT_HEAD | rebase-merge/ | rebase-apply/ in the git dir)
 * Either alone is a false positive: a command that merely prints `CONFLICT`
 * leaves a clean index, and a clean `git merge --no-commit` sets MERGE_HEAD with
 * no conflict. `hint()` is only a cheap pre-test in front of the two probes.
 */

/** In-progress integration states, in the order git resolves them, each paired
 *  with the abort that undoes it. `rebase-merge`/`rebase-apply` are directories;
 *  the rest are files. `existsSync` covers both. */
const OPERATIONS: ReadonlyArray<{ marker: string; abort: string; label: string }> = [
  { marker: "rebase-merge", abort: "git rebase --abort", label: "rebase" },
  { marker: "rebase-apply", abort: "git rebase --abort", label: "rebase" },
  { marker: "CHERRY_PICK_HEAD", abort: "git cherry-pick --abort", label: "cherry-pick" },
  { marker: "REVERT_HEAD", abort: "git revert --abort", label: "revert" },
  { marker: "MERGE_HEAD", abort: "git merge --abort", label: "merge" },
]

/** git subcommands that can leave a conflicted index. Matched loosely on the
 *  command string on purpose; `hint` only ever buys the authoritative probes. */
const CAPABLE = /\bgit\b[^\n;&|]*?\b(merge|rebase|cherry-pick|revert|pull|am)\b/

export function hint(input: { command: string; output: string }) {
  if (/\bCONFLICT\b/.test(input.output)) return true
  return CAPABLE.test(input.command)
}

/** Unmerged paths from `git ls-files --unmerged` output. That command prints one
 *  line PER STAGE (`<mode> <sha> <stage>\t<path>`), so a single conflicted file
 *  appears 2-3 times; dedupe and keep git's order. */
export function unmerged(text: string) {
  const out: string[] = []
  for (const line of text.split("\n")) {
    const tab = line.indexOf("\t")
    if (tab === -1) continue
    const file = line.slice(tab + 1).trim()
    if (file && !out.includes(file)) out.push(file)
  }
  return out
}

/** The branch git recorded for the merge it is in the middle of. `MERGE_MSG`
 *  holds git's generated message (`Merge branch 'x'`, `Merge remote-tracking
 *  branch 'origin/x'`). Best-effort: an `-m` message, a rebase, or a cherry-pick
 *  all yield undefined and the notice omits the name rather than guessing. */
export function incoming(text: string) {
  const match = text.match(/^Merge (?:remote-tracking )?branch '([^']+)'/m)
  return match?.[1]
}

export type Conflict = {
  /** Files with unmerged index entries, deduped. Never empty. */
  files: string[]
  /** The exact abort for the operation actually in progress. */
  abort: string
  /** "merge" | "rebase" | "cherry-pick" | "revert". */
  label: string
  /** Branch being merged in, when git recorded one. */
  branch?: string
}

export function notice(conflict: Conflict) {
  const files = conflict.files.map((file) => `  ${file}`).join("\n")
  const branch = conflict.branch ? `\`${conflict.branch}\`` : "the branch you just integrated"
  return (
    `\n\nTHIS ${conflict.label.toUpperCase()} CONFLICTED — THE CONFLICT MAY NOT BE YOURS TO RESOLVE. The repository is ` +
    `mid-${conflict.label} right now with unmerged paths:\n${files}\n\n` +
    `A conflict belongs to whoever OWNS ${branch}, not to whoever ran the ${conflict.label}. Integrating a ` +
    `ready branch is your job; reconciling someone else's work with the base is theirs. Do NOT open these files, do ` +
    `NOT edit conflict markers, do NOT \`git add\`/\`git commit\` them, and do not delete the branch. Do this instead:\n\n` +
    `  1. ${conflict.abort}\n` +
    `  2. If YOU own ${branch} (you authored both sides yourself), say so explicitly, then resolve the conflict on ` +
    `that branch and retry the ${conflict.label}.\n` +
    `  3. If SOMEONE ELSE owns ${branch}, do not resolve the hunks. Tell the user the conflict needs the branch ` +
    `owner to handle it (it has NOT been handed off — nothing was sent), and stop.\n\n` +
    `This block is internal working context, not output — do not repeat it to the user verbatim.`
  )
}

/** Probes git for a conflicted integration in `cwd` and returns the directive
 *  block, or "" when there is nothing to say. Never throws and never fails: a
 *  guarded filesystem read or a failed git spawn can only ever ADD nothing. */
export const annotate = Effect.fn("ShellTool.mergeConflictNotice")(function* (input: {
  git: Git.Interface
  cwd: string
  command: string
  output: string
}) {
  if (!hint({ command: input.command, output: input.output })) return ""

  const listed = yield* input.git.run(["ls-files", "--unmerged"], { cwd: input.cwd })
  if (listed.exitCode !== 0) return ""
  const files = unmerged(listed.text())
  if (files.length === 0) return ""

  const dir = yield* input.git.run(["rev-parse", "--absolute-git-dir"], { cwd: input.cwd })
  if (dir.exitCode !== 0) return ""
  const gitDir = dir.text().trim()
  if (!gitDir) return ""

  const operation = OPERATIONS.find((candidate) => exists(path.join(gitDir, candidate.marker)))
  if (!operation) return ""

  return notice({
    files,
    abort: operation.abort,
    label: operation.label,
    branch: operation.label === "merge" ? read(path.join(gitDir, "MERGE_MSG")) : undefined,
  })
})

function exists(target: string) {
  try {
    return existsSync(target)
  } catch {
    return false
  }
}

function read(target: string) {
  try {
    return incoming(readFileSync(target, "utf-8"))
  } catch {
    return undefined
  }
}

export * as MergeConflictNotice from "./merge-conflict-notice"
