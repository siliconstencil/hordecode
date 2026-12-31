import path from "path"

// Hordecode R11: the agent's `read` rules ask for .env files (agent/agent.ts, mirrors the Node.gitignore
// pattern, MiMo Code 0.1.12 agent/agent.ts:122-127). grep and shell read file contents too, so they raise the
// same `read` ask for any path that looks like an env file; the ruleset decides (.env.example stays allowed).
// Fork-only: upstream issue #20904 closed stale; opencode 2.5.0 and MiMo apply the rule to the read tool only.
export function looksLikeEnvFile(file: string): boolean {
  const base = path.basename(file)
  return base === ".env" || base.endsWith(".env") || base.includes(".env.")
}

/** The `read` permission pattern for `file`, the same shape the read tool asks with (tool/read.ts). */
export function readPattern(file: string, worktree: string): string {
  return path.relative(worktree, file)
}
