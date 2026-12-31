// Failure traces: the harness, not the agent, writes a note when a check fails, the user corrects the
// agent, a tool call is rejected or a tool errors. One file per normalized key under <project memory>/trace/,
// with recurrence and severity. A pass of the same command in the failing turn records the fix; three
// clean passes in later turns resolve the trace. The pattern follows
// Phantom Logos cognition/mnemosyne/reflection_store.py store_failure (hash key, recurrence, max severity,
// archive on resolve) and gnosis/axis_8_meta.py (top 5 by severity x recurrence into context); neither
// opencode nor MiMo records failures. Advisory: nothing here blocks a turn.
import fs from "fs/promises"
import path from "path"
import { createHash } from "crypto"

export const TRACE_DIR = "trace"
const SEEN_MAX = 200
const CLEAN_TO_RESOLVE = 3
// A trace loses half its weight every 14 days without recurring.
const HALF_LIFE_MS = 14 * 24 * 60 * 60 * 1000

export type TraceKind = "command" | "rejected" | "tool-error" | "correction"
export type Observation =
  | { kind: TraceKind; key: string; partID: string; turn: string; severity: number; detail: string }
  | { kind: "pass"; key: string; partID: string; turn: string; command: string }

type Part = {
  id?: string
  type?: string
  text?: string
  synthetic?: boolean
  ignored?: boolean
  tool?: string
  state?: { status?: string; input?: any; error?: unknown; metadata?: any }
}
type Message = { info: { id: string; role: string }; parts: readonly Part[] }

const oneLine = (text: string, max: number) => text.replace(/\s+/g, " ").trim().slice(0, max)

export function commandKey(command: string) {
  let s = (command.trim().split("\n")[0] ?? "").trim()
  s = s.replace(/^(?:cd\s+\S+\s*&&\s*)+/, "")
  s = s.replace(/^(?:[A-Za-z_][A-Za-z0-9_]*=\S*\s+)+/, "")
  s = s.replace(/^timeout\s+(?:-\S+\s+)*\S+\s+/, "")
  s = s.replace(/\s*\d?>&\d.*$|\s*\|.*$|\s*;.*$|\s*&&.*$/, "")
  return s.replace(/\d+/g, "N").replace(/\s+/g, " ").toLowerCase().split(" ").slice(0, 4).join(" ")
}

const errorKey = (tool: string, error: string) =>
  `${tool}: ${oneLine(
    (error.split("\n")[0] ?? "")
      .replace(/(["'`]).*?\1/g, "Q")
      .replace(/\S*[\\/]\S*/g, "P")
      .replace(/\d+/g, "N")
      .toLowerCase(),
    120,
  )}`

const CHECK_RE = /\b(?:test|tests|pytest|jest|vitest|check|lint|tsc|typecheck|build|cargo|go vet|mypy|ruff)\b/
const REJECT_RE = /\b(?:rejected|denied|not allowed)\b/i
const CORRECTION_RE =
  /^(?:no\b|nope\b|wrong\b)|\b(?:that's wrong|that is wrong|not what i|i said|i told you|don't do that|do not do that|stop doing|you broke|undo that)\b|(?<![\p{L}\p{N}])(?:hay\u0131r|hayir|yanl\u0131\u015f|yanlis|demedim)(?![\p{L}\p{N}])/iu

function failureLine(output: string) {
  const lines = output.split("\n").map((line) => line.trim()).filter(Boolean)
  // make and similar wrappers add their own last line; the first error line is the cause.
  const cause = lines.find((line) => /error|fail|assert|expected|required|must|refus|not found/i.test(line) && !/^make(\[\d+\])?: \*\*\*/.test(line))
  return oneLine(cause ?? lines.at(-1) ?? "", 160)
}

// Events of the current turn: everything after the latest real user message, and that message itself.
export function observeTraces(messages: readonly Message[]): Observation[] {
  const index = messages.findLastIndex(
    (message) =>
      message.info.role === "user" &&
      message.parts.some((part) => part.type === "text" && !part.synthetic && !part.ignored && part.text?.trim()),
  )
  if (index < 0) return []
  const out: Observation[] = []
  const owner = messages[index]!
  const turn = owner.info.id
  const said = owner.parts.find((part) => part.type === "text" && !part.synthetic && !part.ignored)
  if (said?.text && CORRECTION_RE.test(said.text.trim())) {
    const text = oneLine(said.text, 160)
    const key = `correction: ${oneLine(text.toLowerCase().replace(/[^\p{L}\p{N} ]/gu, ""), 60)}`
    out.push({ kind: "correction", key, partID: said.id ?? owner.info.id, turn, severity: 2, detail: text })
  }
  for (const message of messages.slice(index + 1)) {
    if (message.info.role !== "assistant") continue
    for (const part of message.parts) {
      if (part.type !== "tool" || !part.tool || !part.state) continue
      const partID = part.id ?? `${message.info.id}:${out.length}`
      if (part.state.status === "completed" && part.tool === "bash") {
        const command = String(part.state.input?.command ?? "")
        const exit = part.state.metadata?.exit
        const key = `command: ${commandKey(command)}`
        if (!command.trim() || typeof exit !== "number") continue
        if (exit === 0) out.push({ kind: "pass", key, partID, turn, command: oneLine(command, 100) })
        else
          out.push({
            kind: "command",
            key,
            partID,
            turn,
            severity: CHECK_RE.test(command) ? 2 : 1,
            detail: `\`${oneLine(command, 100)}\` exited ${exit}: ${failureLine(String(part.state.metadata?.output ?? ""))}`,
          })
        continue
      }
      if (part.state.status !== "error") continue
      const error = String(part.state.error ?? "")
      if (/aborted|interrupted/i.test(error)) continue
      const rejected = REJECT_RE.test(error)
      out.push({
        kind: rejected ? "rejected" : "tool-error",
        key: rejected ? `rejected: ${part.tool}` : errorKey(part.tool, error),
        partID,
        turn,
        severity: rejected ? 3 : 1,
        detail: `${part.tool}: ${oneLine(error, 160)}`,
      })
    }
  }
  return out
}

type Trace = {
  kind: TraceKind
  key: string
  severity: number
  recurrence: number
  status: "open" | "resolved"
  last: number
  lastPart: string
  lastTurn: string
  clean: number
  fix: string
  seen: string[]
  detail: string
}

const fileOf = (dir: string, key: string) =>
  path.join(dir, TRACE_DIR, createHash("sha256").update(key).digest("hex").slice(0, 16) + ".md")

function render(trace: Trace) {
  return [
    "---",
    "type: trace",
    `kind: ${trace.kind}`,
    `key: ${JSON.stringify(trace.key)}`,
    `severity: ${trace.severity}`,
    `recurrence: ${trace.recurrence}`,
    `status: ${trace.status}`,
    `last: ${new Date(trace.last).toISOString()}`,
    `last_part: ${trace.lastPart}`,
    `last_turn: ${trace.lastTurn}`,
    `clean: ${trace.clean}`,
    `fix: ${JSON.stringify(trace.fix)}`,
    `seen: ${trace.seen.join(",")}`,
    "---",
    `Recorded by the harness. ${trace.detail}`,
    "",
  ].join("\n")
}

function parse(body: string): Trace | undefined {
  const head = body.match(/^---\n([\s\S]*?)\n---\n([\s\S]*)$/)
  if (!head) return undefined
  const field = (name: string) => head[1]!.match(new RegExp(`^${name}: (.*)$`, "m"))?.[1] ?? ""
  const key = (() => {
    try {
      return JSON.parse(field("key")) as string
    } catch {
      return ""
    }
  })()
  if (!key) return undefined
  return {
    kind: field("kind") as TraceKind,
    key,
    severity: Number(field("severity")) || 1,
    recurrence: Number(field("recurrence")) || 1,
    status: field("status") === "resolved" ? "resolved" : "open",
    last: Date.parse(field("last")) || 0,
    lastPart: field("last_part"),
    lastTurn: field("last_turn"),
    clean: Number(field("clean")) || 0,
    fix: (() => {
      try {
        return String(JSON.parse(field("fix")) ?? "")
      } catch {
        return ""
      }
    })(),
    seen: field("seen").split(",").filter(Boolean),
    detail: head[2]!.replace(/^Recorded by the harness\. /, "").trim(),
  }
}

const read = (file: string) =>
  fs
    .readFile(file, "utf8")
    .then(parse)
    .catch(() => undefined)

// Applies the observations in order; a part already counted is not counted again, and a pass only
// resolves a trace whose last failure came before it.
export async function recordTraces(dir: string, observations: readonly Observation[], now = Date.now()) {
  if (observations.length === 0) return 0
  const cache = new Map<string, Trace | undefined>()
  const dirty = new Set<string>()
  for (const item of observations) {
    const file = fileOf(dir, item.key)
    if (!cache.has(file)) cache.set(file, await read(file))
    const trace = cache.get(file)
    if (item.kind === "pass") {
      if (!trace || trace.status !== "open" || item.partID <= trace.lastPart) continue
      if (item.turn === trace.lastTurn) {
        if (trace.fix === item.command) continue
        trace.fix = item.command
      } else {
        if (trace.seen.includes(`pass:${item.turn}`)) continue
        trace.seen = [...trace.seen, `pass:${item.turn}`].slice(-SEEN_MAX)
        trace.clean += 1
        if (trace.clean >= CLEAN_TO_RESOLVE) trace.status = "resolved"
      }
      trace.last = now
      dirty.add(file)
      continue
    }
    if (trace?.seen.includes(item.partID)) continue
    const next: Trace = trace
      ? {
          ...trace,
          recurrence: trace.recurrence + 1,
          severity: Math.max(trace.severity, item.severity),
          status: "open",
          clean: 0,
          detail: item.detail,
        }
      : {
          kind: item.kind,
          key: item.key,
          severity: item.severity,
          recurrence: 1,
          status: "open",
          detail: item.detail,
          last: now,
          lastPart: "",
          lastTurn: "",
          clean: 0,
          fix: "",
          seen: [],
        }
    next.lastTurn = item.turn
    next.last = now
    next.lastPart = item.partID > next.lastPart ? item.partID : next.lastPart
    next.seen = [...next.seen, item.partID].slice(-SEEN_MAX)
    cache.set(file, next)
    dirty.add(file)
  }
  if (dirty.size === 0) return 0
  await fs.mkdir(path.join(dir, TRACE_DIR), { recursive: true })
  await Promise.all([...dirty].map((file) => fs.writeFile(file, render(cache.get(file)!))))
  return dirty.size
}

// Open traces as one line each, highest severity x recurrence first, weight halved every 14 idle days.
export async function topTraces(dir: string, count: number, now = Date.now()) {
  const names = await fs.readdir(path.join(dir, TRACE_DIR)).catch(() => [] as string[])
  const traces = (await Promise.all(names.filter((n) => n.endsWith(".md")).map((n) => read(path.join(dir, TRACE_DIR, n)))))
    .filter((trace): trace is Trace => trace?.status === "open")
    .map((trace) => ({ trace, score: trace.severity * trace.recurrence * 0.5 ** (Math.max(0, now - trace.last) / HALF_LIFE_MS) }))
    .sort((a, b) => b.score - a.score || b.trace.last - a.trace.last)
    .slice(0, count)
  return traces.map(
    ({ trace }) => `- [${trace.kind}, ${trace.recurrence}x] ${trace.detail}${trace.fix ? ` Then passed: \`${trace.fix}\`` : ""}`,
  )
}
