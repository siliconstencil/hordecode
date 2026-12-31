import { expect, test } from "bun:test"
import { Effect, Layer } from "effect"
import { SessionPrompt } from "@/session/prompt"
import { injectScheduledPrompt, runCronShell } from "@/session/session"
import { tmpdir } from "../fixture/fixture"
import { realpathSync } from "fs"

test("cron does not import the core prompt module", async () => {
  const source = await Bun.file(new URL("../../src/session/session.ts", import.meta.url)).text()
  expect(source).not.toContain("@opencode-ai/core/session/prompt")
  expect(source).toContain("@/session/prompt")
})

test("cron injects a hook prompt through the mounted SessionPrompt service", async () => {
  const calls: Array<Record<string, unknown>> = []
  const layer = Layer.succeed(SessionPrompt.Service, {
    prompt: (input: Record<string, unknown>) =>
      Effect.sync(() => {
        calls.push(input)
        return { info: { role: "assistant" }, parts: [] } as never
      }),
  } as never)

  await Effect.runPromise(
    injectScheduledPrompt({
      sessionID: "ses_test" as never,
      value: "[cron fire] go",
      origin: { kind: "cron", taskId: "t1", kindOfTask: "cron", firedAt: "2026-01-01T00:00:00Z" },
      priority: "later",
      isMeta: true,
    }).pipe(Effect.provide(layer)),
  )

  expect(calls).toHaveLength(1)
  expect(calls[0].source).toBe("hook")
  expect(calls[0].sessionID).toBe("ses_test")
  expect((calls[0].parts as Array<{ text: string }>)[0].text).toBe("[cron fire] go")
})

// A one-shot job whose model call failed was deleted as done: the scheduler only heard that the prompt was taken.
const outcome = (error?: { name: string; data: Record<string, unknown> }) =>
  Effect.runPromise(
    injectScheduledPrompt({
      sessionID: "ses_test" as never,
      value: "[cron fire] go",
      origin: { kind: "cron", taskId: "t1", kindOfTask: "cron" },
    }).pipe(
      Effect.provide(
        Layer.succeed(SessionPrompt.Service, {
          prompt: () => Effect.succeed({ info: { role: "assistant", error }, parts: [] }),
        } as never),
      ),
    ),
  )

test("a turn that ended in a model error is reported as failed, a stopped one is not", async () => {
  expect(await outcome({ name: "APIError", data: { message: "Internal Server Error\nmore" } })).toEqual({
    failed: "Internal Server Error",
  })
  expect(await outcome({ name: "MessageAbortedError", data: { message: "stopped" } })).toBeUndefined()
  expect(await outcome()).toBeUndefined()
})

test("a scheduled command runs in the folder of its session", async () => {
  await using dir = await tmpdir()
  expect((await runCronShell("pwd -P", dir.path)).stdout.trim()).toBe(realpathSync(dir.path))
  expect(realpathSync(dir.path)).not.toBe(realpathSync(process.cwd()))
})
