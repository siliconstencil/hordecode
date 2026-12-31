import { expect, test } from "bun:test"
import { contextAnswer, contextUsage } from "../../src/util/context-usage"

const answer = (id: string, output = 10, extra: { summary?: boolean; error?: unknown } = {}) => ({
  id,
  role: "assistant" as const,
  tokens: { input: 1_000, output, reasoning: 0, cache: { read: 0, write: 0 } },
  ...extra,
})
const user = { role: "user" as const }

test("the last answer that wrote something gives the context size", () => {
  const found = contextAnswer([user, answer("old"), user, answer("current"), answer("running", 0)])
  expect(found?.message.id).toBe("current")
  expect(found?.tokens.input).toBe(1_000)
})

test("after a compaction the size is unknown until the next answer", () => {
  const messages = [user, answer("old"), user, answer("summary", 10, { summary: true })]
  const found = contextAnswer(messages)
  expect(found?.message.id).toBe("summary")
  const usage = contextUsage({ tokens: found!.tokens, model: { limit: { context: 10_000, output: 0 } }, config: {} })
  expect(usage).toMatchObject({ tokens: 0, percent: null })
  expect(contextAnswer([...messages, user, answer("new")])?.tokens.input).toBe(1_000)
})

test("a failed compaction keeps the size of the answer before it", () => {
  const found = contextAnswer([user, answer("old"), user, answer("failed", 10, { summary: true, error: { name: "x" } })])
  expect(found?.message.id).toBe("old")
  expect(found?.tokens.input).toBe(1_000)
})

test("a session without an answer has no size", () => {
  expect(contextAnswer([user])).toBeUndefined()
})

test("a finished summary counts although the provider reported no usage, a running one does not", () => {
  const before = [user, answer("old"), user]
  const summary = { ...answer("summary", 0, { summary: true }), finish: "stop" }
  expect(contextAnswer([...before, summary])?.message.id).toBe("summary")
  expect(contextAnswer([...before, { ...summary, finish: undefined }])?.message.id).toBe("old")
  expect(contextAnswer([...before, { ...summary, error: { name: "x" } }])?.message.id).toBe("old")
})
