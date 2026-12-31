import { describe, expect, test } from "bun:test"
import { Effect, Schema } from "effect"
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
    shell: { description: "test", ...shell },
  } as unknown as Def<typeof shellInputSchema, Meta>
}

function lineParser(script: string) {
  return Effect.succeed(
    script
      .split("\n")
      .filter((line) => line.trim() !== "")
      .map((line) => {
        const tokens = line.trim().split(/\s+/)
        return { operation: tokens[1], value: tokens[2] } as Record<string, unknown>
      }),
  )
}

function makeRecordingExecute(record: { calls: Record<string, unknown>[] }, failOp?: string) {
  return (args: any) => {
    const input = args as Record<string, unknown>
    record.calls.push(input)
    const op = (input as { operation?: string }).operation ?? "?"
    if (failOp && op === failOp) return Effect.fail(new Error(`tool boom on ${input.value}`))
    return Effect.succeed({
      title: op,
      output: `ran ${op}${(input as { value?: string }).value ? " " + (input as { value?: string }).value : ""}`,
      metadata: { operation: op },
    })
  }
}

describe("shell-wrap", () => {
  test("schema accepts script", async () => {
    const d = await Effect.runPromise(Schema.decodeUnknownEffect(shellInputSchema)({ script: "read file.txt" }))
    expect(d.script).toBe("read file.txt")
  })

  test("schema embeds the MiMo script description", async () => {
    const json = JSON.stringify(Schema.toJsonSchemaDocument(shellInputSchema))
    expect(json).toContain("Multi-line shell-style script")
    expect(json).toContain("See the tool description for the verb table.")
  })

  test("single command wraps output and metadata", async () => {
    const record = { calls: [] as Record<string, unknown>[] }
    const wrapped = shellWrap(makeDef("synthetic", { parse: lineParser }, makeRecordingExecute(record)))
    const r = await Effect.runPromise(wrapped.execute({ script: "synthetic create" } as any, {} as any))
    expect(record.calls).toEqual([{ operation: "create", value: undefined }])
    expect(r.output).toContain('<command index="1" operation="create">')
    expect(r.output).toContain("ran create")
    expect(r.output).toContain("</command>")
    expect(r.metadata.commands).toBe(1)
    expect(r.metadata.success).toBe(1)
  })

  test("two commands run in order, both succeed, metadata reflects counts", async () => {
    const record = { calls: [] as Record<string, unknown>[] }
    const wrapped = shellWrap(makeDef("synthetic", { parse: lineParser }, makeRecordingExecute(record)))
    const r = await Effect.runPromise(
      wrapped.execute({ script: "synthetic create A\nsynthetic update B" } as any, {} as any),
    )
    expect(record.calls).toEqual([
      { operation: "create", value: "A" },
      { operation: "update", value: "B" },
    ])
    expect((r.output.match(/<command/g) ?? []).length).toBe(2)
    expect(r.metadata.commands).toBe(2)
    expect(r.metadata.success).toBe(2)
  })

  test("failure on cmd #2 stops; cmd #3 marked not-executed", async () => {
    const record = { calls: [] as Record<string, unknown>[] }
    const wrapped = shellWrap(makeDef("synthetic", { parse: lineParser }, makeRecordingExecute(record, "boom")))
    const r = await Effect.runPromise(
      wrapped.execute({ script: "synthetic create A\nsynthetic boom B\nsynthetic create C" } as any, {} as any),
    )
    expect(record.calls.map((c) => (c as { operation: string }).operation)).toEqual(["create", "boom"])
    expect(r.output).toContain('<command index="2" operation=')
    expect(r.output).toContain('failed="true"')
    expect(r.output).toContain("tool boom on B")
    expect(r.output).toContain("<not-executed>commands #3..#3</not-executed>")
    expect(r.metadata.commands).toBe(3)
    expect(r.metadata.success).toBe(1)
  })

  test("parse error teaching", async () => {
    const shell = {
      parse: (_: string) =>
        Effect.fail({ kind: "unsupported-operator", line: 2, detail: "unsupported shell operator: |" }),
    }
    const wrapped = shellWrap(makeDef("synthetic", shell, () => Effect.succeed({ title: "x", output: "x", metadata: {} })))
    const r = await Effect.runPromise(wrapped.execute({ script: "bad" } as any, {} as any))
    expect(r.output).toContain('<command failed="true">')
    expect(r.output).not.toContain("operation=")
    expect(r.output).toContain("parse error at line 2")
    expect(r.metadata.commands).toBe(0)
    expect(r.metadata.success).toBe(0)
  })

  test("whitespace-only script returns error envelope with 0,0", async () => {
    const record = { calls: [] as Record<string, unknown>[] }
    const shell = { parse: (s: string) => Effect.succeed([{ operation: s } as Record<string, unknown>]) }
    const wrapped = shellWrap(makeDef("synthetic", shell, makeRecordingExecute(record)))
    const r = await Effect.runPromise(wrapped.execute({ script: "   \n  " } as any, {} as any))
    expect(record.calls).toEqual([])
    expect(r.output).toContain('<command failed="true">')
    expect(r.metadata.commands).toBe(0)
    expect(r.metadata.success).toBe(0)
  })

  test("formatFailedCommand escapes operation attribute", async () => {
    const shell = { parse: (_: string) => Effect.succeed([{ operation: 'a"b&<c>' } as Record<string, unknown>]) }
    const wrapped = shellWrap(makeDef("synthetic", shell, () => Effect.fail(new Error("boom"))))
    const r = await Effect.runPromise(wrapped.execute({ script: "x" } as any, {} as any))
    expect(r.output).toContain('operation="a&quot;b&amp;&lt;c&gt;"')
  })

  test("recover path", async () => {
    const shell = {
      parse: (_: string) => Effect.succeed([{ operation: "test" }]),
      recover: (args: unknown) => {
        const o = args as Record<string, unknown>
        if (o && "operation" in o) return o as Record<string, unknown>
        return undefined
      },
    }
    const wrapped = shellWrap(makeDef("test", shell, () => Effect.succeed({ title: "test", output: "ok", metadata: {} })))
    const r = await Effect.runPromise(wrapped.execute({ operation: "test" } as any, {} as any))
    expect(r.output).toContain("ok")
    expect(r.metadata.commands).toBe(1)
    expect(r.metadata.success).toBe(1)
  })

  test("JSON double-escape rescue adds notice", async () => {
    const record = { calls: [] as Record<string, unknown>[] }
    const shell = {
      parse: (script: string) => {
        if (/\\n/.test(script)) return Effect.fail({ kind: "unsupported-operator", line: 1, detail: "literal backslash-n" })
        return lineParser(script)
      },
    }
    const wrapped = shellWrap(makeDef("synthetic", shell, makeRecordingExecute(record)))
    const r = await Effect.runPromise(
      wrapped.execute({ script: "synthetic create A\\nsynthetic update B" } as any, {} as any),
    )
    expect(record.calls).toEqual([
      { operation: "create", value: "A" },
      { operation: "update", value: "B" },
    ])
    expect(r.output).toContain("<notice>")
    expect(r.metadata.success).toBe(2)
  })
})
