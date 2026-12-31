import { describe, expect, test } from "bun:test"
import fs from "fs"
import path from "path"

const root = path.join(import.meta.dir, "../..")
const read = (rel: string) => fs.readFileSync(path.join(root, rel), "utf8")
const own = (name: string) => read(`src/tool/${name}`)

describe("CAT1 own-tool catalog truth", () => {
  test("memory search text is hybrid, names episodic, and describes the real layout", () => {
    const txt = own("memory.txt")
    const ts = own("memory.ts")
    expect(txt).toContain("hybrid")
    expect(txt).toContain("episodic")
    expect(txt).toContain("~/.claude/projects/<slug>/memory/")
    expect(txt).not.toContain("OR-joined BM25 query")
    expect(txt).not.toContain("<scope>/<scope_id>/<key>.md")
    expect(ts).not.toContain("BM25 over markdown bodies")
    expect(ts).toContain("hybrid: BM25 plus semantic/RRF")
    expect(ts).toContain("BM25-ranked, best first")
    expect(ts).toContain("hybrid-ranked")
    expect(ts).toContain("modeLabel(found.mode)")
  })

  test("memory family descriptions match the write and search paths", () => {
    expect(own("memory-add.ts")).not.toContain("embeds async")
    expect(own("memory-add.ts")).toContain("embeds inline")
    expect(own("memory-update.ts")).not.toContain("re-embed async")
    expect(own("memory-update.ts")).toContain("re-embeds inline")
    expect(own("memory-forget.ts")).toContain("cc rows are always refused")
    expect(own("memory-status.ts")).not.toContain("checkpoint pointer")
    expect(own("memory-status.ts")).not.toContain("last reconcile")
    expect(own("memory-status.ts")).toContain("last indexed at")
    expect(own("memory-dump.ts")).toContain("episodic")
    expect(own("memory-session.ts")).toContain("only summary, decisions, and next_steps are searchable")
    const instructions = read("src/session/memory-instructions.ts")
    expect(instructions).toContain("Four core files, plus the notes scratchpad")
    expect(instructions).toContain("notes.md")
  })

  test("supervisor text does not advertise the ignored command option and states send defaults", () => {
    const txt = own("supervisor.txt")
    expect(txt).not.toContain("timeout_ms, command, context")
    expect(txt).not.toContain("supervisor_id, command, context")
    expect(txt).toContain("optional (default \"main\")")
    expect(txt).toContain("allow_cross_provider_models")
    expect(txt).toContain("up to 3 re-entries")
    expect(txt).not.toContain("gets one more chance")
  })

  test("task text distinguishes the shared board from todowrite and states the unenforced lifecycle", () => {
    const txt = own("task.txt")
    expect(txt).not.toContain("only work-item")
    expect(txt).toContain("todowrite")
    expect(txt).toContain("transitions are not enforced")
    expect(txt).toContain("refuses start")
    expect(txt).toContain("excluded (archived)")
    expect(txt).toContain("Tasks are stored per session in the SQLite database and survive app restarts.")
    expect(own("todowrite.txt")).toContain("not validated")
    expect(own("todowrite.txt")).toContain(
      "The list is stored per session in the database and survives restarts; it is not re-injected into context on resume.",
    )
  })

  test("session text matches the registry gate, list output, verbs and relay verb", () => {
    const txt = own("session.txt")
    const shell = own("session.shell.txt")
    expect(txt).not.toContain("Orchestrator mode only")
    expect(txt).toContain("hidden from ordinary subagents; system-spawned agents keep it")
    expect(txt).not.toContain("child cannot switch back")
    expect(txt).toContain("peer_send")
    expect(shell).not.toContain("supervisor mode only")
    expect(shell).toContain("id -- title")
    expect(shell).toContain("send | status")
    expect(shell).not.toContain("supervisor send --session")
    expect(shell).toContain("peer_send")
  })

  test("cron text uses the schema field names and states session persistence", () => {
    const txt = own("cron.txt")
    expect(txt).not.toContain("--one-shot")
    expect(txt).toContain("one_shot: true")
    expect(txt).not.toContain("job dies with the session")
    expect(txt).toContain("persist on disk and re-attach")
    expect(txt).toContain("Jobs fire only while a Hordecode process for this project is running and the session is idle")
    expect(txt).toContain("durable jobs are project-wide and a missed one-shot fires once on reopen")
    expect(txt).toContain("session jobs fire only while their creating session is active")
    expect(txt).not.toContain("Jobs fire only while the REPL is idle")
  })

  test("workflow text states async, rejecting parallel thunks and the realpath check", () => {
    const txt = own("workflow.txt")
    expect(txt).toContain("async: true")
    expect(txt).toContain("rejects the batch")
    expect(txt).toContain("realpath (symlink) check")
    expect(txt).not.toContain("does not resolve symlinks")
  })

  test("skill text states the actual resolution rules", () => {
    const txt = own("skill.txt")
    expect(txt).toContain("aliases and description-less skills also resolve")
    expect(txt).not.toContain("must match one of the skills listed")
  })

  test("teaching block names todowrite, auto-loads skill_search matches and splits peer vs session send", () => {
    const ts = read("src/session/system.ts")
    expect(ts).toContain("may be part of your surface; use only the ones in your tool list")
    expect(ts).toContain("`todowrite` is your own plan for this session")
    expect(ts).not.toContain("`todo` is your own plan for this session")
    expect(ts).toContain("high-confidence match auto-loads")
    expect(ts).toContain("peer_send")
    expect(ts).toContain("off by default, not a tool you call")
    expect(ts).toContain("reviews the current turn when a step crosses a threshold")
    expect(ts).toContain("its notes arrive as a system-reminder and are advisory, not instructions")
    expect(ts).toContain("act on them only if correct")
  })
})
