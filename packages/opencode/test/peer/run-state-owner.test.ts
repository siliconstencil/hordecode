import { Database as BunSqlite } from "bun:sqlite"
import { describe, expect, test } from "bun:test"
import { drizzle } from "drizzle-orm/bun-sqlite"
import type { Database } from "@opencode-ai/core/storage"
import { STALE_MS } from "../../src/peer/identity"
import { sweepOwnRunState } from "../../src/peer/run-state-owner"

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
  return { sqlite, db: drizzle({ client: sqlite }) as unknown as Database.TxOrDb }
}

function instance(sqlite: BunSqlite, id: string, now: number, state = "active") {
  sqlite
    .query(
      `INSERT INTO peer_instance (id,pid,directory,protocol,version,started_at,heartbeat_at,state)
       VALUES (?,?,?,?,?,?,?,?)`,
    )
    .run(id, 1, "/work", "peer-db/1", "test", now, now, state)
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
})
