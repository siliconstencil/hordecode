import { describe, expect, test } from "bun:test"
import { sql } from "drizzle-orm"
import { Database } from "../src/storage"
import { extract } from "../src/history/extract"
import { basePartId } from "../src/history/chunk"
import { upsertHistoryBody } from "../src/history/chunk-write"
import { migrateIndexBatch } from "../src/history/index-migration"
import { HistoryFtsTable } from "../src/history/fts.sql"
import { buildSearchIndexText } from "../src/util/search-text"
import { MAX_BYTES, MAX_LINES } from "../src/tool-output-store"

const textPart = (text: string) =>
  ({ id: "prt_1", sessionID: "ses_1", messageID: "msg_1", type: "text", text }) as never

const kinds = new Set(["user_text", "assistant_text", "tool_error", "tool_output", "reasoning"] as const)

describe("history FTS preview", () => {
  test("caps a large body at the tool-output byte budget and marks it", () => {
    const extracted = extract(textPart("x".repeat(60 * 1024)), "user", kinds as never)
    expect(extracted).not.toBeNull()
    expect(Buffer.byteLength(extracted!.body)).toBeLessThanOrEqual(MAX_BYTES)
    expect(extracted!.body.includes("[truncated]")).toBe(true)
  })

  test("caps a long body at the tool-output line budget", () => {
    const extracted = extract(textPart("line\n".repeat(MAX_LINES + 500)), "user", kinds as never)
    expect(extracted).not.toBeNull()
    expect(extracted!.body.split("\n").length).toBeLessThanOrEqual(MAX_LINES)
  })

  test("keeps the original text in body and the segmented text in body_idx", () => {
    const extracted = extract(textPart("npm打包脚本2"), "user", kinds as never)
    expect(extracted!.body).toBe("npm打包脚本2")
    expect(extracted!.body_idx).toBe("npm 打 包 脚 本 2")
  })
})

describe("history search text", () => {
  test("isolates Han characters from Han, Latin, and digits", () => {
    expect(buildSearchIndexText("npm打包脚本2")).toBe("npm 打 包 脚 本 2")
    expect(buildSearchIndexText("打包")).toBe("打 包")
    expect(buildSearchIndexText("plain text")).toBe("plain text")
  })
})

describe("history chunk ids", () => {
  test("strips only a trailing numeric chunk suffix", () => {
    expect(basePartId("prt_1#7")).toBe("prt_1")
    expect(basePartId("prt_1")).toBe("prt_1")
    expect(basePartId("prt_1#abc")).toBe("prt_1#abc")
    expect(basePartId("#7")).toBe("#7")
  })
})

const base = {
  session_id: "ses_h1",
  message_id: "msg_h1",
  project_id: "prj_h1",
  kind: "user_text",
  tool_name: null,
  time_created: 1,
}

describe("history FTS storage", () => {
  test("the test database is in-memory", () => {
    const main = Database.use((db) => db.all<{ name: string; file: string }>(sql`PRAGMA database_list`).find((row) => row.name === "main"))
    expect(main?.file ?? "").toBe("")
    Database.use((db) => {
      db.run(sql`PRAGMA foreign_keys = OFF`)
      db.run(
        sql`CREATE TABLE IF NOT EXISTS history_fts (part_id text PRIMARY KEY, session_id text NOT NULL, message_id text NOT NULL, project_id text NOT NULL, kind text NOT NULL, tool_name text, body text NOT NULL, body_idx text NOT NULL DEFAULT '', time_created integer NOT NULL)`,
      )
      db.run(
        sql`CREATE TABLE IF NOT EXISTS history_index_migration (version integer PRIMARY KEY, phase text NOT NULL, cursor integer NOT NULL DEFAULT 0, fts_end integer NOT NULL DEFAULT 0, part_end integer NOT NULL DEFAULT 0)`,
      )
      db.run(
        sql`CREATE TABLE IF NOT EXISTS message (id text PRIMARY KEY, session_id text NOT NULL, agent_id text NOT NULL DEFAULT 'main', time_created integer NOT NULL, time_updated integer NOT NULL, data text NOT NULL)`,
      )
      db.run(
        sql`CREATE TABLE IF NOT EXISTS part (id text PRIMARY KEY, message_id text NOT NULL, session_id text NOT NULL, time_created integer NOT NULL, time_updated integer NOT NULL, data text NOT NULL)`,
      )
      db.run(
        sql`CREATE VIRTUAL TABLE IF NOT EXISTS history_fts_idx USING fts5(body_idx, content='history_fts', content_rowid='rowid', tokenize='unicode61 remove_diacritics 1')`,
      )
    })
  })

  test("upsert keeps one row and removes a legacy chunk row", () => {
    Database.use((db) => {
      upsertHistoryBody(db, { ...base, part_id: "prt_h1", body: "one", body_idx: "one" })
      db.insert(HistoryFtsTable)
        .values({ ...base, part_id: "prt_h1#2", body: "legacy", body_idx: "legacy" })
        .run()
      upsertHistoryBody(db, { ...base, part_id: "prt_h1", body: "two", body_idx: "two" })
    })
    const rows = Database.use((db) =>
      db.select().from(HistoryFtsTable).where(sql`${HistoryFtsTable.part_id} LIKE 'prt_h1%'`).all(),
    )
    expect(rows.map((row) => row.part_id)).toEqual(["prt_h1"])
    expect(rows[0]!.body).toBe("two")
  })

  test("a metadata-only rewrite does not reindex an unchanged body", () => {
    Database.use((db) => {
      upsertHistoryBody(db, { ...base, part_id: "prt_h3", body: "stable", body_idx: "stable", time_created: 10 })
      upsertHistoryBody(db, { ...base, part_id: "prt_h3", body: "stable", body_idx: "stable", time_created: 20 })
    })
    const row = Database.use((db) =>
      db.select().from(HistoryFtsTable).where(sql`${HistoryFtsTable.part_id} = 'prt_h3'`).get(),
    )
    expect(row?.time_created).toBe(10)
  })

  test("index migration is idempotent and indexes CJK body_idx", () => {
    Database.use((db) => {
      db.run(sql`PRAGMA foreign_keys = OFF`)
      db.run(
        sql`INSERT INTO message (id, session_id, agent_id, time_created, time_updated, data) VALUES ('msg_h2', 'ses_h2', 'main', 1, 1, '{"role":"user"}')`,
      )
      db.run(
        sql`INSERT INTO part (id, message_id, session_id, time_created, time_updated, data) VALUES ('prt_h2', 'msg_h2', 'ses_h2', 1, 1, '{"type":"text","text":"npm打包脚本2"}')`,
      )
      db.run(
        sql`INSERT INTO history_fts (part_id, session_id, message_id, project_id, kind, tool_name, body, body_idx, time_created) VALUES ('prt_h2', 'ses_h2', 'msg_h2', 'prj_h2', 'user_text', NULL, 'npm打包脚本2', '', 1)`,
      )
    })

    const drain = () => {
      for (let i = 0; i < 200; i++)
        if (!Database.use((db) => migrateIndexBatch(db as ReturnType<typeof Database.Client>))) return
      throw new Error("migration did not finish")
    }
    drain()
    const count = () =>
      Database.use((db) =>
        db.get<{ rows: number; idx: number }>(
          sql`SELECT (SELECT count(*) FROM history_fts) AS rows, (SELECT count(*) FROM history_fts_idx) AS idx`,
        ),
      )
    const first = count()
    Database.use((db) => db.run(sql`UPDATE history_index_migration SET phase = 'clean', cursor = 0`))
    drain()
    expect(count()).toEqual(first)
    const hits = Database.use((db) =>
      db.all(
        sql`SELECT history_fts.part_id FROM history_fts_idx JOIN history_fts ON history_fts.rowid = history_fts_idx.rowid WHERE history_fts_idx MATCH '打 包'`,
      ),
    ) as Array<{ part_id: string }>
    expect(hits.map((row) => row.part_id)).toContain("prt_h2")
  })
})
