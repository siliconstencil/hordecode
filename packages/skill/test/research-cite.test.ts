import { afterAll, describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs"
import { tmpdir } from "os"
import path from "path"

const scripts = path.join(import.meta.dir, "../src/research/.bundle/research/scripts")
const work = mkdtempSync(path.join(process.env.HORDECODE_TEST_TMP || tmpdir(), "research-cite-"))
afterAll(() => rmSync(work, { recursive: true, force: true }))

const server = Bun.serve({
  port: 0,
  fetch(req) {
    const url = new URL(req.url)
    if (url.pathname === "/ok") return new Response("Adoption reached 42 percent in 2026.", { status: 200 })
    if (url.pathname === "/forbidden") return new Response("no", { status: 403 })
    return new Response("missing", { status: 404 })
  },
})
const base = `http://127.0.0.1:${server.port}`
afterAll(() => server.stop(true))

const sh = async (script: string, ...args: string[]) => {
  const proc = Bun.spawn(["bash", path.join(scripts, script), ...args], { cwd: work, stdout: "pipe", stderr: "pipe" })
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited])
  return { out: out.trim(), err: err.trim(), code }
}

const run = (id: string, evidence: string, report?: string) => {
  const dir = path.join(work, "findings", id)
  mkdirSync(dir, { recursive: true })
  writeFileSync(path.join(dir, "gather.evidence"), evidence)
  if (report !== undefined) writeFileSync(path.join(dir, "report.md"), report)
  return dir
}

const record = (opts: { claim?: string; quote?: string; support?: string; url?: string } = {}) =>
  [
    "# Gather",
    "## Tooling Preamble",
    "read-only",
    "## Evidence Records (Gate A)",
    `### [F1] ${opts.claim ?? "Adoption reached 42 percent in 2026."}`,
    `- source: ${opts.url ?? `${base}/ok`}`,
    "- title: Study",
    "- fetched: 2026-12-14T00:00:00Z",
    `- quote: "${opts.quote ?? "Adoption reached 42 percent in 2026."}"`,
    `- support: ${opts.support ?? "PASS"}`,
    "- method: exact",
  ].join("\n") + "\n"

const goodReport = (body: string, url = `${base}/ok`) =>
  [
    "# Report",
    "",
    body,
    "",
    "## Sources",
    "",
    `1. Study — ${url}`,
  ].join("\n") + "\n"

describe("research-cite Gate A (intake)", () => {
  test("a sourced record with verbatim quote and matching numeral passes", async () => {
    run("a-ok", record())
    const r = await sh("research-cite.sh", "a-ok", "--evidence-only")
    expect(r.code).toBe(0)
    expect(r.out).toContain("records=1 ok=1")
    const audit = readFileSync(path.join(work, "findings/a-ok/cite-audit.md"), "utf8")
    expect(audit).toContain("GATE: PASS")
  })

  test("a dead URL (404) fails as broken", async () => {
    run("a-dead", record({ url: `${base}/dead` }))
    const r = await sh("research-cite.sh", "a-dead", "--evidence-only")
    expect(r.code).toBe(1)
    expect(r.err).toContain("broken")
    expect(r.out).toContain("failed=1")
  })

  test("a fabricated URL fails as broken", async () => {
    run("a-fake", record({ url: "https://nonexistent-rpipe-test.invalid/source" }))
    const r = await sh("research-cite.sh", "a-fake", "--evidence-only")
    expect(r.code).toBe(1)
    expect(r.err).toContain("broken")
  })

  test("a number in the claim that is absent from the quote fails", async () => {
    run("a-num", record({ claim: "Adoption reached 49 percent in 2026.", quote: "Adoption reached 42 percent in 2026." }))
    const r = await sh("research-cite.sh", "a-num", "--evidence-only")
    expect(r.code).toBe(1)
    expect(r.err).toContain("number 49 not in supporting quote")
  })

  test("FAIL or UNSURE support never verifies", async () => {
    run("a-unsure", record({ support: "UNSURE" }))
    const r = await sh("research-cite.sh", "a-unsure", "--evidence-only")
    expect(r.code).toBe(1)
    expect(r.err).toContain("FAIL/UNSURE never verifies")
  })

  test("keyword-grep evidence without records fails", async () => {
    run("a-norec", "# Gather\n## Tooling Preamble\nsource: https://example.com/a high\n")
    const r = await sh("research-cite.sh", "a-norec", "--evidence-only")
    expect(r.code).toBe(1)
    expect(r.err).toContain("no evidence records")
  })

  test("an unreachable source (403) is flagged, not treated as broken", async () => {
    run("a-403", record({ url: `${base}/forbidden` }))
    const r = await sh("research-cite.sh", "a-403", "--evidence-only")
    expect(r.code).toBe(0)
    expect(r.out).toContain("unreachable=1")
    expect(r.err).toContain("WARN")
  })
})

describe("research-cite Gate B (report)", () => {
  test("a resolvable marker supported by the record quote passes with recall and precision 1.0", async () => {
    run("b-ok", record(), goodReport("Adoption reached 42 percent in 2026 [1]."))
    const r = await sh("research-cite.sh", "b-ok")
    expect(r.code).toBe(0)
    expect(r.out).toContain("recall=1.000 precision=1.000")
  })

  test("a marker with no Sources entry fails as missing", async () => {
    run("b-missing", record(), goodReport("Adoption reached 42 percent in 2026 [2]."))
    const r = await sh("research-cite.sh", "b-missing")
    expect(r.code).toBe(1)
    expect(r.err).toContain("has no Sources entry")
  })

  test("a citation whose URL has no evidence record fails as unresolved", async () => {
    const report = goodReport("Adoption reached 42 percent in 2026 [1].").replace(`${base}/ok`, "https://example.com/other")
    run("b-unresolved", record(), report)
    const r = await sh("research-cite.sh", "b-unresolved")
    expect(r.code).toBe(1)
    expect(r.err).toContain("unresolved")
  })

  test("a final sentence with a number absent from the cited quote fails", async () => {
    run("b-num", record(), goodReport("Adoption reached 57 percent in 2026 [1]."))
    const r = await sh("research-cite.sh", "b-num")
    expect(r.code).toBe(1)
    expect(r.err).toContain("does not support sentence")
    expect(r.err).toContain("number 57 not in quote")
  })

  test("an unreachable record must be labeled [UNVERIFIED] in the report", async () => {
    run("b-unlabel", record({ url: `${base}/forbidden` }), goodReport("Adoption reached 42 percent in 2026 [1].", `${base}/forbidden`))
    const r = await sh("research-cite.sh", "b-unlabel")
    expect(r.code).toBe(1)
    expect(r.err).toContain("not a verified record")

    run("b-label", record({ url: `${base}/forbidden` }), goodReport("Adoption reached 42 percent in 2026 [1] [UNVERIFIED].", `${base}/forbidden`))
    const l = await sh("research-cite.sh", "b-label")
    expect(l.code).toBe(0)
    expect(l.out).toContain("recall=0.000 precision=0.000")
  })

  test("a report with no citation markers fails", async () => {
    run("b-none", record(), goodReport("Adoption reached 42 percent in 2026."))
    const r = await sh("research-cite.sh", "b-none")
    expect(r.code).toBe(1)
    expect(r.err).toContain("no [n] citations")
  })
})
