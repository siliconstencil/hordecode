import { Effect } from "effect"
import { eq } from "drizzle-orm"
import path from "node:path"
import { homedir } from "node:os"
import { effectCmd } from "../effect-cmd"
import { Session } from "@/session/session"
import { NotFoundError } from "@/storage/storage"
import { Database } from "@opencode-ai/core/database/database"
import { SessionTable } from "@opencode-ai/core/session/sql"
import { ProjectTable } from "@opencode-ai/core/project/sql"
import { Project } from "@/project/project"
import type { ID as ProjectID } from "@opencode-ai/core/project/schema"
import { InstanceRef } from "@/effect/instance-ref"
import { sessionInDirectory } from "@/session/session-scope"

export interface SessionStats {
  totalSessions: number
  totalMessages: number
  totalCost: number
  totalTokens: {
    input: number
    output: number
    reasoning: number
    cache: {
      read: number
      write: number
    }
  }
  toolUsage: Record<string, number>
  modelUsage: Record<
    string,
    {
      messages: number
      tokens: {
        input: number
        output: number
        cache: {
          read: number
          write: number
        }
      }
      cost: number
    }
  >
  dateRange: {
    earliest: number
    latest: number
  }
  days: number
  costPerDay: number
  tokensPerSession: number
  medianTokensPerSession: number
}

/** FORK_ONLY: the handler body is exported so a test can run it directly.
 *  No reference renders a page: opencode 1.19.3 prints text in displayStats
 *  (:292) and MiMo 0.1.11 at :312. The page keeps the text output's rows and
 *  numbers; --html is a fork addition.
 */
export const statsHandler = Effect.fn("Cli.stats")(function* (args: {
  days?: number
  tools?: number
  models?: unknown
  project?: string
  html?: string
  allSessions?: boolean
}) {
  const ctx = yield* InstanceRef
  if (!ctx) return
  // Default to the instance directory, same admission rule as the by-id routes. The
  // explicit --all-sessions flag is the admin view; the default never
  // aggregates over other directories.
  const stats = yield* aggregateSessionStats(
    args.days,
    args.project,
    ctx.project,
    args.allSessions ? undefined : ctx.directory,
  )
  let modelLimit: number | undefined
  if (args.models === true) {
    modelLimit = Infinity
  } else if (typeof args.models === "number") {
    modelLimit = args.models
  }
  if (args.html !== undefined) {
    const target = typeof args.html === "string" ? args.html : ""
    const written = yield* Effect.promise(() => writeStatsHtml(stats, { path: target, toolLimit: args.tools, modelLimit }))
    console.log(`Stats written to ${written}`)
    return
  }
  displayStats(stats, args.tools, modelLimit)
})

export const StatsCommand = effectCmd({
  command: "stats",
  describe: "show token usage and cost statistics",
  builder: (yargs) =>
    yargs
      .option("days", {
        describe: "show stats for the last N days (default: all time)",
        type: "number",
      })
      .option("tools", {
        describe: "number of tools to show (default: all)",
        type: "number",
      })
      .option("models", {
        describe: "show model statistics (default: hidden). Pass a number to show top N, otherwise shows all",
      })
      .option("project", {
        describe: "filter by project (default: all projects in this directory, empty string: current project)",
        type: "string",
      })
      // SCP: the cross-directory view is explicit. The default scope is the
      // instance directory; this flag keeps the pre-SCP global aggregate.
      .option("all-sessions", {
        describe: "include sessions from every directory (admin view; default: this directory only)",
        type: "boolean",
      })
      // FORK_ONLY: neither reference has a page renderer (opencode 1.19.3
      // displayStats :292, MiMo 0.1.11 :312); this option and the handler
      // branch above are the fork's addition and must keep the text output's rows.
      .option("html", {
        describe: "write a self-contained HTML page (optionally to PATH)",
        type: "string",
      }),
  // `.option("models")` has no `type`, so yargs infers `models` as `unknown`;
  // the standalone handler cannot accept that as `boolean | number`. Its arg
  // type is `unknown` and the body narrows it, so no cast is needed.
  handler: statsHandler,
})

const getAllSessions = Effect.fnUntraced(function* () {
  const { db } = yield* Database.Service
  return (yield* db.select().from(SessionTable).all().pipe(Effect.orDie)).map((row) => Session.fromRow(row))
})

export const aggregateSessionStats = Effect.fn("Cli.stats.aggregate")(function* (
  days?: number,
  projectFilter?: string,
  currentProject?: Project.Info,
  directory?: string,
) {
  const svc = yield* Session.Service
  const db = yield* Database.Service
  // SCP: `directory` undefined keeps the old global aggregate for the explicit
  // admin path; otherwise the by-id admission (own directory or a root
  // ancestor) filters first, so messages are only read for in-scope sessions.
  let sessions = yield* getAllSessions()
  if (directory !== undefined) {
    const byID = new Map(sessions.map((session) => [session.id, session]))
    sessions = yield* Effect.filter(sessions, (session) =>
      sessionInDirectory(session, directory, (id) => Effect.succeed(byID.get(id))),
    )
  }
  const MS_IN_DAY = 24 * 60 * 60 * 1000

  const cutoffTime = (() => {
    if (days === undefined) return 0
    if (days === 0) {
      const now = new Date()
      now.setHours(0, 0, 0, 0)
      return now.getTime()
    }
    return Date.now() - days * MS_IN_DAY
  })()

  const windowDays = (() => {
    if (days === undefined) return
    if (days === 0) return 1
    return days
  })()

  let filteredSessions = cutoffTime > 0 ? sessions.filter((session) => session.time.updated >= cutoffTime) : sessions

  if (projectFilter !== undefined) {
    if (projectFilter === "") {
      if (!currentProject) throw new Error("currentProject required when projectFilter is empty string")
      filteredSessions = filteredSessions.filter((session) => session.projectID === currentProject.id)
    } else {
      //  --project previously only matched session.projectID, so users
      // had to paste a project hash. Resolve the filter through ProjectTable
      // by name first: matching rows contribute their IDs to the filter set,
      // and any session whose projectID is in the union (name-resolved or
      // direct hash) survives. Unresolved non-hash strings still fall
      // through to the ID match, so a name with no rows returns the same
      // zero-result contract a user would have seen pre-fix.
      const projectRows = yield* db.db
        .select({ id: ProjectTable.id })
        .from(ProjectTable)
        .where(eq(ProjectTable.name, projectFilter))
        .all()
        .pipe(Effect.orDie)
      const nameMatchedIds = new Set<string>(projectRows.map((row) => row.id as ProjectID))
      nameMatchedIds.add(projectFilter)
      filteredSessions = filteredSessions.filter((session) => nameMatchedIds.has(session.projectID))
    }
  }

  const stats: SessionStats = {
    totalSessions: filteredSessions.length,
    totalMessages: 0,
    totalCost: 0,
    totalTokens: {
      input: 0,
      output: 0,
      reasoning: 0,
      cache: {
        read: 0,
        write: 0,
      },
    },
    toolUsage: {},
    modelUsage: {},
    dateRange: {
      earliest: Date.now(),
      latest: Date.now(),
    },
    days: 0,
    costPerDay: 0,
    tokensPerSession: 0,
    medianTokensPerSession: 0,
  }

  if (filteredSessions.length > 1000) {
    console.log(`Large dataset detected (${filteredSessions.length} sessions). This may take a while...`)
  }

  if (filteredSessions.length === 0) {
    stats.days = windowDays ?? 0
    return stats
  }

  let earliestTime = Date.now()
  let latestTime = 0

  const sessionTotalTokens: number[] = []

  const results = yield* Effect.forEach(
    filteredSessions,
    (session) =>
      Effect.gen(function* () {
        // MiMo 0.1.12 packages/opencode/src/cli/cmd/stats.ts:172 counts every agent slice.
        const messages = yield* svc
          .messages({ sessionID: session.id, agentID: "*" })
          .pipe(Effect.catchIf(NotFoundError.isInstance, () => Effect.succeed([])))

        const sessionCost = session.cost ?? 0
        const sessionTokens = session.tokens ?? { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }
        let sessionToolUsage: Record<string, number> = {}
        let sessionModelUsage: Record<
          string,
          {
            messages: number
            tokens: { input: number; output: number; cache: { read: number; write: number } }
            cost: number
          }
        > = {}

        for (const message of messages) {
          if (message.info.role === "assistant") {
            const modelKey = `${message.info.providerID}/${message.info.modelID}`
            if (!sessionModelUsage[modelKey]) {
              sessionModelUsage[modelKey] = {
                messages: 0,
                tokens: { input: 0, output: 0, cache: { read: 0, write: 0 } },
                cost: 0,
              }
            }
            sessionModelUsage[modelKey].messages++
            sessionModelUsage[modelKey].cost += message.info.cost || 0

            if (message.info.tokens) {
              sessionModelUsage[modelKey].tokens.input += message.info.tokens.input || 0
              sessionModelUsage[modelKey].tokens.output +=
                (message.info.tokens.output || 0) + (message.info.tokens.reasoning || 0)
              sessionModelUsage[modelKey].tokens.cache.read += message.info.tokens.cache?.read || 0
              sessionModelUsage[modelKey].tokens.cache.write += message.info.tokens.cache?.write || 0
            }
          }

          for (const part of message.parts) {
            if (part.type === "tool" && part.tool) {
              sessionToolUsage[part.tool] = (sessionToolUsage[part.tool] || 0) + 1
            }
          }
        }

        return {
          messageCount: messages.length,
          sessionCost,
          sessionTokens,
          sessionTotalTokens:
            sessionTokens.input +
            sessionTokens.output +
            sessionTokens.reasoning +
            sessionTokens.cache.read +
            sessionTokens.cache.write,
          sessionToolUsage,
          sessionModelUsage,
          earliestTime: cutoffTime > 0 ? session.time.updated : session.time.created,
          latestTime: session.time.updated,
        }
      }),
    { concurrency: 20 },
  )

  for (const result of results) {
    //  guard against epoch=0 / missing timestamps. A session with
    // time_created=0 (NULL or uninitialized) would otherwise drag
    // earliestTime to 0 and inflate rangeDays to "days since 1970"
    // (~20696 today). Same for latestTime: a future-dated or zero
    // latestTime would skew the range upward.
    if (result.earliestTime > 0) {
      earliestTime = Math.min(earliestTime, result.earliestTime)
    }
    if (result.latestTime > 0) {
      latestTime = Math.max(latestTime, result.latestTime)
    }
    sessionTotalTokens.push(result.sessionTotalTokens)

    stats.totalMessages += result.messageCount
    stats.totalCost += result.sessionCost
    stats.totalTokens.input += result.sessionTokens.input
    stats.totalTokens.output += result.sessionTokens.output
    stats.totalTokens.reasoning += result.sessionTokens.reasoning
    stats.totalTokens.cache.read += result.sessionTokens.cache.read
    stats.totalTokens.cache.write += result.sessionTokens.cache.write

    for (const [tool, count] of Object.entries(result.sessionToolUsage)) {
      stats.toolUsage[tool] = (stats.toolUsage[tool] || 0) + count
    }

    for (const [model, usage] of Object.entries(result.sessionModelUsage)) {
      if (!stats.modelUsage[model]) {
        stats.modelUsage[model] = {
          messages: 0,
          tokens: { input: 0, output: 0, cache: { read: 0, write: 0 } },
          cost: 0,
        }
      }
      stats.modelUsage[model].messages += usage.messages
      stats.modelUsage[model].tokens.input += usage.tokens.input
      stats.modelUsage[model].tokens.output += usage.tokens.output
      stats.modelUsage[model].tokens.cache.read += usage.tokens.cache.read
      stats.modelUsage[model].tokens.cache.write += usage.tokens.cache.write
      stats.modelUsage[model].cost += usage.cost
    }
  }

  const rangeDays = Math.max(1, Math.ceil((latestTime - earliestTime) / MS_IN_DAY))
  const effectiveDays = windowDays ?? rangeDays
  stats.dateRange = {
    earliest: earliestTime,
    latest: latestTime,
  }
  stats.days = effectiveDays
  stats.costPerDay = stats.totalCost / effectiveDays
  const totalTokens =
    stats.totalTokens.input +
    stats.totalTokens.output +
    stats.totalTokens.reasoning +
    stats.totalTokens.cache.read +
    stats.totalTokens.cache.write
  stats.tokensPerSession = filteredSessions.length > 0 ? totalTokens / filteredSessions.length : 0
  sessionTotalTokens.sort((a, b) => a - b)
  const mid = Math.floor(sessionTotalTokens.length / 2)
  stats.medianTokensPerSession =
    sessionTotalTokens.length === 0
      ? 0
      : sessionTotalTokens.length % 2 === 0
        ? (sessionTotalTokens[mid - 1] + sessionTotalTokens[mid]) / 2
        : sessionTotalTokens[mid]

  return stats
})

export function displayStats(stats: SessionStats, toolLimit?: number, modelLimit?: number) {
  const width = 56

  function renderRow(label: string, value: string): string {
    const availableWidth = width - 1
    const paddingNeeded = availableWidth - label.length - value.length
    const padding = Math.max(0, paddingNeeded)
    return `│${label}${" ".repeat(padding)}${value} │`
  }

  // Overview section
  console.log("┌────────────────────────────────────────────────────────┐")
  console.log("│                       OVERVIEW                         │")
  console.log("├────────────────────────────────────────────────────────┤")
  console.log(renderRow("Sessions", stats.totalSessions.toLocaleString()))
  console.log(renderRow("Messages", stats.totalMessages.toLocaleString()))
  console.log(renderRow("Days", stats.days.toString()))
  console.log("└────────────────────────────────────────────────────────┘")
  console.log()

  // Cost & Tokens section
  console.log("┌────────────────────────────────────────────────────────┐")
  console.log("│                    COST & TOKENS                       │")
  console.log("├────────────────────────────────────────────────────────┤")
  const cost = isNaN(stats.totalCost) ? 0 : stats.totalCost
  const costPerDay = isNaN(stats.costPerDay) ? 0 : stats.costPerDay
  const tokensPerSession = isNaN(stats.tokensPerSession) ? 0 : stats.tokensPerSession
  console.log(renderRow("Total Cost", `$${cost.toFixed(2)}`))
  console.log(renderRow("Avg Cost/Day", `$${costPerDay.toFixed(2)}`))
  console.log(renderRow("Avg Tokens/Session", formatNumber(Math.round(tokensPerSession))))
  const medianTokensPerSession = isNaN(stats.medianTokensPerSession) ? 0 : stats.medianTokensPerSession
  console.log(renderRow("Median Tokens/Session", formatNumber(Math.round(medianTokensPerSession))))
  console.log(renderRow("Input", formatNumber(stats.totalTokens.input)))
  console.log(renderRow("Output", formatNumber(stats.totalTokens.output)))
  console.log(renderRow("Cache Read", formatNumber(stats.totalTokens.cache.read)))
  console.log(renderRow("Cache Write", formatNumber(stats.totalTokens.cache.write)))
  console.log("└────────────────────────────────────────────────────────┘")
  console.log()

  // Model Usage section
  if (modelLimit !== undefined && Object.keys(stats.modelUsage).length > 0) {
    const sortedModels = Object.entries(stats.modelUsage).sort(([, a], [, b]) => b.messages - a.messages)
    const modelsToDisplay = modelLimit === Infinity ? sortedModels : sortedModels.slice(0, modelLimit)

    console.log("┌────────────────────────────────────────────────────────┐")
    console.log("│                      MODEL USAGE                       │")
    console.log("├────────────────────────────────────────────────────────┤")

    for (const [model, usage] of modelsToDisplay) {
      console.log(`│ ${model.padEnd(54)} │`)
      console.log(renderRow("  Messages", usage.messages.toLocaleString()))
      console.log(renderRow("  Input Tokens", formatNumber(usage.tokens.input)))
      console.log(renderRow("  Output Tokens", formatNumber(usage.tokens.output)))
      console.log(renderRow("  Cache Read", formatNumber(usage.tokens.cache.read)))
      console.log(renderRow("  Cache Write", formatNumber(usage.tokens.cache.write)))
      console.log(renderRow("  Cost", `$${usage.cost.toFixed(4)}`))
      console.log("├────────────────────────────────────────────────────────┤")
    }
    // Remove last separator and add bottom border
    process.stdout.write("\x1B[1A") // Move up one line
    console.log("└────────────────────────────────────────────────────────┘")
  }
  console.log()

  // Tool Usage section
  if (Object.keys(stats.toolUsage).length > 0) {
    const sortedTools = Object.entries(stats.toolUsage).sort(([, a], [, b]) => b - a)
    const toolsToDisplay = toolLimit ? sortedTools.slice(0, toolLimit) : sortedTools

    console.log("┌────────────────────────────────────────────────────────┐")
    console.log("│                      TOOL USAGE                        │")
    console.log("├────────────────────────────────────────────────────────┤")

    const maxCount = Math.max(...toolsToDisplay.map(([, count]) => count))
    const totalToolUsage = Object.values(stats.toolUsage).reduce((a, b) => a + b, 0)

    for (const [tool, count] of toolsToDisplay) {
      const barLength = Math.max(1, Math.floor((count / maxCount) * 20))
      const bar = "█".repeat(barLength)
      const percentage = ((count / totalToolUsage) * 100).toFixed(1)

      const maxToolLength = 18
      const truncatedTool = tool.length > maxToolLength ? tool.substring(0, maxToolLength - 2) + ".." : tool
      const toolName = truncatedTool.padEnd(maxToolLength)

      const content = ` ${toolName} ${bar.padEnd(20)} ${count.toString().padStart(3)} (${percentage.padStart(4)}%)`
      const padding = Math.max(0, width - content.length - 1)
      console.log(`│${content}${" ".repeat(padding)} │`)
    }
    console.log("└────────────────────────────────────────────────────────┘")
  }
  console.log()
}

function formatNumber(num: number): string {
  if (num >= 1000000) {
    return (num / 1000000).toFixed(1) + "M"
  } else if (num >= 1000) {
    return (num / 1000).toFixed(1) + "K"
  }
  return num.toString()
}

// FORK_DELTA: `--html` and the renderer below are a fork addition. Neither
// opencode 1.19.3 (packages/opencode/src/cli/cmd/stats.ts:292 displayStats) nor
// MiMo 0.1.11 (same path, :312) has any HTML output; the fork's text renderer
// stays the source of every number the page shows.

const HTML_ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
}

/** Escape a session-derived string for HTML text and attribute contexts. */
export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (ch) => HTML_ESCAPES[ch])
}

const DEFAULT_STATS_HTML = "horde-stats.html"

/** Render the stats as one self-contained page: inline CSS, no script, no network. */
export function renderStatsHtml(stats: SessionStats, opts?: { toolLimit?: number; modelLimit?: number }): string {
  const cost = isNaN(stats.totalCost) ? 0 : stats.totalCost
  const costPerDay = isNaN(stats.costPerDay) ? 0 : stats.costPerDay
  const tokensPerSession = isNaN(stats.tokensPerSession) ? 0 : stats.tokensPerSession
  const median = isNaN(stats.medianTokensPerSession) ? 0 : stats.medianTokensPerSession

  const row = (label: string, value: string) =>
    `<tr><th scope="row">${escapeHtml(label)}</th><td>${escapeHtml(value)}</td></tr>`

  const models = Object.entries(stats.modelUsage).sort(([, a], [, b]) => b.messages - a.messages)
  const modelRows =
    opts?.modelLimit === undefined
      ? ""
      : models
          .slice(0, opts.modelLimit === Infinity ? models.length : opts.modelLimit)
          .map(
            ([model, usage]) =>
              `<tr><th scope="row">${escapeHtml(model)}</th><td>${usage.messages.toLocaleString()}</td><td>${formatNumber(usage.tokens.input)}</td><td>${formatNumber(usage.tokens.output)}</td><td>${formatNumber(usage.tokens.cache.read)}</td><td>${formatNumber(usage.tokens.cache.write)}</td><td>${"$" + usage.cost.toFixed(4)}</td></tr>`,
          )
          .join("")

  const tools = Object.entries(stats.toolUsage).sort(([, a], [, b]) => b - a)
  const totalToolUsage = Object.values(stats.toolUsage).reduce((a, b) => a + b, 0)
  const toolLimit = opts?.toolLimit ? opts.toolLimit : tools.length
  const toolRows = tools
    .slice(0, toolLimit)
    .map(
      ([tool, count]) =>
        `<tr><th scope="row">${escapeHtml(tool)}</th><td>${count}</td><td>${totalToolUsage > 0 ? ((count / totalToolUsage) * 100).toFixed(1) : "0.0"}%</td></tr>`,
    )
    .join("")

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Hordecode stats</title>
<style>
  :root { color-scheme: light dark; }
  body { font: 15px/1.5 system-ui, sans-serif; margin: 2rem auto; max-width: 56rem; padding: 0 1rem; }
  h1 { font-size: 1.4rem; margin: 0 0 1.5rem; }
  h2 { font-size: 1.1rem; margin: 1.5rem 0 .5rem; }
  table { border-collapse: collapse; width: 100%; }
  th, td { text-align: left; padding: .35rem .6rem; border-bottom: 1px solid #8884; }
  td { text-align: right; font-variant-numeric: tabular-nums; }
  th[scope="row"] { font-weight: 500; text-align: left; }
</style>
</head>
<body>
<h1>Hordecode statistics</h1>
<h2>Overview</h2>
<table>
${row("Sessions", stats.totalSessions.toLocaleString())}
${row("Messages", stats.totalMessages.toLocaleString())}
${row("Days", stats.days.toString())}
</table>
<h2>Cost &amp; tokens</h2>
<table>
${row("Total Cost", "$" + cost.toFixed(2))}
${row("Avg Cost/Day", "$" + costPerDay.toFixed(2))}
${row("Avg Tokens/Session", formatNumber(Math.round(tokensPerSession)))}
${row("Median Tokens/Session", formatNumber(Math.round(median)))}
${row("Input", formatNumber(stats.totalTokens.input))}
${row("Output", formatNumber(stats.totalTokens.output))}
${row("Cache Read", formatNumber(stats.totalTokens.cache.read))}
${row("Cache Write", formatNumber(stats.totalTokens.cache.write))}
</table>
${modelRows ? `<h2>Model usage</h2>\n<table>\n<tr><th>Model</th><th>Messages</th><th>Input</th><th>Output</th><th>Cache Read</th><th>Cache Write</th><th>Cost</th></tr>\n${modelRows}\n</table>` : ""}
${toolRows ? `<h2>Tool usage</h2>\n<table>\n<tr><th>Tool</th><th>Calls</th><th>Share</th></tr>\n${toolRows}\n</table>` : ""}
<p>Generated ${new Date().toISOString()} by <code>horde stats --html</code>.</p>
</body>
</html>
`
}

/** Write the stats page and return the absolute, normalised path written. */
export async function writeStatsHtml(
  stats: SessionStats,
  opts?: { path?: string; toolLimit?: number; modelLimit?: number },
): Promise<string> {
  const chosen = opts?.path && opts.path.length > 0 ? opts.path : DEFAULT_STATS_HTML
  const home = process.env.HOME || homedir()
  const expanded =
    chosen === "~" ? path.join(home, DEFAULT_STATS_HTML) : chosen.startsWith("~/") ? path.join(home, chosen.slice(2)) : chosen
  const resolved = path.resolve(expanded)
  await Bun.write(resolved, renderStatsHtml(stats, opts))
  return resolved
}
