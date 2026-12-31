// peer_send resolves the receiver from the session; a peer-triggered reply still asks the human.
import { beforeAll, beforeEach, describe, expect, test } from "bun:test"
import { sql } from "drizzle-orm"
import { Effect, Layer } from "effect"
import { Database } from "@opencode-ai/core/storage"
import { migrateTestDatabase } from "../fixture/db"
import { Config } from "../../src/config/config"
import { PeerMessage } from "../../src/peer/message"
import type { SessionResolution } from "../../src/peer/message"
import { PeerListTool, PeerSendTool } from "../../src/tool/peer"
import { MessageID, SessionID } from "../../src/session/schema"
import type { Context } from "../../src/tool/tool"
import { Truncate } from "../../src/tool/truncate"
import { Agent } from "../../src/agent/agent"

let resolution: SessionResolution = { ok: true, instanceId: "ins_b", via: "owner" }
let sent: { receiverInstanceId: string; receiverSessionId: string; replyTo?: string }[] = []

const layer = Layer.mergeAll(
  Layer.mock(PeerMessage.Service, {
    resolveSession: () => Effect.succeed(resolution),
    send: (input: PeerMessage.SendInput) =>
      Effect.sync(() => {
        sent.push(input)
        return {
          id: "row1",
          messageId: input.messageId,
          state: "queued",
          duplicate: false,
          receiverInstanceId: input.receiverInstanceId,
          receiverSessionId: input.receiverSessionId,
          expiresAt: 1,
        }
      }),
    listPeerSessions: () =>
      Effect.succeed([
        {
          id: "ins_b",
          pid: 42,
          directory: "/work",
          version: "t",
          startedAt: 1,
          heartbeatAt: 1,
          state: "active",
          stale: false,
          sessions: [{ id: "ses_b", title: "review", at: 1 }],
        },
      ]),
  } as unknown as PeerMessage.Interface),
  Layer.mock(Truncate.Service, {
    output: (text: string) => Effect.succeed({ content: text, truncated: false } as const),
  }),
  Layer.mock(Agent.Service, {
    get: () => Effect.succeed({ name: "main" } as unknown as Agent.Info),
  }),
  Layer.mock(Config.Service, { get: () => Effect.succeed({ peer: { enabled: true } } as never) }),
)

let counter = 0
const unique = (prefix: string) => `${prefix}_pt${Date.now()}_${++counter}`

// A session whose newest user message is a delivered peer message, and the assistant message answering it.
function peerTurn() {
  const session = unique("ses")
  const project = unique("prj")
  const user = unique("msg")
  const assistant = unique("msg")
  Database.use((db) => {
    db.run(sql`INSERT INTO project (id,worktree,sandboxes,time_created,time_updated) VALUES (${project},'/w','[]',1,1)`)
    db.run(
      sql`INSERT INTO session (id,project_id,slug,directory,title,version,time_created,time_updated) VALUES (${session},${project},${session},'/w','t','test',1,1)`,
    )
    db.run(
      sql`INSERT INTO message (id,session_id,time_created,time_updated,data) VALUES (${user},${session},10,10,'{"role":"user"}')`,
    )
    db.run(
      sql`INSERT INTO part (id,message_id,session_id,time_created,time_updated,data) VALUES (${unique("prt")},${user},${session},10,10,${JSON.stringify({ type: "text", synthetic: true, text: "x", metadata: { peer: "peer-db/1" } })})`,
    )
    db.run(
      sql`INSERT INTO message (id,session_id,time_created,time_updated,data) VALUES (${assistant},${session},20,20,${JSON.stringify({ role: "assistant", parentID: user })})`,
    )
  })
  return { session, assistant }
}

function ctx(input: { session?: string; message?: string; ask?: Context["ask"] } = {}): Context {
  return {
    sessionID: SessionID.make(input.session ?? "ses_a"),
    messageID: (input.message ?? MessageID.ascending()) as MessageID,
    agent: "main",
    abort: new AbortController().signal,
    messages: [],
    metadata: () => Effect.void,
    ask: input.ask ?? (() => Effect.void),
  }
}

const exec = (args: Record<string, unknown>, context: Context) =>
  Effect.runPromise(
    Effect.gen(function* () {
      const info = yield* PeerSendTool
      const def = yield* info.init()
      return yield* def.execute(args as never, context)
    }).pipe(Effect.provide(layer)) as Effect.Effect<any, never, never>,
  )

beforeAll(() => migrateTestDatabase())
beforeEach(() => {
  resolution = { ok: true, instanceId: "ins_b", via: "owner" }
  sent = []
})

describe("peer_send addressing", () => {
  test("resolves the receiver instance from the session when to_instance is omitted", async () => {
    const result = await exec({ session: "ses_b", message: "hi" }, ctx())
    expect(result.title).toBe("peer_send queued")
    expect(sent).toEqual([expect.objectContaining({ receiverInstanceId: "ins_b", receiverSessionId: "ses_b" })])
  })

  test("refuses the sender's own session even with to_instance set and sends nothing", async () => {
    const result = await exec({ session: "ses_a", to_instance: "ins_b", message: "hi" }, ctx())
    expect(result.title).toBe("peer_send refused")
    expect(result.output).toContain("self-session")
    expect(sent).toEqual([])
  })

  test("an ambiguous session lists the candidates in the output and sends nothing", async () => {
    resolution = {
      ok: false,
      reason: "ambiguous",
      candidates: [
        { id: "ins_b", pid: 1, directory: "/work", version: "t", startedAt: 1, heartbeatAt: 1, state: "active", stale: false },
        { id: "ins_c", pid: 2, directory: "/work", version: "t", startedAt: 1, heartbeatAt: 1, state: "active", stale: false },
      ],
    }
    const result = await exec({ session: "ses_b", message: "hi" }, ctx())
    expect(result.output).toContain("ins_b")
    expect(result.output).toContain("ins_c")
    expect(result.output).toContain("peer_list")
    expect(sent).toEqual([])
  })

  test("a reply from a peer-triggered turn asks the human with the resolved receiver; a denial queues nothing", async () => {
    const turn = peerTurn()
    const asks: { patterns: readonly string[] }[] = []
    await exec(
      { session: "ses_a", message: "4", reply_to: "q1" },
      ctx({ session: turn.session, message: turn.assistant, ask: (input) => Effect.sync(() => void asks.push(input)) }),
    )
    expect(asks.map((ask) => ask.patterns)).toEqual([["ins_b"]])
    expect(sent).toEqual([expect.objectContaining({ receiverSessionId: "ses_a", replyTo: "q1" })])

    sent = []
    const denied = await Effect.runPromiseExit(
      Effect.gen(function* () {
        const info = yield* PeerSendTool
        const def = yield* info.init()
        return yield* def.execute(
          { session: "ses_a", message: "4" } as never,
          ctx({ session: turn.session, message: turn.assistant, ask: () => Effect.die(new Error("denied")) }),
        )
      }).pipe(Effect.provide(layer)) as Effect.Effect<any, never, never>,
    )
    expect(denied._tag).toBe("Failure")
    expect(sent).toEqual([])
  })
})

describe("peer_list", () => {
  test("shows this instance, each peer's liveness and its sessions", async () => {
    const result = await Effect.runPromise(
      Effect.gen(function* () {
        const info = yield* PeerListTool
        const def = yield* info.init()
        return yield* def.execute({} as never, ctx())
      }).pipe(Effect.provide(layer)) as Effect.Effect<any, never, never>,
    )
    expect(result.output).toContain("this instance:")
    expect(result.output).toContain("ins_b pid 42 live /work")
    expect(result.output).toContain("ses_b -- review")
  })
})

// With peer.accept unset, peer_list printed only "no admitted peer instances".
describe("emptyPeerListLine", () => {
  test("names peer.accept when it is unset or off", async () => {
    const { emptyPeerListLine } = await import("../../src/tool/peer")
    expect(emptyPeerListLine(undefined)).toContain("peer.accept")
    expect(emptyPeerListLine("off")).toContain("same-directory or allowlist")
    expect(emptyPeerListLine("same-directory")).toBe("no admitted peer instances")
  })
})
