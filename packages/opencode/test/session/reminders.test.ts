import { describe, expect } from "bun:test"
import { Effect, Layer } from "effect"
import { SessionReminders } from "../../src/session/reminders"
import { applyHarnessInjection } from "@opencode-ai/core/session/prompt"
import { RuntimeFlags } from "../../src/effect/runtime-flags"
import { FSUtil } from "@opencode-ai/core/fs-util"
import { Session } from "../../src/session/session"
import { SessionV1 } from "@opencode-ai/core/v1/session"
import { MessageID, PartID, SessionID } from "../../src/session/schema"
import type { Agent } from "../../src/agent/agent"
import { testEffect } from "../lib/effect"

const SESSION_ID = SessionID.make("ses_test000000000010")

function user(
  text: string,
  extra: SessionV1.Part[] = [],
  opts: { created?: number; id?: string } = {},
): SessionV1.WithParts {
  const id = MessageID.make(opts.id ?? "msg_test000000000010")
  return {
    info: {
      id,
      sessionID: SESSION_ID,
      role: "user",
      time: { created: opts.created ?? 1 },
    } as SessionV1.Info,
    parts: [
      { id: PartID.ascending(), messageID: id, sessionID: SESSION_ID, type: "text", text },
      ...extra,
    ],
  }
}

function assistant(agent: string, parentID?: ReturnType<typeof MessageID.make>): SessionV1.WithParts {
  return {
    info: {
      id: MessageID.make("msg_test000000000011"),
      sessionID: SESSION_ID,
      role: "assistant",
      agent,
      ...(parentID ? { parentID } : {}),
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

describe("SessionReminders skill catalog", () => {
  const skill = (name: string, description: string) =>
    ({ name, description, location: `/skills/${name}/SKILL.md`, content: "BODY" }) as any

  it.effect("announces the full catalog once across repeated steps", () =>
    Effect.gen(function* () {
      const messages = [user("hello")]
      yield* SessionReminders.apply({
        messages,
        agent: makeAgent("build"),
        session,
        skills: [],
        skillCatalog: [skill("alpha", "first"), skill("beta", "second")],
        plan: "/p",
      })
      yield* SessionReminders.apply({
        messages,
        agent: makeAgent("build"),
        session,
        skills: [],
        skillCatalog: [skill("alpha", "first"), skill("beta", "second")],
        plan: "/p",
      })
      const entries = texts(messages).filter((text) => text.includes("Skill catalog for this conversation"))
      expect(entries.length).toBe(1)
      expect(entries[0]).toContain("<name>alpha</name>")
      expect(entries[0]).toContain("<name>beta</name>")
    }),
  )

  it.effect("announces only the changed skill as a delta", () =>
    Effect.gen(function* () {
      const messages = [user("hello")]
      yield* SessionReminders.apply({
        messages,
        agent: makeAgent("build"),
        session,
        skills: [],
        skillCatalog: [skill("alpha", "first"), skill("beta", "second")],
        plan: "/p",
      })
      messages.push(assistant("build"))
      messages.push(user("again"))
      yield* SessionReminders.apply({
        messages,
        agent: makeAgent("build"),
        session,
        skills: [],
        skillCatalog: [skill("alpha", "edited"), skill("beta", "second")],
        plan: "/p",
      })
      const deltas = texts(messages).filter((text) => text.includes("Skill catalog update"))
      expect(deltas.length).toBe(1)
      expect(deltas[0]).toContain("<name>alpha</name>")
      expect(deltas[0]).not.toContain("<name>beta</name>")
    }),
  )

  it.effect("an upgrade that only moves the bundled skills announces nothing", () =>
    Effect.gen(function* () {
      const messages = [user("hello")]
      const bundled = (version: string) =>
        ({ ...skill("alpha", "first"), bundled: true, location: `/data/builtin_skills/${version}/skills/alpha/SKILL.md` }) as any
      const apply = (version: string) =>
        SessionReminders.apply({
          messages,
          agent: makeAgent("build"),
          session,
          skills: [],
          skillCatalog: [bundled(version), skill("beta", "second")],
          plan: "/p",
        })
      yield* apply("0.1.9")
      const entry = texts(messages).find((text) => text.includes("Skill catalog for this conversation"))
      messages.push(assistant("build"))
      messages.push(user("again"))
      yield* apply("0.1.10")
      expect(texts(messages).filter((text) => text.includes("Skill catalog update"))).toEqual([])
      expect(entry).toContain("<location>bundled</location>")
      expect(entry).toContain("<location>/skills/beta/SKILL.md</location>")
      expect(entry).not.toContain("builtin_skills")
    }),
  )

  it.effect("names removed skills in a delta", () =>
    Effect.gen(function* () {
      const messages = [user("hello")]
      yield* SessionReminders.apply({
        messages,
        agent: makeAgent("build"),
        session,
        skills: [],
        skillCatalog: [skill("alpha", "first"), skill("beta", "second")],
        plan: "/p",
      })
      messages.push(assistant("build"))
      messages.push(user("again"))
      yield* SessionReminders.apply({
        messages,
        agent: makeAgent("build"),
        session,
        skills: [],
        skillCatalog: [skill("alpha", "first")],
        plan: "/p",
      })
      const deltas = texts(messages).filter((text) => text.includes("Skill catalog update"))
      expect(deltas.length).toBe(1)
      expect(deltas[0]).toContain("Removed skills")
      expect(deltas[0]).toContain("beta")
    }),
  )

  it.effect("re-announces the full catalog when compaction dropped the reminder", () =>
    Effect.gen(function* () {
      const messages = [user("hello")]
      yield* SessionReminders.apply({
        messages,
        agent: makeAgent("build"),
        session,
        skills: [],
        skillCatalog: [skill("alpha", "first")],
        plan: "/p",
      })
      const compacted = [user("after compaction")]
      yield* SessionReminders.apply({
        messages: compacted,
        agent: makeAgent("build"),
        session,
        skills: [],
        skillCatalog: [skill("alpha", "first")],
        plan: "/p",
      })
      const entries = texts(compacted).filter((text) => text.includes("Skill catalog for this conversation"))
      expect(entries.length).toBe(1)
    }),
  )

  it.effect("harness-mode request lists each harness:* skill exactly once", () =>
    Effect.gen(function* () {
      const names = [
        "harness:ask",
        "harness:brainstorm",
        "harness:debug",
        "harness:deliberate",
        "harness:eval",
        "harness:execute",
        "harness:feedback",
        "harness:merge",
        "harness:parallel",
        "harness:plan",
        "harness:report",
        "harness:review",
        "harness:subagent",
        "harness:tdd",
        "harness:verify",
        "harness:worktree",
      ]
      const messages = [user("hello")]
      const agent = { ...makeAgent("harness"), skillPipeline: "harness" } as Agent.Info
      const ctx = { directory: "/w", worktree: "/w", project: {} } as never
      const store = { updatePart: (input: any) => Effect.succeed(input) } as never
      yield* SessionReminders.apply({
        messages,
        agent,
        session,
        skills: [],
        skillCatalog: names.map((name) => skill(name, `description for ${name}`)),
        plan: "/p",
      })
      yield* applyHarnessInjection(
        messages as never,
        agent as never,
        { harness: { docs: "docs/harness" } } as never,
        ctx,
        store,
      )
      const joined = texts(messages).join("\n")
      for (const name of names) {
        expect(joined.split(`<name>${name}</name>`).length - 1).toBe(1)
      }
      expect(texts(messages).filter((text) => text.includes("<available_skills>")).length).toBe(1)
    }),
  )

  it.effect("research-mode request lists each research:* skill exactly once", () =>
    Effect.gen(function* () {
      const names = ["research:ask", "research:plan", "research:tdd"]
      const messages = [user("hello")]
      const agent = { ...makeAgent("research"), skillPipeline: "research" } as Agent.Info
      const ctx = { directory: "/w", worktree: "/w", project: {} } as never
      const store = { updatePart: (input: any) => Effect.succeed(input) } as never
      yield* SessionReminders.apply({
        messages,
        agent,
        session,
        skills: [],
        skillCatalog: names.map((name) => skill(name, `description for ${name}`)),
        plan: "/p",
      })
      yield* applyHarnessInjection(
        messages as never,
        agent as never,
        { harness: { docs: "docs/harness" } } as never,
        ctx,
        store,
      )
      const joined = texts(messages).join("\n")
      for (const name of names) {
        expect(joined.split(`<name>${name}</name>`).length - 1).toBe(1)
      }
      expect(texts(messages).filter((text) => text.includes("<available_skills>")).length).toBe(1)
    }),
  )
})

describe("SessionReminders skill-search trigger", () => {
  const skillModel = {
    id: "deepseek-chat",
    modelID: "deepseek-chat",
    name: "DeepSeek",
    family: "deepseek",
    api: { id: "deepseek" },
  }
  const HOUR_MS = 60 * 60 * 1000

  it.effect("injects the first-query reminder before acting", () =>
    Effect.gen(function* () {
      const messages = [user("analyze this csv")]
      const result = yield* SessionReminders.apply({
        messages,
        agent: makeAgent("build"),
        session,
        model: skillModel,
      })
      const reminder = texts(result).find((text) => text.includes(SessionReminders.SKILL_SEARCH_REMINDER_MARKER))
      expect(reminder).toBeDefined()
      // Gated by default (session/skill-search-gate.ts): no unconditional order.
      expect(reminder).toBe(SessionReminders.SKILL_SEARCH_GATED_TEXT)
      expect(reminder).not.toContain("You should call skill_search")
    }),
  )

  it.effect("HORDECODE_SKILL_SEARCH_GATED=0 restores the first-query order", () =>
    Effect.gen(function* () {
      const saved = process.env.HORDECODE_SKILL_SEARCH_GATED
      process.env.HORDECODE_SKILL_SEARCH_GATED = "0"
      try {
        const result = yield* SessionReminders.apply({
          messages: [user("analyze this csv")],
          agent: makeAgent("build"),
          session,
          model: skillModel,
        })
        const reminder = texts(result).find((text) => text.includes(SessionReminders.SKILL_SEARCH_REMINDER_MARKER))
        expect(reminder).toContain("this is the first user query in the session")
      } finally {
        if (saved === undefined) delete process.env.HORDECODE_SKILL_SEARCH_GATED
        else process.env.HORDECODE_SKILL_SEARCH_GATED = saved
      }
    }),
  )

  it.effect("does not duplicate the reminder on a repeated step", () =>
    Effect.gen(function* () {
      const messages = [user("analyze this csv")]
      yield* SessionReminders.apply({ messages, agent: makeAgent("build"), session, model: skillModel })
      yield* SessionReminders.apply({ messages, agent: makeAgent("build"), session, model: skillModel })
      expect(
        texts(messages).filter((text) => text.includes(SessionReminders.SKILL_SEARCH_REMINDER_MARKER)).length,
      ).toBe(1)
    }),
  )

  it.effect("skips when the current user message already got an assistant reply", () =>
    Effect.gen(function* () {
      const current = user("analyze this csv")
      const messages = [current, assistant("build", current.info.id)]
      const result = yield* SessionReminders.apply({
        messages,
        agent: makeAgent("build"),
        session,
        model: skillModel,
      })
      expect(texts(result).some((text) => text.includes(SessionReminders.SKILL_SEARCH_REMINDER_MARKER))).toBe(false)
    }),
  )

  it.effect("refreshes after 12 hours and stays quiet before that", () =>
    Effect.gen(function* () {
      const earlyMessages = [
        user("first", [], { id: "msg_test000000000020", created: 1 }),
        user("later", [], { id: "msg_test000000000021", created: 1 + 12 * HOUR_MS - 1 }),
      ]
      const early = yield* SessionReminders.apply({
        messages: earlyMessages,
        agent: makeAgent("build"),
        session,
        model: skillModel,
      })
      expect(texts(early).some((text) => text.includes(SessionReminders.SKILL_SEARCH_REMINDER_MARKER))).toBe(false)

      const lateMessages = [
        user("first", [], { id: "msg_test000000000020", created: 1 }),
        user("later", [], { id: "msg_test000000000021", created: 1 + 12 * HOUR_MS }),
      ]
      const late = yield* SessionReminders.apply({
        messages: lateMessages,
        agent: makeAgent("build"),
        session,
        model: skillModel,
      })
      const reminder = texts(late).find((text) => text.includes(SessionReminders.SKILL_SEARCH_REMINDER_MARKER))
      expect(reminder).toBe(SessionReminders.SKILL_SEARCH_GATED_TEXT)
    }),
  )

  it.effect("skips subagent, child session, and disabled models", () =>
    Effect.gen(function* () {
      const subagent = { ...makeAgent("explore"), mode: "subagent" } as Agent.Info
      const subMessages = [user("analyze this csv")]
      yield* SessionReminders.apply({ messages: subMessages, agent: subagent, session, model: skillModel })
      expect(
        texts(subMessages).some((text) => text.includes(SessionReminders.SKILL_SEARCH_REMINDER_MARKER)),
      ).toBe(false)

      const child = { ...session, parentID: SESSION_ID }
      const childMessages = [user("analyze this csv")]
      yield* SessionReminders.apply({ messages: childMessages, agent: makeAgent("build"), session: child, model: skillModel })
      expect(
        texts(childMessages).some((text) => text.includes(SessionReminders.SKILL_SEARCH_REMINDER_MARKER)),
      ).toBe(false)

      const disabledMessages = [user("analyze this csv")]
      yield* SessionReminders.apply({
        messages: disabledMessages,
        agent: makeAgent("build"),
        session,
        model: { id: "claude-sonnet", api: { id: "claude" } },
      })
      expect(
        texts(disabledMessages).some((text) => text.includes(SessionReminders.SKILL_SEARCH_REMINDER_MARKER)),
      ).toBe(false)
    }),
  )
})
