import os from "os"

// Hordecode: flags for every internal git call. A repository's own config (.git/config arriving with an
// archive or shared folder) can name core.fsmonitor or hooks that git runs as programs; internal probes
// must never execute them. Mirrors opencode/src/git/index.ts:11 (core.fsmonitor=false), extended with a
// null hooks path for commands that would run hooks.
export const SAFE_GIT_CONFIG: readonly string[] = [
  "-c",
  "core.fsmonitor=false",
  "-c",
  `core.hooksPath=${os.devNull}`,
]

/** Prefix git arguments (without the "git" executable) with the safe config. */
export function safeGitArgs(args: readonly string[]): string[] {
  return [...SAFE_GIT_CONFIG, ...args]
}
