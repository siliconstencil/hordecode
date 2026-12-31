delete process.env["OPENCODE_DB"]

import { Database as BunSqlite } from "bun:sqlite"
import { beforeAll, describe, expect, test } from "bun:test"
import { sql } from "drizzle-orm"
import { drizzle } from "drizzle-orm/bun-sqlite"
import { Effect, Layer, Schema } from "effect"
import { Database } from "@opencode-ai/core/storage"
import { migrateTestDatabase } from "../fixture/db"

const { MCP } = await import("@/mcp")
const { Permission } = await import("@/permission")
const { Plugin } = await import("@/plugin")
const { Truncate } = await import("@/tool/truncate")
const { ToolRegistry } = await import("@/tool/registry")
const { RuntimeFlags } = await import("@/effect/runtime-flags")
const { ProviderV2 } = await import("@opencode-ai/core/provider")
const { ModelV2 } = await import("@opencode-ai/core/model")
const { isPeerOriginWith } = await import("@/peer/origin")
const { SessionTools, PEER_BLOCKED_TOOLS, peerToolRefusal } = await import("@/session/tools")

// Security claim: turns started by another session refuse orchestration tools (supervisor,
// workflow, cron); a normal turn keeps them. The origin is read from real message/part rows, the
// same check SessionTools.resolve runs inside every registry tool's execute.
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
  const db = drizzle({ client: sqlite }) as any
  const message = (id: string, data: Record<string, unknown>, created: number) =>
    sqlite
      .query("INSERT INTO message (id, session_id, time_created, time_updated, data) VALUES (?, 'ses_1', ?, ?, ?)")
      .run(id, created, created, JSON.stringify(data))
  const part = (id: string, messageID: string, data: Record<string, unknown>) =>
    sqlite
      .query("INSERT INTO part (id, message_id, session_id, time_created, time_updated, data) VALUES (?, ?, 'ses_1', 1, 1, ?)")
      .run(id, messageID, JSON.stringify(data))
  // Peer turn: the user message is a peer drain row.
  message("msg_up", { role: "user" }, 1)
  part("prt_up", "msg_up", { type: "text", text: "from another session", metadata: { peer: "peer-db/1" } })
  message("msg_ap", { role: "assistant", parentID: "msg_up" }, 2)
  // Normal turn: a person typed the user message.
  message("msg_un", { role: "user" }, 3)
  part("prt_un", "msg_un", { type: "text", text: "hello" })
  message("msg_an", { role: "assistant", parentID: "msg_un" }, 4)
  return (assistantID: string) => () => isPeerOriginWith(db, "ses_1", assistantID)
}

describe("peer-origin orchestration refusal", () => {
  test("the blocked set is exactly supervisor, workflow and cron", () => {
    expect([...PEER_BLOCKED_TOOLS].sort()).toEqual(["cron", "supervisor", "workflow"])
  })

  for (const tool of ["supervisor", "workflow", "cron"]) {
    test(`${tool} is refused in a peer-origin turn and allowed in a normal turn`, () => {
      const origin = kit()
      const refusal = peerToolRefusal(tool, origin("msg_ap"))
      expect(refusal?.message).toBe(
        `${tool} is not available while answering a message from another session; ask the user`,
      )
      expect(peerToolRefusal(tool, origin("msg_an"))).toBeUndefined()
    })
  }

  test("other tools are never refused and skip the origin lookup", () => {
    let calls = 0
    expect(peerToolRefusal("read", () => (calls++, true))).toBeUndefined()
    expect(peerToolRefusal("bash", () => (calls++, true))).toBeUndefined()
    expect(calls).toBe(0)
  })
})

// Call-site proof: SessionTools.resolve wraps every registry tool's execute with the refusal. A
// peer-origin turn (assistant message answering a peer drain row in the shared test DB) never reaches
// supervisor, workflow or cron; a normal turn does.
describe("peer-origin refusal through SessionTools.resolve", () => {
  beforeAll(async () => {
    await migrateTestDatabase()
  })

  let counter = 0
  const unique = (prefix: string) => `${prefix}_pbt${Date.now()}_${++counter}`

  function seedTurn(peer: boolean) {
    const sessionID = unique("ses")
    const project = unique("prj")
    const user = unique("msg")
    const assistant = unique("msg")
    const part = peer
      ? { type: "text", text: "from another session", metadata: { peer: "peer-db/1" } }
      : { type: "text", text: "hello" }
    Database.use((db) => {
      db.run(sql`INSERT INTO project (id,worktree,sandboxes,time_created,time_updated) VALUES (${project},'/w','[]',1,1)`)
      db.run(
        sql`INSERT INTO session (id,project_id,slug,directory,title,version,time_created,time_updated) VALUES (${sessionID},${project},${sessionID},'/w','t','test',1,1)`,
      )
      db.run(
        sql`INSERT INTO message (id,session_id,time_created,time_updated,data) VALUES (${user},${sessionID},1,1,'{"role":"user"}')`,
      )
      db.run(
        sql`INSERT INTO part (id,message_id,session_id,time_created,time_updated,data) VALUES (${unique("prt")},${user},${sessionID},1,1,${JSON.stringify(part)})`,
      )
      db.run(
        sql`INSERT INTO message (id,session_id,time_created,time_updated,data) VALUES (${assistant},${sessionID},2,2,${JSON.stringify({ role: "assistant", parentID: user })})`,
      )
    })
    return { sessionID, assistant }
  }

  async function run(peer: boolean, toolIDs: string[]) {
    const { sessionID, assistant } = seedTurn(peer)
    const calls: string[] = []
    const registry = toolIDs.map((id) => ({
      id,
      description: id,
      parameters: Schema.Struct({}),
      jsonSchema: { type: "object", properties: {} },
      execute: () =>
        Effect.sync(() => {
          calls.push(id)
          return { title: id, metadata: {}, output: `${id} ran` }
        }),
    }))
    const layer = Layer.mergeAll(
      Layer.succeed(
        Plugin.Service,
        Plugin.Service.of({
          init: () => Effect.void,
          list: () => Effect.succeed([]),
          trigger: (_name: string, _input: unknown, output: unknown) => Effect.succeed(output),
          reloadFileHooks: () => Effect.void,
        } as never),
      ),
      Layer.succeed(
        Permission.Service,
        Permission.Service.of({ ask: () => Effect.void, reply: () => Effect.void, list: () => Effect.succeed([]) } as never),
      ),
      Layer.succeed(MCP.Service, MCP.Service.of({ tools: () => Effect.succeed({}), clients: () => Effect.succeed({}) } as never)),
      Layer.succeed(
        Truncate.Service,
        Truncate.Service.of({ output: (text: string) => Effect.succeed({ content: text, truncated: false }) } as never),
      ),
      RuntimeFlags.layer(),
      Layer.succeed(
        ToolRegistry.Service,
        ToolRegistry.Service.of({
          ids: () => Effect.succeed(toolIDs),
          all: () => Effect.succeed([]),
          named: () => Effect.die("unused"),
          reload: () => Effect.void,
          tools: () => Effect.succeed(registry),
        } as never),
      ),
    )
    const tools = await Effect.runPromise(
      SessionTools.resolve({
        agent: { name: "build", mode: "primary", options: {}, permission: [] } as never,
        model: { providerID: ProviderV2.ID.make("test"), api: { id: ModelV2.ID.make("test-model") } } as never,
        session: { id: sessionID, permission: [] } as never,
        processor: {
          message: { id: assistant, sessionID, role: "assistant" },
          updateToolCall: () => Effect.void,
          completeToolCall: () => Effect.void,
        } as never,
        bypassAgentCheck: false,
        messages: [],
        promptOps: {} as never,
      } as never).pipe(Effect.provide(layer)),
    )
    const opts = { toolCallId: "call", abortSignal: new AbortController().signal, messages: [] }
    const results: Record<string, { ok: boolean; error?: string }> = {}
    for (const id of toolIDs) {
      try {
        await (tools[id] as any).execute({}, opts)
        results[id] = { ok: true }
      } catch (error) {
        results[id] = { ok: false, error: String(error) }
      }
    }
    return { calls, results }
  }

  const blocked = ["supervisor", "workflow", "cron"]

  test("a peer-origin turn refuses supervisor, workflow and cron before they run; read still runs", async () => {
    const { calls, results } = await run(true, [...blocked, "read"])
    for (const id of blocked) {
      expect(results[id].ok).toBe(false)
      expect(results[id].error).toContain(`${id} is not available while answering a message from another session`)
    }
    expect(calls).toEqual(["read"])
  })

  test("a normal turn runs supervisor, workflow and cron", async () => {
    const { calls, results } = await run(false, [...blocked, "read"])
    for (const id of [...blocked, "read"]) expect(results[id].ok).toBe(true)
    expect(calls).toEqual([...blocked, "read"])
  })
})
