import path from "path"
import fs from "fs/promises"
import { createHash } from "crypto"
import { Global } from "@opencode-ai/global"
import { ProjectID } from "@opencode-ai/project/schema"
import { SessionID } from "./schema"

// ---------------------------------------------------------------------------
// File helpers
// ---------------------------------------------------------------------------

/**
 * Session memory root. Houses checkpoint artifacts, task narratives, and
 * other per-session memory files under `<data>/memory/sessions/<sid>/`.
 */
export function metaDir(sessionID: SessionID): string {
  return path.join(Global.Path.memory, "sessions", sessionID)
}

/**
 * v5 single-file checkpoint at `<sid>/checkpoint.md` (no subdir).
 */
export function checkpointPath(sessionID: SessionID): string {
  return path.join(metaDir(sessionID), "checkpoint.md")
}

/**
 * Project-memory storage key. Git projects keep the project id (MiMo
 * packages/cli/src/session/checkpoint-paths.ts:29-30). For a non-git project
 * (id `global`) the key is derived from the exact directory, so two non-git
 * directories no longer share `projects/global`. A legacy `projects/global`
 * file stays on disk but is not read for a non-git directory; there is no
 * fallback, because it would reintroduce the cross-directory leak.
 */
// MiMo 0.1.16 packages/cli/src/session/checkpoint-paths.ts:29-30 keys by
// project id only; the directory-derived key for non-git projects is the departure.
export function projectMemoryKey(input: { projectID: ProjectID; directory: string }): string {
  if (input.projectID !== ProjectID.global) return input.projectID
  const hash = createHash("sha256").update(path.resolve(input.directory)).digest("hex").slice(0, 12)
  return `dir-${hash}`
}

/**
 * v5 per-project memory file at `<data>/memory/projects/<key>/MEMORY.md`.
 */
export function memoryPath(projectKey: string): string {
  return path.join(Global.Path.memory, "projects", projectKey, "MEMORY.md")
}

/**
 * Single global memory file at `<data>/memory/global/MEMORY.md`. User-level
 * cross-project preferences. Read-only from the agent side; no auto-create.
 */
export function globalMemoryPath(): string {
  return path.join(Global.Path.memory, "global", "MEMORY.md")
}

/**
 * One-shot rename of a legacy `projects/<pid>/memory.md` to the canonical
 * `MEMORY.md`. Idempotent: no-op when the uppercase file already exists or
 * when neither exists. The rename is atomic, so concurrent readers see either
 * the old or new name, never a missing file. Call before reading/writing
 * project memory so the uppercase path is authoritative.
 */
export async function migrateProjectMemory(projectKey: string): Promise<void> {
  const upper = memoryPath(projectKey)
  const lower = path.join(path.dirname(upper), "memory.md")
  if (await Bun.file(upper).exists()) return
  if (await Bun.file(lower).exists())
    // Two migrators (e.g. concurrent sessions/writers on the same project) can
    // both pass the exists() checks; the loser's rename then sees lower already
    // gone. ENOENT means the peer won -- treat as success. Re-throw real FS
    // errors (permissions, disk).
    await fs.rename(lower, upper).catch((e) => {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e
    })
}

/**
 * v8 session-scoped notes file at `<sid>/notes.md`. Main-agent-only
 * scratchpad; writer reconciles entries at checkpoint events.
 */
export function notesPath(sessionID: SessionID): string {
  return path.join(metaDir(sessionID), "notes.md")
}

/**
 * Idle-review mark at `<sid>/idle-reviewed`: the id of the last parent message
 * present when a checkpoint writer run started that then succeeded (rewrote
 * checkpoint.md, or cleanly chose not to). Only the idle trigger reads it, so a
 * delta with no new tool work is not re-run on every idle; the rebuild
 * watermark (last_checkpoint_message_id) is never moved by it.
 * Hordecode own (MiMo v0.1.11/v0.1.12 have no idle trigger).
 */
export function idleReviewedPath(sessionID: SessionID): string {
  return path.join(metaDir(sessionID), "idle-reviewed")
}

/**
 * Crossed checkpoint thresholds at `<sid>/thresholds-crossed`: JSON
 * `{ level, thresholds }`, the token level of the last threshold pass that
 * crossed something and the threshold values crossed so far. prune.ts seeds
 * its per-process crossed set from it, so a new process (`horde run
 * --continue`) does not re-fire thresholds an earlier process already fired.
 * Hordecode own (MiMo v0.1.11 prune.ts:176 keeps the set in process memory).
 */
export function thresholdsCrossedPath(sessionID: SessionID): string {
  return path.join(metaDir(sessionID), "thresholds-crossed")
}

/**
 * Per-session tasks directory at `<sid>/tasks/`. Houses per-task progress
 * journals authored either by subagents (Spec 2) or by the splitover
 * plugin (when main checkpoint.md grows past caps).
 */
export function tasksDir(sessionID: SessionID): string {
  return path.join(metaDir(sessionID), "tasks")
}

/**
 * Per-task progress journal at `<sid>/tasks/<TID>/progress.md`. Authored
 * by subagents (Spec 2 supervisor.postStop) and read by the checkpoint writer's
 * reconcile preprocessor (Spec 2 Chain 2).
 */
export function progressPath(sessionID: SessionID, taskID: string): string {
  return path.join(tasksDir(sessionID), taskID, "progress.md")
}
