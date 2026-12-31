import { describe, expect, test } from "bun:test"
import { Database as Sqlite } from "bun:sqlite"
import { drizzle } from "drizzle-orm/bun-sqlite"
import { readStuckEvidenceWith, type StuckEvidenceInput } from "../src/stuck-evidence"

// Private in-memory database: never touches the shared test DB.
let client: Sqlite
let db: ReturnType<typeof drizzle>
const readStuckEvidence = (i: StuckEvidenceInput) => readStuckEvidenceWith(db as any, i)

const now = 10_000_000
const cutoff = now - 300_000

function setup() {
  client = new Sqlite(":memory:")
  db = drizzle({ client })
  client.run(`CREATE TABLE part (id text, session_id text, data text)`)
  client.run(`CREATE TABLE message (id text, session_id text, data text)`)
  client.run(`CREATE TABLE session (id text, parent_id text)`)
  client.run(`CREATE TABLE supervisor_registry (session_id text, status text, instance_id text, last_activity_time integer, last_turn_time integer)`)
}
const ins = (sqlText: string, ...args: unknown[]) => client.query(sqlText).run(...(args as any[]))
const toolPart = (sid: string, tool: string, status: string, start: number) =>
  ins(`INSERT INTO part VALUES (?, ?, ?)`, crypto.randomUUID(), sid, JSON.stringify({ type: "tool", tool, state: { status, time: { start } } }))

describe("readStuckEvidence", () => {
  test("running bash is reported with its age; completed bash is not", () => {
    setup()
    toolPart("p", "bash", "running", now - 720_000)
    toolPart("q", "bash", "completed", now - 720_000)
    const e = readStuckEvidence({ sessionID: "p", instanceID: "i", owned: true, now, cutoff })
    expect(e.tool).toEqual({ name: "bash", ageMs: 720_000, deadlineMs: 120_000 })
    expect(readStuckEvidence({ sessionID: "q", instanceID: "i", owned: true, now, cutoff }).tool).toBeUndefined()
  })
  test("foreign row gets no evidence", () => {
    setup()
    toolPart("p", "bash", "running", now - 1000)
    expect(readStuckEvidence({ sessionID: "p", instanceID: "i", owned: false, now, cutoff }).tool).toBeUndefined()
  })
  test("incomplete assistant message counts as model in flight", () => {
    setup()
    ins(`INSERT INTO message VALUES ('m','p',?)`, JSON.stringify({ role: "assistant", time: { created: now - 400_000 } }))
    expect(readStuckEvidence({ sessionID: "p", instanceID: "i", owned: true, now, cutoff }).modelAgeMs).toBe(400_000)
  })
  test("older unfinished message behind a finished one is ignored", () => {
    setup()
    ins(`INSERT INTO message VALUES ('m1','p',?)`, JSON.stringify({ role: "assistant", time: { created: now - 400_000 } }))
    ins(`INSERT INTO message VALUES ('m2','p',?)`, JSON.stringify({ role: "assistant", time: { created: now - 300_000, completed: now - 290_000 } }))
    expect(readStuckEvidence({ sessionID: "p", instanceID: "i", owned: true, now, cutoff }).modelAgeMs).toBeUndefined()
  })
  test("live children: active one counts, silent one without tool does not, silent one with running tool does", () => {
    setup()
    for (const c of ["c1", "c2", "c3"]) ins(`INSERT INTO session VALUES (?, 'p')`, c)
    ins(`INSERT INTO supervisor_registry VALUES ('c1','running','i',?,?)`, now - 10_000, now - 900_000)
    ins(`INSERT INTO supervisor_registry VALUES ('c2','running','i',?,?)`, now - 900_000, now - 900_000)
    ins(`INSERT INTO supervisor_registry VALUES ('c3','running','i',?,?)`, now - 900_000, now - 900_000)
    toolPart("c3", "bash", "running", now - 800_000)
    expect(readStuckEvidence({ sessionID: "p", instanceID: "i", owned: true, now, cutoff }).liveChildren).toBe(2)
  })
})
