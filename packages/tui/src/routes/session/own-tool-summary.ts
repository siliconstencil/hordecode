import { shortLocalTime } from "../../feature-plugins/sidebar/cron-status"

// Hordecode-own: the fork's own tools have no renderer upstream (opencode-1.19.6 packages/tui
// src/routes/session/index.tsx GenericTool shows the input only, output behind a palette toggle).
// They get a one-line result summary, built only from the part state already in the store.
export const OWN_TOOLS = new Set([
  "memory",
  "memory_add",
  "memory_dump",
  "memory_forget",
  "memory_gc",
  "memory_session",
  "memory_status",
  "memory_update",
  "history",
  "cron",
  "session",
  "skill_search",
  "peer_send",
  "peer_receipt",
  "change_directory",
  "mcp_tool_search",
  "notebook_edit",
  "multiedit",
])

export function isOwnTool(tool: string) {
  return OWN_TOOLS.has(tool)
}

const MAX_SUMMARY = 160

function clip(text: string) {
  const line = text.replace(/\s+/g, " ").trim()
  return line.length > MAX_SUMMARY ? line.slice(0, MAX_SUMMARY - 3) + "..." : line
}

function firstLine(output: string | undefined) {
  return output
    ?.split("\n")
    .map((line) => line.trim())
    .find((line) => line.length > 0)
}

function memoryHitNames(output: string) {
  return output
    .split("\n")
    .filter((line) => line.startsWith("### "))
    .map((line) => {
      const path = line.slice(4).trim()
      const base = path.split("/").pop() ?? path
      return base.replace(/\.md$/, "")
    })
}

function memorySummary(input: Record<string, unknown>, metadata: Record<string, unknown>, output: string | undefined) {
  if (output === undefined) return undefined
  const query = typeof input.query === "string" ? input.query : undefined
  const names = memoryHitNames(output)
  const count = typeof metadata.count === "number" ? metadata.count : names.length
  if (count === 0) {
    // Only a real "no matches" output says none; anything else falls back to the title.
    if (!output.startsWith("No matches")) return undefined
    return query ? `no matches for "${query}"` : "no matches"
  }
  const shown = names.slice(0, 3).join(", ")
  const more = names.length > 3 ? ` +${names.length - 3}` : ""
  return `${count} hit${count === 1 ? "" : "s"}${shown ? ": " + shown + more : ""}`
}

function cronSummary(title: string | undefined, metadata: Record<string, unknown>) {
  const next = metadata.scheduled_for
  if (!title) return undefined
  if (typeof next !== "number" || !Number.isFinite(next)) return title
  return `${title}, next ${shortLocalTime(next)}`
}

export type OwnToolSummaryInput = {
  tool: string
  input: Record<string, unknown>
  metadata: Record<string, unknown>
  output?: string
  title?: string
}

// One line for the collapsed row: tool-specific when the result format is known, else the tool's own
// title, else the first non-empty output line. Undefined while nothing has come back yet.
export function ownToolSummary(props: OwnToolSummaryInput): string | undefined {
  const title = props.title?.trim() || undefined
  const special = props.tool === "memory" ? memorySummary(props.input, props.metadata, props.output) : props.tool === "cron" ? cronSummary(title, props.metadata) : undefined
  if (special) return clip(special)
  // A title that only repeats the tool name says nothing; prefer the output then.
  if (title && title !== props.tool) return clip(title)
  const line = firstLine(props.output)
  return line ? clip(line) : title ? clip(title) : undefined
}

// The child session a `session` tool row points at (create, send, status, switch, cancel, merge...).
// Only a session other than the row's own is a navigation target.
export function ownToolChildSession(props: { tool: string; metadata: Record<string, unknown>; sessionID: string }) {
  if (props.tool !== "session") return undefined
  const id = props.metadata.sessionID
  if (typeof id !== "string" || id.length === 0 || id === props.sessionID) return undefined
  return id
}
