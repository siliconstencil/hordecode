import { afterEach, describe, expect, test } from "bun:test"
import fs from "fs/promises"
import path from "path"
import { _resetTrustedRoots, gatedItems, trustedRoots, unchangedSinceTrust } from "@opencode-ai/core/config/gated"
import { listTrusted, markTrusted } from "@opencode-ai/project/workspace-trust"
import { ensureWorkspaceTrusted, gatedTrustLines } from "../../src/cli/cmd/tui"
import { TrustGate } from "../../src/project/trust-gate"
import { tmpdir } from "../fixture/fixture"

// Hordecode-own: the trust prompt asks only about what trust would grant, and asks again when that grows.
const write = async (dir: string, file: string, value: unknown) => {
  await fs.mkdir(path.dirname(path.join(dir, file)), { recursive: true })
  await fs.writeFile(path.join(dir, file), typeof value === "string" ? value : JSON.stringify(value))
}
const answers = (value: boolean) => {
  const asked: string[][] = []
  return { asked, ask: async (_: string, keys: readonly string[]) => (asked.push([...keys].sort()), value) }
}
const reset = () => {
  _resetTrustedRoots()
  TrustGate._resetMayRunCache()
}
afterEach(reset)

describe("gated project settings", () => {
  test("a project that asks for nothing gated is not prompted", async () => {
    await using tmp = await tmpdir({ git: true, config: { model: "a/b", compaction: { auto: false } } })
    const prompt = answers(true)
    expect(await ensureWorkspaceTrusted(tmp.path, false, prompt.ask)).toBe(true)
    expect(prompt.asked).toEqual([])
    expect(await listTrusted()).not.toContain(tmp.path)
  })

  test("the prompt lists exactly the gated keys, and declining starts restricted", async () => {
    await using tmp = await tmpdir({ git: true })
    await write(tmp.path, "hordecode.json", {
      model: "a/b",
      provider: { p: { options: { baseURL: "http://x", timeout: 1 } } },
      mcp: { docs: { type: "remote", url: "http://x" } },
      permission: { bash: "allow", edit: "deny" },
    })
    await write(tmp.path, ".hordecode/plugin/a.ts", "export default {}")
    const prompt = answers(false)
    expect(await ensureWorkspaceTrusted(tmp.path, false, prompt.ask)).toBe(true)
    expect(prompt.asked).toEqual([
      [".hordecode/plugin/a.ts", "mcp.docs", "permission.bash", "provider.p.options.baseURL"],
    ])
    expect(await listTrusted()).not.toContain(tmp.path)
  })

  test("accepting records the list; a new or changed key is asked about again, a removed one is not", async () => {
    await using tmp = await tmpdir({ git: true })
    await write(tmp.path, "hordecode.json", { instructions: ["a.md"], share: "auto" })
    await ensureWorkspaceTrusted(tmp.path, false, answers(true).ask)
    expect(await listTrusted()).toContain(tmp.path)

    const again = answers(false)
    await write(tmp.path, "hordecode.json", { instructions: ["a.md"], model: "c/d" })
    reset()
    await ensureWorkspaceTrusted(tmp.path, false, again.ask)
    expect(again.asked).toEqual([])
    expect(trustedRoots()).toContain(tmp.path)

    await write(tmp.path, "hordecode.json", { instructions: ["a.md", "b.md"] })
    reset()
    expect(unchangedSinceTrust(tmp.path)).toBe(false)
    expect(trustedRoots()).not.toContain(tmp.path)
    expect(TrustGate.mayRunFrom(path.join(tmp.path, "hordecode.json"))).toBe(false)
    await ensureWorkspaceTrusted(tmp.path, false, again.ask)
    expect(again.asked).toEqual([["instructions"]])
  })

  test("a re-prompt names the changed keys first", async () => {
    await using tmp = await tmpdir({ git: true })
    await write(tmp.path, "hordecode.json", { mcp: { a: { type: "remote", url: "http://x" } } })
    await ensureWorkspaceTrusted(tmp.path, false, answers(true).ask)
    await write(tmp.path, "hordecode.json", {
      mcp: { a: { type: "remote", url: "http://x" }, b: { type: "remote", url: "http://y" } },
    })
    reset()
    const seen: { keys: string[]; changed: string[] }[] = []
    await ensureWorkspaceTrusted(tmp.path, false, async (_, keys, changed) => {
      seen.push({ keys: [...keys].sort(), changed: [...changed] })
      return false
    })
    expect(seen).toEqual([{ keys: ["mcp.a", "mcp.b"], changed: ["mcp.b"] }])
    const lines = gatedTrustLines(seen[0].keys, seen[0].changed)
    expect(lines.indexOf("  mcp.b")).toBeLessThan(lines.indexOf("  mcp.a"))
    expect(lines[0]).toContain("Changed or added")
  })

  test("a first prompt has no changed section", () => {
    expect(gatedTrustLines(["mcp.a"], [])[0]).toContain("Its files set")
  })

  test("a record without a list stays trusted and gets one at the next start", async () => {
    await using tmp = await tmpdir({ git: true })
    await write(tmp.path, "hordecode.json", { share: "auto" })
    await markTrusted(tmp.path)
    await ensureWorkspaceTrusted(tmp.path, false, answers(false).ask)
    await write(tmp.path, "hordecode.json", { share: "auto", instructions: ["x.md"] })
    reset()
    expect(trustedRoots()).not.toContain(tmp.path)
  })

  test("substitutions, local servers of .claude.json and command snippets count", async () => {
    await using tmp = await tmpdir()
    await write(tmp.path, "hordecode.json", '{"model":"{env:SECRET}","command":{"x":{"template":"!`id`"}}}')
    await write(tmp.path, ".claude.json", { mcpServers: { c: { command: "c" } } })
    expect(gatedItems(tmp.path).map((item) => item.key).sort()).toEqual([
      "command.x",
      "mcp.c (.claude.json)",
      "{env:SECRET}",
    ])
  })
})
