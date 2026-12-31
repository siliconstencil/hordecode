import { describe, expect, test } from "bun:test"
import { Effect } from "effect"
import { shellWrap, shellInputSchema } from "../../src/tool/shell-wrap"
import type { Def, ExecuteResult } from "../../src/tool/tool"

type Meta = { [key: string]: any }

type Shell = {
  parse(script: string): Effect.Effect<unknown[], unknown>
  recover?(rawArgs: unknown): unknown
}

function makeDef(id: string, shell: Shell, execute: (args: any, ctx: any) => Effect.Effect<ExecuteResult<Meta>, any>) {
  return {
    id,
    description: "test",
    parameters: shellInputSchema,
    execute,
    shell: { description: "t", ...shell },
  } as unknown as Def<typeof shellInputSchema, Meta>
}

describe("shell-wrap-missing-script", () => {
  test("missing script without recover returns 0,0 teaching", async () => {
    const shell = { parse: (s: string) => Effect.succeed([{ operation: s }]) }
    const w = shellWrap(makeDef("t", shell, () => Effect.succeed({ title: "x", output: "x", metadata: {} })))
    const r = await Effect.runPromise(w.execute({} as any, {} as any))
    expect(r.output.includes("script") || r.output.includes("could not run")).toBe(true)
    expect(r.metadata.commands).toBe(0)
    expect(r.metadata.success).toBe(0)
  })
  test("empty script returns 0,0", async () => {
    const shell = { parse: (s: string) => Effect.succeed([{ operation: s }]) }
    const w = shellWrap(makeDef("t", shell, () => Effect.succeed({ title: "x", output: "x", metadata: {} })))
    const r = await Effect.runPromise(w.execute({ script: "   " } as any, {} as any))
    expect(r.output).toContain("script")
    expect(r.metadata.commands).toBe(0)
    expect(r.metadata.success).toBe(0)
  })
  test("recover returns op routed to execute with 1,1 and no teaching", async () => {
    const received: unknown[] = []
    const recovered = { operation: "test", value: "v" }
    const shell = {
      parse: (s: string) => Effect.succeed([{ operation: s }]),
      recover: () => recovered,
    }
    const w = shellWrap(
      makeDef("t", shell, (args) => {
        received.push(args)
        return Effect.succeed({ title: "t: test", output: "ok executed", metadata: { operation: "test" } })
      }),
    )
    const r = await Effect.runPromise(w.execute({ operation: "test" } as any, {} as any))
    expect(received).toEqual([recovered])
    expect(r.metadata.commands).toBe(1)
    expect(r.metadata.success).toBe(1)
    expect(r.output).toContain("ok executed")
    expect(r.output.toLowerCase()).not.toContain("takes a single")
  })
  test("recover failure returns 0,0 json teaching", async () => {
    const recovered = { operation: "test" }
    const shell = { parse: (_: string) => Effect.succeed([]), recover: () => recovered }
    const w = shellWrap(makeDef("t", shell, () => Effect.fail(new Error("validation: missing prompt"))))
    const r = await Effect.runPromise(w.execute({ operation: "test" } as any, {} as any))
    expect(r.metadata.commands).toBe(0)
    expect(r.metadata.success).toBe(0)
    expect(r.output.toLowerCase()).toContain("operation")
  })
})
