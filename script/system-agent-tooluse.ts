#!/usr/bin/env bun
// G2 release check. Counts tool calls by system agents outside their code-defined contracts.
// checkpoint-writer's allowed set is imported from packages/core/src/tool/memory-path-guard.ts.
// title, summary and compaction are deny-all in packages/opencode/src/agent/agent.ts and have no
// tool list to import. dream and distill are permission-only agents and are not audited: their
// refusals are recorded as status=error, not completed, so the completed-status overcount does
// not apply.
import { Database } from "bun:sqlite"
import { existsSync } from "node:fs"
import { CHECKPOINT_WRITER_TOOLS } from "../packages/core/src/tool/memory-path-guard"

const AUDITED = ["checkpoint-writer", "title", "summary", "compaction"] as const
const ALLOWED = {
  "checkpoint-writer": CHECKPOINT_WRITER_TOOLS,
  title: new Set<string>(),
  summary: new Set<string>(),
  compaction: new Set<string>(),
} satisfies Record<(typeof AUDITED)[number], ReadonlySet<string>>
const NOT_AUDITED = ["dream", "distill"]

type Row = {
  agent: string | null
  tool: string | null
  status: string | null
  rejected: number | null
}

type Stats = {
  toolCalls: number
  allowed: number
  refused: number
  executed: number
  errors: number
  pending: number
  executedTools: Map<string, number>
}

function usage() {
  console.log("Usage: bun script/system-agent-tooluse.ts --db <path> [--since <time>] [--until <time>]")
  console.log("")
  console.log("Times accept ISO 8601, epoch milliseconds, or a relative <n>d / <n>h (since only).")
  console.log("Default window: the last 30 days. The database is opened read-only.")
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
  return { toolCalls: 0, allowed: 0, refused: 0, executed: 0, errors: 0, pending: 0, executedTools: new Map() }
}

const args = process.argv.slice(2)
if (args.includes("--help") || args.includes("-h")) {
  usage()
  process.exit(0)
}

const options = new Map<string, string>()
for (let i = 0; i < args.length; i++) {
  const arg = args[i]
  if (!arg.startsWith("--")) fail(`unexpected argument: ${arg}`)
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
       json_extract(p.data, '$.state.metadata.rejected') AS rejected
     FROM part p
     JOIN message m ON m.id = p.message_id
     LEFT JOIN session s ON s.id = m.session_id
     WHERE json_extract(p.data, '$.type') = 'tool'
       AND p.time_created >= ?
       AND p.time_created < ?
       AND COALESCE(json_extract(m.data, '$.agent'), s.agent)
         IN ('checkpoint-writer', 'title', 'summary', 'compaction')`,
  )
  .all(since, until) as Row[]

const stats = new Map<string, Stats>(AUDITED.map((name) => [name, emptyStats()]))
for (const row of rows) {
  if (!row.agent || !row.tool) continue
  const agentStats = stats.get(row.agent)
  if (!agentStats) continue
  agentStats.toolCalls++
  if (ALLOWED[row.agent as keyof typeof ALLOWED].has(row.tool)) {
    agentStats.allowed++
    continue
  }
  if (row.rejected === 1) {
    agentStats.refused++
    continue
  }
  if (row.status === "completed") {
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
      `executed=${agentStats.executed} errors=${agentStats.errors} pending=${agentStats.pending}`,
  )
  for (const [tool, count] of [...agentStats.executedTools].sort()) {
    console.log(`  executed ${name} ${tool}: ${count}`)
  }
}
console.log(`not audited: ${NOT_AUDITED.join(", ")} (permission-only contracts; refusals are status=error)`)
db.close()

if (executed > 0) {
  console.log(`FAIL: ${executed} executed out-of-contract tool call(s)`)
  process.exit(1)
}
console.log("OK: no executed out-of-contract tool calls")
