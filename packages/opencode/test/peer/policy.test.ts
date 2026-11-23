import { Database as BunSqlite } from "bun:sqlite"
import { describe, expect, test } from "bun:test"
import { drizzle } from "drizzle-orm/bun-sqlite"
import { isAuthorityPath } from "../../src/peer/authority"
import { isPeerOriginWith } from "../../src/peer/origin"
import { admitPeer } from "../../src/peer/policy"

function kit() {
  const sqlite = new BunSqlite(":memory:")
  sqlite.exec(`CREATE TABLE message (
    id text PRIMARY KEY, session_id text NOT NULL, agent_id text NOT NULL DEFAULT 'main',
    time_created integer, time_updated integer, data text NOT NULL
  )`)
  sqlite.exec(`CREATE TABLE part (
    id text PRIMARY KEY, message_id text NOT NULL, session_id text NOT NULL,
    time_created integer, time_updated integer, data text NOT NULL
  )`)
  return { sqlite, db: drizzle({ client: sqlite }) as any }
}

describe("peer admission policy", () => {
  const sender = { instanceId: "A", directory: "/other" }

  test("off refuses every sender, including a same-directory one", () => {
    expect(admitPeer({ mode: "off", allowlist: [], receiverDirectory: "/work", sender })).toEqual({
      admitted: false,
      reason: "accept-off",
    })
    expect(
      admitPeer({
        mode: "off",
        allowlist: [],
        receiverDirectory: "/work",
        sender: { instanceId: "B", directory: "/work" },
      }),
    ).toEqual({ admitted: false, reason: "accept-off" })
  })

  test("same-directory admits the same realpath and refuses the rest", () => {
    expect(
      admitPeer({ mode: "same-directory", allowlist: [], receiverDirectory: "/work", sender: { instanceId: "B", directory: "/work" } }),
    ).toEqual({ admitted: true, hold: false })
    expect(admitPeer({ mode: "same-directory", allowlist: [], receiverDirectory: "/work", sender })).toEqual({
      admitted: false,
      reason: "cross-directory",
    })
  })

  test("allowlist admits a listed instance id at once", () => {
    expect(
      admitPeer({
        mode: "allowlist",
        allowlist: ["/other", "A"],
        receiverDirectory: "/work",
        sender,
        known: false,
      }),
    ).toEqual({ admitted: true, hold: false })
  })

  test("allowlist holds the first message from a listed directory", () => {
    expect(admitPeer({ mode: "allowlist", allowlist: ["/other"], receiverDirectory: "/work", sender, known: false })).toEqual({
      admitted: true,
      hold: true,
    })
    expect(admitPeer({ mode: "allowlist", allowlist: ["/other"], receiverDirectory: "/work", sender, known: true })).toEqual({
      admitted: true,
      hold: false,
    })
  })

  test("allowlist refuses a sender outside every entry", () => {
    expect(admitPeer({ mode: "allowlist", allowlist: ["/elsewhere"], receiverDirectory: "/work", sender, known: true })).toEqual({
      admitted: false,
      reason: "not-in-allowlist",
    })
  })
})

describe("peer authority paths", () => {
  test("configuration and agent instruction files are authority paths", () => {
    expect(isAuthorityPath("/repo/.hordecode/hordecode.jsonc")).toBe(true)
    expect(isAuthorityPath("/repo/AGENTS.md")).toBe(true)
    expect(isAuthorityPath("/repo/CLAUDE.md")).toBe(true)
    expect(isAuthorityPath("/repo/.opencode/agent/build.md")).toBe(true)
    expect(isAuthorityPath("/repo/.claude/settings.json")).toBe(true)
    expect(isAuthorityPath("/repo/src/index.ts")).toBe(false)
    expect(isAuthorityPath("/repo/docs/AGENTS.md.bak")).toBe(false)
  })
})

describe("peer origin", () => {
  const insertMessage = (sqlite: BunSqlite, id: string, session: string, data: unknown) =>
    sqlite
      .query(`INSERT INTO message (id,session_id,agent_id,time_created,time_updated,data) VALUES (?,?,?,?,?,?)`)
      .run(id, session, "main", 1, 1, JSON.stringify(data))
  const insertPart = (sqlite: BunSqlite, id: string, message: string, session: string, data: unknown) =>
    sqlite
      .query(`INSERT INTO part (id,message_id,session_id,time_created,time_updated,data) VALUES (?,?,?,?,?,?)`)
      .run(id, message, session, 1, 1, JSON.stringify(data))

  test("a turn answering a peer-marked user message is peer origin", () => {
    const { sqlite, db } = kit()
    insertMessage(sqlite, "msg_u1", "ses_1", { role: "user", time: { created: 1 } })
    insertPart(sqlite, "prt_u1", "msg_u1", "ses_1", { type: "text", metadata: { peer: "peer-db/1" } })
    insertMessage(sqlite, "msg_a1", "ses_1", { role: "assistant", parentID: "msg_u1", time: { created: 2 } })
    expect(isPeerOriginWith(db, "ses_1", "msg_a1")).toBe(true)
  })

  test("a turn answering a normal user message is not peer origin", () => {
    const { sqlite, db } = kit()
    insertMessage(sqlite, "msg_u2", "ses_1", { role: "user", time: { created: 3 } })
    insertPart(sqlite, "prt_u2", "msg_u2", "ses_1", { type: "text", text: "hello" })
    insertMessage(sqlite, "msg_a2", "ses_1", { role: "assistant", parentID: "msg_u2", time: { created: 4 } })
    expect(isPeerOriginWith(db, "ses_1", "msg_a2")).toBe(false)
  })

  test("falls back to the newest user message when no assistant id is given", () => {
    const { sqlite, db } = kit()
    insertMessage(sqlite, "msg_u1", "ses_1", { role: "user", time: { created: 1 } })
    insertPart(sqlite, "prt_u1", "msg_u1", "ses_1", { type: "text", metadata: { peer: "peer-db/1" } })
    insertMessage(sqlite, "msg_u2", "ses_1", { role: "user", time: { created: 5 } })
    insertPart(sqlite, "prt_u2", "msg_u2", "ses_1", { type: "text", text: "human prompt" })
    expect(isPeerOriginWith(db, "ses_1")).toBe(false)
  })

  test("does not cross session boundaries", () => {
    const { sqlite, db } = kit()
    insertMessage(sqlite, "msg_u1", "ses_1", { role: "user", time: { created: 1 } })
    insertPart(sqlite, "prt_u1", "msg_u1", "ses_1", { type: "text", metadata: { peer: "peer-db/1" } })
    insertMessage(sqlite, "msg_a1", "ses_2", { role: "assistant", parentID: "msg_u1", time: { created: 2 } })
    expect(isPeerOriginWith(db, "ses_2", "msg_a1")).toBe(false)
  })
})
