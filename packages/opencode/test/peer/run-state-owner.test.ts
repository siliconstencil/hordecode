import { Database as BunSqlite } from "bun:sqlite"
import { describe, expect, test } from "bun:test"
import { drizzle } from "drizzle-orm/bun-sqlite"
import type { Database } from "@opencode-ai/core/storage"
import { STALE_MS } from "../../src/peer/identity"
import { INTERRUPTED_SHELL_TEXT, INTERRUPTED_TEXT, recordPeerSession, sweepOwnRunState } from "../../src/peer/run-state-owner"

// Two instances on one data home: an instance must remove only its own rows.
// The pre-fix layer build deleted every session_run_state row, so the second
// instance wiped the first instance's running markers (XH2/XH3 F-04).
function kit() {
  const sqlite = new BunSqlite(":memory:")
  sqlite.exec(`CREATE TABLE peer_instance (
    id text PRIMARY KEY, pid integer NOT NULL, directory text NOT NULL,
    protocol text NOT NULL, version text NOT NULL, started_at integer NOT NULL,
    heartbeat_at integer NOT NULL, state text NOT NULL
  )`)
  sqlite.exec(`CREATE TABLE session_run_state (
    session_id text NOT NULL, agent_id text NOT NULL, status text NOT NULL,
    owner text NOT NULL DEFAULT '', time_created integer NOT NULL,
    time_updated integer NOT NULL, PRIMARY KEY (session_id, agent_id)
  )`)
  sqlite.exec(`CREATE TABLE supervisor_registry (
    session_id text NOT NULL, supervisor_id text NOT NULL, mode text NOT NULL,
    parent_supervisor_id text, status text NOT NULL, last_outcome text,
    lifecycle text NOT NULL DEFAULT 'ephemeral', agent text NOT NULL DEFAULT 'general',
    description text NOT NULL DEFAULT '', context_mode text NOT NULL DEFAULT 'full',
    context_watermark text, background integer NOT NULL DEFAULT 1, tools text,
    last_turn_time integer NOT NULL DEFAULT 0, turn_count integer NOT NULL DEFAULT 0,
    last_activity_time integer, last_error text, instance_id text NOT NULL DEFAULT '',
    time_completed integer, time_created integer NOT NULL DEFAULT 0,
    time_updated integer NOT NULL DEFAULT 0, PRIMARY KEY (session_id, supervisor_id)
  )`)
  sqlite.exec(`CREATE TABLE session (id text PRIMARY KEY, parent_id text)`)
  sqlite.exec(`CREATE TABLE message (
    id text PRIMARY KEY, session_id text NOT NULL, agent_id text NOT NULL DEFAULT 'main',
    time_created integer NOT NULL DEFAULT 0, time_updated integer NOT NULL DEFAULT 0, data text NOT NULL
  )`)
  sqlite.exec(`CREATE TABLE part (
    id text PRIMARY KEY, message_id text NOT NULL, session_id text NOT NULL,
    time_created integer NOT NULL DEFAULT 0, time_updated integer NOT NULL DEFAULT 0, data text NOT NULL
  )`)
  return { sqlite, db: drizzle({ client: sqlite }) as unknown as Database.TxOrDb }
}

function deadPid() {
  const child = Bun.spawnSync(["true"])
  return child.pid
}

function instance(sqlite: BunSqlite, id: string, now: number, state = "active", pid = 1) {
  sqlite
    .query(
      `INSERT INTO peer_instance (id,pid,directory,protocol,version,started_at,heartbeat_at,state)
       VALUES (?,?,?,?,?,?,?,?)`,
    )
    .run(id, pid, "/work", "peer-db/1", "test", now, now, state)
}

function marker(sqlite: BunSqlite, session: string, owner: string, now: number) {
  sqlite
    .query(
      `INSERT INTO session_run_state (session_id,agent_id,status,owner,time_created,time_updated)
       VALUES (?,?,?,?,?,?)`,
    )
    .run(session, "main", "running", owner, now, now)
}

describe("run-state owner sweep", () => {
  test("a live peer instance keeps its running markers", () => {
    const { sqlite, db } = kit()
    const now = 1_000_000
    instance(sqlite, "A", now)
    instance(sqlite, "B", now)
    marker(sqlite, "ses_a", "A", now)

    const swept = sweepOwnRunState(db, "B", now)

    expect(swept).toEqual([])
    expect(sqlite.query(`SELECT session_id, owner FROM session_run_state`).all()).toEqual([
      { session_id: "ses_a", owner: "A" },
    ])
  })

  test("a dead owner's rows are swept and the session id is returned", () => {
    const { sqlite, db } = kit()
    const now = 1_000_000
    instance(sqlite, "A", now)
    instance(sqlite, "B", now)
    marker(sqlite, "ses_dead", "C", now)

    const swept = sweepOwnRunState(db, "B", now)

    expect(swept).toEqual(["ses_dead"])
    expect(sqlite.query(`SELECT count(*) AS n FROM session_run_state`).get()).toEqual({ n: 0 })
  })

  test("an owner whose heartbeat is older than the stale window is swept", () => {
    const { sqlite, db } = kit()
    const now = 1_000_000
    instance(sqlite, "A", now - STALE_MS - 1)
    instance(sqlite, "B", now)
    marker(sqlite, "ses_stale", "A", now)

    const swept = sweepOwnRunState(db, "B", now)

    expect(swept).toEqual(["ses_stale"])
    expect(sqlite.query(`SELECT count(*) AS n FROM session_run_state`).get()).toEqual({ n: 0 })
  })

  test("rows this process left from a previous layer are removed", () => {
    const { sqlite, db } = kit()
    const now = 1_000_000
    instance(sqlite, "B", now)
    marker(sqlite, "ses_own", "B", now)

    const swept = sweepOwnRunState(db, "B", now)

    expect(swept).toEqual(["ses_own"])
    expect(sqlite.query(`SELECT count(*) AS n FROM session_run_state`).get()).toEqual({ n: 0 })
  })

  // A killed process leaves a fresh heartbeat; its vanished pid must settle the rows at once.
  test("a killed owner with a fresh heartbeat is swept at once and its subagent rows are settled", () => {
    const { sqlite, db } = kit()
    const now = 1_000_000
    instance(sqlite, "A", now, "active", deadPid())
    instance(sqlite, "B", now)
    marker(sqlite, "ses_child", "A", now)
    sqlite
      .query(
        `INSERT INTO supervisor_registry (session_id,supervisor_id,mode,status,agent,time_created,time_updated)
         VALUES ('ses_child','general-1','subagent','running','general',?,?)`,
      )
      .run(now, now)

    const swept = sweepOwnRunState(db, "B", now)

    expect(swept).toEqual(["ses_child"])
    expect(sqlite.query(`SELECT count(*) AS n FROM session_run_state`).get()).toEqual({ n: 0 })
    const row = sqlite.query(`SELECT status,last_outcome,last_error,time_completed FROM supervisor_registry`).get() as any
    expect(row.status).toBe("idle")
    expect(row.last_outcome).toBe("failure")
    expect(row.last_error).toContain("general-1")
    expect(row.last_error).toStartWith("orphaned: owner process exited")
    expect(row.time_completed).toBe(now)
  })

  test("a live owner keeps its markers and its subagent rows", () => {
    const { sqlite, db } = kit()
    const now = 1_000_000
    instance(sqlite, "A", now, "active", process.pid)
    instance(sqlite, "B", now)
    marker(sqlite, "ses_child", "A", now)
    sqlite
      .query(
        `INSERT INTO supervisor_registry (session_id,supervisor_id,mode,status,agent,time_created,time_updated)
         VALUES ('ses_child','general-1','subagent','running','general',?,?)`,
      )
      .run(now, now)

    expect(sweepOwnRunState(db, "B", now)).toEqual([])
    expect(sqlite.query(`SELECT status FROM supervisor_registry`).get()).toEqual({ status: "running" })
    expect(sqlite.query(`SELECT count(*) AS n FROM session_run_state`).get()).toEqual({ n: 1 })
  })

  // A hard-killed run left tool parts running (live spinner after restart),
  // and a child session's parts were never settled.
  test("a hard-killed owner's running tool parts and open assistant messages settle at startup", async () => {
    const { sqlite, db } = kit()
    const now = 1_000_000
    // A real owner process, killed with SIGKILL mid-call.
    const owner = Bun.spawn(["sleep", "30"])
    instance(sqlite, "A", now, "active", owner.pid)
    instance(sqlite, "B", now)
    owner.kill(9)
    await owner.exited
    for (const [session, parent] of [["ses_root", null], ["ses_kid", "ses_root"]] as const) {
      sqlite.query(`INSERT INTO session (id,parent_id) VALUES (?,?)`).run(session, parent)
      marker(sqlite, session, "A", now)
      sqlite
        .query(`INSERT INTO message (id,session_id,data) VALUES (?,?,?)`)
        .run(`msg_${session}`, session, JSON.stringify({ role: "assistant", time: { created: 5 } }))
      sqlite
        .query(`INSERT INTO message (id,session_id,data) VALUES (?,?,?)`)
        .run(`msg_done_${session}`, session, JSON.stringify({ role: "assistant", time: { created: 1, completed: 2 } }))
      sqlite
        .query(`INSERT INTO part (id,message_id,session_id,data) VALUES (?,?,?,?)`)
        .run(
          `prt_${session}`,
          `msg_${session}`,
          session,
          JSON.stringify({ type: "tool", tool: "bash", callID: "c1", state: { status: "running", input: { command: "sleep 60" }, metadata: { output: "" }, time: { start: 7 } } }),
        )
      sqlite
        .query(`INSERT INTO part (id,message_id,session_id,data) VALUES (?,?,?,?)`)
        .run(
          `prt_ok_${session}`,
          `msg_${session}`,
          session,
          JSON.stringify({ type: "tool", tool: "read", callID: "c0", state: { status: "completed", input: {}, output: "x", time: { start: 1, end: 2 } } }),
        )
    }

    const swept = sweepOwnRunState(db, "B", now)

    expect(swept.sort()).toEqual(["ses_kid", "ses_root"])
    for (const session of ["ses_root", "ses_kid"]) {
      const part = JSON.parse((sqlite.query(`SELECT data FROM part WHERE id = ?`).get(`prt_${session}`) as any).data)
      expect(part.state.status).toBe("error")
      // R10: a shell command outlives a hard kill, so the text does not say it ended.
      expect(part.state.error).toBe(INTERRUPTED_SHELL_TEXT)
      expect(part.state.metadata.interrupted).toBe(true)
      // K1: the empty streaming output is dropped so the model gets the error text
      expect("output" in part.state.metadata).toBe(false)
      expect(part.state.time).toEqual({ start: 7, end: now })
      expect(part.state.input).toEqual({ command: "sleep 60" })
      const ok = JSON.parse((sqlite.query(`SELECT data FROM part WHERE id = ?`).get(`prt_ok_${session}`) as any).data)
      expect(ok.state.status).toBe("completed")
      const msg = JSON.parse((sqlite.query(`SELECT data FROM message WHERE id = ?`).get(`msg_${session}`) as any).data)
      expect(msg.time).toEqual({ created: 5, completed: now })
      expect(msg.error).toEqual({ name: "MessageAbortedError", data: { message: INTERRUPTED_TEXT } })
      const done = JSON.parse((sqlite.query(`SELECT data FROM message WHERE id = ?`).get(`msg_done_${session}`) as any).data)
      expect(done.time.completed).toBe(2)
      expect(done.error).toBeUndefined()
    }
  })

  test("a live owner's running tool parts are not touched", () => {
    const { sqlite, db } = kit()
    const now = 1_000_000
    instance(sqlite, "A", now, "active", process.pid)
    instance(sqlite, "B", now)
    marker(sqlite, "ses_live", "A", now)
    sqlite
      .query(`INSERT INTO part (id,message_id,session_id,data) VALUES ('p','m','ses_live',?)`)
      .run(JSON.stringify({ type: "tool", state: { status: "running", input: {}, time: { start: 1 } } }))
    sqlite
      .query(`INSERT INTO message (id,session_id,data) VALUES ('m','ses_live',?)`)
      .run(JSON.stringify({ role: "assistant", time: { created: 1 } }))

    expect(sweepOwnRunState(db, "B", now)).toEqual([])
    expect(JSON.parse((sqlite.query(`SELECT data FROM part`).get() as any).data).state.status).toBe("running")
    expect(JSON.parse((sqlite.query(`SELECT data FROM message`).get() as any).data).time.completed).toBeUndefined()
  })

  test("a session another live process still runs is not settled even if a dead owner also left a row", () => {
    const { sqlite, db } = kit()
    const now = 1_000_000
    instance(sqlite, "A", now, "active", process.pid)
    instance(sqlite, "B", now)
    marker(sqlite, "ses_x", "C", now)
    sqlite
      .query(`INSERT INTO session_run_state (session_id,agent_id,status,owner,time_created,time_updated) VALUES ('ses_x','general-1','running','A',?,?)`)
      .run(now, now)
    sqlite
      .query(`INSERT INTO part (id,message_id,session_id,data) VALUES ('p','m','ses_x',?)`)
      .run(JSON.stringify({ type: "tool", state: { status: "running", input: {}, time: { start: 1 } } }))

    sweepOwnRunState(db, "B", now)
    expect(JSON.parse((sqlite.query(`SELECT data FROM part`).get() as any).data).state.status).toBe("running")
  })

  // A child session's create-time "main" row stayed pending after its process exited.
  test("a child session's never-started main row settles once stale and unowned", () => {
    const { sqlite, db } = kit()
    const now = 10_000_000
    instance(sqlite, "B", now)
    instance(sqlite, "A", now, "active", process.pid)
    const reg = (session: string, sup: string, status: string, updated: number, turns = 0) =>
      sqlite
        .query(
          `INSERT INTO supervisor_registry (session_id,supervisor_id,mode,status,agent,turn_count,time_created,time_updated)
           VALUES (?,?,?,?,'main',?,?,?)`,
        )
        .run(session, sup, sup === "main" ? "main" : "subagent", status, turns, updated, updated)
    sqlite.query(`INSERT INTO session (id,parent_id) VALUES ('ses_root',NULL),('ses_w','ses_root'),('ses_new','ses_root'),('ses_busy','ses_root')`).run()
    reg("ses_root", "main", "pending", now - STALE_MS - 10)
    reg("ses_w", "main", "pending", now - STALE_MS - 10)
    reg("ses_w", "checkpoint-writer-1", "idle", now - STALE_MS - 10)
    reg("ses_new", "main", "pending", now - 1000)
    reg("ses_busy", "main", "pending", now - STALE_MS - 10)
    marker(sqlite, "ses_busy", "A", now)

    sweepOwnRunState(db, "B", now)

    const status = (session: string) =>
      (sqlite.query(`SELECT status, last_outcome FROM supervisor_registry WHERE session_id = ? AND supervisor_id = 'main'`).get(session) as any)
    expect(status("ses_w")).toEqual({ status: "idle", last_outcome: "cancelled" })
    expect(status("ses_root").status).toBe("pending")
    expect(status("ses_new").status).toBe("pending")
    expect(status("ses_busy").status).toBe("pending")
  })
})

// The session -> instance record is written only when this instance advertises peer-db/1.
describe("recordPeerSession", () => {
  function db(protocol: string) {
    const sqlite = new BunSqlite(":memory:")
    sqlite.exec(`CREATE TABLE peer_instance (id text PRIMARY KEY, pid integer NOT NULL, directory text NOT NULL,
      protocol text NOT NULL, version text NOT NULL, started_at integer NOT NULL, heartbeat_at integer NOT NULL, state text NOT NULL)`)
    sqlite.exec(`CREATE TABLE session (id text PRIMARY KEY, directory text NOT NULL)`)
    sqlite.exec(`CREATE TABLE peer_session (session_id text PRIMARY KEY, instance_id text NOT NULL, directory text NOT NULL, at integer NOT NULL)`)
    sqlite.exec(`INSERT INTO peer_instance VALUES ('ins_a', 1, '/w', '${protocol}', 't', 1, 1, 'active')`)
    sqlite.exec(`INSERT INTO session VALUES ('ses_1', '/w')`)
    return { sqlite, orm: drizzle({ client: sqlite }) as unknown as Database.TxOrDb }
  }

  test("peer enabled: writes and then updates the row", () => {
    const { sqlite, orm } = db("peer-db/1")
    recordPeerSession(orm, "ses_1", "ins_a", 10)
    recordPeerSession(orm, "ses_1", "ins_a", 20)
    expect(sqlite.query("SELECT * FROM peer_session").all()).toEqual([
      { session_id: "ses_1", instance_id: "ins_a", directory: "/w", at: 20 },
    ])
  })

  test("peer disabled: writes nothing", () => {
    const { sqlite, orm } = db("none")
    recordPeerSession(orm, "ses_1", "ins_a", 10)
    expect(sqlite.query("SELECT count(*) AS n FROM peer_session").get()).toEqual({ n: 0 })
  })
})
