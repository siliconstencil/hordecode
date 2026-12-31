import { describe, expect, test } from "bun:test"
import { Database as Sqlite } from "bun:sqlite"
import path from "path"
import { cpSync, existsSync, readFileSync, readdirSync, statSync, unlinkSync, utimesSync } from "node:fs"
import { ColdStorage } from "@opencode-ai/core/database/cold"
import { ArchiveSeal } from "@opencode-ai/core/database/seal"
import { STATEMENTS as FTS } from "@opencode-ai/core/database/migration/20261224235900_archive_catalog_fts"
import { tmpdir } from "./fixture/tmpdir"

const DAY = 24 * 60 * 60 * 1000
const NOW = 1_800_000_000_000
const OLD = NOW - 60 * DAY

const SCHEMA = [
  "CREATE TABLE session (id text PRIMARY KEY, workspace_id text, time_updated integer NOT NULL, title text, project_id text, directory text, parent_id text)",
  "CREATE TABLE message (id text PRIMARY KEY, session_id text NOT NULL REFERENCES session(id) ON DELETE CASCADE, data text NOT NULL)",
  "CREATE TABLE part (id text PRIMARY KEY, message_id text NOT NULL REFERENCES message(id) ON DELETE CASCADE, session_id text NOT NULL, time_created integer NOT NULL, time_updated integer NOT NULL, data text NOT NULL)",
  "CREATE INDEX part_session_idx ON part (session_id)",
  "CREATE TABLE session_run_state (session_id text NOT NULL, agent_id text NOT NULL, status text NOT NULL, PRIMARY KEY (session_id, agent_id))",
  "CREATE TABLE event_sequence (aggregate_id text PRIMARY KEY, seq integer NOT NULL, owner_id text)",
  "CREATE TABLE db_upkeep (id integer PRIMARY KEY, owner text NOT NULL, expires_at integer NOT NULL, heartbeat_at integer, last_run_at integer, last_status text, last_duration_ms integer, last_rows_removed integer, last_error text, vacuum_at integer, vacuum_duration_ms integer, busy_count integer NOT NULL DEFAULT 0, cursor_time integer, cursor_id text, last_estimated_rows integer, last_rows_remaining integer, last_full_pass_at integer)",
  "CREATE TABLE history_fts (part_id text PRIMARY KEY, session_id text NOT NULL, message_id text NOT NULL, project_id text NOT NULL, kind text NOT NULL, tool_name text, body text NOT NULL, time_created integer NOT NULL, body_idx text DEFAULT '' NOT NULL)",
  "CREATE INDEX history_fts_session_idx ON history_fts (session_id)",
  "CREATE TABLE runtime_schema_version (id INTEGER PRIMARY KEY CHECK (id = 1), minimum_version INTEGER NOT NULL)",
  "INSERT INTO runtime_schema_version VALUES (1, 2)",
  "CREATE TABLE archive_catalog (id text PRIMARY KEY, kind text DEFAULT 'cold-session' NOT NULL, session_id text UNIQUE, file text NOT NULL, sealed integer DEFAULT 0 NOT NULL, state text NOT NULL, part_rows integer DEFAULT 0 NOT NULL, part_bytes integer DEFAULT 0 NOT NULL, history_rows integer DEFAULT 0 NOT NULL, hash text, session_time_updated integer DEFAULT 0 NOT NULL, project_id text, directory text, parent_id text, title text DEFAULT '' NOT NULL, topics text DEFAULT '' NOT NULL, time_from integer, time_to integer, moved_at integer, restored_at integer)",
  "CREATE TABLE archive_part (part_id text PRIMARY KEY, session_id text NOT NULL)",
  "CREATE TABLE db_upkeep_log (id integer PRIMARY KEY AUTOINCREMENT, at integer NOT NULL, kind text NOT NULL, status text NOT NULL, rows integer DEFAULT 0 NOT NULL, bytes integer DEFAULT 0 NOT NULL, duration_ms integer DEFAULT 0 NOT NULL, max_batch_ms integer DEFAULT 0 NOT NULL, detail text)",
  ...FTS,
]

function seed(file: string, sessions: { id: string; time: number; parts: number; word?: string }[]) {
  const db = new Sqlite(file, { create: true })
  db.exec("PRAGMA journal_mode = WAL")
  for (const statement of SCHEMA) db.exec(statement)
  for (const session of sessions) {
    db.query("INSERT INTO session VALUES (?, NULL, ?, ?, 'prj', '/work', NULL)").run(session.id, session.time, `title ${session.id}`)
    db.query("INSERT INTO message VALUES (?, ?, '{\"role\":\"user\"}')").run(`msg_${session.id}`, session.id)
    for (let i = 0; i < session.parts; i++) {
      const id = `prt_${session.id}_${String(i).padStart(5, "0")}`
      db.query("INSERT INTO part VALUES (?, ?, ?, ?, ?, ?)").run(
        id,
        `msg_${session.id}`,
        session.id,
        session.time,
        session.time,
        JSON.stringify({ type: "text", text: `body ${i} `.repeat(20) }),
      )
      db.query("INSERT INTO history_fts VALUES (?, ?, ?, 'prj', 'user_text', NULL, ?, ?, '')").run(
        id,
        session.id,
        `msg_${session.id}`,
        `history ${session.id} word${i} ${session.word ?? ""}`,
        session.time,
      )
    }
  }
  db.close()
}

function rows(file: string, sessionID: string) {
  const db = new Sqlite(file, { readonly: true })
  try {
    return db.query("SELECT * FROM part WHERE session_id = ? ORDER BY id").all(sessionID)
  } finally {
    db.close()
  }
}

function historyRows(file: string, sessionID: string) {
  const db = new Sqlite(file, { readonly: true })
  try {
    return db.query("SELECT * FROM history_fts WHERE session_id = ? ORDER BY part_id").all(sessionID)
  } finally {
    db.close()
  }
}

function query<T>(file: string, statement: string, ...params: (string | number)[]) {
  const db = new Sqlite(file)
  try {
    return db.query(statement).all(...params) as T[]
  } finally {
    db.close()
  }
}

const opts = { afterDays: 30, batchRows: 7, requireBackup: false, pauseMs: 0, force: true, minFreeBytes: 0 }

describe("cold storage", () => {
  test("moves idle sessions, keeps recent ones, restores byte for byte", async () => {
    await using dir = await tmpdir()
    const file = path.join(dir.path, "hordecode.db")
    seed(file, [
      { id: "old", time: OLD, parts: 25 },
      { id: "new", time: NOW - DAY, parts: 5 },
    ])
    const before = rows(file, "old")
    const result = await ColdStorage.runCycle({ filename: file, options: opts, now: NOW })
    expect(result.status).toBe("ok")
    expect(result.sessionsMoved).toBe(1)
    expect(result.rowsMoved).toBe(25)
    expect(result.historyRowsMoved).toBe(25)
    expect(Object.values(result.integrity)).toEqual(["ok"])
    expect(rows(file, "old")).toHaveLength(0)
    expect(rows(file, "new")).toHaveLength(5)
    const cold = ColdStorage.monthFile(file, OLD)
    expect(existsSync(cold)).toBe(true)
    expect(query<{ state: string }>(file, "SELECT state FROM archive_catalog")).toEqual([{ state: "cold" }])

    const restore = ColdStorage.restoreSync(file, "old", NOW)
    expect(restore.restored).toBe(true)
    expect(rows(file, "old")).toEqual(before)
    // restored_at keeps the session hot for another window
    const again = await ColdStorage.runCycle({ filename: file, options: opts, now: NOW + DAY })
    expect(again.status).toBe("skipped")
  })

  test("resumes a move killed between delete batches without loss or duplication", async () => {
    await using dir = await tmpdir()
    const file = path.join(dir.path, "hordecode.db")
    seed(file, [{ id: "old", time: OLD, parts: 20 }])
    const before = rows(file, "old")
    const first = await ColdStorage.runCycle({ filename: file, options: opts, now: NOW })
    expect(first.sessionsMoved).toBe(1)
    // Rebuild the state a kill -9 between delete batches leaves: marker moving,
    // cold copy complete, 11 of 20 rows still in the live table.
    const db = new Sqlite(file)
    db.exec(`ATTACH DATABASE '${ColdStorage.monthFile(file, OLD)}' AS cold`)
    db.exec("UPDATE archive_catalog SET state = 'moving'")
    db.exec("INSERT INTO part SELECT id, message_id, session_id, time_created, time_updated, data FROM cold.part ORDER BY id LIMIT 11")
    db.close()
    query(file, "UPDATE db_upkeep SET expires_at = 0")
    const second = await ColdStorage.runCycle({ filename: file, options: opts, now: NOW })
    expect(second.sessionsResumed).toBe(1)
    expect(rows(file, "old")).toHaveLength(0)
    const cold = query<{ n: number }>(file, "SELECT state FROM archive_catalog")
    expect(cold).toEqual([{ state: "cold" } as never])
    ColdStorage.restoreSync(file, "old", NOW)
    expect(rows(file, "old")).toEqual(before)
  })

  test("a reader restore during a move stops the mover and keeps every row", async () => {
    await using dir = await tmpdir()
    const file = path.join(dir.path, "hordecode.db")
    seed(file, [{ id: "old", time: OLD, parts: 12 }])
    const before = rows(file, "old")
    await ColdStorage.runCycle({ filename: file, options: opts, now: NOW })
    query(file, "UPDATE archive_catalog SET state = 'moving'")
    // Reader opens it while marked moving
    expect(ColdStorage.restoreSync(file, "old", NOW).restored).toBe(true)
    expect(rows(file, "old")).toEqual(before)
  })

  test("edit after restore then re-move keeps the new content and sets stale rows apart", async () => {
    await using dir = await tmpdir()
    const file = path.join(dir.path, "hordecode.db")
    seed(file, [{ id: "old", time: OLD, parts: 6 }])
    await ColdStorage.runCycle({ filename: file, options: opts, now: NOW })
    ColdStorage.restoreSync(file, "old", NOW)
    query(file, "UPDATE part SET data = '{\"edited\":true}', time_updated = time_updated + 1 WHERE id = 'prt_old_00000'")
    query(file, "DELETE FROM part WHERE id = 'prt_old_00005'")
    const later = NOW + 40 * DAY
    const result = await ColdStorage.runCycle({ filename: file, options: opts, now: later })
    expect(result.sessionsMoved).toBe(1)
    const cold = ColdStorage.monthFile(file, OLD)
    expect(query<{ n: number }>(cold, "SELECT COUNT(*) AS n FROM part_superseded")[0]!.n).toBe(1)
    ColdStorage.restoreSync(file, "old", later)
    const after = rows(file, "old") as { id: string; data: string }[]
    expect(after).toHaveLength(5)
    expect(after[0]!.data).toBe('{"edited":true}')
  })

  test("a session updated during the move is not moved", async () => {
    await using dir = await tmpdir()
    const file = path.join(dir.path, "hordecode.db")
    seed(file, [{ id: "old", time: OLD, parts: 4 }])
    query(file, "INSERT INTO session_run_state VALUES ('old', 'main', 'running')")
    const result = await ColdStorage.runCycle({ filename: file, options: opts, now: NOW })
    expect(result.status).toBe("skipped")
    expect(rows(file, "old")).toHaveLength(4)
  })

  test("dry run writes nothing and the backup gate blocks the first move", async () => {
    await using dir = await tmpdir()
    const file = path.join(dir.path, "hordecode.db")
    seed(file, [{ id: "old", time: OLD, parts: 3 }])
    const dry = await ColdStorage.runCycle({ filename: file, options: { ...opts, dryRun: true }, now: NOW })
    expect(dry.status).toBe("dry-run")
    expect(dry.eligibleRows).toBe(3)
    const gated = await ColdStorage.runCycle({ filename: file, options: { ...opts, requireBackup: true }, now: NOW })
    expect(gated.status).toBe("skipped")
    expect(gated.reason).toContain("backup")
    expect(rows(file, "old")).toHaveLength(3)
    const record = await ColdStorage.backupAuto(file, { now: NOW })
    expect(record.entry.check).toBe("ok")
    const moved = await ColdStorage.runCycle({ filename: file, options: { ...opts, requireBackup: true }, now: NOW })
    expect(moved.sessionsMoved).toBe(1)
    const status = ColdStorage.status(file)
    expect(status.sessions.cold).toBe(1)
    expect(status.files).toHaveLength(1)
  })

  test("a copied database uses its own cold files and never touches the original's", async () => {
    await using dir = await tmpdir()
    const file = path.join(dir.path, "hordecode.db")
    seed(file, [{ id: "old", time: OLD, parts: 8 }])
    const before = rows(file, "old")
    await ColdStorage.runCycle({ filename: file, options: opts, now: NOW })
    const copy = path.join(dir.path, "copy.db")
    cpSync(file, copy)
    cpSync(ColdStorage.coldDir(file), ColdStorage.coldDir(copy), { recursive: true })
    const original = readFileSync(ColdStorage.monthFile(file, OLD))
    expect(query<{ file: string }>(copy, "SELECT file FROM archive_catalog")[0]!.file).toBe(path.basename(ColdStorage.monthFile(file, OLD)))
    expect(ColdStorage.restoreSync(copy, "old", NOW).restored).toBe(true)
    query(copy, "UPDATE part SET data = '{\"copy\":1}', time_updated = time_updated + 1 WHERE id = 'prt_old_00000'")
    query(copy, "UPDATE archive_catalog SET restored_at = 0")
    const moved = await ColdStorage.runCycle({ filename: copy, options: opts, now: NOW + DAY })
    expect(moved.sessionsMoved).toBe(1)
    expect(readFileSync(ColdStorage.monthFile(file, OLD)).equals(original)).toBe(true)
    expect(ColdStorage.restoreSync(file, "old", NOW).restored).toBe(true)
    expect(rows(file, "old")).toEqual(before)
  })

  test("restore refuses a cold file that does not match the marker", async () => {
    await using dir = await tmpdir()
    const file = path.join(dir.path, "hordecode.db")
    seed(file, [{ id: "old", time: OLD, parts: 5 }])
    await ColdStorage.runCycle({ filename: file, options: opts, now: NOW })
    const cold = ColdStorage.monthFile(file, OLD)
    query(cold, "DELETE FROM part WHERE id = 'prt_old_00004'")
    const result = ColdStorage.restoreSync(file, "old", NOW)
    expect(result.restored).toBe(false)
    expect(result.error).toContain("differs")
    expect(result.error).toContain("Put a good copy")
    expect(result.error).toContain("horde db status")
    expect(query<{ state: string }>(file, "SELECT state FROM archive_catalog")[0]!.state).toBe("cold")
    expect(() => ColdStorage.ensureHotOrThrow(file, "old")).toThrow("cold storage")
    unlinkSync(cold)
    const missing = ColdStorage.restoreSync(file, "old", NOW)
    expect(missing.restored).toBe(false)
    expect(missing.state).toBe("cold")
    expect(missing.error).toContain("file missing")
    expect(missing.error).toContain(cold)
    expect(query<{ state: string }>(file, "SELECT state FROM archive_catalog")[0]!.state).toBe("cold")
  })

  test("missing, not-a-database, truncated, and damaged sealed cold files are reported and recoverable", async () => {
    await using dir = await tmpdir()
    const file = path.join(dir.path, "hordecode.db")
    seed(file, [
      { id: "old", time: OLD, parts: 5 },
      { id: "keep", time: NOW - DAY, parts: 2 },
    ])
    const before = rows(file, "old")
    await ColdStorage.runCycle({ filename: file, options: opts, now: NOW })
    const cold = ColdStorage.monthFile(file, OLD)
    const backup = path.join(dir.path, "old.good.db")
    cpSync(cold, backup)

    const cases = [
      { name: "missing", breakIt: () => unlinkSync(cold), detail: "file missing" },
      { name: "not-a-database", breakIt: () => Bun.write(cold, "not sqlite"), detail: "file is not a database" },
      { name: "truncated", breakIt: () => Bun.write(cold, readFileSync(backup).subarray(0, 64)), detail: "" },
    ]

    for (const item of cases) {
      cpSync(backup, cold)
      await item.breakIt()
      const result = ColdStorage.restoreSync(file, "old", NOW)
      expect(result.restored).toBe(false)
      expect(result.state).toBe("cold")
      expect(result.error).toContain(cold)
      expect(result.error).toContain("Put a good copy")
      expect(result.error).toContain("horde db status")
      if (item.detail) expect(result.error).toContain(item.detail)
      expect(query<{ state: string }>(file, "SELECT state FROM archive_catalog")[0]!.state).toBe("cold")
      expect(query<{ n: number }>(file, "SELECT COUNT(*) AS n FROM session")[0]!.n).toBe(2)
      expect(rows(file, "keep")).toHaveLength(2)
      expect(rows(file, "old")).toHaveLength(0)
      cpSync(backup, cold)
      const fixed = ColdStorage.restoreSync(file, "old", NOW)
      expect(fixed.restored).toBe(true)
      expect(rows(file, "old")).toEqual(before)
      query(file, "UPDATE archive_catalog SET state = 'cold', restored_at = NULL WHERE session_id = 'old'")
      query(file, "DELETE FROM part WHERE session_id = 'old'")
    }

    // damaged .zst (sealed month)
    cpSync(backup, cold)
    const sealed = await ColdStorage.sealPass(file, { afterDays: 30, sealAfterDays: 0, minFreeBytes: 0, now: NOW + 2 * DAY })
    expect(sealed.status).toBe("ok")
    const zst = `${cold}.zst`
    expect(existsSync(zst)).toBe(true)
    const zstBackup = path.join(dir.path, "old.good.db.zst")
    cpSync(zst, zstBackup)
    await Bun.write(zst, "broken-zstd")
    const damaged = ColdStorage.restoreSync(file, "old", NOW + 3 * DAY)
    expect(damaged.restored).toBe(false)
    expect(damaged.state).toBe("cold")
    expect(damaged.error).toContain(zst)
    expect(damaged.error).toContain("Put a good copy")
    expect(query<{ state: string }>(file, "SELECT state FROM archive_catalog")[0]!.state).toBe("cold")
    expect(query<{ n: number }>(file, "SELECT COUNT(*) AS n FROM session")[0]!.n).toBe(2)
    cpSync(zstBackup, zst)
    const fixed = ColdStorage.restoreSync(file, "old", NOW + 3 * DAY)
    expect(fixed.restored).toBe(true)
    expect(rows(file, "old")).toEqual(before)
  })

  test("a full disk is not reported as a damaged archive file", async () => {
    await using dir = await tmpdir()
    const file = path.join(dir.path, "hordecode.db")
    seed(file, [{ id: "old", time: OLD, parts: 5 }])
    const before = rows(file, "old")
    await ColdStorage.runCycle({ filename: file, options: opts, now: NOW })
    query(file, "CREATE TRIGGER refuse BEFORE INSERT ON part BEGIN SELECT RAISE(ABORT, 'database or disk is full'); END")
    const failed = ColdStorage.restoreSync(file, "old", NOW)
    expect(failed.restored).toBe(false)
    expect(failed.state).toBe("cold")
    expect(failed.error).toContain("disk is full")
    expect(failed.error).toContain("was not changed")
    expect(failed.error).not.toContain("Put a good copy")
    query(file, "DROP TRIGGER refuse")
    expect(ColdStorage.restoreSync(file, "old", NOW).restored).toBe(true)
    expect(rows(file, "old")).toEqual(before)
  })

  test("history rows move with the session, map part ids, and come back on restore", async () => {
    await using dir = await tmpdir()
    const file = path.join(dir.path, "hordecode.db")
    seed(file, [{ id: "old", time: OLD, parts: 9 }])
    const before = historyRows(file, "old")
    await ColdStorage.runCycle({ filename: file, options: opts, now: NOW })
    expect(historyRows(file, "old")).toHaveLength(0)
    expect(query<{ n: number }>(file, "SELECT COUNT(*) AS n FROM archive_part")[0]!.n).toBe(9)
    const cold = ColdStorage.monthFile(file, OLD)
    expect(query<{ n: number }>(cold, "SELECT COUNT(*) AS n FROM history")[0]!.n).toBe(9)
    const result = ColdStorage.ensureHotForPart(file, "prt_old_00003", NOW)
    expect(result?.restored).toBe(true)
    expect(historyRows(file, "old")).toEqual(before)
    expect(query<{ n: number }>(file, "SELECT COUNT(*) AS n FROM archive_part")[0]!.n).toBe(0)
  })

  test("the downgrade guard is set by a move and cleared when every session is hot", async () => {
    await using dir = await tmpdir()
    const file = path.join(dir.path, "hordecode.db")
    seed(file, [
      { id: "a", time: OLD, parts: 3 },
      { id: "b", time: OLD, parts: 3 },
    ])
    await ColdStorage.runCycle({ filename: file, options: opts, now: NOW })
    expect(ColdStorage.guardVersion(file)).toBe(ColdStorage.GUARD_VERSION)
    ColdStorage.restoreSync(file, "a", NOW)
    expect(ColdStorage.guardVersion(file)).toBe(ColdStorage.GUARD_VERSION)
    ColdStorage.restoreSync(file, "b", NOW)
    expect(ColdStorage.guardVersion(file)).toBe(ColdStorage.BASE_VERSION)
  })

  test("idle passes move only when a trigger holds; the disk guard pauses every write", async () => {
    await using dir = await tmpdir()
    const file = path.join(dir.path, "hordecode.db")
    seed(file, [{ id: "old", time: OLD, parts: 3 }])
    ColdStorage.resetEstimateCache()
    const idle = { ...opts, force: false, minEligibleBytes: 1 << 30, minEligibleRatio: 0, hotSoftBytes: 0 }
    const below = await ColdStorage.runCycle({ filename: file, options: idle, now: NOW })
    expect(below.reason).toBe("below thresholds")
    expect(below.eligibleRows).toBe(3)
    ColdStorage.resetEstimateCache()
    const fired = await ColdStorage.runCycle({ filename: file, options: { ...idle, minEligibleBytes: 100 }, now: NOW })
    expect(fired.trigger).toContain("eligible")
    expect(fired.sessionsMoved).toBe(1)
    seed(path.join(dir.path, "b.db"), [{ id: "x", time: OLD, parts: 2 }])
    const guarded = await ColdStorage.runCycle({
      filename: path.join(dir.path, "b.db"),
      options: { ...opts, minFreeBytes: Number.MAX_SAFE_INTEGER },
      now: NOW,
    })
    expect(guarded.status).toBe("skipped")
    expect(guarded.reason).toContain("free disk")
    expect(rows(path.join(dir.path, "b.db"), "x")).toHaveLength(2)
  })

  test("seals a closed month, searches it, restores from it, and sends a re-move to the next segment", async () => {
    await using dir = await tmpdir()
    const file = path.join(dir.path, "hordecode.db")
    seed(file, [
      { id: "old", time: OLD, parts: 6, word: "zebrafinch" },
      { id: "two", time: OLD, parts: 4 },
    ])
    const before = rows(file, "old")
    const beforeHistory = historyRows(file, "old")
    await ColdStorage.runCycle({ filename: file, options: opts, now: NOW })
    const raw = ColdStorage.monthFile(file, OLD)
    const later = NOW + 80 * DAY
    const sealed = await ColdStorage.sealPass(file, { afterDays: 30, sealAfterDays: 7, minFreeBytes: 0, now: later })
    expect(sealed.status).toBe("ok")
    expect(sealed.sealed).toHaveLength(1)
    expect(existsSync(raw)).toBe(false)
    expect(existsSync(`${raw}.zst`)).toBe(true)
    expect(query<{ file: string; sealed: number }>(file, "SELECT file, sealed FROM archive_catalog WHERE session_id = 'old'")[0]).toEqual({
      file: `${path.basename(raw)}.zst`,
      sealed: 1,
    })
    expect(ColdStorage.searchCatalog(file, '"title" "old"').map((hit) => hit.session_id)).toEqual(["old"])
    const home = query<{ directory: string }>(file, "SELECT directory FROM archive_catalog WHERE session_id = 'old'")[0]!.directory
    for (const [directory, found] of [[home, 1], ["/another/folder", 0]] as const) {
      expect(ColdStorage.searchCatalog(file, '"title" "old"', { directory })).toHaveLength(found)
      expect((await ColdStorage.searchDeep(file, '"zebrafinch"', { directory })).length > 0).toBe(found === 1)
    }
    const deep = await ColdStorage.searchDeep(file, '"zebrafinch"')
    expect(deep).toHaveLength(6)
    expect([...new Set(deep.map((hit) => hit.session_id))]).toEqual(["old"])
    expect(ColdStorage.monthFile(file, OLD)).toBe(raw.replace(/\.db$/, ".2.db"))
    const restored = await ColdStorage.restoreAsync(file, "old", later)
    expect(restored.restored).toBe(true)
    expect(rows(file, "old")).toEqual(before)
    expect(historyRows(file, "old")).toEqual(beforeHistory)
    query(file, "UPDATE archive_catalog SET restored_at = 0 WHERE session_id = 'old'")
    const again = await ColdStorage.runCycle({ filename: file, options: opts, now: later })
    expect(again.sessionsMoved).toBe(1)
    expect(query<{ file: string }>(file, "SELECT file FROM archive_catalog WHERE session_id = 'old'")[0]!.file).toBe(
      path.basename(raw).replace(/\.db$/, ".2.db"),
    )
    expect(await ArchiveSeal.verifySealed(`${raw}.zst`)).toBe(true)
    expect(ColdStorage.restoreSync(file, "old", later).restored).toBe(true)
    expect(rows(file, "old")).toEqual(before)
    expect(ColdStorage.restoreSync(file, "two", later).restored).toBe(true)
    expect(rows(file, "two")).toHaveLength(4)
  })

  test("a month file that cannot be read is named, not passed over in silence", async () => {
    await using dir = await tmpdir()
    const file = path.join(dir.path, "hordecode.db")
    seed(file, [{ id: "old", time: OLD, parts: 6, word: "zebrafinch" }])
    await ColdStorage.runCycle({ filename: file, options: opts, now: NOW })
    const unread: string[] = []
    const search = () => ColdStorage.searchDeep(file, '"zebrafinch"', { onUnread: (name) => unread.push(name) })
    expect(await search()).toHaveLength(6)
    expect(unread).toEqual([])
    const raw = ColdStorage.monthFile(file, OLD)
    await Bun.write(raw, "this is not a database file, only some text that is long enough to be read as a header")
    expect(await search()).toEqual([])
    expect(unread).toEqual([path.basename(raw)])
  })

  test("the decompressed cache is evicted by cap, idle age and LRU, never in use, and rebuilds on read", async () => {
    await using dir = await tmpdir()
    const file = path.join(dir.path, "hordecode.db")
    seed(file, [{ id: "old", time: OLD, parts: 6, word: "zebrafinch" }])
    await ColdStorage.runCycle({ filename: file, options: opts, now: NOW })
    await ColdStorage.sealPass(file, { afterDays: 30, sealAfterDays: 7, minFreeBytes: 0, now: NOW + 80 * DAY })
    expect(await ColdStorage.searchDeep(file, '"zebrafinch"')).toHaveLength(6)
    const cacheDir = ColdStorage.cacheDir(file)
    const [name] = readdirSync(cacheDir)
    const cached = path.join(cacheDir, name!)
    const size = statSync(cached).size
    const age = (ms: number) => utimesSync(cached, new Date(Date.now() - ms), new Date(Date.now() - ms))
    // Used just now: kept even over the cap.
    expect(ColdStorage.evictCache(file, { cap: 0 }).removed).toEqual([])
    age(60 * 60 * 1000)
    // In use in this process: kept.
    const release = ColdStorage.acquireCached(cached)
    expect(ColdStorage.evictCache(file, { cap: 0 }).removed).toEqual([])
    release()
    // Within the cap: kept; over it: least recently used removed.
    expect(ColdStorage.evictCache(file, { cap: size }).removed).toEqual([])
    const over = ColdStorage.evictCache(file, { cap: size - 1 })
    expect(over.removed).toEqual([name!])
    expect(over.bytesFreed).toBe(size)
    expect(over.bytesKept).toBe(0)
    expect(existsSync(cached)).toBe(false)
    // Re-read after eviction rebuilds the copy and finds the same rows; a hit refreshes its age.
    expect(await ColdStorage.searchDeep(file, '"zebrafinch"')).toHaveLength(6)
    expect(existsSync(cached)).toBe(true)
    age(8 * DAY)
    expect(await ColdStorage.searchDeep(file, '"zebrafinch"')).toHaveLength(6)
    expect(Date.now() - statSync(cached).mtimeMs).toBeLessThan(60_000)
    // Unused for more than 7 days: removed even under the cap.
    age(8 * DAY)
    expect(ColdStorage.evictCache(file, { cap: Number.MAX_SAFE_INTEGER }).removed).toEqual([name!])
    expect(ColdStorage.restoreSync(file, "old").restored).toBe(true)
  })

  test("automatic backups are verified and rotated to the newest two", async () => {
    await using dir = await tmpdir()
    const file = path.join(dir.path, "hordecode.db")
    seed(file, [{ id: "old", time: OLD, parts: 3 }])
    const first = await ColdStorage.backupAuto(file, { now: NOW })
    await ColdStorage.backupAuto(file, { now: NOW + 1000 })
    const third = await ColdStorage.backupAuto(file, { now: NOW + 2000 })
    expect(third.removed).toEqual([first.entry.file])
    const kept = ArchiveSeal.verifiedBackups(file)
    expect(kept).toHaveLength(2)
    expect(kept[0]!.counts.part).toBe(3)
    expect(ColdStorage.readBackupRecord(file)?.at).toBe(NOW + 2000)
  })

  test("paced compression syncs in bounded steps and still round-trips byte for byte", async () => {
    await using dir = await tmpdir()
    const source = path.join(dir.path, "raw.bin")
    const bytes = Buffer.alloc(ArchiveSeal.COMPRESS_SYNC_BYTES * 2 + 12345)
    for (let i = 0; i < bytes.length; i += 4096) bytes.writeUInt32LE((i * 2654435761) >>> 0, i)
    await Bun.write(source, bytes)
    const zst = path.join(dir.path, "raw.bin.zst")
    await ArchiveSeal.compressFile(source, zst)
    expect(await ArchiveSeal.sha256OfCompressed(zst)).toBe(await ArchiveSeal.sha256File(source))
  })

  test("the copy-target sync runs while a file grows and stops cleanly", async () => {
    await using dir = await tmpdir()
    const target = path.join(dir.path, "growing.db")
    const stop = ArchiveSeal.syncWhileCopying(target, 5)
    await Bun.sleep(20)
    await Bun.write(target, "x".repeat(1000))
    await Bun.sleep(20)
    stop()
    expect(statSync(target).size).toBe(1000)
  })

  test("an automatic backup taken while a writer commits stays verified", async () => {
    await using dir = await tmpdir()
    const file = path.join(dir.path, "hordecode.db")
    seed(file, [{ id: "old", time: OLD, parts: 50 }])
    const writer = new Sqlite(file)
    writer.exec("PRAGMA busy_timeout = 0")
    writer.exec("CREATE TABLE IF NOT EXISTS probe(id INTEGER PRIMARY KEY, v TEXT)")
    let commits = 0
    let done = false
    const loop = (async () => {
      while (!done) {
        writer.exec("BEGIN IMMEDIATE")
        writer.run("INSERT INTO probe(v) VALUES (?)", ["x"])
        writer.exec("COMMIT")
        commits++
        await Bun.sleep(1)
      }
    })()
    const result = await ColdStorage.backupAuto(file, { now: NOW })
    done = true
    await loop
    writer.close()
    expect(result.entry.check).toBe("ok")
    expect(commits).toBeGreaterThan(0)
  })

  test("restore all commits in bounded batches, lets writers in, and resumes after an interruption", async () => {
    await using dir = await tmpdir()
    const file = path.join(dir.path, "hordecode.db")
    seed(file, [
      { id: "a", time: OLD, parts: 1200 },
      { id: "b", time: OLD, parts: 40 },
    ])
    const beforeA = rows(file, "a")
    const beforeB = rows(file, "b")
    const historyA = historyRows(file, "a")
    await ColdStorage.runCycle({ filename: file, options: { ...opts, batchRows: 5000 }, now: NOW })
    expect(rows(file, "a")).toHaveLength(0)
    expect(ColdStorage.guardVersion(file)).toBe(ColdStorage.GUARD_VERSION)

    // An interrupted run (kill -9): part of "b" is back, its marker reads restoring.
    const partial = new Sqlite(file)
    partial.exec(`ATTACH DATABASE '${ColdStorage.monthFile(file, OLD)}' AS c`)
    partial.exec("INSERT INTO main.part SELECT id, message_id, session_id, time_created, time_updated, data FROM c.part WHERE session_id = 'b' AND id < 'prt_b_00020'")
    partial.exec("UPDATE archive_catalog SET state = 'restoring' WHERE session_id = 'b'")
    partial.close()
    expect(rows(file, "b")).toHaveLength(20)

    // A second writer commits every millisecond; it only gets in between batches.
    const writer = new Sqlite(file)
    writer.exec("PRAGMA busy_timeout = 0")
    let commits = 0
    const timer = setInterval(() => {
      try {
        writer.query("INSERT INTO event_sequence VALUES (?, 1, NULL)").run(`agg_${commits}`)
        commits++
      } catch {
        // busy: the restore holds the lock for this tick
      }
    }, 1)
    const seen: string[] = []
    const results = await ColdStorage.restoreAll(file, ["a", "b"], (id) => seen.push(id), NOW)
    clearInterval(timer)
    writer.close()

    expect(seen).toEqual(["a", "b"])
    expect(results.every((result) => result.restored && !result.error)).toBe(true)
    // 1200 part rows at 1000 per batch and the history rows at a third of that: many commits, each followed by a gap.
    expect(commits).toBeGreaterThan(10)
    expect(rows(file, "a")).toEqual(beforeA)
    expect(rows(file, "b")).toEqual(beforeB)
    expect(historyRows(file, "a")).toEqual(historyA)
    expect(query<{ state: string }>(file, "SELECT DISTINCT state FROM archive_catalog")).toEqual([{ state: "hot" }])
    expect(ColdStorage.guardVersion(file)).toBe(ColdStorage.BASE_VERSION)
    // A rerun finds nothing cold and adds nothing.
    const again = await ColdStorage.restoreAll(file, ["a", "b"], undefined, NOW)
    expect(again.every((result) => !result.restored && result.state === "hot")).toBe(true)
    expect(rows(file, "a")).toHaveLength(1200)
  }, 60_000)
})
