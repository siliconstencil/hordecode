import { PermissionV1 } from "@opencode-ai/core/v1/permission"
import { beforeAll, describe, expect, test } from "bun:test"
import { migrateTestDatabase } from "../fixture/db"
import { Effect, Exit, Fiber, Layer } from "effect"
import { sql } from "drizzle-orm"
import path from "path"
import { Database } from "@opencode-ai/core/storage"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { peerProvenance } from "@opencode-ai/inbox/inbox"
import { EventV2Bridge } from "../../src/event-v2-bridge"
import { Permission } from "../../src/permission"
import { InstanceBootstrap } from "../../src/project/bootstrap"
import { InstanceStore } from "../../src/project/instance-store"
import { PeerExchange } from "../../src/peer/exchange"
import { isDetachedPeer, isPeerOrigin } from "../../src/peer/origin"
import { PeerRelay } from "../../src/peer/relay"
import { PeerSecrets } from "../../src/peer/secrets"
import { MessageID, SessionID } from "../../src/session/schema"
import { testEffect } from "../lib/effect"
import * as WriterGate from "@opencode-ai/core/database/writer-gate"

const env = AppNodeBuilder.build(
  LayerNode.group([Permission.node, EventV2Bridge.node, CrossSpawnSpawner.node, InstanceStore.node]),
  [
    [
      InstanceStore.bootstrapNode,
      Layer.succeed(InstanceBootstrap.Service, InstanceBootstrap.Service.of({ run: Effect.void })),
    ],
  ],
)
const it = testEffect(env)

let counter = 0
const unique = (prefix: string) => `${prefix}_pv${Date.now()}_${++counter}`

function session(parent?: string) {
  const id = unique("ses")
  const project = unique("prj")
  Database.use((db) => {
    db.run(sql`INSERT INTO project (id,worktree,sandboxes,time_created,time_updated) VALUES (${project},'/w','[]',1,1)`)
    db.run(
      sql`INSERT INTO session (id,project_id,parent_id,slug,directory,title,version,time_created,time_updated) VALUES (${id},${project},${parent ?? null},${id},'/w',${"title " + id},'test',1,1)`,
    )
  })
  return id
}

function userMessage(sessionID: string, at: number, parts: object[]) {
  const id = unique("msg")
  Database.use((db) => {
    db.run(
      sql`INSERT INTO message (id,session_id,time_created,time_updated,data) VALUES (${id},${sessionID},${at},${at},'{"role":"user"}')`,
    )
    for (const part of parts)
      db.run(
        sql`INSERT INTO part (id,message_id,session_id,time_created,time_updated,data) VALUES (${unique("prt")},${id},${sessionID},${at},${at},${JSON.stringify(part)})`,
      )
  })
  return id
}

const peerPart = { type: "text", synthetic: true, text: "x", metadata: { peer: "peer-db/1" } }

function record(input: { to: string; state?: "pending" | "running"; from?: string }) {
  return Effect.runSync(
    PeerExchange.create({
      lane: "ask",
      state: input.state ?? "running",
      fromSessionID: input.from,
      fromInstanceID: "INS_A",
      fromDirectory: "/w",
      toSessionID: input.to,
      toDirectory: "/w",
      text: "secret question",
    }),
  )
}

// PeerExchange writes go to the storage world's shared test file; migrate it (see fixture/db.ts).
beforeAll(() => migrateTestDatabase())

describe("peer secrets and policy", () => {
  test("env, key and credential files are secrets, examples and sources are not", () => {
    for (const file of [
      ".env",
      "a/.env.local",
      "prod.env",
      "deploy.key",
      "x.pem",
      "id_ed25519",
      "credentials.json",
      ".npmrc",
      "/h/.ssh/config",
    ])
      expect(PeerSecrets.isSecretPath(path.resolve("/w", file))).toBe(true)
    for (const file of [".env.example", "keys.ts", "credentials.ts", "README.md"])
      expect(PeerSecrets.isSecretPath(path.resolve("/w", file))).toBe(false)
    expect(PeerSecrets.commandNamesSecret("cat ./config/deploy.key | head")).toBe(true)
    expect(PeerSecrets.commandNamesSecret("echo hello && ls")).toBe(false)
  })

  test("unset inbound is auto for the same directory and ask for another", () => {
    expect(PeerExchange.inboundMode(undefined, "/w", "/w")).toBe("auto")
    expect(PeerExchange.inboundMode(undefined, "/other", "/w")).toBe("ask")
    expect(PeerExchange.inboundMode("deny", "/w", "/w")).toBe("deny")
  })
})

describe("peer exchange record", () => {
  test("keeps hash and length, drops the preview once the receiver answers, and the first answer wins", () => {
    const to = session()
    const row = record({ to, state: "pending" })
    expect(row.preview).toBe("secret question")
    expect(row.text_length).toBe(15)
    Effect.runSync(PeerExchange.decide(row.id, false))
    Effect.runSync(PeerExchange.decide(row.id, true))
    const after = PeerExchange.get(row.id)!
    expect(after.state).toBe("refused")
    expect(after.preview).toBeNull()
    expect(after.text_hash).toHaveLength(64)
  })

  test("the receiver's interrupt flags open exchanges only", () => {
    const to = session()
    const open = record({ to })
    const done = record({ to })
    Effect.runSync(PeerExchange.update(done.id, { state: "completed" }))
    Effect.runSync(PeerExchange.cancelFor(to))
    expect(PeerExchange.get(open.id)!.cancel_requested).toBe(1)
    expect(PeerExchange.get(done.id)!.cancel_requested).toBe(0)
  })

  test("an abandoned exchange cannot be approved afterwards", () => {
    const row = record({ to: session(), state: "pending" })
    Effect.runSync(PeerExchange.abandon(row.id, "gone"))
    Effect.runSync(PeerExchange.decide(row.id, true))
    expect(PeerExchange.get(row.id)!.state).toBe("cancelled")
  })

  test("an answering fork and its children are peer turns", () => {
    const target = session()
    const fork = session(target)
    const worker = session(fork)
    const row = record({ to: target })
    Effect.runSync(PeerExchange.update(row.id, { child_session_id: fork }))
    expect(isPeerOrigin(worker)).toBe(true)
    expect(isPeerOrigin(target)).toBe(false)
  })
})

describe("peer origin", () => {
  test("survives a compaction message and the synthetic continue after it", () => {
    const id = session()
    userMessage(id, 10, [peerPart])
    userMessage(id, 20, [{ type: "compaction", auto: true }])
    userMessage(id, 30, [{ type: "text", synthetic: true, text: "Continue" }])
    expect(isPeerOrigin(id)).toBe(true)
  })

  test("a send turn is detached, a peer_send turn is not", () => {
    const sent = session()
    userMessage(sent, 10, [{ ...peerPart, metadata: { peer: "peer-db/1", peer_lane: "send" } }])
    const delivered = session()
    userMessage(delivered, 10, [peerPart])
    expect(isDetachedPeer(sent)).toBe(true)
    expect(isDetachedPeer(delivered)).toBe(false)
  })

  test("survives a background notification and ends at the user's own message", () => {
    const id = session()
    userMessage(id, 10, [{ type: "text", text: "from me" }])
    userMessage(id, 20, [peerPart])
    userMessage(id, 30, [{ type: "text", synthetic: true, text: "<supervisor-notification>" }])
    expect(isPeerOrigin(id)).toBe(true)
    userMessage(id, 40, [{ type: "text", text: "carry on" }])
    expect(isPeerOrigin(id)).toBe(false)
  })

  test("a send from another tree is marked, one from the own tree is not", () => {
    const parent = session()
    const child = session(parent)
    const other = session()
    const row = (from: string) => ({
      type: "text",
      sender_session_id: from,
      receiver_session_id: child,
      content: { text: "do it" },
    })
    expect(peerProvenance(row(parent))).toBeUndefined()
    expect(peerProvenance(row(other))).toMatchObject({ peer: "peer-db/1", peer_from: other, peer_text: "do it" })
  })
})

const ask = (input: Parameters<Permission.Interface["ask"]>[0]) =>
  Effect.gen(function* () {
    return yield* (yield* Permission.Service).ask(input)
  })

const pendingOne = Effect.gen(function* () {
  const permission = yield* Permission.Service
  for (let i = 0; i < 200; i++) {
    const list = yield* permission.list()
    if (list.length === 1) return list[0]!
    yield* Effect.sleep("10 millis")
  }
  return yield* Effect.fail(new Error("no pending permission request"))
})

const allowAll: PermissionV1.Rule[] = [{ permission: "*", pattern: "*", action: "allow" }]

describe("peer permission", () => {
  it.instance(
    "a peer turn's shell command asks despite an allow rule and skip-all, and only a person answers",
    () =>
      Effect.gen(function* () {
        const id = session()
        userMessage(id, 10, [peerPart])
        const permission = yield* Permission.Service
        yield* permission.setSkipAll(true)
        const fiber = yield* ask({
          sessionID: SessionID.make(id),
          permission: "bash",
          patterns: ["ls"],
          always: ["*"],
          metadata: {},
          ruleset: allowAll,
        }).pipe(Effect.forkScoped)
        const request = yield* pendingOne
        expect(request.forced).toBe(true)
        yield* permission.reply({ requestID: request.id, reply: "reject" })
        expect(Exit.isFailure(yield* Fiber.await(fiber))).toBe(true)
        yield* permission.setSkipAll(false)
      }),
    { git: true },
  )

  const forkAsk = () => {
    const target = session()
    const fork = session(target)
    const row = record({ to: target })
    Effect.runSync(PeerExchange.update(row.id, { child_session_id: fork }))
    const call = ask({
      sessionID: SessionID.make(fork),
      permission: "external_directory",
      patterns: ["/etc/*"],
      always: [],
      metadata: {},
      ruleset: [{ permission: "external_directory", pattern: "*", action: "ask" }],
      // A fork is a background child: the relay has to come before the non-interactive refusal.
      interactive: false,
    })
    return { row, call }
  }

  const relayed = (exchange: string) =>
    Effect.gen(function* () {
      for (let i = 0; i < 200; i++) {
        const found = PeerRelay.pending([exchange])[0]
        if (found) return found
        yield* Effect.sleep("10 millis")
      }
      return yield* Effect.fail(new Error("no relayed ask"))
    })

  it.instance(
    "an answering fork's ask crosses to the receiver and follows the answer",
    () =>
      Effect.gen(function* () {
        for (const answer of ["allowed", "refused"] as const) {
          const { row, call } = forkAsk()
          const fiber = yield* call.pipe(Effect.forkScoped)
          const request = yield* relayed(row.id)
          expect(request.permission).toBe("external_directory")
          expect(yield* (yield* Permission.Service).list()).toHaveLength(0)
          Effect.runSync(PeerRelay.claim(request.id))
          Effect.runSync(PeerRelay.settle(request.id, answer))
          expect(Exit.isSuccess(yield* Fiber.await(fiber))).toBe(answer === "allowed")
          expect(PeerRelay.get(request.id)!.patterns).toBe("[]")
        }
      }),
    { git: true },
  )

  it.instance(
    "a relayed ask ends denied when the receiver interrupts",
    () =>
      Effect.gen(function* () {
        const { row, call } = forkAsk()
        const fiber = yield* call.pipe(Effect.forkScoped)
        const request = yield* relayed(row.id)
        Effect.runSync(PeerExchange.cancelFor(row.to_session_id))
        expect(Exit.isFailure(yield* Fiber.await(fiber))).toBe(true)
        expect(PeerRelay.get(request.id)!.state).toBe("closed")
      }),
    { git: true },
  )

  it.instance(
    "a relayed ask nobody claims is denied",
    () =>
      Effect.gen(function* () {
        const { row, call } = forkAsk()
        const exit = yield* call.pipe(Effect.exit)
        expect(Exit.isFailure(exit)).toBe(true)
        expect(PeerRelay.pending([row.id])).toHaveLength(0)
      }),
    { git: true },
    15_000,
  )

  it.instance(
    "the approval of an inbound message is asked even with skip-all on",
    () =>
      Effect.gen(function* () {
        const id = session()
        const permission = yield* Permission.Service
        yield* permission.setSkipAll(true)
        const fiber = yield* ask({
          sessionID: SessionID.make(id),
          permission: "peer_inbound",
          patterns: ["ses_other"],
          always: [],
          metadata: {},
          ruleset: [],
        }).pipe(Effect.forkScoped)
        const request = yield* pendingOne
        yield* permission.reply({ requestID: request.id, reply: "once" })
        expect(Exit.isSuccess(yield* Fiber.await(fiber))).toBe(true)
        yield* permission.setSkipAll(false)
      }),
    { git: true },
  )
})

describe("peer writes and the writer gate", () => {
  test("exchange and relay writes wait while an Effect-client transaction is open, then land in order", async () => {
    const to = session()
    const row = record({ to, state: "pending" })
    const ask = Effect.runSync(
      Effect.sync(() => {
        const id = unique("pask")
        Database.use((db) =>
          db.run(
            sql`INSERT INTO peer_ask (id,exchange_id,from_instance_id,permission,patterns,metadata,state,claimed_by,created_at) VALUES (${id},${row.id},'INS_A','bash','["x"]','{}','pending',NULL,1)`,
          ),
        )
        return id
      }),
    )
    WriterGate.enter()
    let released = false
    const writes = Effect.runPromise(
      Effect.gen(function* () {
        yield* PeerExchange.decide(row.id, true)
        yield* PeerExchange.update(row.id, { child_session_id: "ses_child" })
        yield* PeerRelay.claim(ask)
        yield* PeerRelay.settle(ask, "allowed")
        return released
      }),
    )
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(PeerExchange.get(row.id)!.state).toBe("pending")
    expect(PeerRelay.get(ask)!.state).toBe("pending")
    released = true
    WriterGate.exit()
    expect(await writes).toBe(true)
    const done = PeerExchange.get(row.id)!
    expect(done.state).toBe("running")
    expect(done.child_session_id).toBe("ses_child")
    expect(done.rev).toBe(row.rev + 2)
    expect(PeerRelay.get(ask)!.state).toBe("allowed")
    expect(PeerRelay.get(ask)!.claimed_by).not.toBeNull()
  })
})
