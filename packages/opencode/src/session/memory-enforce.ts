// Harness-driven memory steps. Start,
// re-inject and rank are on by default, the rest is opt-in. Precedence: env, config `memory.*`, default.
// start   - on the first turn of a root session the project memory is attached to the user message
//           (MiMo 0.1.12 and Hordecode inject it on rebuild only, core/src/session/checkpoint.ts:2206).
// reinject - the same block again at each compaction or rebuild boundary.
// rank    - which records the start digest keeps when they do not all fit.
// pin     - user rule sentences and MEMORY.md rules at a boundary.
// remind  - MiMo 0.1.12 session/prompt.ts:3336-3373: once the session has a memory file or a task, the
//           last user message carries a recall reminder (per request, or once per context window).
// gate    - a stop after a stated rule with no memory write is re-entered once, the same shape as the
//           task gate (MiMo 0.1.12 packages/opencode/src/task/gate.ts). Env only.
// traces  - failures are recorded (observe); only the env TRACES switch shows them to the model.
import fs from "fs/promises"
import path from "path"
import { readBudgetedSectionAware } from "@opencode-ai/core/session/budgeted-read"
import { DURABLE_RE } from "./memory-teaching"
import { TRACE_DIR, topTraces } from "./memory-traces"

export const MEMORY_START_MARKER = "Project memory (loaded by the harness at session start)."
export const MEMORY_GATE_MARKER = "Memory check:"
export const MEMORY_START_MAX_CHARS = 6000

export type MemorySwitches = {
  disable_write?: boolean
  start?: boolean
  reinject?: boolean
  rank?: MemoryRank | "off"
  pin?: boolean
  remind_once?: boolean
  traces?: boolean
  subagent_pack?: boolean
}

export function memoryEnforceFlags(
  config: MemorySwitches = {},
  env: Record<string, string | undefined> = process.env,
) {
  const read = (name: string) => (env[`HORDECODE_${name}`] ?? env[`OPENCODE_${name}`])?.toLowerCase()
  // Unset (or anything unknown) is undefined, so that "0" can turn off a default.
  const env3 = (name: string) => {
    const value = read(name)
    if (value === "1" || value === "true") return true
    if (value === "0" || value === "false") return false
    return undefined
  }
  const writes = config.disable_write !== true
  // `memory.disable_write` promises that nothing is loaded on its own, so it also turns the default off.
  const start = env3("EXPERIMENTAL_MEMORY_START") ?? config.start ?? writes
  const remindWindow = read("EXPERIMENTAL_MEMORY_REMIND") === "window"
  const remindEnv = remindWindow ? true : env3("EXPERIMENTAL_MEMORY_REMIND")
  const rankValue = read("EXPERIMENTAL_MEMORY_RANK")
  const rankChoice: MemoryRank | "off" =
    rankValue === "query" || rankValue === "lines"
      ? rankValue
      : rankValue === "off" || env3("EXPERIMENTAL_MEMORY_RANK") === false
        ? "off"
        : (config.rank ?? "lines")
  const traces = env3("EXPERIMENTAL_MEMORY_TRACES") ?? false
  const observe = env3("EXPERIMENTAL_MEMORY_OBSERVE") ?? config.traces ?? false
  return {
    start,
    reinject: start && (env3("EXPERIMENTAL_MEMORY_REINJECT") ?? config.reinject ?? true),
    gate: env3("EXPERIMENTAL_MEMORY_GATE") ?? false,
    remind: remindEnv ?? config.remind_once ?? false,
    remindWindow: remindEnv === undefined ? config.remind_once === true : remindWindow,
    // Recording writes memory files, so it follows `memory.disable_write`.
    record: writes && (traces || observe),
    traces,
    pin: env3("EXPERIMENTAL_MEMORY_PIN") ?? config.pin ?? false,
    // Opt-in subagent memory pack (subagentPackText); the earlier name AB_SUBAGENT_PACK is still accepted.
    subagentPack: env3("SUBAGENT_MEMORY_PACK") ?? env3("AB_SUBAGENT_PACK") ?? config.subagent_pack ?? false,
    rank: rankChoice === "off" ? undefined : rankChoice,
  }
}

export type MemoryRank = "query" | "lines"

// Text of MiMo 0.1.12 session/prompt.ts:3360-3370 with recallHintLines (:133-142); supervisor replaces actor.
export function recallReminderText(input: {
  dir: string
  supervisor: boolean
  taskShell?: boolean
  supervisorShell?: boolean
}) {
  return [
    "<system-reminder>",
    `This session has memory at ${input.dir}/. Recall content`,
    "not in your context with:",
    `- memory({ operation: "search", query: "<keyword>" })`,
    `- Read(file_path="${input.dir}/...")`,
    input.taskShell ? "- task list" : `- task({ operation: "list" })`,
    ...(input.supervisor
      ? [
          input.supervisorShell
            ? "- supervisor status <supervisor_id>"
            : `- supervisor({ operation: "status", supervisor_id: "<id>" })`,
        ]
      : []),
    "",
    "Don't ask the user about something memory may already record.",
    "</system-reminder>",
  ].join("\n")
}

const words = (text: string): string[] => text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []

// BM25 over the record bodies; no index, the project scope is small.
function relevance(query: string, bodies: readonly string[]) {
  const docs = bodies.map(words)
  const average = docs.reduce((sum, doc) => sum + doc.length, 0) / Math.max(docs.length, 1)
  const terms = [...new Set(words(query))].map((term) => {
    const found = docs.filter((doc) => doc.includes(term)).length
    return { term, idf: Math.log(1 + (docs.length - found + 0.5) / (found + 0.5)) }
  })
  return (text: string) => {
    const doc = words(text)
    return terms.reduce((score, { term, idf }) => {
      const count = doc.filter((word) => word === term).length
      return score + (idf * count * 2.2) / (count + 1.2 * (0.25 + (0.75 * doc.length) / (average || 1)))
    }, 0)
  }
}

const CONSTRAINT_RE =
  /\b(?:never|always|must|only|do not|don't|frozen|rejected|forbidden|required|from now on)\b|(?<![\p{L}\p{N}])(?:asla|her zaman|yasak)/iu


type Part = {
  type?: string
  text?: string
  synthetic?: boolean
  ignored?: boolean
  tool?: string
  state?: { status?: string; input?: unknown }
}
type Message = { info: { id: string; role: string; error?: unknown; finish?: string }; parts: readonly Part[] }

const realText = (message: Message) =>
  message.parts
    .flatMap((part) => (part.type === "text" && !part.synthetic && !part.ignored && part.text ? [part.text] : []))
    .join("\n")

const hasText = (message: Message, marker: string) =>
  message.parts.some((part) => part.type === "text" && part.synthetic === true && part.text?.includes(marker))

// The user message to decorate: the first turn, or the latest rebuild or compaction boundary, which
// drops the block with the turns it covers. Undefined when the block is already in the context.
export function shouldInjectStartMemory(
  messages: readonly Message[],
  options: { reinject?: boolean } = {},
): string | undefined {
  const boundary = messages.findLastIndex((message) =>
    message.parts.some((part) => part.type === "checkpoint" || part.type === "compaction"),
  )
  if (boundary >= 0 && options.reinject === false) return undefined
  if (boundary >= 0)
    return messages.slice(boundary).some((message) => hasText(message, MEMORY_START_MARKER))
      ? undefined
      : messages[boundary]!.info.id
  if (messages.some((message) => message.info.role === "assistant")) return undefined
  const target = messages.findLast((message) => message.info.role === "user" && realText(message).trim())
  if (!target || messages.some((message) => hasText(message, MEMORY_START_MARKER))) return undefined
  return target.info.id
}

// MEMORY.md first, then rule and decision records, then the rest, newest first inside each group. No
// ranking: the digest does not depend on the wording of the request. Past the cap, notes go before
// rules, and an oversize MEMORY.md is held to half so that records keep room.
export async function projectMemoryDigest(input: {
  dir: string
  maxChars?: number
  rank?: MemoryRank
  query?: string
  // Top N open failure traces (memory-traces.ts) as a section of their own.
  traces?: number
  // A checkpoint rebuild already carries MEMORY.md.
  skipMain?: boolean
}): Promise<string | undefined> {
  const maxChars = input.maxChars ?? MEMORY_START_MAX_CHARS
  const names = await fs.readdir(input.dir, { recursive: true }).catch(() => [] as string[])
  const files = await Promise.all(
    names
      .filter((name) => name.endsWith(".md") && !name.startsWith(TRACE_DIR + path.sep))
      .filter((name) => !(input.skipMain && name === "MEMORY.md"))
      .map(async (name) => {
        const file = path.join(input.dir, name)
        const [body, stat] = await Promise.all([
          fs.readFile(file, "utf8").catch(() => ""),
          fs.stat(file).catch(() => undefined),
        ])
        const rank = name === "MEMORY.md" ? 0 : /^(rule|decision)[/\\]/.test(name) ? 1 : 2
        return { file, body: body.trim(), rank, time: stat?.mtimeMs ?? 0 }
      }),
  )
  const records = files.filter((item) => item.body).sort((a, b) => a.rank - b.rank || b.time - a.time)
  const traces = input.traces ? await topTraces(input.dir, input.traces) : []
  if (records.length === 0 && traces.length === 0) return undefined
  const main = records[0]
  if (main && main.rank === 0 && records.length > 1 && main.body.length > maxChars / 2) {
    const budgeted = await readBudgetedSectionAware(main.file, Math.floor(maxChars / 8))
    if (budgeted) main.body = budgeted.text.trim()
  }

  const head = [
    "<system-reminder>",
    MEMORY_START_MARKER,
    "Follow the rules and decisions below. Verify file and code claims before relying on them. Use `memory` to search for anything not listed here.",
  ].join("\n")
  const tail = "\n</system-reminder>"
  const omitted = (count: number) => `\n\n${count} more records not shown; search with \`memory\`.`
  const block = (record: (typeof records)[number]) => `\n\n### ${record.file}\n${record.body}`
  // Ranking only matters past the cap; below it every record is shown in the plain order.
  const over = head.length + tail.length + records.reduce((sum, record) => sum + block(record).length, 0) > maxChars
  const score =
    input.rank && over
      ? relevance(
          input.query ?? "",
          records.map((record) => record.body),
        )
      : undefined
  const ordered =
    score && input.rank === "query"
      ? records
          .map((record) => ({ record, score: score(record.body) }))
          .sort((a, b) => a.record.rank - b.record.rank || b.score - a.score || b.record.time - a.record.time)
          .map((item) => item.record)
      : records
  let body = traces.length
    ? `\n\n### Recurring failures (recorded by the harness; avoid repeating them)\n${traces.join("\n")}`
    : ""
  let shown = 0
  const room = () => maxChars - head.length - tail.length - body.length - omitted(records.length).length
  if (score && input.rank === "lines") {
    // Constraint lines from every record go in first (at most 60% of the cap), so a rule in an old
    // or long record is not lost with its file. MEMORY.md is shown in full below and is skipped.
    const lines = [
      ...new Set(
        records
          .filter((record) => record.rank > 0)
          .flatMap((record) => record.body.split("\n"))
          .map((line) => line.replace(/^\s*(?:[-*]|\d+\.)\s*/, "").trim())
          .filter((line) => !line.startsWith("#") && line.length <= 240 && CONSTRAINT_RE.test(line)),
      ),
    ]
      .map((line) => ({ line, score: score(line) }))
      .sort((a, b) => b.score - a.score)
    let index = "\n\n### Constraints from all records"
    for (const item of lines) {
      const next = `\n- ${item.line}`
      if (index.length + next.length > Math.min(maxChars * 0.6, room())) continue
      index += next
    }
    if (lines.length > 0) body += index
  }
  for (const record of ordered) {
    if (block(record).length > room()) continue
    body += block(record)
    shown++
  }
  // Only when nothing fits is a record cut, so the digest is never empty.
  if (shown === 0 && !body && ordered.length > 0) {
    body = block(ordered[0]!).slice(0, room() - 6) + "\n[cut]"
    shown = 1
  }
  const rest = records.length - shown
  return head + body + (rest > 0 ? omitted(rest) : "") + tail
}

const EDIT_TOOLS = new Set(["edit", "write", "apply_patch", "multiedit", "hashline_edit"])

function wroteMemory(part: Part, memoryRoot: string) {
  if (part.type !== "tool" || part.state?.status !== "completed" || !part.tool) return false
  if (part.tool === "memory_add" || part.tool === "memory_update") return true
  if (!EDIT_TOOLS.has(part.tool)) return false
  return JSON.stringify(part.state.input ?? "").includes(memoryRoot + path.sep)
}

export function memoryGate(input: {
  messages: readonly Message[]
  memoryRoot: string
  writable: boolean
}): { userID: string; text: string } | undefined {
  if (!input.writable) return undefined
  const index = input.messages.findLastIndex((message) => message.info.role === "user" && realText(message).trim())
  if (index < 0) return undefined
  const owner = input.messages[index]!
  if (!DURABLE_RE.test(realText(owner).toLowerCase())) return undefined
  const turn = input.messages.slice(index + 1)
  // Only a finished answer is re-entered: not a provider error, and not a turn a rejection cut short.
  const last = turn.findLast((message) => message.info.role === "assistant")
  if (!last || last.info.error || last.info.finish === "tool-calls") return undefined
  if (turn.some((message) => hasText(message, MEMORY_GATE_MARKER))) return undefined
  if (turn.some((message) => message.parts.some((part) => wroteMemory(part, input.memoryRoot)))) return undefined
  return {
    userID: owner.info.id,
    text: [
      "<system-reminder>",
      `${MEMORY_GATE_MARKER} the user's request states a rule or lasting preference and nothing was recorded.`,
      "Record the rules and decisions that must hold in later sessions with memory_add (one call, project scope).",
      "Skip one-off instructions. If nothing is durable, say so. Then end with one short line and do not redo the work.",
      "</system-reminder>",
    ].join("\n"),
  }
}

export const PIN_MARKER = "Pinned rules and decisions (re-attached by the harness after context was compacted)."
// About 500 tokens.
export const PIN_MAX_CHARS = 2000
const USER_RULE_RE =
  /\b(?:never|always|must|do not|don't|from now on|frozen|we decided|decided|decision|rejected|only use|forbidden)\b|(?<![\p{L}\p{N}])(?:asla|her zaman|bundan sonra|karar)/iu

// Rules the user stated in this session, sentence by sentence and verbatim, then the Rules and Decisions
// sections of MEMORY.md. Never from tool output. Attached at a compaction or rebuild boundary, which is
// where in-session rules are otherwise lost; the summary may paraphrase or drop them.
export function pinnedRulesText(input: { userTexts: readonly string[]; memory?: string }): string | undefined {
  const sentences = [
    ...new Set(
      input.userTexts
        .flatMap((text) => text.split(/(?<=[.!?])\s+|\n+/))
        .map((line) => line.replace(/^\s*(?:[-*]|\d+[.)])\s*/, "").trim())
        .filter((line) => line.length >= 8 && line.length <= 400 && USER_RULE_RE.test(line)),
    ),
  ]
  const memoryLines = (input.memory ?? "")
    .split(/^## /m)
    .filter((section) => /^(?:rules|decisions)\b/i.test(section))
    .flatMap((section) => section.split("\n").slice(1))
    .map((line) => line.replace(/^\s*(?:[-*]|\d+[.)])\s*/, "").trim())
    .filter((line) => line && !line.startsWith("_") && !/^\(none/i.test(line))
  if (sentences.length === 0 && memoryLines.length === 0) return undefined
  const head = ["<system-reminder>", PIN_MARKER, "Source: the user's own words in this session, then project MEMORY.md rules and decisions."].join("\n")
  const tail = "\n</system-reminder>"
  let body = ""
  // Newest user rules first when the cap cuts: a later rule may amend an earlier one.
  const items = [...sentences.reverse().map((line) => `- user: ${line}`), ...memoryLines.map((line) => `- memory: ${line}`)]
  for (const item of items) {
    if (head.length + body.length + item.length + 1 + tail.length > PIN_MAX_CHARS) continue
    body += "\n" + item
  }
  return head + body + tail
}

// The message that holds a once-per-window block: the latest boundary, else the first user message;
// undefined when it already carries the marker.
export function windowTarget(messages: readonly Message[], marker: string): string | undefined {
  const boundary = messages.findLastIndex((message) =>
    message.parts.some((part) => part.type === "checkpoint" || part.type === "compaction"),
  )
  const start = boundary >= 0 ? boundary : messages.findIndex((message) => message.info.role === "user")
  if (start < 0) return undefined
  if (messages.slice(start).some((message) => message.parts.some((part) => part.type === "text" && part.text?.includes(marker))))
    return undefined
  return messages[start]!.info.id
}

// Opt-in subagent memory pack: config memory.subagent_pack or HORDECODE_SUBAGENT_MEMORY_PACK=1 (earlier name
// HORDECODE_AB_SUBAGENT_PACK still accepted). Default off. A delegated (non-system) subagent gets one small pack on its first turn: MEMORY.md rules and
// decisions, then the project records most relevant to its brief, capped at SUBAGENT_PACK_MAX_CHARS (about 300
// tokens), plus a read-only search cue. Memory writes stay hidden for subagents (memory-teaching.ts). MiMo 0.1.12
// gives a child no memory digest (session/prompt.ts rebuild-only injection); this is a Hordecode departure.
export const SUBAGENT_PACK_MARKER = "Project pack for this subagent (loaded by the harness)."
export const SUBAGENT_PACK_MAX_CHARS = 1200
const SUBAGENT_PACK_CUE =
  "The records above are current project memory: use them as given and do not search for them again. Memory is read-only for you: call `memory` with operation search only for earlier decisions, conventions or prior work this pack does not hold."

export async function subagentPackText(input: { dir: string; brief: string; maxChars?: number }): Promise<string> {
  const maxChars = input.maxChars ?? SUBAGENT_PACK_MAX_CHARS
  const head = `<system-reminder>\n${SUBAGENT_PACK_MARKER}`
  const tail = `\n${SUBAGENT_PACK_CUE}\n</system-reminder>`
  const names = await fs.readdir(input.dir, { recursive: true }).catch(() => [] as string[])
  const records = (
    await Promise.all(
      names
        .filter((name) => name.endsWith(".md") && !name.startsWith(TRACE_DIR + path.sep))
        .map(async (name) => ({ name, body: (await fs.readFile(path.join(input.dir, name), "utf8").catch(() => "")).trim() })),
    )
  ).filter((item) => item.body)
  const main = records.find((item) => item.name === "MEMORY.md")
  const pins = (main?.body ?? "")
    .split(/^## /m)
    .filter((section) => /^(?:rules|decisions)\b/i.test(section))
    .flatMap((section) => section.split("\n").slice(1))
    .map((line) => line.replace(/^\s*(?:[-*]|\d+[.)])\s*/, "").trim())
    .filter((line) => line && !line.startsWith("_") && !/^\(none/i.test(line))
  const rest = records.filter((item) => item !== main)
  const score = relevance(
    input.brief,
    rest.map((item) => item.body),
  )
  const ranked = rest
    .map((item) => ({ item, score: score(item.body) }))
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score)
  let body = ""
  const room = () => maxChars - head.length - tail.length - body.length
  if (pins.length > 0) {
    let section = "\nPinned:"
    for (const line of pins) {
      const next = `\n- ${line.slice(0, 200)}`
      if (section.length + next.length > room()) break
      section += next
    }
    if (section !== "\nPinned:") body += section
  }
  for (const { item } of ranked) {
    const prefix = `\nRelevant memory (${item.name}): `
    const left = room() - prefix.length
    if (left < 60) break
    const flat = item.body.replace(/\s+/g, " ")
    body += prefix + (flat.length > left ? flat.slice(0, left - 3) + "..." : flat)
  }
  return head + body + tail
}
