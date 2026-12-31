import { describe, expect, test } from "bun:test"
import { Effect, Fiber, Stream } from "effect"
import type { LLMEvent } from "@opencode-ai/llm"
import type { SessionV1 } from "@opencode-ai/core/v1/session"
import type { Agent } from "../../src/agent/agent"
import type { Provider } from "../../src/provider/provider"
import { readJudgeIndex, runMaxStep, userRequest, type MaxStepInput } from "../../src/session/max-mode"
import type { SessionProcessor } from "../../src/session/processor"

const mockAgent = {
  name: "max",
  description: "max mode",
  mode: "max",
  permission: [],
  options: {},
} as unknown as Agent.Info

const mockModel: Provider.Model = {
  id: "test-model" as any,
  providerID: "test-provider" as any,
} as Provider.Model

const mockUser = {} as SessionV1.User

function candidateStream(): Stream.Stream<LLMEvent, unknown> {
  const events: LLMEvent[] = [
    { type: "text-delta", text: "hello" } as any,
    { type: "step-finish", usage: { input: 10, output: 5, reasoning: 0, cache: { read: 0, write: 0 } }, reason: "stop" } as any,
  ]
  return Stream.fromIterable(events)
}

function hangingStream(): Stream.Stream<LLMEvent, unknown> {
  return Stream.never
}

function makeInput(overrides: Partial<MaxStepInput> = {}): { input: MaxStepInput; statusLog: (string | undefined)[] } {
  const statusLog: (string | undefined)[] = []
  const input: MaxStepInput = {
    user: mockUser,
    sessionID: "ses_test",
    model: mockModel,
    agent: mockAgent,
    system: [],
    messages: [],
    tools: {},
    candidates: 2,
    setStatus: (message: string | undefined) =>
      Effect.sync(() => {
        statusLog.push(message)
      }),
    llm: {
      stream: () => candidateStream(),
    } as any,
    handle: {
      process: () => Effect.succeed("stop" as SessionProcessor.Result),
      replay: () => Effect.succeed("stop" as SessionProcessor.Result),
      message: {} as any,
      updateToolCall: () => Effect.succeed(undefined),
      completeToolCall: () => Effect.void,
    } as unknown as SessionProcessor.Handle,
    ...overrides,
  }
  return { input, statusLog }
}

function pollStatusLog(statusLog: (string | undefined)[], needle: string, timeoutMs = 5000): Promise<void> {
  return new Promise((resolve, reject) => {
    const deadline = Date.now() + timeoutMs
    const check = () => {
      if (statusLog.includes(needle)) return resolve()
      if (Date.now() > deadline) return reject(new Error(`timed out waiting for "${needle}" in statusLog: ${JSON.stringify(statusLog)}`))
      setTimeout(check, 5)
    }
    check()
  })
}

describe("max-mode status cleanup", () => {
  test("status set to 'thinking -- N candidates' then cleared on normal success", async () => {
    const { input, statusLog } = makeInput()

    await Effect.runPromise(runMaxStep(input) as Effect.Effect<any>)

    expect(statusLog).toContain("thinking -- 2 candidates")
    expect(statusLog).toContain("judging 2 candidates")
    expect(statusLog[statusLog.length - 1]).toBeUndefined()
  })

  test("Effect.ensuring clears status when inner effect fails (unit)", async () => {
    const statusLog: (string | undefined)[] = []
    const setStatus = (message: string | undefined) =>
      Effect.sync(() => {
        statusLog.push(message)
      })

    const effect = Effect.gen(function* () {
      return yield* Effect.gen(function* () {
        yield* setStatus("thinking -- 2 candidates")
        yield* Effect.fail(new Error("simulated judge failure"))
      }).pipe(Effect.ensuring(setStatus(undefined)))
    })

    await Effect.runPromise(effect.pipe(Effect.catch(() => Effect.void)) as Effect.Effect<any>)

    expect(statusLog).toContain("thinking -- 2 candidates")
    expect(statusLog).toContain(undefined)
  })

  test("status cleared when all candidates fail (fallback path)", async () => {
    const { input, statusLog } = makeInput({
      candidates: 2,
      llm: { stream: () => Stream.fail(new Error("simulated failure")) } as any,
    })

    await Effect.runPromise(runMaxStep(input) as Effect.Effect<any>)

    expect(statusLog).toContain("thinking -- 2 candidates")
    expect(statusLog).toContain("max mode candidates failed, retrying as single process")
    expect(statusLog).toContain(undefined)
  })

  test("status surfaces judge failure notice before replaying candidate 0", async () => {
    const { input, statusLog } = makeInput({
      candidates: 2,
      llm: {
        stream: (params: any) =>
          params.toolChoice === "none" ? Stream.fail(new Error("judge unavailable")) : candidateStream(),
      } as any,
    })

    await Effect.runPromise(runMaxStep(input) as Effect.Effect<any>)

    expect(statusLog).toContain("max mode judge failed, using first candidate")
    expect(statusLog[statusLog.length - 1]).toBeUndefined()
  })

  test("status cleared via ensuring on fiber interruption during judge (integration)", async () => {
    // Candidates complete normally (toolChoice !== "none"), but the judge's
    // LLM call hangs (toolChoice === "none" -- the exact signature judge()
    // uses, max-mode.ts:230). We fork runMaxStep, wait for status to reach
    // "judging 2 candidates", then interrupt the fiber. Effect.ensuring must
    // clear status even though the fiber never reaches the explicit
    // setStatus(undefined) after judge().
    const statusLog: (string | undefined)[] = []
    const input: MaxStepInput = {
      user: mockUser,
      sessionID: "ses_test",
      model: mockModel,
      agent: mockAgent,
      system: [],
      messages: [],
      tools: {},
      candidates: 2,
      setStatus: (message: string | undefined) =>
        Effect.sync(() => {
          statusLog.push(message)
        }),
      llm: {
        stream: (params: any) =>
          params.toolChoice === "none" ? hangingStream() : candidateStream(),
      } as any,
      handle: {
        process: () => Effect.succeed("stop" as SessionProcessor.Result),
        replay: () => Effect.succeed("stop" as SessionProcessor.Result),
        message: {} as any,
        updateToolCall: () => Effect.succeed(undefined),
        completeToolCall: () => Effect.void,
      } as unknown as SessionProcessor.Handle,
    }

    const fiber = Effect.runFork(runMaxStep(input) as Effect.Effect<any>)

    // Wait until judge status is set (candidates completed, judge started)
    await pollStatusLog(statusLog, "judging 2 candidates")

    // Interrupt -- simulates user switching away from max while judge's LLM
    // stream is in flight
    await Effect.runPromise(Fiber.interrupt(fiber))

    // Effect.ensuring must have cleared status
    const last = statusLog[statusLog.length - 1]
    expect(last).toBeUndefined()
  })
})

describe("max-mode judge", () => {
  const says = (text: string) =>
    Stream.fromIterable<LLMEvent>([
      { type: "text-delta", text } as any,
      { type: "step-finish", usage: undefined, reason: "stop" } as any,
    ])

  // Candidates get the texts in order; the judge call (toolChoice "none") gets `verdict`.
  function ensemble(texts: string[], verdict: string) {
    const judged: any[] = []
    const replayed: any[] = []
    let next = 0
    const { input } = makeInput({
      candidates: texts.length,
      system: ["You are a coding agent"],
      messages: [
        { role: "user", content: "older question" },
        { role: "assistant", content: "older answer" },
        {
          role: "user",
          content: [
            { type: "text", text: "rename the file" },
            { type: "text", text: "<system-reminder>\nprivate\n</system-reminder>" },
          ],
        },
      ],
      llm: {
        stream: (params: any) => {
          if (params.toolChoice !== "none") return says(texts[next++])
          judged.push(params)
          return says(verdict)
        },
      } as any,
    })
    ;(input.handle as any).replay = (value: any) => {
      replayed.push(value)
      return Effect.succeed("stop")
    }
    return { input, judged, replayed }
  }

  test("the judge gets only its own instructions, and the user's request", async () => {
    const run = ensemble(["a", "b", "c"], "2")
    await Effect.runPromise(runMaxStep(run.input) as Effect.Effect<any>)
    expect(run.judged).toHaveLength(1)
    expect(run.judged[0].prebuiltSystem).toHaveLength(1)
    expect(run.judged[0].prebuiltSystem[0]).toContain("You are a judge")
    expect(run.judged[0].messages[0].content).toContain("User request:\nrename the file\n")
    expect(run.judged[0].messages[0].content).not.toContain("private")
    expect(run.replayed).toHaveLength(1)
    expect(run.replayed[0].text).toBe("c")
    expect(run.replayed[0].selection).toEqual({ winner: 2, total: 3, unjudged: undefined })
  })

  test("a reply that names no candidate is not shown as a choice", async () => {
    for (const reply of ["the second one", "7"]) {
      const run = ensemble(["a", "b"], reply)
      await Effect.runPromise(runMaxStep(run.input) as Effect.Effect<any>)
      expect(run.replayed[0].selection).toEqual({ winner: 0, total: 2, unjudged: true })
    }
  })

  test("a candidate that loops is dropped, the others go on; only when all loop the step repeats", async () => {
    const loop = "I will now check the file again and then continue with the work. ".repeat(400)
    const run = ensemble([loop, "good", "better"], "1")
    expect(await Effect.runPromise(runMaxStep(run.input) as Effect.Effect<any>)).toBe("stop")
    expect(run.replayed[0].text).toBe("better")
    expect(run.replayed[0].selection.total).toBe(2)

    const all = ensemble([loop, loop], "0")
    expect(await Effect.runPromise(runMaxStep(all.input) as Effect.Effect<any>)).toBe("text-repeat")
    expect(all.replayed).toHaveLength(0)
  })

  test("readJudgeIndex and userRequest", () => {
    expect(readJudgeIndex("1", 3)).toBe(1)
    expect(readJudgeIndex("Candidate 2 is best", 3)).toBe(2)
    expect(readJudgeIndex("3", 3)).toBeUndefined()
    expect(readJudgeIndex("", 3)).toBeUndefined()
    expect(userRequest([])).toBe("")
    expect(userRequest([{ role: "user", content: "x".repeat(5000) }])).toHaveLength(2000)
  })
})
