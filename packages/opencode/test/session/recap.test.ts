import { expect, test } from "bun:test"
import { Effect } from "effect"
import { SessionV1 } from "@opencode-ai/core/v1/session"
import { Session } from "@/session/session"
import { MessageID, PartID, type SessionID } from "../../src/session/schema"
import {
  PREDICT_SYSTEM,
  PREDICT_TIMEOUT_MS,
  RECAP_INPUT_MAX_BYTES,
  RECAP_SYSTEM,
  SessionPrompt,
  __setPredictTimeoutMsForTest,
  recapPromptText,
} from "../../src/session/prompt"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { ModelV2 } from "@opencode-ai/core/model"
import { reply } from "../lib/llm-server"
import { allowAll, it } from "../supervisor/r6-harness"
import { useConfig } from "../supervisor/r6-ask-helpers"

const PREDICT_MARKER = PREDICT_SYSTEM.slice(0, 40)
const RECAP_MARKER = RECAP_SYSTEM.slice(0, 40)

function addTurn(sessionID: SessionID, replyText: string, opts?: { incomplete?: boolean }) {
  return Effect.gen(function* () {
    const sessions = yield* Session.Service
    const now = Date.now()
    const providerID = ProviderV2.ID.make("test")
    const modelID = ModelV2.ID.make("test-model")
    const userID = MessageID.ascending()
    yield* sessions.updateMessage({
      id: userID,
      sessionID,
      role: "user",
      agent: "build",
      model: { providerID, modelID },
      time: { created: now },
    })
    yield* sessions.updatePart({
      id: PartID.ascending(),
      messageID: userID,
      sessionID,
      type: "text",
      text: "USER-TURN-MARKER",
    })
    const assistantID = MessageID.ascending()
    yield* sessions.updateMessage({
      id: assistantID,
      sessionID,
      role: "assistant",
      parentID: userID,
      mode: "build",
      agent: "build",
      cost: 0,
      path: { cwd: "/tmp", root: "/tmp" },
      providerID,
      modelID,
      time: opts?.incomplete ? { created: now } : { created: now, completed: now },
      tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    })
    yield* sessions.updatePart({
      id: PartID.ascending(),
      messageID: assistantID,
      sessionID,
      type: "text",
      text: replyText,
    })
  })
}

function hitsFor(hits: { body: unknown }[], marker: string) {
  return hits.filter((hit) => JSON.stringify(hit.body).includes(marker))
}

it.instance(
  "recap writes one ignored synthetic note per last activity",
  () =>
    Effect.gen(function* () {
      const { llm } = yield* useConfig()
      const sessions = yield* Session.Service
      const prompt = yield* SessionPrompt.Service
      const chat = yield* sessions.create({ permission: allowAll })
      yield* addTurn(chat.id, "Shipped the recap fix and the suites are green.")
      yield* llm.textMatch(
        (hit) => JSON.stringify(hit.body).includes(RECAP_MARKER),
        "Goal is to ship 0.1.9 clean and stable. Next step: run the user test.",
      )

      const first = yield* prompt.recap({ sessionID: chat.id })
      expect(first).toBe("Goal is to ship 0.1.9 clean and stable. Next step: run the user test.")
      expect(hitsFor(yield* llm.hits, RECAP_MARKER)).toHaveLength(1)

      const history = yield* sessions.messages({ sessionID: chat.id })
      const parts = history.flatMap((message) => message.parts)
      const note = parts.find(
        (part): part is SessionV1.TextPart =>
          part.type === "text" && part.ignored === true && part.metadata?.recap !== undefined,
      )
      expect(note?.type).toBe("text")
      if (!note) throw new Error("missing recap note")
      expect(note.synthetic).toBe(true)
      expect(note.ignored).toBe(true)
      expect(note.text).toBe("recap: Goal is to ship 0.1.9 clean and stable. Next step: run the user test.")
      expect(note.metadata?.recap).toMatchObject({ lastActivity: expect.any(Number) })
      const visible = parts.flatMap((part) => (part.type === "text" && !part.ignored ? [part.text] : []))
      expect(visible).not.toContain(note.text)

      const second = yield* prompt.recap({ sessionID: chat.id })
      expect(second).toBe(first)
      expect(hitsFor(yield* llm.hits, RECAP_MARKER)).toHaveLength(1)

      yield* addTurn(chat.id, "The follow-up turn finished too.")
      yield* llm.textMatch(
        (hit) => JSON.stringify(hit.body).includes(RECAP_MARKER),
        "Goal is to ship 0.1.9 clean and stable. Next step: run the user test.",
      )
      const third = yield* prompt.recap({ sessionID: chat.id })
      expect(third).toBe(first)
      expect(hitsFor(yield* llm.hits, RECAP_MARKER)).toHaveLength(2)
    }),
  60_000,
)

it.instance(
  "recap skips child, empty, incomplete, and failing turns",
  () =>
    Effect.gen(function* () {
      const { llm } = yield* useConfig()
      const sessions = yield* Session.Service
      const prompt = yield* SessionPrompt.Service
      const empty = yield* sessions.create({ permission: allowAll })
      const parent = yield* sessions.create({ permission: allowAll })
      const child = yield* sessions.create({ parentID: parent.id, permission: allowAll })
      const running = yield* sessions.create({ permission: allowAll })
      yield* addTurn(child.id, "CHILD-REPLY")
      yield* addTurn(running.id, "STILL-RUNNING", { incomplete: true })
      const failed = yield* sessions.create({ permission: allowAll })
      yield* addTurn(failed.id, "FAIL-REPLY")
      yield* llm.push(reply().streamError("boom").item())

      expect(yield* prompt.recap({ sessionID: empty.id })).toBe("")
      expect(yield* prompt.recap({ sessionID: child.id })).toBe("")
      expect(yield* prompt.recap({ sessionID: running.id })).toBe("")
      expect(yield* prompt.recap({ sessionID: failed.id })).toBe("")
      const failures = hitsFor(yield* llm.hits, RECAP_MARKER)
      expect(failures).toHaveLength(1)
      expect(yield* prompt.recap({ sessionID: failed.id })).toBe("")
      expect(hitsFor(yield* llm.hits, RECAP_MARKER)).toHaveLength(1)
    }),
  60_000,
)

it.instance(
  "a hung recap call is abandoned by the shared timeout",
  () =>
    Effect.gen(function* () {
      const { llm } = yield* useConfig()
      const sessions = yield* Session.Service
      const prompt = yield* SessionPrompt.Service
      const chat = yield* sessions.create({ permission: allowAll })
      yield* addTurn(chat.id, "HANG-REPLY")
      yield* llm.push(reply().hang().item())
      __setPredictTimeoutMsForTest(60)
      yield* Effect.gen(function* () {
        expect(yield* prompt.recap({ sessionID: chat.id })).toBe("")
        expect(hitsFor(yield* llm.hits, RECAP_MARKER)).toHaveLength(1)
        expect(yield* prompt.recap({ sessionID: chat.id })).toBe("")
        expect(hitsFor(yield* llm.hits, RECAP_MARKER)).toHaveLength(1)
      }).pipe(Effect.ensuring(Effect.sync(() => __setPredictTimeoutMsForTest(PREDICT_TIMEOUT_MS))))
    }),
  60_000,
)

it.instance(
  "predict reuses one model call per last activity",
  () =>
    Effect.gen(function* () {
      const { llm } = yield* useConfig()
      const sessions = yield* Session.Service
      const prompt = yield* SessionPrompt.Service
      const chat = yield* sessions.create({ permission: allowAll })
      yield* addTurn(chat.id, "CACHE-FIRST-REPLY")
      yield* llm.textMatch(
        (hit) =>
          JSON.stringify(hit.body).includes(PREDICT_MARKER) && JSON.stringify(hit.body).includes("CACHE-FIRST-REPLY"),
        "run the first tests",
      )
      yield* llm.textMatch(
        (hit) =>
          JSON.stringify(hit.body).includes(PREDICT_MARKER) && JSON.stringify(hit.body).includes("CACHE-SECOND-REPLY"),
        "run the second tests",
      )

      expect(yield* prompt.predict({ sessionID: chat.id })).toBe("run the first tests")
      expect(yield* prompt.predict({ sessionID: chat.id })).toBe("run the first tests")
      expect(hitsFor(yield* llm.hits, PREDICT_MARKER)).toHaveLength(1)

      yield* addTurn(chat.id, "CACHE-SECOND-REPLY")
      expect(yield* prompt.predict({ sessionID: chat.id })).toBe("run the second tests")
      expect(yield* prompt.predict({ sessionID: chat.id })).toBe("run the second tests")
      expect(hitsFor(yield* llm.hits, PREDICT_MARKER)).toHaveLength(2)
    }),
  60_000,
)

it.instance(
  "a failing predict call is cached for the same last activity",
  () =>
    Effect.gen(function* () {
      const { llm } = yield* useConfig()
      const sessions = yield* Session.Service
      const prompt = yield* SessionPrompt.Service
      const chat = yield* sessions.create({ permission: allowAll })
      yield* addTurn(chat.id, "PREDICT-FAIL-REPLY")
      yield* llm.push(reply().streamError("boom").item())

      expect(yield* prompt.predict({ sessionID: chat.id })).toBe("")
      expect(yield* prompt.predict({ sessionID: chat.id })).toBe("")
      expect(hitsFor(yield* llm.hits, PREDICT_MARKER)).toHaveLength(1)
    }),
  60_000,
)

test("recap prompt input excludes execution context and quoted user text and caps at 4 KB", () => {
  const checkpoint = [
    "Topic: Ship the clean stable release",
    "",
    "### Execution context",
    "_Instructions here_",
    "> Read /home/owner/BRIEF-COMMON.md and follow it verbatim",
    "SECRET-EXECUTION-MARKER",
    "",
    "### Live resources",
    "branch dev/0.1.9-uxfix",
    "",
    "### Session metadata",
    "(none yet)",
    "",
    "### Discovered",
    "- CHECKPOINT-DISCOVERED-MARKER",
    "",
    "### Dead ends",
    "- CHECKPOINT-DEAD-END-MARKER",
  ].join("\n")

  const input = recapPromptText(checkpoint, "LAST-ASSISTANT-MARKER")
  expect(input).toContain("Topic: Ship the clean stable release")
  expect(input).toContain("CHECKPOINT-DISCOVERED-MARKER")
  expect(input).toContain("CHECKPOINT-DEAD-END-MARKER")
  expect(input).toContain("LAST-ASSISTANT-MARKER")
  expect(input).not.toContain("Execution context")
  expect(input).not.toContain("SECRET-EXECUTION-MARKER")
  expect(input).not.toContain("BRIEF-COMMON.md")
  expect(input).not.toContain("_Instructions here_")
  expect(input).not.toContain("(none yet)")

  const capped = recapPromptText("HEAD-" + "x".repeat(RECAP_INPUT_MAX_BYTES), "TAIL-RECAP-MARKER")
  expect(new TextEncoder().encode(capped).length).toBeLessThanOrEqual(RECAP_INPUT_MAX_BYTES)
  expect(capped).toContain("TAIL-RECAP-MARKER")
  expect(capped).not.toContain("HEAD-")
})
