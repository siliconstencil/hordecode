import { describe, expect, test } from "bun:test"
import { Effect, Layer, Schema } from "effect"
import { readFileSync, readdirSync } from "node:fs"
import path from "node:path"
import { Memory } from "@opencode-ai/memory"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder"
import { projectMemoryKey } from "@opencode-ai/core/session/checkpoint-paths"
import { hitMetadata, MemoryTool, Parameters } from "../../src/tool/memory"
import { MemoryDumpTool } from "../../src/tool/memory-dump"
import { Session } from "@/session/session"
import { InstanceState } from "@/effect/instance-state"
import { Agent } from "../../src/agent/agent"
import { Truncate } from "@/tool/truncate"
import { SessionID, MessageID } from "../../src/session/schema"
import { testEffect } from "../lib/effect"

describe("memory tool parameters", () => {
  test("accepts the read-only episodic scope", () => {
    const decoded = Schema.decodeUnknownSync(Parameters)({ query: "x", scope: "episodic" })
    expect(decoded.scope).toBe("episodic")
  })
})

describe("memory_dump project default", () => {
  const dumpInputs: Array<{
    defaultProjectId?: string
    defaultSessionProject?: { projectID: string; directory: string }
  }> = []
  const memoryLayer = Layer.mock(Memory.Service, {
    dump: (input) =>
      Effect.sync(() => {
        dumpInputs.push(input ?? {})
        return { nodes: [], total: 0, limit: 50, offset: 0, edges: [] as const }
      }),
  })
  const sessionLayer = Layer.mock(Session.Service, {
    get: () => Effect.succeed(undefined as never),
  })
  const itTool = testEffect(
    Layer.mergeAll(
      memoryLayer,
      sessionLayer,
      AppNodeBuilder.build(LayerNode.group([Truncate.node, Agent.node])),
    ),
  )
  const ctx = {
    sessionID: SessionID.make("ses_memdump"),
    messageID: MessageID.make("msg_memdump"),
    callID: "",
    agent: "build",
    abort: AbortSignal.any([]),
    messages: [],
    metadata: () => Effect.void,
    ask: () => Effect.void,
  }

  itTool.instance("passes the current project key to memory.dump", () =>
    Effect.gen(function* () {
      const ins = yield* InstanceState.context
      const tool = yield* MemoryDumpTool
      const instance = yield* tool.init()
      yield* instance.execute({}, ctx)
      expect(dumpInputs.at(-1)?.defaultProjectId).toBe(
        projectMemoryKey({ projectID: ins.project.id, directory: ins.directory }),
      )
      expect(dumpInputs.at(-1)?.defaultSessionProject).toEqual({
        projectID: ins.project.id,
        directory: ins.directory,
      })
    }),
  )

  itTool.instance("states the unscoped scope in the result label and description", () =>
    Effect.gen(function* () {
      const tool = yield* MemoryDumpTool
      const instance = yield* tool.init()
      const unscoped = yield* instance.execute({}, ctx)
      expect(unscoped.title).toBe("memory_dump (project + global)")
      expect(instance.description).toContain("project + global")

      const scoped = yield* instance.execute({ scope: "projects" }, ctx)
      expect(scoped.title).toBe("memory_dump")
    }),
  )
})

describe("memory hit metadata", () => {
  test("records a compact ranked hit list", () => {
    const meta = hitMetadata([
      { id: 7, path: "/memory/projects/p/a.md", scope: "projects", scope_id: "p", type: "fact", score: 0.5 },
      { id: 9, path: "/memory/global/b.md", scope: "global", scope_id: "", type: "decision", score: 0.25 },
    ])
    expect(meta.hits).toEqual([
      { id: 7, score: 0.5, rank: 1 },
      { id: 9, score: 0.25, rank: 2 },
    ])
  })

  test("is empty for no results", () => {
    expect(hitMetadata([])).toEqual({ hits: [] })
  })
})

describe("memory tool search mode", () => {
  const hits = [
    { id: 7, path: "/memory/projects/p/a.md", snippet: "alpha", score: 0.5, scope: "projects", scope_id: "p", type: "fact" },
    { id: 9, path: "/memory/global/b.md", snippet: "beta", score: 0.25, scope: "global", scope_id: "", type: "decision" },
  ]
  const ctx = {
    sessionID: SessionID.make("ses_memmode"),
    messageID: MessageID.make("msg_memmode"),
    callID: "",
    agent: "build",
    abort: AbortSignal.any([]),
    messages: [],
    metadata: () => Effect.void,
    ask: () => Effect.void,
  }

  function itMode(mode: "bm25" | "hybrid", lowConfidence?: boolean) {
    const memoryLayer = Layer.mock(Memory.Service, {
      searchWithMode: () => Effect.succeed({ mode, hits, ...(lowConfidence ? { lowConfidence } : {}) }),
    })
    const sessionLayer = Layer.mock(Session.Service, {
      get: () => Effect.succeed(undefined as never),
    })
    return testEffect(
      Layer.mergeAll(
        memoryLayer,
        sessionLayer,
        AppNodeBuilder.build(LayerNode.group([Truncate.node, Agent.node])),
      ),
    )
  }

  itMode("bm25").instance("names BM25 in the header when only BM25 ran", () =>
    Effect.gen(function* () {
      const tool = yield* MemoryTool
      const instance = yield* tool.init()
      const result = yield* instance.execute({ query: "alpha" }, ctx)
      expect(result.output).toContain("(BM25-ranked, best first).")
      expect(result.output).not.toContain("hybrid-ranked")
    }),
  )

  itMode("hybrid", true).instance("warns instead of calling hits authoritative when the search is low confidence", () =>
    Effect.gen(function* () {
      const tool = yield* MemoryTool
      const instance = yield* tool.init()
      const result = yield* instance.execute({ query: "alpha" }, ctx)
      expect(result.output).toContain("Low confidence")
      expect(result.output).not.toContain("is authoritative")
      expect(result.output).toContain("### /memory/projects/p/a.md")
      expect((result.metadata as { lowConfidence?: boolean }).lowConfidence).toBe(true)
    }),
  )

  itMode("hybrid").instance("keeps the authoritative line and no flag for a confident search", () =>
    Effect.gen(function* () {
      const tool = yield* MemoryTool
      const instance = yield* tool.init()
      const result = yield* instance.execute({ query: "alpha" }, ctx)
      expect(result.output).toContain("is authoritative")
      expect(result.output).not.toContain("Low confidence")
      expect((result.metadata as { lowConfidence?: boolean }).lowConfidence).toBeUndefined()
    }),
  )

  itMode("hybrid").instance("names hybrid in the header when RRF fusion ran", () =>
    Effect.gen(function* () {
      const tool = yield* MemoryTool
      const instance = yield* tool.init()
      const result = yield* instance.execute({ query: "alpha" }, ctx)
      expect(result.output).toContain("(hybrid-ranked)")
      expect(result.output).not.toContain("BM25-ranked")
    }),
  )

  itMode("hybrid").instance("persists mode, count and ranked scores in tool metadata", () =>
    Effect.gen(function* () {
      const tool = yield* MemoryTool
      const instance = yield* tool.init()
      const result = yield* instance.execute({ query: "alpha" }, ctx)
      expect(result.metadata).toMatchObject({
        mode: "hybrid",
        count: 2,
        hits: [
          { id: 7, score: 0.5, rank: 1 },
          { id: 9, score: 0.25, rank: 2 },
        ],
      })
    }),
  )
})

// The shipped docs, the tool files and the guide must agree that
// there are eight memory tools and that search is hybrid, not BM25-only.
describe("memory documentation", () => {
  const dir = path.join(import.meta.dir, "../../src/tool")

  test("the shipped description names hybrid ranking and no retired tool", () => {
    const text = readFileSync(path.join(dir, "memory.txt"), "utf8")
    expect(text.toLowerCase()).toContain("hybrid")
    expect(text).not.toContain("memory_recall")
  })

  test("the shipped description notes that session checkpoints are indexed", () => {
    const text = readFileSync(path.join(dir, "memory.txt"), "utf8")
    expect(text).toContain("Session checkpoints")
    expect(text).toContain("checkpoint-writer subagent are also indexed")
  })

  test("exactly eight memory tools are shipped", () => {
    const names = readdirSync(dir)
      .filter((name) => name.startsWith("memory") && name.endsWith(".ts") && !name.endsWith(".test.ts"))
      .filter((name) => readFileSync(path.join(dir, name), "utf8").includes("Tool.define("))
      .sort()
    expect(names).toEqual([
      "memory-add.ts",
      "memory-dump.ts",
      "memory-forget.ts",
      "memory-gc.ts",
      "memory-session.ts",
      "memory-status.ts",
      "memory-update.ts",
      "memory.ts",
    ])
  })
})
