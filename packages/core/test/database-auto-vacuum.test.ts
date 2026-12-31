import { describe, expect, test } from "bun:test"
import { Database as Sqlite } from "bun:sqlite"
import path from "path"
import { Effect } from "effect"
import { EffectDrizzleSqlite } from "@opencode-ai/effect-drizzle-sqlite"
import { sql } from "drizzle-orm"
import { layer as sqliteLayer } from "#sqlite"
import { init } from "#db"
import { tmpdir } from "./fixture/tmpdir"

const mode = (file: string) => {
  const db = new Sqlite(file, { readonly: true })
  try {
    return (db.query("PRAGMA auto_vacuum").get() as { auto_vacuum: number }).auto_vacuum
  } finally {
    db.close()
  }
}

const openEffect = (file: string) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const db = yield* EffectDrizzleSqlite.makeWithDefaults()
      yield* db.run(sql`CREATE TABLE IF NOT EXISTS t (x text)`)
      yield* db.run(sql`INSERT INTO t VALUES ('a')`)
    }).pipe(Effect.provide(sqliteLayer({ filename: file })), Effect.scoped) as Effect.Effect<void, unknown, never>,
  )

describe("new databases use incremental auto_vacuum", () => {
  test("effect sqlite layer: a new file is INCREMENTAL (2)", async () => {
    await using tmp = await tmpdir()
    const file = path.join(tmp.path, "new.sqlite")
    await openEffect(file)
    expect(mode(file)).toBe(2)
  })

  test("effect sqlite layer: an existing non-empty NONE file is left alone", async () => {
    await using tmp = await tmpdir()
    const file = path.join(tmp.path, "old.sqlite")
    const old = new Sqlite(file, { create: true })
    old.run("CREATE TABLE t (x text)")
    old.close()
    expect(mode(file)).toBe(0)
    await openEffect(file)
    expect(mode(file)).toBe(0)
  })

  test("storage init: a new file is INCREMENTAL (2)", async () => {
    await using tmp = await tmpdir()
    const file = path.join(tmp.path, "storage.sqlite")
    const db = init(file)
    try {
      db.run("PRAGMA journal_mode = WAL")
      db.run("CREATE TABLE t (x text)")
    } finally {
      db.$client.close()
    }
    expect(mode(file)).toBe(2)
  })
})
