import { afterAll, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs"
import { tmpdir } from "os"
import path from "path"

const scripts = path.join(import.meta.dir, "../src/research/.bundle/research/scripts")
const work = mkdtempSync(path.join(process.env.HORDECODE_TEST_TMP || tmpdir(), "research-mode-"))
const db = path.join(work, "fixture.db")
afterAll(() => rmSync(work, { recursive: true, force: true }))

// The exempt set is product data shared with the script; the tests seed and
// assert against the same file, not a second list.
const exempt = readFileSync(path.join(scripts, "../conf/mode-exempt-agents.conf"), "utf8")
  .split("\n")
  .map((line) => line.trim())
  .filter((line) => line !== "" && !line.startsWith("#"))
if (exempt.length === 0) throw new Error("mode-exempt-agents.conf defines no agents")
const audit = exempt[0]

const sqlite = async (sql: string) => {
  const proc = Bun.spawn(["sqlite3", db, sql], { cwd: work, stdout: "pipe", stderr: "pipe" })
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited])
  if (code !== 0) throw new Error(`sqlite3 failed: ${err}`)
  return out
}

const reset = () =>
  sqlite(
    "DROP TABLE IF EXISTS session; CREATE TABLE session (id TEXT PRIMARY KEY, parent_id TEXT, agent TEXT);",
  )

const add = (id: string, parent: string | null, agent: string) =>
  sqlite(
    `INSERT INTO session (id, parent_id, agent) VALUES ('${id}', ${parent === null ? "NULL" : `'${parent}'`}, '${agent}');`,
  )

const declaration = (mode: string, max: string, reason = "two independent branches") =>
  ["run_id: t", `execution_mode: ${mode}`, `execution_reason: ${reason}`, `max_subagents: ${max}`].join("\n")

const run = async (id: string, manifest?: string) => {
  const dir = path.join(work, "findings", id)
  mkdirSync(dir, { recursive: true })
  if (manifest !== undefined) writeFileSync(path.join(dir, "manifest.yaml"), manifest)
  const proc = Bun.spawn(["bash", path.join(scripts, "research-mode-check.sh"), id, "ses_root"], {
    cwd: work,
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, HORDECODE_DB: db },
  })
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited])
  return { out: out.trim(), err: err.trim(), code }
}

describe("research mode check: declared mode vs the session graph", () => {
  test("delegate with zero children fails", async () => {
    await reset()
    await add("ses_root", null, "research")
    const result = await run("zero", declaration("delegate", "3"))
    expect(result.code).toBe(1)
    expect(result.out).toContain("FAIL")
    expect(result.out).toContain("delegate")
  })

  test("delegate within the cap passes and reports checkpoint-writer separately", async () => {
    await reset()
    await add("ses_root", null, "research")
    await add("ses_a", "ses_root", "general")
    await add("ses_b", "ses_root", audit)
    await add("ses_cw", "ses_root", "checkpoint-writer")
    const result = await run("within", declaration("delegate", "3"))
    expect(result.code).toBe(0)
    expect(result.out).toContain("PASS")
    expect(result.out).toContain("children: 1 gather, 1 verify/audit (exempt)")
    expect(result.out).toContain("1 checkpoint-writer (excluded)")
  })

  test("delegate above the cap fails", async () => {
    await reset()
    await add("ses_root", null, "research")
    for (const id of ["ses_a", "ses_b", "ses_c", "ses_d"]) await add(id, "ses_root", "general")
    const result = await run("over", declaration("delegate", "3"))
    expect(result.code).toBe(1)
    expect(result.out).toContain("children: 4 gather")
    expect(result.out).toContain("max_subagents=3")
  })

  test("delegate with a full gather set plus an auditor passes", async () => {
    await reset()
    await add("ses_root", null, "research")
    for (const id of ["ses_g1", "ses_g2", "ses_g3", "ses_g4", "ses_g5"]) await add(id, "ses_root", "general")
    await add("ses_audit", "ses_root", audit)
    const result = await run("full-gather", declaration("delegate", "5"))
    expect(result.code).toBe(0)
    expect(result.out).toContain("PASS")
    expect(result.out).toContain("children: 5 gather, 1 verify/audit (exempt)")
  })

  test("delegate with only auditors fails (no gather child)", async () => {
    await reset()
    await add("ses_root", null, "research")
    await add("ses_audit", "ses_root", audit)
    const result = await run("audit-only", declaration("delegate", "5"))
    expect(result.code).toBe(1)
    expect(result.out).toContain("children: 0 gather, 1 verify/audit (exempt)")
  })

  test("inline with a gather child fails", async () => {
    await reset()
    await add("ses_root", null, "research")
    await add("ses_a", "ses_root", "general")
    const result = await run("inline-child", declaration("inline", "0", "single branch"))
    expect(result.code).toBe(1)
    expect(result.out).toContain("children: 1 gather")
  })

  test("inline with one auditor passes", async () => {
    await reset()
    await add("ses_root", null, "research")
    await add("ses_audit", "ses_root", audit)
    const result = await run("inline-audit", declaration("inline", "0", "single branch"))
    expect(result.code).toBe(0)
    expect(result.out).toContain("PASS")
    expect(result.out).toContain("children: 0 gather, 1 verify/audit (exempt)")
  })

  test("every agent in the exempt file is exempt", async () => {
    await reset()
    await add("ses_root", null, "research")
    for (const [index, agent] of exempt.entries()) await add(`ses_audit_${index}`, "ses_root", agent)
    const result = await run("inline-all-audit", declaration("inline", "0", "single branch"))
    expect(result.code).toBe(0)
    expect(result.out).toContain(`children: 0 gather, ${exempt.length} verify/audit (exempt)`)
  })

  test("inline with only checkpoint-writer children passes", async () => {
    await reset()
    await add("ses_root", null, "research")
    await add("ses_cw", "ses_root", "checkpoint-writer")
    const result = await run("inline-ok", declaration("inline", "0", "single branch"))
    expect(result.code).toBe(0)
    expect(result.out).toContain("children: 0 gather, 0 verify/audit (exempt)")
  })

  test("nested gather descendants count toward the delegated total", async () => {
    await reset()
    await add("ses_root", null, "research")
    await add("ses_a", "ses_root", "general")
    await add("ses_b", "ses_a", "general")
    const result = await run("nested", declaration("delegate", "3"))
    expect(result.code).toBe(0)
    expect(result.out).toContain("children: 2 gather")
  })

  test("a missing declaration fails", async () => {
    await reset()
    await add("ses_root", null, "research")
    expect((await run("absent")).code).toBe(1)
    const noMode = await run("no-mode", ["run_id: t", "max_subagents: 1"].join("\n"))
    expect(noMode.code).toBe(1)
    expect(noMode.out).toContain("execution_mode")
  })

  test("a missing reason fails", async () => {
    await reset()
    await add("ses_root", null, "research")
    const result = await run("no-reason", ["run_id: t", "execution_mode: inline", "max_subagents: 0"].join("\n"))
    expect(result.code).toBe(1)
    expect(result.out).toContain("execution_reason")
  })
})
