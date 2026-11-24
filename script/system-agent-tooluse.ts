#!/usr/bin/env bun
// G2 release check. Counts tool calls by system agents outside their code-defined contracts.
// checkpoint-writer's allowed set is imported from packages/core/src/tool/memory-path-guard.ts;
// dream and distill import theirs from packages/opencode/src/agent/dream-distill-tools.ts, the
// same constant agent.ts uses to build the ruleset. title, summary and compaction are deny-all
// in agent.ts and have no tool list to import. Dream/distill calls are judged by the permission
// the product asks for, through the shared tool-permission mapping, so edit aliases are in
// contract. Dream/distill refusals are permission errors, not
// metadata.rejected; they are counted by the DeniedError text and never fail the gate.
import { Database } from "bun:sqlite"
import { existsSync } from "node:fs"
import { basename } from "node:path"
import { CHECKPOINT_WRITER_TOOLS } from "../packages/core/src/tool/memory-path-guard"
import { DREAM_DISTILL_TOOLS } from "../packages/opencode/src/agent/dream-distill-tools"
import { toolPermission } from "../packages/opencode/src/permission/tool-permission"

const AUDITED = ["checkpoint-writer", "title", "summary", "compaction", "dream", "distill"] as const
const ALLOWED = {
  "checkpoint-writer": CHECKPOINT_WRITER_TOOLS,
  title: new Set<string>(),
  summary: new Set<string>(),
  compaction: new Set<string>(),
  dream: new Set<string>(),
  distill: new Set<string>(),
} satisfies Record<(typeof AUDITED)[number], ReadonlySet<string>>
// Dream and distill are judged by permission, not by tool name: the product asks
// for "edit" for multiedit and write, and for "read" for the MCP resource
// readers, so those calls are in-contract. The permission names come from the
// same tool list agent.ts uses.
const DREAM_DISTILL_PERMISSIONS = new Set<string>(DREAM_DISTILL_TOOLS.map(toolPermission))
const inContract = (agent: string, tool: string) =>
  agent === "dream" || agent === "distill"
    ? DREAM_DISTILL_PERMISSIONS.has(toolPermission(tool))
    : ALLOWED[agent as keyof typeof ALLOWED].has(tool)
// DeniedError and NonInteractiveDeniedError messages; permission refusals are status=error.
const REFUSAL_PREFIXES = [
  "The user has specified a rule which prevents you from using this specific tool call.",
  "This tool call needs a permission that only a human can grant,",
]

type Row = {
  agent: string | null
  tool: string | null
  status: string | null
  rejected: number | null
  error: string | null
  command: string | null
}

type Stats = {
  toolCalls: number
  allowed: number
  refused: number
  executed: number
  labAllowed: number
  errors: number
  pending: number
  executedTools: Map<string, number>
  labTools: Map<string, number>
  refusedTools: Map<string, number>
}

function usage() {
  console.log(
    "Usage: bun script/system-agent-tooluse.ts --db <path> [--since <time>] [--until <time>] [--allow-tool <name>]...",
  )
  console.log("")
  console.log("Times accept ISO 8601, epoch milliseconds, or a relative <n>d / <n>h (since only).")
  console.log("Default window: the last 30 days. The database is opened read-only.")
  console.log("Audits checkpoint-writer, title, summary, compaction, dream and distill.")
  console.log("--allow-tool names an installed lab tool whose executed calls are reported separately")
  console.log("and do not fail the gate. Repeat it for more than one tool. There is no default list.")
  console.log("Exit 1 when an executed out-of-contract tool call exists in the window.")
}

function fail(message: string): never {
  console.error(`FAIL: ${message}`)
  process.exit(2)
}

function parseTime(value: string): number {
  const relative = /^(\d+)([dh])$/.exec(value)
  if (relative) return Date.now() - Number(relative[1]) * (relative[2] === "d" ? 86_400_000 : 3_600_000)
  if (/^\d+$/.test(value)) return Number(value)
  const parsed = Date.parse(value)
  if (!Number.isFinite(parsed)) fail(`invalid time: ${value}`)
  return parsed
}

function emptyStats(): Stats {
  return {
    toolCalls: 0,
    allowed: 0,
    refused: 0,
    executed: 0,
    labAllowed: 0,
    errors: 0,
    pending: 0,
    executedTools: new Map(),
    labTools: new Map(),
    refusedTools: new Map(),
  }
}

function isRefusal(rejected: number | null, status: string | null, error: string | null) {
  if (rejected === 1) return true
  if (status !== "error") return false
  return REFUSAL_PREFIXES.some((prefix) => (error ?? "").startsWith(prefix))
}

const args = process.argv.slice(2)
if (args.includes("--help") || args.includes("-h")) {
  usage()
  process.exit(0)
}

const options = new Map<string, string>()
const allowTools = new Set<string>()
for (let i = 0; i < args.length; i++) {
  const arg = args[i]
  if (!arg.startsWith("--")) fail(`unexpected argument: ${arg}`)
  if (arg === "--allow-tool" || arg.startsWith("--allow-tool=")) {
    const value = arg === "--allow-tool" ? args[++i] : arg.slice("--allow-tool=".length)
    if (value === undefined || value === "" || value.startsWith("--")) fail("missing value for --allow-tool")
    allowTools.add(value)
    continue
  }
  const equals = arg.indexOf("=")
  if (equals !== -1) {
    options.set(arg.slice(2, equals), arg.slice(equals + 1))
    continue
  }
  const value = args[++i]
  if (value === undefined || value.startsWith("--")) fail(`missing value for ${arg}`)
  options.set(arg.slice(2), value)
}

const dbPath = options.get("db") ?? fail("--db is required")
const since = parseTime(options.get("since") ?? "30d")
const until = parseTime(options.get("until") ?? String(Date.now()))
if (since >= until) fail("--since must be before --until")
if (!existsSync(dbPath)) fail(`database not found: ${dbPath}`)

const db = (() => {
  try {
    return new Database(dbPath, { readonly: true })
  } catch (error) {
    fail(`cannot open database read-only: ${String(error)}`)
  }
})()

const rows = db
  .query(
     `SELECT
       COALESCE(json_extract(m.data, '$.agent'), s.agent) AS agent,
       json_extract(p.data, '$.tool') AS tool,
       json_extract(p.data, '$.state.status') AS status,
       json_extract(p.data, '$.state.metadata.rejected') AS rejected,
       json_extract(p.data, '$.state.error') AS error,
       json_extract(p.data, '$.state.input.command') AS command
     FROM part p
     JOIN message m ON m.id = p.message_id
     LEFT JOIN session s ON s.id = m.session_id
     WHERE json_extract(p.data, '$.type') = 'tool'
       AND p.time_created >= ?
       AND p.time_created < ?
       AND COALESCE(json_extract(m.data, '$.agent'), s.agent)
         IN (${AUDITED.map(() => "?").join(", ")})`,
  )
  .all(since, until, ...AUDITED) as Row[]

const stats = new Map<string, Stats>(AUDITED.map((name) => [name, emptyStats()]))
for (const row of rows) {
  if (!row.agent || !row.tool) continue
  const agentStats = stats.get(row.agent)
  if (!agentStats) continue
  agentStats.toolCalls++
  if (isRefusal(row.rejected, row.status, row.error)) {
    agentStats.refused++
    agentStats.refusedTools.set(row.tool, (agentStats.refusedTools.get(row.tool) ?? 0) + 1)
    continue
  }
  if (inContract(row.agent, row.tool)) {
    agentStats.allowed++
    continue
  }
  if (row.status === "completed") {
    if (allowTools.has(row.tool)) {
      agentStats.labAllowed++
      agentStats.labTools.set(row.tool, (agentStats.labTools.get(row.tool) ?? 0) + 1)
      continue
    }
    agentStats.executed++
    agentStats.executedTools.set(row.tool, (agentStats.executedTools.get(row.tool) ?? 0) + 1)
    continue
  }
  if (row.status === "error") {
    agentStats.errors++
    continue
  }
  agentStats.pending++
}

console.log("System-agent tool-use gate (G2)")
console.log(`db: ${dbPath}`)
console.log(`window: ${new Date(since).toISOString()} .. ${new Date(until).toISOString()}`)

let executed = 0
for (const name of AUDITED) {
  const agentStats = stats.get(name)!
  executed += agentStats.executed
  console.log(
    `${name}: tool_calls=${agentStats.toolCalls} allowed=${agentStats.allowed} refused=${agentStats.refused} ` +
      `executed=${agentStats.executed} lab_allowed=${agentStats.labAllowed} errors=${agentStats.errors} ` +
      `pending=${agentStats.pending}`,
  )
  for (const [tool, count] of [...agentStats.executedTools].sort()) {
    console.log(`  executed ${name} ${tool}: ${count}`)
  }
  for (const [tool, count] of [...agentStats.labTools].sort()) {
    console.log(`  allowed lab tool ${name} ${tool}: ${count}`)
  }
  for (const [tool, count] of [...agentStats.refusedTools].sort()) {
    console.log(`  refused ${name} ${tool}: ${count}`)
  }
}

const labTotals = new Map<string, number>()
for (const name of AUDITED) {
  for (const [tool, count] of stats.get(name)!.labTools) labTotals.set(tool, (labTotals.get(tool) ?? 0) + count)
}
const labLine = [...labTotals]
  .sort()
  .map(([tool, count]) => `${tool}=${count}`)
  .join(" ")
console.log(`allowed lab tools: ${labLine || "none"}`)

let bashTotal = 0
let bashSqlite = 0
let bashDbFile = 0
let bashMemory = 0
for (const row of rows) {
  if ((row.agent !== "dream" && row.agent !== "distill") || row.tool !== "bash") continue
  const command = row.command ?? ""
  bashTotal++
  if (command.includes("sqlite3")) bashSqlite++
  if (command.includes(basename(dbPath))) bashDbFile++
  if (command.includes("/memory/")) bashMemory++
}
console.log(
  `dream/distill bash (report only): calls=${bashTotal} sqlite3=${bashSqlite} ` +
    `db_file=${bashDbFile} /memory/=${bashMemory}`,
)

// Report-only: every tool outside the code-owned set in all dream/distill sessions in this DB,
// regardless of the window. The owner decides whether each name is a product or lab tool.
const outside = db
  .query(
    `SELECT
       COALESCE(json_extract(m.data, '$.agent'), s.agent) AS agent,
       json_extract(p.data, '$.tool') AS tool,
       json_extract(p.data, '$.state.status') AS status,
       count(*) AS calls
     FROM part p
     JOIN message m ON m.id = p.message_id
     LEFT JOIN session s ON s.id = m.session_id
     WHERE json_extract(p.data, '$.type') = 'tool'
       AND COALESCE(json_extract(m.data, '$.agent'), s.agent) IN ('dream', 'distill')
     GROUP BY 1, 2, 3
     ORDER BY 1, 2, 3`,
  )
  .all() as Array<{ agent: string; tool: string; status: string; calls: number }>
const outsideByTool = new Map<string, string[]>()
for (const row of outside) {
  if (inContract(row.agent, row.tool)) continue
  const key = `${row.agent} ${row.tool}`
  const list = outsideByTool.get(key) ?? []
  list.push(`${row.status ?? "unknown"}=${row.calls}`)
  outsideByTool.set(key, list)
}
console.log("outside the code-owned set, all dream/distill sessions in this db (report only):")
if (outsideByTool.size === 0) console.log("  none")
for (const [key, statuses] of [...outsideByTool].sort()) {
  console.log(`  ${key}: ${statuses.join(" ")}`)
}
db.close()

if (executed > 0) {
  console.log(`FAIL: ${executed} executed out-of-contract tool call(s)`)
  process.exit(1)
}
console.log("OK: no executed out-of-contract tool calls")
