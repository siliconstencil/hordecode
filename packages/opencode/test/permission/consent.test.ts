import { PermissionV1 } from "@opencode-ai/core/v1/permission"
import { NON_INTERACTIVE_REJECTION } from "../../src/permission/non-interactive"
import { test, expect } from "bun:test"
import os from "os"
import path from "path"
import { InstanceState } from "../../src/effect/instance-state"
import { Cause, Deferred, Effect, Exit, Fiber, Layer } from "effect"
import { EventV2Bridge } from "../../src/event-v2-bridge"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { Permission } from "../../src/permission"
import { PermissionLedger } from "../../src/permission/ledger"
import { forwardRef } from "@opencode-ai/core/permission/permission-forward-ref"
import { InstanceBootstrap } from "../../src/project/bootstrap"
import { InstanceStore } from "../../src/project/instance-store"
import { TestInstance, tmpdirScoped } from "../fixture/fixture"
import { testEffect } from "../lib/effect"
import { MessageID, SessionID } from "../../src/session/schema"
import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"

const noopBootstrap = Layer.succeed(InstanceBootstrap.Service, InstanceBootstrap.Service.of({ run: Effect.void }))
const env = AppNodeBuilder.build(
  LayerNode.group([Permission.node, EventV2Bridge.node, CrossSpawnSpawner.node, InstanceStore.node]),
  [[InstanceStore.bootstrapNode, noopBootstrap]],
)
const it = testEffect(env)

const rejectAll = (message?: string) =>
  Effect.gen(function* () {
    const permission = yield* Permission.Service
    for (const req of yield* permission.list()) {
      yield* permission.reply({
        requestID: req.id,
        reply: "reject",
        message,
      })
    }
  })

const waitForPending = (count: number) =>
  Effect.gen(function* () {
    const permission = yield* Permission.Service
    return yield* Effect.gen(function* () {
      while (true) {
        const list = yield* permission.list()
        if (list.length === count) return list
        yield* Effect.sleep("10 millis")
      }
    }).pipe(
      Effect.timeoutOrElse({
        duration: "1 second",
        orElse: () => Effect.fail(new Error(`timed out waiting for ${count} pending permission request(s)`)),
      }),
    )
  })

const fail = <A, E, R>(self: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const exit = yield* self.pipe(Effect.exit)
    if (Exit.isFailure(exit)) return Cause.squash(exit.cause)
    throw new Error("expected permission effect to fail")
  })

const ask = (input: Parameters<Permission.Interface["ask"]>[0]) =>
  Effect.gen(function* () {
    const permission = yield* Permission.Service
    return yield* permission.ask(input)
  })

const reply = (input: Parameters<Permission.Interface["reply"]>[0]) =>
  Effect.gen(function* () {
    const permission = yield* Permission.Service
    return yield* permission.reply(input)
  })

const list = () =>
  Effect.gen(function* () {
    const permission = yield* Permission.Service
    return yield* permission.list()
  })


const parent = SessionID.make("ses_consent_parent")
const child = SessionID.make("ses_consent_child")
const allowAll = Permission.fromConfig({ "*": "allow" })

// The parent publishes its grant snapshot by asking for something its rules already allow.
const publish = ask({ sessionID: parent, permission: "read", patterns: ["a.ts"], always: [], metadata: {}, ruleset: allowAll })

for (const permission of ["bash_delete", "memory_forget", "bash_host_state"]) {
  it.instance(`a background child does not inherit ${permission} from the parent's wildcard allow`, () =>
    Effect.gen(function* () {
      yield* publish
      const error = yield* fail(
        ask({
          sessionID: child,
          permission,
          patterns: ["rm -r notes"],
          always: [],
          metadata: {},
          ruleset: allowAll,
          interactive: false,
          inherit: { parentSessionID: parent },
        }),
      )
      expect(error).toBeInstanceOf(PermissionV1.DeniedError)
    }),
  )
}

it.instance("grant-approval of a parent agent does not cover a forced ask of its child", () =>
  Effect.gen(function* () {
    yield* publish
    forwardRef.setGrant(parent, "*")
    const error = yield* fail(
      ask({
        sessionID: child,
        permission: "bash_delete",
        patterns: ["rm -r notes"],
        always: [],
        metadata: {},
        ruleset: allowAll,
        interactive: false,
        inherit: { parentSessionID: parent },
      }),
    )
    expect(error).toBeInstanceOf(PermissionV1.DeniedError)
  }),
)

it.instance("a grant is listed with the standing approvals and can be withdrawn", () =>
  Effect.gen(function* () {
    const permission = yield* Permission.Service
    yield* permission.revokeApprovals()
    forwardRef.setGrant(parent, String(child))
    expect(yield* permission.approvals()).toEqual([{ permission: "session_approval", pattern: String(child) }])
    yield* permission.revokeApprovals({ permission: "session_approval", pattern: String(child) })
    expect(yield* permission.approvals()).toEqual([])
    expect(forwardRef.grantAllowed(parent, child)).toBe(false)
  }),
)

it.instance("a parent agent cannot approve or pre-approve a forced ask of a peer child", () =>
  Effect.gen(function* () {
    forwardRef.setGrant(parent, "*")
    const fiber = yield* ask({
      sessionID: child,
      permission: "bash_delete",
      patterns: ["rm -r notes"],
      always: [],
      metadata: {},
      ruleset: allowAll,
      interactive: true,
      forward: { parentSessionID: parent },
    }).pipe(Effect.forkScoped)
    const [item] = yield* waitForPending(1)
    expect(forwardRef.resolve(child, "allow")).toBe(false)
    yield* Effect.sleep("30 millis")
    expect((yield* list()).map((entry) => entry.id)).toEqual([item!.id])
    yield* reply({ requestID: item!.id, reply: "once" })
    yield* Fiber.join(fiber)
  }),
)

const contact = (sessionID: SessionID, pattern: string) =>
  ask({ sessionID, permission: "session_contact", patterns: [pattern], always: [pattern], metadata: {}, ruleset: allowAll })

it.instance("the first contact with another session asks although everything is allowed; always covers that pair only", () =>
  Effect.gen(function* () {
    const permission = yield* Permission.Service
    yield* permission.setSkipAll(true)
    const first = yield* contact(parent, "a:b").pipe(Effect.forkScoped)
    const second = yield* contact(parent, "a:b").pipe(Effect.forkScoped)
    const items = yield* waitForPending(2)
    yield* reply({ requestID: items[0]!.id, reply: "always" })
    // One answer closes the same question of parallel callers.
    yield* Fiber.join(first)
    yield* Fiber.join(second)
    yield* contact(parent, "a:b")
    const other = yield* contact(child, "c:b").pipe(Effect.forkScoped)
    const [open] = yield* waitForPending(1)
    expect(open!.patterns).toEqual(["c:b"])
    yield* reply({ requestID: open!.id, reply: "reject" })
    yield* Fiber.await(other)
  }),
)

it.instance("a background child reaches another session only when its tree was allowed to", () =>
  Effect.gen(function* () {
    const input = {
      sessionID: child,
      permission: "session_contact",
      patterns: ["a:b"],
      always: ["a:b"],
      metadata: {},
      ruleset: allowAll,
      interactive: false,
      inherit: { parentSessionID: parent },
    }
    yield* publish
    expect(yield* fail(ask(input))).toBeInstanceOf(PermissionV1.DeniedError)
    const first = yield* contact(parent, "a:b").pipe(Effect.forkScoped)
    const [open] = yield* waitForPending(1)
    yield* reply({ requestID: open!.id, reply: "always" })
    yield* Fiber.join(first)
    yield* publish
    yield* ask(input)
  }),
)

const approval = (ruleset: PermissionV1.Ruleset) =>
  ask({
    sessionID: parent,
    permission: "session_approval",
    patterns: ["ses_child"],
    always: ["ses_child"],
    metadata: { action: "grant-approval", child: "ses_child", title: "Worker", target: "ses_child" },
    ruleset,
  })

it.instance("a wildcard allow still asks for session_approval", () =>
  Effect.gen(function* () {
    const permission = yield* Permission.Service
    yield* permission.setSkipAll(true)
    const fiber = yield* approval(allowAll).pipe(Effect.forkScoped)
    const [open] = yield* waitForPending(1)
    expect(open!.permission).toBe("session_approval")
    expect(open!.forced).toBe(true)
    yield* reply({ requestID: open!.id, reply: "once" })
    yield* Fiber.join(fiber)
  }),
)

it.instance("a rule naming session_approval allows it without asking", () =>
  Effect.gen(function* () {
    yield* ask({
      sessionID: parent,
      permission: "session_approval",
      patterns: ["ses_child"],
      always: ["ses_child"],
      metadata: {},
      ruleset: Permission.fromConfig({ session_approval: "allow" }),
    })
    expect(yield* list()).toEqual([])
  }),
)

const records = () =>
  Effect.gen(function* () {
    const { directory } = yield* TestInstance
    return PermissionLedger.list({ directory }).map((row) => [row.kind, row.permission, row.answer, row.decided_by])
  })
const question = (permission: string, pattern: string) =>
  ask({
    sessionID: parent,
    permission,
    patterns: [pattern],
    always: [pattern],
    metadata: {},
    ruleset: Permission.fromConfig({ "*": "ask" }),
  })

it.instance("the ledger holds each answer, who gave it, and no secret", () =>
  Effect.gen(function* () {
    const permission = yield* Permission.Service
    yield* ask({ sessionID: parent, permission: "read", patterns: ["a.ts"], always: [], metadata: {}, ruleset: allowAll })
    expect(yield* records()).toEqual([])

    const answer = (input: { permission: string; pattern: string; reply: "once" | "always" | "reject"; automatic?: boolean }) =>
      Effect.gen(function* () {
        const fiber = yield* question(input.permission, input.pattern).pipe(Effect.forkScoped)
        const [item] = yield* waitForPending(1)
        yield* permission.reply({ requestID: item!.id, reply: input.reply, automatic: input.automatic })
        yield* Fiber.await(fiber)
      })
    yield* answer({ permission: "bash", pattern: "deploy --token=abc123secret", reply: "once" })
    yield* answer({ permission: "edit", pattern: "b.ts", reply: "once", automatic: true })
    yield* answer({ permission: "bash_delete", pattern: "rm -r x", reply: "always" })
    yield* answer({ permission: "edit", pattern: "c.ts", reply: "always" })
    yield* permission.revokeApprovals({ permission: "edit" })
    yield* answer({ permission: "edit", pattern: "c.ts", reply: "reject" })
    yield* permission.setSkipAll(true)

    expect(yield* records()).toEqual([
      ["mode", "skip_all", "on", "user"],
      ["answer", "edit", "reject", "user"],
      ["withdrawn", "edit", "withdrawn", "user"],
      ["answer", "edit", "always", "user"],
      ["answer", "bash_delete", "once", "user"],
      ["answer", "edit", "once", "auto_mode"],
      ["answer", "bash", "once", "user"],
    ])
    const { directory } = yield* TestInstance
    expect(JSON.stringify(PermissionLedger.list({ directory }))).not.toContain("abc123secret")
  }),
)

it.instance("a record in the ledger allows nothing", () =>
  Effect.gen(function* () {
    const { directory } = yield* TestInstance
    yield* PermissionLedger.record({
      kind: "answer",
      answer: "always",
      by: "user",
      directory,
      permission: "bash_delete",
      patterns: ["rm -r notes"],
      sessionID: parent,
      rootID: parent,
    })
    const fiber = yield* question("bash_delete", "rm -r notes").pipe(Effect.forkScoped)
    const [item] = yield* waitForPending(1)
    yield* reply({ requestID: item!.id, reply: "reject" })
    yield* Fiber.await(fiber)
  }),
)

for (const permission of ["bash_publish", "session_approval"]) {
  it.instance(`a yes to ${permission} covers one action: "always" is not kept`, () =>
    Effect.gen(function* () {
      const push = () =>
        ask({ sessionID: parent, permission, patterns: ["git push origin main"], always: ["git push *"], metadata: {}, ruleset: allowAll })
      const first = yield* push().pipe(Effect.forkScoped)
      const second = yield* push().pipe(Effect.forkScoped)
      const items = yield* waitForPending(2)
      yield* reply({ requestID: items[0]!.id, reply: "always" })
      // The other question stays open: each action has its own answer.
      const [open] = yield* waitForPending(1)
      expect(open!.id).toBe(items[1]!.id)
      yield* reply({ requestID: open!.id, reply: "once" })
      yield* Fiber.join(first)
      yield* Fiber.join(second)
      const later = yield* push().pipe(Effect.forkScoped)
      const [again] = yield* waitForPending(1)
      yield* reply({ requestID: again!.id, reply: "reject" })
      expect(Exit.isFailure(yield* Fiber.await(later))).toBe(true)
      const kept = (yield* (yield* Permission.Service).approvals()).filter((rule) => rule.pattern === "git push *")
      expect(kept).toEqual([])
      expect(yield* records()).not.toContainEqual(["answer", permission, "always", "user"])
      // Only a rule that names it is a standing yes.
      yield* ask({ sessionID: parent, permission, patterns: ["x"], always: [], metadata: {}, ruleset: Permission.fromConfig({ [permission]: "allow" }) })
    }),
  )
}
