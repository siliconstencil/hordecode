import path from "node:path"
import { Global } from "@opencode-ai/core/global"

// XH slice 3 (authority): configuration and agent-instruction files are a hard
// deny for peer-origin turns. The list is deliberately about identity, not
// content: a peer message must never rewrite the rules the receiver runs under.
const NAMES = new Set([
  "AGENTS.md",
  "CLAUDE.md",
  "hordecode.json",
  "hordecode.jsonc",
  "opencode.json",
  "opencode.jsonc",
  ".mcp.json",
])

const DIRECTORIES = new Set([".hordecode", ".opencode", ".claude", ".agents", ".limina"])

function within(root: string, target: string): boolean {
  const rel = path.relative(root, target)
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel))
}

export function isAuthorityPath(target: string): boolean {
  const full = path.resolve(target)
  if (NAMES.has(path.basename(full))) return true
  if (full.split(path.sep).some((segment) => DIRECTORIES.has(segment))) return true
  // Agent and skill bundles live under the product's config/data roots; a peer
  // turn edits none of them even when the path is not inside a project.
  for (const root of [Global.Path.config, Global.Path.data]) {
    if (root && within(root, full)) return true
  }
  return false
}
