import { describe, expect, it } from "bun:test"
import { Schema } from "effect"
import { ConfigV1 } from "@opencode-ai/core/v1/config/config"
import { Info as CoreConfigInfo } from "@opencode-ai/core/config/config"

const decodeV1 = (data: unknown) =>
  Schema.decodeUnknownSync(ConfigV1.Info)(data, {
    errors: "all",
    onExcessProperty: "ignore",
    propertyOrder: "original",
  })

const coreParse = (data: unknown) => CoreConfigInfo.safeParse(data) as {
  success: boolean
  data?: Record<string, any>
}

const v1RootKeys = () => {
  const ast = ConfigV1.Info.ast
  if (ast._tag !== "Objects") throw new Error(`unexpected v1 root AST tag: ${ast._tag}`)
  return ast.propertySignatures.map((signature) => String(signature.name))
}

const coreRootKeys = () =>
  Object.keys((CoreConfigInfo as unknown as { shape: Record<string, unknown> }).shape)

const sortedDiff = (left: readonly string[], right: readonly string[]) => {
  const rightSet = new Set(right)
  const leftSet = new Set(left)
  return {
    onlyLeft: [...leftSet].filter((key) => !rightSet.has(key)).sort(),
    onlyRight: [...rightSet].filter((key) => !leftSet.has(key)).sort(),
  }
}

// Keys that intentionally exist only in the v1 runtime schema. The core
// Config.Info (packages/core/src/config/config.ts) has no runtime reader for
// any of them; the v1-only readers are listed per key. A key read through the
// core v2 schema (packages/core/src/config.ts) is also noted because that
// schema declares it separately.
const INTENTIONAL_V1_ONLY = new Map([
  ["attachment", "read by packages/opencode/src/image/image.ts; core image.ts reads attachments"],
  ["cron", "read by packages/opencode/src/tool/cron.ts; no core runtime reader"],
  ["peer", "read by packages/opencode/src/peer/*.ts; no core runtime reader"],
  ["reference", "deprecated alias read by packages/opencode/src/agent/agent.ts; no core runtime reader"],
  ["references", "read by packages/opencode/src/agent/agent.ts; core v2 config plugin reads its own references"],
  ["shell", "read by packages/opencode/src/tool/shell.ts; core bash reads the v2 config schema"],
  ["tool_output", "read by packages/opencode/src/tool/truncate.ts; core tool-output-store reads the v2 schema"],
])

describe("CPM: checkpoint.model survives both config schemas", () => {
  it("v1 runtime decode keeps checkpoint.model", () => {
    const decoded = decodeV1({ checkpoint: { model: "acme/cheap-writer" } })
    expect((decoded.checkpoint as { model?: string } | undefined)?.model).toBe("acme/cheap-writer")
  })

  it("core schema keeps checkpoint.model", () => {
    const parsed = coreParse({ checkpoint: { model: "acme/cheap-writer" } })
    expect(parsed.success).toBe(true)
    expect((parsed.data?.checkpoint as { model?: string } | undefined)?.model).toBe("acme/cheap-writer")
  })
})

describe("UW-6: keys the core runtime reads are declared in the core schema", () => {
  it("core schema keeps subagent_depth and supervisor.max_subagents", () => {
    const parsed = coreParse({ subagent_depth: 2, supervisor: { max_subagents: 4 } })
    expect(parsed.success).toBe(true)
    expect(parsed.data?.subagent_depth).toBe(2)
    expect(parsed.data?.supervisor?.max_subagents).toBe(4)
  })

  it("v1 and core root key sets differ only by the explicit allowlist", () => {
    const v1Keys = v1RootKeys()
    const coreKeys = coreRootKeys()
    const diff = sortedDiff(v1Keys, coreKeys)
    expect(diff.onlyRight).toEqual([])
    expect(diff.onlyLeft).toEqual([...INTENTIONAL_V1_ONLY.keys()].sort())
    for (const key of diff.onlyLeft) {
      expect(typeof INTENTIONAL_V1_ONLY.get(key)).toBe("string")
    }
  })
})
