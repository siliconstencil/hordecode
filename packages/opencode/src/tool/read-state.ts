import path from "path"
import type * as Tool from "./tool"
import { RecoverableError } from "@opencode-ai/core/tool/recoverable"
import type { SessionID } from "@opencode-ai/core/session/schema"
import { Database } from "@opencode-ai/core/storage"
import { PartTable } from "@opencode-ai/core/session/sql"
import { and, eq, sql, type SQL } from "drizzle-orm"
import { ReadLedger } from "./read-ledger"

// Tools that show the model a file's current contents. Passed through
// ReadLedger.canonicalPath, the same key the ledger uses for a read, so a
// Read on a relative, symlinked or dot-segment path lines up with an Edit on
// the clean absolute one. `cwd` is the caller's InstanceState.context
// directory (see session-cwd.ts `get`).
const READ_TOOLS = new Set(["read", "hashline_read"])

// Tools whose completed call leaves the agent knowing the file's contents because it produced them. The
// in-process ledger already records these (read-ledger.ts RECORDED); the conversation and persisted
// fallbacks below count them too, so a restart does not forget the agent's own write. MiMo 0.1.12
// tool/read-state.ts:31 and opencode 1.19.6 (no guard) have no such record, so this is the departure.
const WRITE_TOOLS = new Set(["write", "edit", "multiedit", "hashline_edit", "notebook_edit", "apply_patch"])
const RECORDING_TOOLS = [...READ_TOOLS, ...WRITE_TOOLS]

// A completed read part records when it finished and, when read reuse
// is enabled, the file's mtime and size at that moment (tool/read.ts reuse key:
// path, offset, limit, mtimeMs, size joined by NUL). Rebuilt entries prefer the
// exact pair and fall back to the completion time, so a restart cannot vouch for
// a file that changed while the process was down.
type Candidate = { raw: string; mtimeMs?: number; size?: number; completedAt?: number }

function canon(sessionID: SessionID, p: string, cwd?: string): string | undefined {
  return ReadLedger.canonicalPath(sessionID, p, cwd)
}

// The read tool's input key differs per tool set: `filePath` in the opencode
// tools (packages/opencode/src/tool/read.ts:30), `path` in the core tools
// (packages/core/src/tool/read.ts:19) and `file_path` in MiMo Code 0.1.11
// (tool/read.ts:25), where this gate was ported from. Accept all three so the
// gate matches whichever read tool produced the part.
function readPath(input: unknown): string | undefined {
  if (!input || typeof input !== "object") return undefined
  const rec = input as Record<string, unknown>
  for (const key of ["filePath", "file_path", "path", "notebookPath", "notebook_path"]) {
    const value = rec[key]
    if (typeof value === "string") return value
  }
  return undefined
}

function rawPaths(tool: string, input: unknown): string[] {
  if (tool === "apply_patch") return ReadLedger.applyPatchPaths(input)
  const raw = readPath(input)
  return raw === undefined ? [] : [raw]
}

function reuseState(key: unknown): { mtimeMs: number; size: number } | undefined {
  if (typeof key !== "string") return undefined
  const parts = key.split("\u0000")
  if (parts.length < 5) return undefined
  const mtimeMs = Number(parts[3])
  const size = Number(parts[4])
  if (!Number.isFinite(mtimeMs) || !Number.isFinite(size)) return undefined
  return { mtimeMs, size }
}

// The ledger is process memory, so a miss is normal after a restart or
// on a forked conversation. The session's read parts persist in the part table.
// The WHERE clause parses every part row of the session, because the tool name
// and path live in the JSON body; the LIMIT bounds the rows materialized, not
// the rows scanned (measured 0.26s on the largest live session, 200k read
// parts). Only the input object, the completion time and the reuse key are
// selected, so the select returns kilobytes, not the read output.
function readRows(sessionID: SessionID, filter?: SQL) {
  return Database.use((db) =>
    db
      .select({
        tool: sql<string>`json_extract(${PartTable.data}, '$.tool')`,
        input: sql<unknown>`json_extract(${PartTable.data}, '$.state.input')`,
        end: sql<number | null>`json_extract(${PartTable.data}, '$.state.time.end')`,
        reuse: sql<string | null>`json_extract(${PartTable.data}, '$.state.metadata.reuse.key')`,
      })
      .from(PartTable)
      .where(
        and(
          eq(PartTable.session_id, sessionID),
          sql`json_extract(${PartTable.data}, '$.type') = 'tool'`,
          sql`json_extract(${PartTable.data}, '$.state.status') = 'completed'`,
          sql`json_extract(${PartTable.data}, '$.tool') IN (${sql.join(
            RECORDING_TOOLS.map((tool) => sql`${tool}`),
            sql`, `,
          )})`,
          filter,
        ),
      )
      .orderBy(sql`${PartTable.id} DESC`)
      .limit(filter === undefined ? 200 : 50)
      .all(),
  )
}

function candidates(
  rows: ReturnType<typeof readRows>,
  sessionID: SessionID,
  target: string,
  cwd?: string,
): Candidate[] {
  const result: Candidate[] = []
  for (const row of rows) {
    let input: unknown
    try {
      input = typeof row.input === "string" ? JSON.parse(row.input) : row.input
    } catch {
      continue
    }
    for (const raw of rawPaths(row.tool, input)) {
      const resolved = canon(sessionID, raw, cwd)
      if (resolved === undefined || resolved !== target) continue
      const recorded = reuseState(row.reuse)
      result.push({
        raw,
        mtimeMs: recorded?.mtimeMs,
        size: recorded?.size,
        completedAt: typeof row.end === "number" && row.end > 0 ? row.end : undefined,
      })
    }
  }
  return result
}

// The SQL filter must be wider than the canonical JS comparison that follows it:
// a part can store the path relative to the session directory, with `~`, or as
// a symlink alias, and canon() equates all of those with the edit target. Match
// the exact strings and the basenames; the JS check still discards the rest.
function persisted(sessionID: SessionID, targetPath: string, target: string, cwd?: string): Candidate[] {
  const paths = targetPath === target ? [target] : [targetPath, target]
  const list = sql.join(
    paths.map((p) => sql`${p}`),
    sql`, `,
  )
  const names = [...new Set([path.basename(targetPath), path.basename(target)])]
  const targetKey = (key: string) => sql`json_extract(${PartTable.data}, ${`$.state.input.${key}`})`
  const patchText = sql`json_extract(${PartTable.data}, '$.state.input.patchText')`
  const applyPatchMatch = sql.join(
    names.map((name) => sql`instr(${patchText}, ${name}) > 0`),
    sql` OR `,
  )
  const match = sql.join(
    [
      ...["filePath", "file_path", "path", "notebookPath", "notebook_path"].flatMap((key) => [
        sql`${targetKey(key)} IN (${list})`,
        ...names.map((name) => sql`instr(${targetKey(key)}, ${name}) > 0`),
      ]),
      sql`(json_extract(${PartTable.data}, '$.tool') = 'apply_patch' AND (${applyPatchMatch}))`,
    ],
    sql` OR `,
  )
  return candidates(readRows(sessionID, sql`(${match})`), sessionID, target, cwd)
}

// A symlink read stores the alias while the edit names the real file, so no
// basename matches. The newest reads of the session are cheap to inspect in JS
// and canon() resolves the alias; this only runs when the narrowed query found
// nothing fresh.
function recent(sessionID: SessionID, target: string, cwd?: string): Candidate[] {
  return candidates(readRows(sessionID), sessionID, target, cwd)
}

function verdict(candidate: Candidate, now: { mtimeMs: number; size: number } | undefined): "fresh" | "stale" {
  // The file is gone: the ledger treats that as current, and an edit will fail
  // on its own. Nothing to compare against.
  if (!now) return "fresh"
  if (candidate.mtimeMs !== undefined && candidate.size !== undefined)
    // The reuse key records Date.getTime(), which truncates the nanosecond
    // mtime to whole milliseconds; statSync returns a fraction. Compare at the
    // precision the part actually stored.
    return Math.floor(now.mtimeMs) === candidate.mtimeMs && now.size === candidate.size ? "fresh" : "stale"
  // The part end is a whole millisecond too.
  if (candidate.completedAt !== undefined) return Math.floor(now.mtimeMs) <= candidate.completedAt ? "fresh" : "stale"
  // Legacy parts carry no time; they were written before this check existed.
  return "fresh"
}

/**
 * Throws RecoverableError if the given file was not previously read (or written) by this session, or
 * changed on disk since. The session's read ledger decides first: it survives compaction and records
 * the file's mtime and size. On a ledger miss the conversation is scanned for a completed `read` call,
 * then the session's persisted read parts are queried, because a restarted process has an empty
 * ledger and compaction can drop the read part from the visible history. Asserting Read before an
 * edit turns the usage note in edit.txt into actual enforcement.
 *
 * RecoverableError is intentional: the failure is surfaced to the agent as a
 * tool result it can act on (call Read, then retry) rather than as a hard
 * system fault.
 */
export function assertFileRead(ctx: Tool.Context, targetPath: string, toolId: string, cwd?: string): void {
  const target = canon(ctx.sessionID, targetPath, cwd)

  const recorded = target === undefined ? "unknown" : ReadLedger.check(ctx.sessionID, target)
  if (recorded === "current") return
  if (recorded === "changed") throw changed(targetPath, toolId)
  if (target === undefined) throw notRead(targetPath, toolId)

  let stale = false
  for (const msg of ctx.messages ?? []) {
    for (const part of msg.parts) {
      if (part.type !== "tool") continue
      const own = WRITE_TOOLS.has(part.tool)
      if (!READ_TOOLS.has(part.tool) && !own) continue
      if (part.state.status !== "completed") continue
      const end = (part.state as { time?: { end?: number } }).time?.end
      for (const fp of rawPaths(part.tool, part.state.input)) {
        if (canon(ctx.sessionID, fp, cwd) !== target) continue
        if (!own) return
        // An own write carries no stored mtime, so it vouches only while the file is no newer than the call.
        if (verdict({ raw: fp, completedAt: end }, ReadLedger.stat(target)) === "fresh") {
          ReadLedger.note({ sessionID: ctx.sessionID, tool: "read", args: { filePath: fp }, cwd })
          return
        }
        stale = true
      }
    }
  }

  // MiMo 0.1.12 read-state.ts:29-33 derives read state from the messages
  // only, which survive a restart there because a full-context child shares the
  // parent session. Hordecode keeps per-session messages, so the persisted read
  // parts are the durable equivalent of the lost conversation scan; this is the
  // departure. A fresh hit seeds the ledger so the next check is a map lookup.
  const now = ReadLedger.stat(target)
  for (const load of [() => persisted(ctx.sessionID, targetPath, target, cwd), () => recent(ctx.sessionID, target, cwd)]) {
    for (const candidate of load()) {
      if (verdict(candidate, now) === "stale") {
        stale = true
        continue
      }
      ReadLedger.note({ sessionID: ctx.sessionID, tool: "read", args: { filePath: candidate.raw }, cwd })
      return
    }
  }

  if (stale) throw changed(targetPath, toolId)
  throw notRead(targetPath, toolId)
}

function changed(targetPath: string, toolId: string) {
  return new RecoverableError(
    `${toolId}: ${targetPath} changed on disk since it was last read or written in this session. Call the read tool on this file again, then retry.`,
  )
}

function notRead(targetPath: string, toolId: string) {
  return new RecoverableError(
    `${toolId}: ${targetPath} has not been read in this conversation. Call the read tool on this file first, then retry.`,
  )
}
