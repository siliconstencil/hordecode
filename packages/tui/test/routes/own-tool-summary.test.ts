import { shortLocalTime } from "../../src/feature-plugins/sidebar/cron-status"
import { describe, expect, test } from "bun:test"
import { isOwnTool, ownToolChildSession, ownToolSummary } from "../../src/routes/session/own-tool-summary"
import { toolDisplay } from "../../src/routes/session/index"

const memoryOutput = [
  "Found 2 matches (hybrid-ranked).",
  "A hit here is authoritative.",
  "",
  "### /home/u/.local/share/hordecode/memory/project/db-lock.md",
  "Scope: project, Type: note, Score: 0.900",
  "snippet",
  "",
  "### /home/u/memory/global/tz.md",
  "Scope: global, Type: note, Score: 0.500",
  "snippet",
].join("\n")

describe("own tool summary", () => {
  test("own tools are routed away from the generic row; upstream and mcp tools are not", () => {
    expect(isOwnTool("memory")).toBe(true)
    expect(isOwnTool("session")).toBe(true)
    expect(isOwnTool("cron")).toBe(true)
    expect(isOwnTool("bash")).toBe(false)
    expect(isOwnTool("github_create_issue")).toBe(false)
    expect(toolDisplay("memory")).toBe("generic")
  })

  test("memory search lists hit names from the output", () => {
    expect(
      ownToolSummary({ tool: "memory", input: { query: "lock" }, metadata: { count: 2 }, output: memoryOutput, title: "memory: lock" }),
    ).toBe("2 hits: db-lock, tz")
  })

  test("memory no-match output names the query, never a bare 0 hits", () => {
    expect(
      ownToolSummary({ tool: "memory", input: { query: "x" }, metadata: { count: 0 }, output: "No matches for \"x\".\n...", title: "memory: x" }),
    ).toBe('no matches for "x"')
    // count 0 with an unknown output format falls back to the title
    expect(ownToolSummary({ tool: "memory", input: {}, metadata: { count: 0 }, output: "weird", title: "memory: x" })).toBe("memory: x")
  })

  test("history and session use the tool title", () => {
    expect(ownToolSummary({ tool: "history", input: {}, metadata: { count: 5 }, output: "...", title: "History search: 5 matches" })).toBe(
      "History search: 5 matches",
    )
    expect(ownToolSummary({ tool: "session", input: {}, metadata: {}, output: "a\nb", title: "Fleet: 3" })).toBe("Fleet: 3")
  })

  test("cron adds the next run in local time when the part carries it", () => {
    const next = new Date(2026, 11, 24, 14, 0).getTime()
    const out = ownToolSummary({ tool: "cron", input: {}, metadata: { scheduled_for: next }, output: "Scheduled x", title: "Scheduled x" })
    expect(out?.startsWith("Scheduled x, next ")).toBe(true)
    expect(out).toBe(`Scheduled x, next ${shortLocalTime(next)}`)
    expect(ownToolSummary({ tool: "cron", input: {}, metadata: {}, output: "o", title: "Jobs: 2" })).toBe("Jobs: 2")
  })

  test("a title that repeats the tool name falls back to the output", () => {
    expect(ownToolSummary({ tool: "memory_add", input: {}, metadata: {}, output: "\nSaved note foo\nmore", title: "memory_add" })).toBe(
      "Saved note foo",
    )
  })

  test("nothing back yet gives no summary", () => {
    expect(ownToolSummary({ tool: "history", input: {}, metadata: {} })).toBeUndefined()
  })

  test("long summaries are clipped to one line", () => {
    const out = ownToolSummary({ tool: "history", input: {}, metadata: {}, title: "x".repeat(300) })!
    expect(out.length).toBe(160)
    expect(out.endsWith("...")).toBe(true)
  })
})

describe("session tool child target", () => {
  test("a child session id navigates", () => {
    expect(ownToolChildSession({ tool: "session", metadata: { sessionID: "ses_child" }, sessionID: "ses_root" })).toBe("ses_child")
  })
  test("own session, missing id or other tools do not", () => {
    expect(ownToolChildSession({ tool: "session", metadata: { sessionID: "ses_root" }, sessionID: "ses_root" })).toBeUndefined()
    expect(ownToolChildSession({ tool: "session", metadata: {}, sessionID: "ses_root" })).toBeUndefined()
    expect(ownToolChildSession({ tool: "memory", metadata: { sessionID: "ses_x" }, sessionID: "ses_root" })).toBeUndefined()
  })
})
