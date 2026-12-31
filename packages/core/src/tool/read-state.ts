import path from "path"
import os from "os"
import { realpathSync } from "fs"
import type * as Tool from "./tool"
import { SessionCwd } from "./session-cwd"
import { RecoverableError } from "./recoverable"
import type { SessionID } from "../session/schema"

const READ_TOOLS = new Set(["read", "hashline_read"])

function home(): string {
  return (process.platform === "win32" ? process.env.USERPROFILE : process.env.HOME) ?? os.homedir()
}

function expandHome(input: string): string {
  if (input === "~" || input === "~/") return home()
  if (input.startsWith("~/")) return path.join(home(), input.slice(2))
  return input
}

// Resolve symlinks and `.`/`..`/duplicate separators so every spelling of one
// file lands on the same key. A path that does not exist yet still resolves:
// realpath the deepest existing ancestor and re-append the missing tail.
function canonical(input: string): string {
  const absolute = path.resolve(input)
  try {
    return realpathSync.native(absolute)
  } catch {
    const parent = path.dirname(absolute)
    if (parent === absolute) return absolute
    return path.join(canonical(parent), path.basename(absolute))
  }
}

// Same normalization both sides of the comparison go through so a Read on
// a relative, symlinked or dot-segment path lines up with an Edit on the
// clean absolute one. `cwd` is the caller's InstanceState.context directory
// (see session-cwd.ts `get`).
function canon(sessionID: SessionID, p: string, cwd?: string): string | undefined {
  const expanded = expandHome(p)
  let abs: string
  if (path.isAbsolute(expanded)) abs = expanded
  else {
    // Without a caller-supplied cwd this falls back to Instance.directory,
    // which throws outside the Instance context; a relative path we cannot
    // anchor is treated as "not comparable" rather than a crash.
    try {
      abs = path.resolve(SessionCwd.get(sessionID, cwd), expanded)
    } catch {
      return undefined
    }
  }
  const resolved = canonical(abs)
  return process.platform === "win32" ? resolved.toLowerCase() : resolved
}

// The read tool's input key differs per tool set: `filePath` in the opencode
// tools (packages/opencode/src/tool/read.ts:30), `path` in the core tools
// (packages/core/src/tool/read.ts:19) and `file_path` in MiMo Code 0.1.11
// (tool/read.ts:25), where this gate was ported from. Accept all three so the
// gate matches whichever read tool produced the part.
function readPath(input: unknown): string | undefined {
  if (!input || typeof input !== "object") return undefined
  const rec = input as Record<string, unknown>
  for (const key of ["filePath", "file_path", "path"]) {
    const value = rec[key]
    if (typeof value === "string") return value
  }
  return undefined
}

/**
 * Throws RecoverableError if the given file was not previously read by the
 * `read` tool in this conversation. Writes/edits to existing files must be
 * preceded by a Read so the model sees the current contents -- this turns the
 * usage note in edit.txt into actual enforcement.
 *
 * RecoverableError is intentional: the failure is surfaced to the agent as a
 * tool result it can act on (call Read, then retry) rather than as a hard
 * system fault.
 */
export function assertFileRead(ctx: Tool.Context, targetPath: string, toolId: string, cwd?: string): void {
  const target = canon(ctx.sessionID, targetPath, cwd)

  if (!ctx.messages) return
  for (const msg of ctx.messages) {
    for (const part of msg.parts) {
      if (part.type !== "tool") continue
      if (!READ_TOOLS.has(part.tool)) continue
      if (part.state.status !== "completed") continue
      const fp = readPath(part.state.input)
      if (fp === undefined) continue
      const candidate = canon(ctx.sessionID, fp, cwd)
      if (candidate !== undefined && candidate === target) return
    }
  }

  throw new RecoverableError(
    `${toolId}: ${targetPath} has not been read in this conversation. Call the read tool on this file first, then retry.`,
  )
}
