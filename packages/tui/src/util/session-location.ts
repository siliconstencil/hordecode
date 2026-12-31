import path from "node:path"
import { Locale } from "./locale"

// Shared session location labels for the session header and resume picker.
// Upstream opencode 1.19.6 packages/tui/src/feature-plugins/sidebar/footer.tsx:21-24 shows the
// instance branch only; foreign session directories must not inherit it.
export function sessionDirectory(input: { directory: string; path?: string | null }) {
  if (!input.directory) return ""
  if (!input.path) return input.directory
  if (!input.directory.endsWith(input.path)) return input.directory
  return input.directory.slice(0, -input.path.length).replace(/\/$/, "")
}

export function homeRelativeDirectory(directory: string, home: string | undefined) {
  if (!directory) return ""
  if (!home) return directory
  const root = home.replace(/\/$/, "")
  if (!root) return directory
  if (directory === root) return "~"
  if (directory.startsWith(`${root}/`)) return `~${directory.slice(root.length)}`
  return directory
}

export function isWorktreeDirectory(directory: string, worktree: string | undefined) {
  if (!directory || !worktree) return false
  const root = worktree.replace(/\/$/, "")
  if (!root || directory === root) return false
  return directory.startsWith(`${root}/`)
}

export function sessionHeaderLocation(input: {
  directory: string
  path?: string | null
  home?: string
  instanceDirectory?: string
  branch?: string
  worktree?: string
}) {
  const directory = sessionDirectory({ directory: input.directory, path: input.path })
  if (!directory) return undefined
  const display = Locale.truncateMiddle(homeRelativeDirectory(directory, input.home), 20)
  const branch = input.branch && directory === input.instanceDirectory ? `:${input.branch}` : ""
  const worktree = isWorktreeDirectory(directory, input.worktree) ? " [worktree]" : ""
  return `${display}${branch}${worktree}`
}

export function sessionListLocation(input: {
  directory: string
  path?: string | null
  mainDirectory?: string
  worktree?: string
}) {
  const directory = sessionDirectory(input)
  if (!directory || directory === input.mainDirectory) return undefined
  const basename = Locale.truncate(path.basename(directory), 20)
  const worktree = isWorktreeDirectory(directory, input.worktree) ? " [worktree]" : ""
  return `${basename}${worktree}`
}
