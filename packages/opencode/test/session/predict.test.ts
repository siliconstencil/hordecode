import { expect, test } from "bun:test"
import { Effect } from "effect"
import { Session } from "@/session/session"
import { MessageID, PartID, type SessionID } from "../../src/session/schema"
import {
  SessionPrompt,
  PREDICT_SYSTEM,
  PREDICT_TIMEOUT_MS,
  __setPredictTimeoutMsForTest,
} from "../../src/session/prompt"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { ModelV2 } from "@opencode-ai/core/model"
import { reply } from "../lib/llm-server"
import { allowAll, it } from "../supervisor/r6-harness"
import { useConfig } from "../supervisor/r6-ask-helpers"

const USER_MARKER = "USER-TURN-MARKER"
const PREDICT_MARKER = PREDICT_SYSTEM.slice(0, 40)

function addTurn(
  sessionID: SessionID,
  replyText: string,
  opts?: { incomplete?: boolean; modelID?: string; providerID?: string },
) {
  return Effect.gen(function* () {
    const sessions = yield* Session.Service
    const now = Date.now()
    const providerID = ProviderV2.ID.make(opts?.providerID ?? "test")
    const modelID = ModelV2.ID.make(opts?.modelID ?? "test-model")
    const user = yield* sessions.updateMessage({
      id: MessageID.ascending(),
      sessionID,
      role: "user",
      agent: "build",
      model: { providerID, modelID },
      time: { created: now },
    })
    yield* sessions.updatePart({
      id: PartID.ascending(),
      sessionID,
      messageID: user.id,
      type: "text",
      text: USER_MARKER,
    })
    const assistant = yield* sessions.updateMessage({
      id: MessageID.ascending(),
      sessionID,
      role: "assistant",
      parentID: user.id,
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
      sessionID,
      messageID: assistant.id,
      type: "text",
      text: replyText,
    })
  })
}

function predictHits(hits: { body: Record<string, unknown> }[]) {
  return hits.filter((hit) => JSON.stringify(hit.body).includes(PREDICT_MARKER))
}

test("predict system prompt requires conversation-specific language-matched suggestions and an empty fallback", () => {
  expect(PREDICT_SYSTEM).toContain("this conversation")
  expect(PREDICT_SYSTEM).toContain("same language as the user")
  expect(PREDICT_SYSTEM).toContain("empty string")
  expect(PREDICT_SYSTEM).toContain("push")
  expect(PREDICT_SYSTEM).toContain("reset --hard")
  expect(PREDICT_SYSTEM).toContain("sending messages")
})

it.instance(
  "predict suggests the next prompt from the last finished assistant reply without writing messages",
  () =>
    Effect.gen(function* () {
      const { llm } = yield* useConfig()
      const sessions = yield* Session.Service
      const prompt = yield* SessionPrompt.Service
      const chat = yield* sessions.create({ permission: allowAll })
      yield* addTurn(chat.id, "FINISHED-REPLY-MARKER")
      yield* llm.textMatch(
        (hit) =>
          JSON.stringify(hit.body).includes("FINISHED-REPLY-MARKER") &&
          JSON.stringify(hit.body).includes(PREDICT_MARKER),
        "run the tests",
      )

      const before = yield* sessions.messages({ sessionID: chat.id })
      const result = yield* prompt.predict({ sessionID: chat.id })
      expect(result).toBe("run the tests")

      const hits = yield* llm.hits
      const calls = predictHits(hits)
      expect(calls).toHaveLength(1)
      const body = JSON.stringify(calls[0].body)
      expect(body).toContain(PREDICT_MARKER)
      expect(body).toContain("FINISHED-REPLY-MARKER")
      // The user's own message sets the language of the suggestion.
      expect(body).toContain(USER_MARKER)
      expect((calls[0].body as { model?: string }).model).toBe("test-model")

      const after = yield* sessions.messages({ sessionID: chat.id })
      expect(after.map((message) => message.info.id)).toEqual(before.map((message) => message.info.id))
    }),
  60_000,
)

it.instance(
  "predict returns an empty string when experimental.predict_next_prompt is false",
  () =>
    Effect.gen(function* () {
      const { llm } = yield* useConfig({ experimental: { predict_next_prompt: false } })
      const sessions = yield* Session.Service
      const prompt = yield* SessionPrompt.Service
      const chat = yield* sessions.create({ permission: allowAll })
      yield* addTurn(chat.id, "FINISHED-REPLY-MARKER")
      const before = (yield* llm.hits).length

      expect(yield* prompt.predict({ sessionID: chat.id })).toBe("")
      expect((yield* llm.hits).length).toBe(before)
    }),
  60_000,
)

it.instance(
  "predict never calls the model for subagent sessions",
  () =>
    Effect.gen(function* () {
      const { llm } = yield* useConfig()
      const sessions = yield* Session.Service
      const prompt = yield* SessionPrompt.Service
      const parent = yield* sessions.create({ permission: allowAll })
      const child = yield* sessions.create({ parentID: parent.id, permission: allowAll })
      yield* addTurn(child.id, "CHILD-REPLY-MARKER")
      const before = (yield* llm.hits).length

      expect(yield* prompt.predict({ sessionID: child.id })).toBe("")
      expect((yield* llm.hits).length).toBe(before)
    }),
  60_000,
)

it.instance(
  "predict returns an empty string without a finished assistant reply",
  () =>
    Effect.gen(function* () {
      const { llm } = yield* useConfig()
      const sessions = yield* Session.Service
      const prompt = yield* SessionPrompt.Service
      const empty = yield* sessions.create({ permission: allowAll })
      const running = yield* sessions.create({ permission: allowAll })
      yield* addTurn(running.id, "STILL-RUNNING-MARKER", { incomplete: true })
      const before = (yield* llm.hits).length

      expect(yield* prompt.predict({ sessionID: empty.id })).toBe("")
      expect(yield* prompt.predict({ sessionID: running.id })).toBe("")
      expect((yield* llm.hits).length).toBe(before)
    }),
  60_000,
)

it.instance(
  "predict caps the last assistant text at 4 KB before calling the model",
  () =>
    Effect.gen(function* () {
      const { llm } = yield* useConfig()
      const sessions = yield* Session.Service
      const prompt = yield* SessionPrompt.Service
      const chat = yield* sessions.create({ permission: allowAll })
      yield* addTurn(chat.id, "HEAD-MARKER" + "x".repeat(6000) + "TAIL-MARKER")
      yield* llm.textMatch(
        (hit) => JSON.stringify(hit.body).includes("TAIL-MARKER") && JSON.stringify(hit.body).includes(PREDICT_MARKER),
        "cap ok",
      )

      expect(yield* prompt.predict({ sessionID: chat.id })).toBe("cap ok")
      const calls = predictHits(yield* llm.hits)
      expect(calls).toHaveLength(1)
      const body = JSON.stringify(calls[0].body)
      expect(body).toContain("TAIL-MARKER")
      expect(body).not.toContain("HEAD-MARKER")
    }),
  60_000,
)

it.instance(
  "a hung predict call is abandoned by the timeout",
  () =>
    Effect.gen(function* () {
      __setPredictTimeoutMsForTest(60)
      const { llm } = yield* useConfig()
      const sessions = yield* Session.Service
      const prompt = yield* SessionPrompt.Service
      const chat = yield* sessions.create({ permission: allowAll })
      yield* addTurn(chat.id, "HANG-REPLY-MARKER")
      yield* llm.push(reply().hang().item())

      const started = Date.now()
      const result = yield* prompt.predict({ sessionID: chat.id })
      const elapsed = Date.now() - started
      expect(result).toBe("")
      expect(elapsed).toBeLessThan(2_000)
      expect(predictHits(yield* llm.hits)).toHaveLength(1)
    }).pipe(Effect.ensuring(Effect.sync(() => __setPredictTimeoutMsForTest(PREDICT_TIMEOUT_MS)))),
  60_000,
)

it.instance(
  "a failing predict call returns an empty string",
  () =>
    Effect.gen(function* () {
      const { llm } = yield* useConfig()
      const sessions = yield* Session.Service
      const prompt = yield* SessionPrompt.Service
      const chat = yield* sessions.create({ permission: allowAll })
      yield* addTurn(chat.id, "FAIL-REPLY-MARKER")
      yield* llm.push(reply().streamError("boom").item())

      expect(yield* prompt.predict({ sessionID: chat.id })).toBe("")
    }),
  60_000,
)

it.instance(
  "predict drops irreversible or outward suggestions",
  () =>
    Effect.gen(function* () {
      const { llm } = yield* useConfig()
      const sessions = yield* Session.Service
      const prompt = yield* SessionPrompt.Service
      const blocked = [
        "push the branch to origin",
        "publish the package",
        "release version 2",
        "deploy to production",
        "delete the branch",
        "rm -rf build",
        "force update the refs",
        "reset --hard HEAD~1",
        "send the message to the team",
        "Dal\u0131 yay\u0131nla",
        "Dosyay\u0131 sil",
        "Mesaj\u0131 g\u00f6nder",
      ]
      for (const [index, suggestion] of blocked.entries()) {
        const chat = yield* sessions.create({ permission: allowAll })
        const marker = `UNSAFE-REPLY-${index}`
        yield* addTurn(chat.id, marker)
        yield* llm.textMatch((hit) => JSON.stringify(hit.body).includes(marker), suggestion)
        expect(yield* prompt.predict({ sessionID: chat.id })).toBe("")
      }
    }),
  60_000,
)


it.instance(
  "predict drops a one-word fragment",
  () =>
    Effect.gen(function* () {
      const { llm } = yield* useConfig()
      const sessions = yield* Session.Service
      const prompt = yield* SessionPrompt.Service
      const chat = yield* sessions.create({ permission: allowAll })
      yield* addTurn(chat.id, "ONEWORD-MARKER the cron job ran and printed its result")
      yield* llm.textMatch(
        (hit) => JSON.stringify(hit.body).includes("ONEWORD-MARKER") && JSON.stringify(hit.body).includes(PREDICT_MARKER),
        "signed.",
      )
      expect(yield* prompt.predict({ sessionID: chat.id })).toBe("")
      // A word wrapped in table pipes is still one word.
      yield* addTurn(chat.id, "PIPE-MARKER another reply")
      yield* llm.textMatch(
        (hit) => JSON.stringify(hit.body).includes("PIPE-MARKER") && JSON.stringify(hit.body).includes(PREDICT_MARKER),
        "| word |",
      )
      expect(yield* prompt.predict({ sessionID: chat.id })).toBe("")
      // A role-tagged transcript echo is dropped.
      yield* addTurn(chat.id, "ROLE-MARKER third reply")
      yield* llm.textMatch(
        (hit) => JSON.stringify(hit.body).includes("ROLE-MARKER") && JSON.stringify(hit.body).includes(PREDICT_MARKER),
        "assistant:thought: These settings affect your current conversation",
      )
      expect(yield* prompt.predict({ sessionID: chat.id })).toBe("")
    }),
  60_000,
)
