import { describe, expect, it } from "bun:test"
import { evalScript } from "../src/sandbox"

// Ported behaviors from MiMo 0.1.12
// packages/opencode/src/workflow/sandbox.ts:30-41,47-55,108-146,166-198,333-337.
describe("sandbox advanced options", () => {
  it("deterministic same-seed replay yields an identical Math.random sequence", async () => {
    const body = "return [Math.random(), Math.random(), Math.random()]"
    const first = await evalScript(body, {}, { seed: 1234 })
    const second = await evalScript(body, {}, { seed: 1234 })
    const other = await evalScript(body, {}, { seed: 9876 })

    expect(second).toEqual(first)
    expect(other).not.toEqual(first)
  })

  it("deterministic defaults to true and removes Date", async () => {
    expect(await evalScript("return typeof Date", {})).toBe("undefined")
  })

  it("deterministic: false keeps the stock Date", async () => {
    expect(await evalScript("return typeof Date", {}, { deterministic: false })).toBe("function")
  })

  it("active deadline stops a busy guest without waiting for the wall clock", async () => {
    await expect(
      evalScript("while (true) {}", {}, { activeDeadlineMs: 100, deadlineMs: 60_000 }),
    ).rejects.toThrow()
  })

  it("a parked guest is not charged against the active deadline", async () => {
    const result = await evalScript(
      "const value = await slow(); return value",
      { slow: () => new Promise((resolve) => setTimeout(() => resolve("done"), 250)) },
      { activeDeadlineMs: 100, deadlineMs: 60_000 },
    )
    expect(result).toBe("done")
  })

  it("interrupt stops a busy guest", async () => {
    const started = Date.now()
    await expect(
      evalScript("while (true) {}", {}, { interrupt: () => Date.now() - started > 50, deadlineMs: 60_000 }),
    ).rejects.toThrow()
  })

  it("NUL-safe marshalIn preserves a NUL path from args", async () => {
    const result = await evalScript("return args.path.length", {}, { args: { path: "a\0b" } })
    expect(result).toBe(3)
  })

  it("NUL-safe marshalIn preserves a NUL string returned by a host hook", async () => {
    const result = await evalScript("return echo().length", { echo: () => "x\0y" })
    expect(result).toBe(3)
  })

  it("formats a dumped guest rejection with its name and message", async () => {
    await expect(evalScript("throw new TypeError('boom')", {})).rejects.toThrow("TypeError: boom")
  })

  it("formats a plain guest Error without a redundant name prefix", async () => {
    const error = await evalScript("throw new Error('plain failure')", {}).catch((e: Error) => e)
    expect(error).toBeInstanceOf(Error)
    expect((error as Error).message).toContain("workflow script rejected: plain failure")
    expect((error as Error).message).not.toContain("Error: plain failure")
  })
})
