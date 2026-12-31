import { describe, expect, test } from "bun:test"
import { Database } from "bun:sqlite"
import { Effect } from "effect"
import oldMigration from "../src/database/migration/20261123010723_xh_peer_message_audit"
import migration from "../src/database/migration/20261222065221_peer_message_sender_key"

const tx = (db: Database) => ({ run: (sql: string) => Effect.sync(() => void db.run(sql)) }) as never

describe("peer_message sender_key migration", () => {
  test("upgrades the previous schema, backfills old rows and keys dedup on sender_key", async () => {
    const db = new Database(":memory:")
    await Effect.runPromise(oldMigration.up(tx(db)))
    const insert = (id: string, instance: string) =>
      db.run(
        `INSERT INTO peer_message (id,message_id,receiver_session_id,receiver_instance_id,receiver_directory,sender_instance_id,sender_directory,body,state,expires_at,created_at) VALUES ('${id}','m1','ses_b','B','/w','${instance}','/w','x','queued',1,1)`,
      )
    insert("r1", "A1")
    insert("r2", "A2")
    await Effect.runPromise(migration.up(tx(db)))
    const rows = db.query("SELECT id, sender_key FROM peer_message ORDER BY id").all()
    expect(rows).toEqual([
      { id: "r1", sender_key: "inst:A1" },
      { id: "r2", sender_key: "inst:A2" },
    ])
    const add = (id: string, key: string) =>
      db.run(
        `INSERT INTO peer_message (id,message_id,receiver_session_id,receiver_instance_id,receiver_directory,sender_instance_id,sender_directory,sender_key,body,state,expires_at,created_at) VALUES ('${id}','m1','ses_b','B','/w','X','/w','${key}','x','queued',1,1)`,
      )
    add("r3", "ses:s1")
    expect(() => add("r4", "ses:s1")).toThrow()
    add("r5", "ses:s2")
  })
})
