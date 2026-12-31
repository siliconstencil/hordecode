import { describe, expect, test } from "bun:test"
import { Clock, Effect, Fiber, Stream } from "effect"
import * as TestClock from "effect/testing/TestClock"
import { LLMError, QuotaExceededReason, ProviderInternalReason } from "@opencode-ai/llm"
import type { SessionV1 } from "@opencode-ai/core/v1/session"
import type { LLM } from "../../../src/session/llm"
import type { Provider } from "../../../src/provider/provider"
import { maybeAdvise } from "../../../src/session/advisor/hook"
import { renderDisplay } from "../../../src/session/advisor/run"

type Msg = SessionV1.WithParts

const user = (text: string, id = "u"): Msg =>
  ({ info: { id, role: "user", sessionID: "s" }, parts: [{ type: "text", text }] }) as unknown as Msg
const failedTool = (error: string): Msg =>
  ({
    info: { id: "a", role: "assistant", sessionID: "s" },
    parts: [{ type: "tool", tool: "bash", callID: `c-${Math.random()}`, state: { status: "error", input: {}, error, time: { start: 0, end: 0 } } }],
  }) as unknown as Msg
const failures = [user("fix the build"), failedTool("exit 1"), failedTool("exit 2"), failedTool("exit 3")]
const reply = '[{"severity":"concern","note":"The same command keeps failing; read the error before retrying."}]'
const mainModel = { providerID: "test", id: "main", limit: { context: 100000 } } as unknown as Provider.Model

const provider = {
  getModel: (providerID: string, id: string) => Effect.succeed({ providerID, id, limit: { context: 100000 } }),
  resolveModelRef: () => Effect.die(new Error("not used")),
} as unknown as Provider.Interface
const missingProvider = {
  getModel: (providerID: string, id: string) =>
    id === "gone" ? Effect.fail(new Error("nope")) : Effect.succeed({ providerID, id, limit: { context: 100000 } }),
  resolveModelRef: () => Effect.die(new Error("not used")),
} as unknown as Provider.Interface

const quota = () => new LLMError({ module: "LLM", method: "stream", reason: new QuotaExceededReason({ message: "insufficient_quota" }) })
const server = () => new LLMError({ module: "LLM", method: "stream", reason: new ProviderInternalReason({ message: "bad gateway", status: 502 }) })

type Behaviour = "ok" | "quota" | "5xx" | "hang"
function llmWith(behaviour: Record<string, Behaviour>) {
  const calls: string[] = []
  const llm = {
    stream: (input: { model: { id: string } }) => {
      const id = String(input.model.id)
      calls.push(id)
      const what = behaviour[id] ?? "ok"
      if (what === "quota") return Stream.fail(quota())
      if (what === "5xx") return Stream.fail(server())
      if (what === "hang") return Stream.never
      return Stream.fromIterable([{ type: "text-delta", text: reply }, { type: "step-finish", usage: { inputTokens: 10, outputTokens: 5 } }])
    },
  } as unknown as LLM.Interface
  return { llm, calls }
}

// Each trigger uses a new user turn id, so the once-per-turn repeat suppression does not hide the second call.
const go = (input: { cfg: object; step: number; sessionID: string; llm: LLM.Interface; prov?: Provider.Interface }) =>
  maybeAdvise({
    cfg: { enabled: true, cooldown_steps: 0, ...input.cfg } as never,
    step: input.step,
    messages: [user("fix the build", `u${input.step}`), ...failures.slice(1)],
    provider: input.prov ?? provider,
    llm: input.llm,
    model: mainModel,
    user: {} as never,
    agent: {} as never,
    sessionID: input.sessionID,
  })
const run = (input: Parameters<typeof go>[0]) => Effect.runPromise(go(input))

describe("advisor model chain", () => {
  test("1. model ok: one call, no note, not a backup", async () => {
    const f = llmWith({})
    const out = await run({ cfg: { model: "test/a", fallback: "test/b" }, step: 2, sessionID: "c1", llm: f.llm })
    expect(f.calls).toEqual(["a"])
    expect(out?.info).toEqual([])
    expect(out?.backup).toBe(false)
    expect(out?.served).toBe("test/a")
  })

  test("2. quota error: fallback serves with a note, next trigger skips the model", async () => {
    const f = llmWith({ a: "quota" })
    const cfg = { model: "test/a", fallback: "test/b" }
    const first = await run({ cfg, step: 2, sessionID: "c2", llm: f.llm })
    expect(f.calls).toEqual(["a", "b"])
    expect(first?.backup).toBe(true)
    expect(first?.served).toBe("test/b")
    expect(first?.info).toEqual([
      "Advisor: test/a failed (quota or credit exhausted), reviewed by test/b",
      "Advisor: test/a skipped for this session (quota or credit exhausted)",
    ])
    expect(first?.notes.length).toBe(1)
    const second = await run({ cfg, step: 3, sessionID: "c2", llm: f.llm })
    expect(f.calls).toEqual(["a", "b", "b"])
    expect(second?.info).toEqual([])
    expect(second?.backup).toBe(true)
    expect(second?.skipped).toEqual([{ model: "test/a", reason: "quota or credit exhausted" }])
  })

  test("3. model and fallback fail: the session model serves", async () => {
    const f = llmWith({ a: "quota", b: "quota" })
    const out = await run({ cfg: { model: "test/a", fallback: "test/b" }, step: 2, sessionID: "c3", llm: f.llm })
    expect(f.calls).toEqual(["a", "b", "main"])
    expect(out?.served).toBe("test/main")
    expect(out?.backup).toBe(true)
    expect(out?.failed).toBeUndefined()
  })

  test("3b. every step failing ends as a failed review, never an exception", async () => {
    const f = llmWith({ a: "5xx", main: "5xx" })
    const out = await run({ cfg: { model: "test/a" }, step: 2, sessionID: "c3b", llm: f.llm })
    expect(f.calls).toEqual(["a", "main"])
    expect(out?.failed).toContain("test/a")
    expect(out?.failed).toContain("test/main")
    expect(renderDisplay(out!.notes, out!.reasons, out!.failed, out!.info)).toContain("Advisor review failed")
  })

  test("4. model hangs, fallback hangs, the session model still serves inside the 60 s budget", async () => {
    const f = llmWith({ a: "hang", b: "hang" })
    const program = Effect.gen(function* () {
      const fiber = yield* Effect.forkChild(go({ cfg: { model: "test/a", fallback: "test/b" }, step: 2, sessionID: "c4", llm: f.llm }))
      yield* TestClock.adjust("19 seconds")
      expect(f.calls).toEqual(["a"])
      yield* TestClock.adjust("1 seconds")
      expect(f.calls).toEqual(["a", "b"])
      yield* TestClock.adjust("20 seconds")
      const out = yield* Fiber.join(fiber)
      return { out, at: yield* Clock.currentTimeMillis }
    }).pipe(Effect.provide(TestClock.layer()))
    const { out, at } = await Effect.runPromise(program)
    expect(at).toBeLessThanOrEqual(60_000)
    expect(f.calls).toEqual(["a", "b", "main"])
    expect(out?.served).toBe("test/main")
    expect(out?.info[0]).toBe("Advisor: test/a failed (timed out), test/b failed (timed out), reviewed by test/main")
  })

  test("4b. every step hanging ends within 60 s with a failed review", async () => {
    const f = llmWith({ a: "hang", b: "hang", main: "hang" })
    const program = Effect.gen(function* () {
      const fiber = yield* Effect.forkChild(go({ cfg: { model: "test/a", fallback: "test/b" }, step: 2, sessionID: "c4b", llm: f.llm }))
      yield* TestClock.adjust("60 seconds")
      const out = yield* Fiber.join(fiber)
      return { out, at: yield* Clock.currentTimeMillis }
    }).pipe(Effect.provide(TestClock.layer()))
    const { out, at } = await Effect.runPromise(program)
    expect(at).toBeLessThanOrEqual(60_000)
    expect(out?.failed).toContain("test/main: timed out")
  })

  test("5. a transient 5xx does not skip the model: the next trigger tries it again", async () => {
    const f = llmWith({ a: "5xx" })
    const cfg = { model: "test/a", fallback: "test/b" }
    const first = await run({ cfg, step: 2, sessionID: "c5", llm: f.llm })
    expect(first?.info).toEqual(["Advisor: test/a failed (provider error), reviewed by test/b"])
    expect(first?.skipped).toEqual([])
    await run({ cfg, step: 3, sessionID: "c5", llm: f.llm })
    expect(f.calls).toEqual(["a", "b", "a", "b"])
  })

  test("6. an unresolvable model is skipped for the session and the next step serves", async () => {
    const f = llmWith({})
    const cfg = { model: "test/gone", fallback: "test/b" }
    const out = await run({ cfg, step: 2, sessionID: "c6", llm: f.llm, prov: missingProvider })
    expect(f.calls).toEqual(["b"])
    expect(out?.backup).toBe(true)
    expect(out?.skipped).toEqual([{ model: "test/gone", reason: "model not available" }])
  })

  test("7. without fallback: behaves as before plus the session model as last step", async () => {
    const f = llmWith({ a: "quota" })
    const out = await run({ cfg: { model: "test/a" }, step: 2, sessionID: "c7", llm: f.llm })
    expect(f.calls).toEqual(["a", "main"])
    expect(out?.served).toBe("test/main")
    // a model equal to the session model is not tried twice
    const g = llmWith({ main: "5xx" })
    await run({ cfg: { model: "test/main", fallback: "test/main" }, step: 2, sessionID: "c7b", llm: g.llm })
    expect(g.calls).toEqual(["main"])
  })
})
