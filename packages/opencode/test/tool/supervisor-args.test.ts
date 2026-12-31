import { describe, expect, test } from "bun:test"
import { Effect, Schema } from "effect"
import { Parameters, formatSupervisorValidationError } from "../../src/tool/supervisor"
import { repairSupervisorNumbers } from "../../src/tool/input-repair"
import { normalizeToolInput } from "../../src/tool/tool"

const decode = (input: unknown) =>
  Effect.runPromiseExit(Schema.decodeUnknownEffect(Parameters)(repairSupervisorNumbers(input)))

describe("supervisor numeric fields", () => {
  test("a plain integer string for timeout_ms decodes to a number", async () => {
    const exit = await decode({ operation: { action: "wait", supervisor_id: "main", timeout_ms: "600000" } })
    expect(exit._tag).toBe("Success")
    if (exit._tag !== "Success") return
    expect((exit.value.operation as { timeout_ms?: number }).timeout_ms).toBe(600000)
  })

  test("a plain integer string for limit decodes to a number", async () => {
    const exit = await decode({ operation: { action: "models", limit: "20" } })
    expect(exit._tag).toBe("Success")
    if (exit._tag !== "Success") return
    expect((exit.value.operation as { limit?: number }).limit).toBe(20)
  })

  test("an actual number is left untouched", async () => {
    const exit = await decode({ operation: { action: "wait", supervisor_id: "main", timeout_ms: 300000 } })
    expect(exit._tag).toBe("Success")
    if (exit._tag !== "Success") return
    expect((exit.value.operation as { timeout_ms?: number }).timeout_ms).toBe(300000)
  })

  test("a spawn without subagent_type decodes", async () => {
    const exit = await decode({ operation: { action: "spawn", description: "Inspect", prompt: "Read the file" } })
    expect(exit._tag).toBe("Success")
  })

  test("a run without subagent_type decodes", async () => {
    const exit = await decode({ operation: { action: "run", description: "Inspect", prompt: "Read the file" } })
    expect(exit._tag).toBe("Success")
  })

  test("an explicit subagent_type still decodes", async () => {
    const exit = await decode({ operation: { action: "run", description: "Inspect", prompt: "Read", subagent_type: "explore" } })
    expect(exit._tag).toBe("Success")
    if (exit._tag !== "Success") return
    expect((exit.value.operation as { subagent_type?: string }).subagent_type).toBe("explore")
  })

  test("the supervisor normalization path applies the repair", async () => {
    const input = { operation: { action: "wait", supervisor_id: "main", timeout_ms: "600000" } }
    const exit = await Effect.runPromiseExit(Schema.decodeUnknownEffect(Parameters)(normalizeToolInput(input, "supervisor")))
    expect(exit._tag).toBe("Success")
    if (exit._tag !== "Success") return
    expect((exit.value.operation as { timeout_ms?: number }).timeout_ms).toBe(600000)
  })

  test("a non-integer string still fails as before", async () => {
    for (const bad of ["600000.5", "soon", "1e3", ""]) {
      const exit = await decode({ operation: { action: "wait", supervisor_id: "main", timeout_ms: bad } })
      expect(exit._tag).toBe("Failure")
    }
  })

  test("the validation message names the field and one valid example", async () => {
    const error = await Effect.runPromise(
      Effect.flip(Schema.decodeUnknownEffect(Parameters)({ operation: { action: "run", prompt: "Read" } })),
    )
    const message = formatSupervisorValidationError(error)
    expect(message).toContain("operation.description")
    expect(message).toContain('"action":"run"')
    expect(message).toContain('"subagent_type":"general"')
    expect(message).not.toContain("\n")
    expect(message).not.toContain("Valid fields")
  })

  test("a wrong numeric type is named as a number problem", async () => {
    const error = await Effect.runPromise(
      Effect.flip(
        Schema.decodeUnknownEffect(Parameters)({ operation: { action: "wait", supervisor_id: "main", timeout_ms: "soon" } }),
      ),
    )
    const message = formatSupervisorValidationError(error)
    expect(message).toContain("operation.timeout_ms")
    expect(message).toContain("must be a number")
  })
})
