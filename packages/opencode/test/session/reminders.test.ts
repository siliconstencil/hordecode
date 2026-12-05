import { describe, expect } from "bun:test"
import { Effect, Layer } from "effect"
import { SessionReminders } from "../../src/session/reminders"
import { RuntimeFlags } from "../../src/effect/runtime-flags"
import { FSUtil } from "@opencode-ai/core/fs-util"
import { Session } from "../../src/session/session"
import { SessionV1 } from "@opencode-ai/core/v1/session"
import { MessageID, PartID, SessionID } from "../../src/session/schema"
import type { Agent } from "../../src/agent/agent"
import { testEffect } from "../lib/effect"

const SESSION_ID = SessionID.make("ses_test000000000010")

function user(text: string, extra: SessionV1.Part[] = []): SessionV1.WithParts {
  const id = MessageID.make("msg_test000000000010")
  return {
    info: {
      id,
      sessionID: SESSION_ID,
      role: "user",
      time: { created: 1 },
    } as SessionV1.Info,
    parts: [
      { id: PartID.ascending(), messageID: id, sessionID: SESSION_ID, type: "text", text },
      ...extra,
    ],
  }
}

function assistant(agent: string): SessionV1.WithParts {
  return {
    info: {
      id: MessageID.make("msg_test000000000011"),
      sessionID: SESSION_ID,
      role: "assistant",
      agent,
    } as SessionV1.Info,
    parts: [],
  }
}

function makeAgent(name: string): Agent.Info {
  return { name, description: "test mode", mode: "primary", permission: [], options: {} } as Agent.Info
}

const texts = (messages: SessionV1.WithParts[]) => {
  const last = messages.findLast((message) => message.info.role === "user")
  return (last?.parts ?? []).flatMap((part) => (part.type === "text" ? [part.text] : []))
}

const fsUtilStub = Layer.succeed(
  FSUtil.Service,
  FSUtil.Service.of({
    existsSafe: () => Effect.succeed(false),
    ensureDir: () => Effect.void,
  } as any),
)

const sessionStub = Layer.succeed(
  Session.Service,
  Session.Service.of({
    updatePart: (input: any) => Effect.succeed(input),
  } as any),
)

const testLayer = Layer.mergeAll(RuntimeFlags.layer({ experimentalPlanMode: false }), fsUtilStub, sessionStub)
const it = testEffect(testLayer)

const session = { id: SESSION_ID, slug: "test", time: { created: 1 } } as any

describe("SessionReminders teaching reminders", () => {
  it.effect("item 1: attaches the document-skill reminder for a pdf file", () =>
    Effect.gen(function* () {
      const messages = [
        assistant("build"),
        user("read this", [
          { type: "file", mime: "application/pdf", filename: "x.pdf" } as unknown as SessionV1.Part,
        ]),
      ]
      const result = yield* SessionReminders.apply({
        messages,
        agent: makeAgent("build"),
        session,
        skills: [],
        plan: "/p/plan.md",
      })
      const found = texts(result).find((text) => text.includes("office document file(s)"))
      expect(found).toBeDefined()
      expect(found).toContain("pdf-official")
      expect(found).toContain("SKILL.md")
    }),
  )

  it.effect("item 1: does not attach twice on a repeated step", () =>
    Effect.gen(function* () {
      const messages = [
        assistant("build"),
        user("read this", [
          { type: "file", mime: "application/pdf", filename: "x.pdf" } as unknown as SessionV1.Part,
        ]),
      ]
      yield* SessionReminders.apply({ messages, agent: makeAgent("build"), session, skills: [], plan: "/p" })
      yield* SessionReminders.apply({ messages, agent: makeAgent("build"), session, skills: [], plan: "/p" })
      expect(texts(messages).filter((text) => text.includes("office document file(s)")).length).toBe(1)
    }),
  )

  it.effect("item 2: auto-loads the body of a mentioned skill", () =>
    Effect.gen(function* () {
      const messages = [assistant("build"), user("please use /alpha-skill")]
      const result = yield* SessionReminders.apply({
        messages,
        agent: makeAgent("build"),
        session,
        skills: [{ name: "alpha-skill", content: "ALPHA BODY" }],
        plan: "/p",
      })
      expect(texts(result).some((text) => text.includes('<skill_content name="alpha-skill">\nALPHA BODY'))).toBe(
        true,
      )
    }),
  )

  it.effect("item 2: does not reload an already loaded skill body", () =>
    Effect.gen(function* () {
      const messages = [assistant("build"), user("please use /alpha-skill")]
      yield* SessionReminders.apply({
        messages,
        agent: makeAgent("build"),
        session,
        skills: [{ name: "alpha-skill", content: "ALPHA BODY" }],
        plan: "/p",
      })
      yield* SessionReminders.apply({
        messages,
        agent: makeAgent("build"),
        session,
        skills: [{ name: "alpha-skill", content: "ALPHA BODY" }],
        plan: "/p",
      })
      expect(texts(messages).filter((text) => text.includes('<skill_content name="alpha-skill">')).length).toBe(1)
    }),
  )

  it.effect("item 3: injects the multi-skill orchestration plan for two mentions", () =>
    Effect.gen(function* () {
      const messages = [assistant("build"), user("use /alpha-skill and /beta-skill")]
      const result = yield* SessionReminders.apply({
        messages,
        agent: makeAgent("build"),
        session,
        skills: [
          { name: "alpha-skill", content: "ALPHA" },
          { name: "beta-skill", content: "BETA" },
        ],
        plan: "/p",
      })
      const found = texts(result).find((text) => text.includes("explicitly referenced multiple skills"))
      expect(found).toBeDefined()
      expect(found).toContain("alpha-skill")
      expect(found).toContain("beta-skill")
    }),
  )

  it.effect("item 3: does not fire for a single mention", () =>
    Effect.gen(function* () {
      const messages = [assistant("build"), user("use /alpha-skill")]
      const result = yield* SessionReminders.apply({
        messages,
        agent: makeAgent("build"),
        session,
        skills: [{ name: "alpha-skill", content: "ALPHA" }],
        plan: "/p",
      })
      expect(texts(result).some((text) => text.includes("explicitly referenced multiple skills"))).toBe(false)
    }),
  )

  it.effect("item 4: tells a later plan turn that plan mode is still active", () =>
    Effect.gen(function* () {
      const messages = [assistant("plan"), user("what next")]
      const result = yield* SessionReminders.apply({
        messages,
        agent: makeAgent("plan"),
        session,
        skills: [],
        plan: "/x/plan.md",
      })
      const found = texts(result).find((text) => text.includes("Plan mode is still active"))
      expect(found).toBeDefined()
      expect(found).toContain("/x/plan.md")
      expect(found).toContain("question")
      expect(found).toContain("plan_exit")
      expect(found).not.toContain("Question tool")
      expect(found).not.toContain("PlanExit")
    }),
  )

  it.effect("item 4: does not claim still-active on a first plan turn", () =>
    Effect.gen(function* () {
      const messages = [assistant("build"), user("plan this")]
      const result = yield* SessionReminders.apply({
        messages,
        agent: makeAgent("plan"),
        session,
        skills: [],
        plan: "/x/plan.md",
      })
      expect(texts(result).some((text) => text.includes("Plan mode is still active"))).toBe(false)
    }),
  )
})
