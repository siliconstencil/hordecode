// DBF: writes shaped like a turn (session, message, part) plus
// a spawn-shaped fork-context row, from one of two real processes on one data
// home. Prints one JSON line on success; any unhandled error exits nonzero.
import { Effect, Fiber } from "effect"
import { sql } from "drizzle-orm"
import { Database as Storage } from "@opencode-ai/core/storage"
import { Database } from "@opencode-ai/core/database/database"
import { SessionID, MessageID, PartID } from "@opencode-ai/core/session/schema"
import { waitIdle } from "@opencode-ai/core/database/writer-gate"

const [file, role, sessionsArg, partsArg, txArg, spawnArg] = process.argv.slice(2)
const sessions = Number(sessionsArg)
const parts = Number(partsArg)
const txMs = Number(txArg)
const spawn = spawnArg === "spawn"
const directory = process.env.DBF_DIRECTORY ?? process.cwd()
const now = () => Date.now()

// One immediate transaction per write, the way the legacy client writes in the product.
const write = (query: ReturnType<typeof sql>) =>
  Effect.sync(() => Storage.transaction((tx: any) => tx.run(query), { behavior: "immediate" }))

const insertSession = (info: any) =>
  write(sql`INSERT INTO session (id, project_id, slug, directory, title, version, time_created, time_updated)
            VALUES (${info.id}, ${info.projectID}, ${info.slug}, ${info.directory}, ${info.title}, ${info.version}, ${info.time.created}, ${info.time.updated})`)
const insertMessage = (info: any) =>
  write(sql`INSERT INTO message (id, session_id, agent_id, time_created, time_updated, data)
            VALUES (${info.id}, ${info.sessionID}, ${info.agent ?? "main"}, ${info.time.created}, ${now()}, ${JSON.stringify(info)})`)
const insertPart = (part: any) =>
  write(sql`INSERT INTO part (id, message_id, session_id, time_created, time_updated, data)
            VALUES (${part.id}, ${part.messageID}, ${part.sessionID}, ${now()}, ${now()}, ${JSON.stringify(part)})`)

const program = Effect.gen(function* () {
  const { db } = yield* Database.Service
  yield* db.run("CREATE TABLE IF NOT EXISTS dbf_tx (role text)")
  let maxWait = 0
  const idle = (tag: string) =>
    Effect.gen(function* () {
      const started = performance.now()
      yield* waitIdle(tag)
      maxWait = Math.max(maxWait, performance.now() - started)
    })

  yield* Effect.sync(() =>
    Storage.use((d) =>
      d.run(
        sql`INSERT OR IGNORE INTO project (id, worktree, sandboxes, time_created, time_updated)
            VALUES ('global', ${directory}, '[]', ${now()}, ${now()})`,
      ),
    ),
  )

  const holder =
    txMs > 0
      ? yield* db
          .transaction(() =>
            Effect.gen(function* () {
              yield* db.run(sql`INSERT INTO dbf_tx (role) VALUES (${role})`)
              yield* Effect.sleep(`${txMs} millis`)
            }),
          )
          .pipe(Effect.forkChild)
      : undefined
  if (holder) yield* Effect.sleep("200 millis")

  for (let s = 0; s < sessions; s++) {
    const sessionID = SessionID.descending()
    const time = { created: now(), updated: now() }
    const info = {
      id: sessionID,
      projectID: "global",
      slug: `dbf-${role}-${s}`,
      directory,
      title: `dbf-${role}-${s}`,
      version: "test",
      time,
    }
    yield* idle("dbf.session")
    yield* insertSession(info)

    const messageID = MessageID.ascending()
    const message = {
      id: messageID,
      sessionID,
      role: "user",
      agent: "build",
      model: { providerID: "test", modelID: "test" },
      time,
    }
    yield* idle("dbf.message")
    yield* insertMessage(message)

    for (let p = 0; p < parts; p++) {
      const part = {
        id: PartID.ascending(),
        messageID,
        sessionID,
        type: "text",
        text: `${role}-${s}-${p}`,
      }
      yield* idle("dbf.part")
      yield* insertPart(part)
    }
  }

  if (spawn) {
    const sessionID = SessionID.descending()
    const time = { created: now(), updated: now() }
    const info = {
      id: sessionID,
      projectID: "global",
      slug: `dbf-spawn`,
      directory,
      title: "dbf-spawn",
      version: "test",
      time,
    }
    yield* idle("dbf.spawn")
    yield* insertSession(info)
    const body = "x".repeat(512 * 1024)
    yield* Effect.sync(() =>
      Storage.transaction((tx: any) =>
        tx.run(
          sql`INSERT INTO supervisor_fork_context
              (supervisor_id, session_id, inherited_messages, time_created, time_updated)
              VALUES (${`dbf-spawn-${role}`}, ${sessionID}, ${body}, ${now()}, ${now()})`,
        ),
      ),
    )
  }

  if (holder) yield* Fiber.join(holder)
  return { ok: true, role, sessions: sessions + (spawn ? 1 : 0), parts, maxWait }
})

Effect.runPromise(program.pipe(Effect.provide(Database.layerFromPath(file)))).then(
  (result) => {
    process.stdout.write(JSON.stringify(result) + "\n")
    process.exit(0)
  },
  (error) => {
    process.stderr.write(String(error?.stack ?? error) + "\n")
    process.exit(1)
  },
)
