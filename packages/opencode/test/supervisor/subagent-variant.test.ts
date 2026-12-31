// The reasoning level a person chose (--variant) follows the work done in their name: a subagent, a workflow step and a
// prompt that names no model, such as a scheduled one. opencode v1.19.6 tool/task.ts:209 does it for the subagent.
import { describe, expect } from "bun:test"
import { Effect } from "effect"
import { SessionPrompt } from "../../src/session/prompt"
import { Session, injectScheduledPrompt } from "@/session/session"
import { TestLLMServer } from "../lib/llm-server"
import { allowAll, it } from "./r6-harness"
import { useConfig } from "./r6-ask-helpers"
import { has, lastRole } from "./r6-helpers"

const levels = (sessionID: string) =>
  Effect.gen(function* () {
    const sessions = yield* Session.Service
    const all = yield* sessions.messages({ sessionID: sessionID as never, agentID: "*" })
    return all.flatMap((m) => (m.info.role === "user" ? [m.info.model.variant] : []))
  })

const parentWith = (tool: string, args: Record<string, unknown>) =>
  Effect.gen(function* () {
    const llm = yield* TestLLMServer
    const runner = yield* SessionPrompt.Service
    const sessions = yield* Session.Service
    const parent = yield* sessions.create({ title: "Variant parent", permission: allowAll })
    yield* llm.toolMatch((hit) => has(hit, "PARENT-GO") && lastRole(hit) === "user", tool, args)
    yield* llm.textMatch((hit) => has(hit, "CHILD-WORK") && !has(hit, "PARENT-GO"), "child done")
    yield* llm.textMatch((hit) => has(hit, "PARENT-GO") && lastRole(hit) === "tool", "parent done")
    yield* runner.prompt({
      sessionID: parent.id,
      agent: "build",
      variant: "high",
      parts: [{ type: "text", text: "PARENT-GO" }],
    })
    const children = yield* sessions.children(parent.id)
    expect(children.length).toBe(1)
    return { parent, child: children[0]! }
  })

const run = { operation: { action: "run", subagent_type: "general", description: "level", prompt: "CHILD-WORK" } }

describe("the chosen reasoning level", () => {
  it.instance(
    "reaches a subagent",
    () =>
      Effect.gen(function* () {
        yield* useConfig({})
        const { child } = yield* parentWith("supervisor", run)
        expect(yield* levels(child.id)).toEqual(["high"])
      }),
    60_000,
  )

  it.instance(
    "reaches a workflow step",
    () =>
      Effect.gen(function* () {
        yield* useConfig({})
        const script = `export const meta = { name: "lvl", description: "level probe" }\nreturn await agent("CHILD-WORK", { agentType: "general" })`
        const { child } = yield* parentWith("workflow", { operation: "run", script })
        expect(yield* levels(child.id)).toEqual(["high"])
      }),
    60_000,
  )

  it.instance(
    "stays for a scheduled prompt and in the session after it",
    () =>
      Effect.gen(function* () {
        yield* useConfig({})
        const llm = yield* TestLLMServer
        const runner = yield* SessionPrompt.Service
        const sessions = yield* Session.Service
        const chat = yield* sessions.create({ title: "Variant cron", permission: allowAll })
        yield* llm.text("one")
        yield* llm.text("two")
        yield* runner.prompt({ sessionID: chat.id, agent: "build", variant: "high", parts: [{ type: "text", text: "hi" }] })
        yield* injectScheduledPrompt({ sessionID: chat.id, value: "tick", origin: { kind: "cron" } as never })
        expect(yield* levels(chat.id)).toEqual(["high", "high"])
        expect((yield* sessions.get(chat.id)).model?.variant).toBe("high")
      }),
    60_000,
  )
})
