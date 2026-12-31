import { describe, expect, test } from "bun:test"
import path from "path"
import { Effect } from "effect"
import { applyHarnessInjection } from "../../src/session/harness-injection"
import { HarnessEnv } from "../../src/session/harness-env"
import { resolveDocsDir } from "../../src/config/harness"
import { Global } from "../../src/global"
import PROMPT_RESEARCH from "../../src/session/prompt/research.txt"

const W = "/w"
const ctx = { worktree: W } as never

const msgs = (sessionID: string) =>
  [
    {
      info: { id: "msg_1", role: "user", sessionID },
      parts: [{ id: "prt_1", messageID: "msg_1", sessionID, type: "text", text: "hello" }],
    },
  ] as never as Parameters<typeof applyHarnessInjection>[0]

type TestPart = {
  id: string
  messageID: string
  sessionID: string
  type: string
  text: string
  synthetic?: boolean
  ignored?: boolean
}
type TestMsg = { info: { id: string; role: string; sessionID: string }; parts: TestPart[] }
type TestStore = { updates: TestPart[]; updatePart: <T extends TestPart>(part: T) => Effect.Effect<T> }

const recorder = (): TestStore => {
  const updates: TestPart[] = []
  const updatePart = <T extends TestPart>(part: T) =>
    Effect.sync(() => {
      updates.push(structuredClone(part))
      return part
    })
  return { updates, updatePart }
}

const turn = (sessionID: string, id: string, text: string): TestMsg => ({
  info: { id, role: "user", sessionID },
  parts: [{ id: `prt_${id}`, messageID: id, sessionID, type: "text", text }],
})

const run = (m: ReturnType<typeof msgs>, pipeline: string | undefined, harness?: { docs?: string }, store?: TestStore) =>
  Effect.runPromise(
    applyHarnessInjection(m, { skillPipeline: pipeline } as never, { harness } as never, ctx, (store ?? recorder()) as never),
  )

const modeBlocks = (m: TestMsg[]) =>
  m.flatMap((msg) => msg.parts.filter((p) => p.type === "text" && p.synthetic === true))

const tagPlugin = (m: TestMsg[], id = "m0001") => {
  for (const part of m.flatMap((msg) => msg.parts)) {
    if (part.type === "text" && part.synthetic === true) {
      part.text = `${part.text}\n<dcp-message-id>${id}</dcp-message-id>`
    }
  }
}

const activeBlocks = (m: TestMsg[]) => modeBlocks(m).filter((p) => !p.ignored)

const texts = (m: ReturnType<typeof msgs>) =>
  (m as unknown as { parts: { type: string; text: string }[] }[])[0].parts.map((p) => p.text)

describe("harness injection", () => {
  test("harness agent: absolute paths for docs, stages, eval, summary and evidence", async () => {
    const m = msgs("ses_h1")
    await run(m, "harness", { docs: "notes/h" })
    const injected = texts(m).at(-1)!
    expect(injected).toContain("/w/notes/h/specs")
    expect(injected).toContain("/w/notes/h/stages/<pipeline-id>/")
    expect(injected).toContain("/w/notes/h/eval/SUMMARY.md")
    expect(injected).toContain("HORDECODE_HARNESS_EVIDENCE")
    expect(injected).not.toMatch(/\bnotes\/h\/evidence\b/)
    expect(injected).not.toContain("{{harness_docs_dir}}")
  })

  test("harness agent marks the session so its shell and children get the same mapping", async () => {
    await run(msgs("ses_h2"), "harness", { docs: "notes/h" })
    const env = HarnessEnv.get("ses_h2" as never)
    expect(env?.HORDECODE_HARNESS_DOCS).toBe("/w/notes/h")
    expect(path.isAbsolute(env?.HORDECODE_HARNESS_EVIDENCE ?? "")).toBe(true)
    HarnessEnv.inherit("ses_h2" as never, "ses_child" as never)
    expect(HarnessEnv.get("ses_child" as never)).toEqual(env)
  })

  test("a subagent session of the harness gets only the paths block", async () => {
    await run(msgs("ses_h3"), "harness", { docs: "notes/h" })
    HarnessEnv.inherit("ses_h3" as never, "ses_sub" as never)
    const m = msgs("ses_sub")
    await run(m, undefined, { docs: "notes/h" })
    const out = texts(m)
    expect(out).toHaveLength(2)
    expect(out.at(-1)).toContain("/w/notes/h/stages")
    expect(out.at(-1)).toContain("HORDECODE_HARNESS_DOCS")
    expect(out.at(-1)!.length).toBeLessThan(2000)
  })

  test("research prompt is byte-identical to the base prompt (no harness path text)", async () => {
    const m = msgs("ses_r1")
    await run(m, "research", { docs: "notes/h" })
    const docsDir = resolveDocsDir(W, { docs: "notes/h" })
    const base = PROMPT_RESEARCH.replace(
      "{{harness_docs_dir}}",
      `Save research skill outputs under \`findings/<run-id>/\` in the project root (\`${W}\`): brief, evidence, report, decision and per-phase evidence. Legacy research outputs under \`${docsDir}\` (specs, plans, reports) remain readable; they are not written by new runs.`,
    )
    expect(texts(m).at(-1)).toBe(base)
    expect(HarnessEnv.get("ses_r1" as never)).toBeUndefined()
  })

  test("write-disabled mode prompt keeps the read-only memory sentence and drops memory_add", async () => {
    const m = msgs("ses_d1")
    await Effect.runPromise(
      applyHarnessInjection(
        m,
        { skillPipeline: "research" } as never,
        { harness: { docs: "notes/h" }, memory: { disable_write: true } } as never,
        ctx,
        recorder() as never,
      ),
    )
    const injected = texts(m).at(-1)!
    expect(injected).toContain("Memory: before resuming prior work, search `memory`.")
    expect(injected).not.toContain("memory_add")
  })

  test("build agent (no pipeline, no harness mark) is untouched", async () => {
    const m = msgs("ses_b1")
    await run(m, undefined, { docs: "notes/h" })
    expect(texts(m)).toEqual(["hello"])
  })

  test("non-git project anchors harness paths to the instance directory", async () => {
    const nonGit = { directory: "/w", worktree: "/", project: {} } as never
    const m = msgs("ses_ng1")
    await Effect.runPromise(
      applyHarnessInjection(m, { skillPipeline: "harness" } as never, { harness: { docs: "notes/h" } } as never, nonGit, recorder() as never),
    )
    const injected = texts(m).at(-1)!
    expect(injected).toContain("/w/notes/h/specs")
    expect(injected).toContain("/w/notes/h/stages/<pipeline-id>/")
    expect(injected).toContain("/w/notes/h/eval/SUMMARY.md")
    expect(injected).not.toContain("`/notes/h")
    const env = HarnessEnv.get("ses_ng1" as never)
    expect(env?.HORDECODE_HARNESS_DOCS).toBe("/w/notes/h")
    // A custom docs dir keeps evidence in the state dir, keyed by the anchored root.
    expect(env?.HORDECODE_HARNESS_EVIDENCE.startsWith(path.join(Global.Path.state, "harness-evidence"))).toBe(true)

    const def = msgs("ses_ng3")
    await Effect.runPromise(
      applyHarnessInjection(def, { skillPipeline: "harness" } as never, {} as never, nonGit, recorder() as never),
    )
    const defaultBlock = texts(def).at(-1)!
    expect(defaultBlock).toContain("/w/docs/harness/specs")
    expect(defaultBlock).toContain("/w/.hordecode/harness/evidence")
    expect(defaultBlock).not.toContain("`/docs/harness")

    const sub = msgs("ses_ng2")
    HarnessEnv.inherit("ses_ng1" as never, "ses_ng2" as never)
    await Effect.runPromise(
      applyHarnessInjection(sub, { skillPipeline: undefined } as never, { harness: { docs: "notes/h" } } as never, nonGit, recorder() as never),
    )
    expect(texts(sub).at(-1)).toContain("/w/notes/h/stages")
    expect(texts(sub).at(-1)).not.toContain("`/notes/h")
  })

  test("git project keeps the worktree root", async () => {
    const gitCtx = { directory: "/w/sub", worktree: "/w", project: {} } as never
    const m = msgs("ses_g1")
    await Effect.runPromise(
      applyHarnessInjection(m, { skillPipeline: "harness" } as never, { harness: { docs: "notes/h" } } as never, gitCtx, recorder() as never),
    )
    expect(texts(m).at(-1)).toContain("/w/notes/h/specs")
    expect(texts(m).at(-1)).not.toContain("/w/sub/notes/h")
  })
})

describe("mode block persistence", () => {
  test("persists one copy across three turns and multiple steps", async () => {
    const store = recorder()
    const m: TestMsg[] = [turn("ses_p1", "msg_1", "hello")]
    await run(m as never, "harness", { docs: "notes/h" }, store)
    await run(m as never, "harness", { docs: "notes/h" }, store)
    expect(modeBlocks(m)).toHaveLength(1)
    expect(store.updates).toHaveLength(1)
    const prefix = JSON.stringify(m[0])

    m.push(turn("ses_p1", "msg_2", "second"))
    await run(m as never, "harness", { docs: "notes/h" }, store)
    m.push(turn("ses_p1", "msg_3", "third"))
    await run(m as never, "harness", { docs: "notes/h" }, store)

    expect(modeBlocks(m)).toHaveLength(1)
    expect(store.updates).toHaveLength(1)
    expect(JSON.stringify(m[0])).toBe(prefix)
  })

  test("does not rewrite the block when its text is unchanged", async () => {
    const store = recorder()
    const m: TestMsg[] = [turn("ses_p2", "msg_1", "hello")]
    await run(m as never, "harness", { docs: "notes/h" }, store)
    expect(store.updates).toHaveLength(1)
    const writes = store.updates.length
    await run(m as never, "harness", { docs: "notes/h" }, store)
    expect(store.updates.length).toBe(writes)
  })

  test("ignores the old copy and persists a new one when the text changes", async () => {
    const store = recorder()
    const m: TestMsg[] = [turn("ses_p3", "msg_1", "hello")]
    await run(m as never, "harness", { docs: "notes/h" }, store)
    m.push(turn("ses_p3", "msg_2", "more"))
    await run(m as never, "harness", { docs: "other/h" }, store)

    const blocks = modeBlocks(m)
    expect(blocks).toHaveLength(2)
    expect(blocks.filter((p) => p.ignored === true)).toHaveLength(1)
    const active = blocks.filter((p) => !p.ignored)
    expect(active).toHaveLength(1)
    expect(active[0].text).toContain("/w/other/h/specs")
  })

  test("re-persists the block after compaction drops the old copy", async () => {
    const store = recorder()
    const m: TestMsg[] = [turn("ses_p4", "msg_1", "hello")]
    await run(m as never, "harness", { docs: "notes/h" }, store)
    const compacted: TestMsg[] = [
      { ...m[0], parts: m[0].parts.filter((p) => p.synthetic !== true) },
      turn("ses_p4", "msg_2", "summary"),
    ]
    await run(compacted as never, "harness", { docs: "notes/h" }, store)

    expect(modeBlocks(compacted)).toHaveLength(1)
    expect(store.updates.length).toBe(2)
  })

  test("persists the subagent paths reminder once", async () => {
    await run(msgs("ses_p5"), "harness", { docs: "notes/h" })
    HarnessEnv.inherit("ses_p5" as never, "ses_p5_sub" as never)
    const store = recorder()
    const m: TestMsg[] = [turn("ses_p5_sub", "msg_1", "hello")]
    await run(m as never, undefined, { docs: "notes/h" }, store)
    const writes = store.updates.length
    await run(m as never, undefined, { docs: "notes/h" }, store)

    expect(modeBlocks(m)).toHaveLength(1)
    expect(store.updates.length).toBe(writes)
  })

  test("does not re-persist a plugin-tagged block on the next turn", async () => {
    const store = recorder()
    const m: TestMsg[] = [turn("ses_t1", "msg_1", "hello")]
    await run(m as never, "harness", { docs: "notes/h" }, store)
    tagPlugin(m, "m0001")
    m.push(turn("ses_t1", "msg_2", "next"))
    await run(m as never, "harness", { docs: "notes/h" }, store)

    expect(store.updates).toHaveLength(1)
    expect(activeBlocks(m)).toHaveLength(1)
    expect(m[0].parts.some((p) => p.type === "text" && p.synthetic === true && !p.ignored)).toBe(true)
    expect(m[1].parts.some((p) => p.synthetic === true)).toBe(false)
  })

  test("replaces a plugin-tagged block when the paths change", async () => {
    const store = recorder()
    const m: TestMsg[] = [turn("ses_t2", "msg_1", "hello")]
    await run(m as never, "harness", { docs: "notes/h" }, store)
    tagPlugin(m, "m0001")
    m.push(turn("ses_t2", "msg_2", "more"))
    await run(m as never, "harness", { docs: "other/h" }, store)

    expect(activeBlocks(m)).toHaveLength(1)
    expect(activeBlocks(m)[0].text).toContain("/w/other/h/specs")
    expect(modeBlocks(m)).toHaveLength(2)
    expect(modeBlocks(m).filter((p) => p.ignored === true)).toHaveLength(1)
  })

  test("replaces a plugin-tagged block when the mode changes", async () => {
    const store = recorder()
    const m: TestMsg[] = [turn("ses_t3", "msg_1", "hello")]
    await run(m as never, "harness", { docs: "notes/h" }, store)
    tagPlugin(m, "m0001")
    m.push(turn("ses_t3", "msg_2", "more"))
    await run(m as never, "research", { docs: "notes/h" }, store)

    expect(activeBlocks(m)).toHaveLength(1)
    expect(activeBlocks(m)[0].text).toContain("Hordecode Research Agent")
    expect(modeBlocks(m)).toHaveLength(2)
    expect(modeBlocks(m).filter((p) => p.ignored === true)).toHaveLength(1)
  })

  test("retains an untagged block without rewriting it", async () => {
    const store = recorder()
    const m: TestMsg[] = [turn("ses_t4", "msg_1", "hello")]
    await run(m as never, "harness", { docs: "notes/h" }, store)
    m.push(turn("ses_t4", "msg_2", "next"))
    await run(m as never, "harness", { docs: "notes/h" }, store)

    expect(store.updates).toHaveLength(1)
    expect(activeBlocks(m)).toHaveLength(1)
    expect(modeBlocks(m)[0].text.includes("<dcp-message-id>")).toBe(false)
  })
})

describe("HarnessEnv store", () => {
  test("is bounded: the oldest sessions are evicted", () => {
    for (let i = 0; i < 300; i++) HarnessEnv.set(`ses_bound_${i}` as never, { HORDECODE_HARNESS_DOCS: "/d", HORDECODE_HARNESS_EVIDENCE: "/e" })
    expect(HarnessEnv.size()).toBeLessThanOrEqual(256)
    expect(HarnessEnv.get("ses_bound_0" as never)).toBeUndefined()
    expect(HarnessEnv.get("ses_bound_299" as never)).toBeDefined()
  })
})
