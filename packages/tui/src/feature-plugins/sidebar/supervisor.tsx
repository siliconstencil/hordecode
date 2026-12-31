import type { TuiPlugin, TuiPluginApi } from "@opencode-ai/plugin/tui"
import type { BuiltinTuiPlugin } from "../builtins"
import { createMemo, For, Show, createSignal } from "solid-js"
import { isSystemSpawnedAgent } from "@opencode-ai/core/session/visibility"

const id = "internal:sidebar-supervisor"

type SidebarSupervisorRecord = {
  supervisor_id: string
  session_id: string
  mode: string
  status: string
  agent: string
  description: string
  // Optional metadata carried by the sync-store records. Used by callers
  // (e.g. dialog-subagent) that need a stable insertion order; the sidebar
  // itself does not consume this field.
  time_created?: number
  // Set by the sync store on every status change; the sidebar uses it to
  // age finished rows out.
  time_updated?: number
}

// Former sidebar TTL for finished rows. The sidebar now keeps every row (subagentRows); pruneFinished
// and nextPruneDelay stay exported for their tests and any caller that wants a live-only view.
export const FINISHED_ROW_TTL_MS = 60_000

const LIVE_STATUSES = new Set(["pending", "running", "unknown"])

// routes/session/sidebar.tsx: width 42 minus 2 + 2 padding. Rows are cut to
// one line instead of wrapping, which pushed the panels below out of view.
const SIDEBAR_INNER_WIDTH = 38

export function pruneFinished<T extends { status: string; time_updated?: number; time_created?: number }>(
  list: readonly T[],
  now: number,
  ttl = FINISHED_ROW_TTL_MS,
): T[] {
  return list.filter((s) => {
    if (LIVE_STATUSES.has(s.status)) return true
    const at = s.time_updated ?? s.time_created
    if (at === undefined) return true
    return now - at < ttl
  })
}

// Milliseconds until the next finished row ages out of the list, or undefined when none will.
export function nextPruneDelay<T extends { status: string; time_updated?: number; time_created?: number }>(
  list: readonly T[],
  now: number,
  ttl = FINISHED_ROW_TTL_MS,
): number | undefined {
  const delays = list.flatMap((s) => {
    if (LIVE_STATUSES.has(s.status)) return []
    const at = s.time_updated ?? s.time_created
    return at === undefined ? [] : [Math.max(0, at + ttl - now)]
  })
  return delays.length === 0 ? undefined : Math.min(...delays)
}

/**
 * Filter supervisor list for sidebar display. Excludes mode=main rows
 * (every session self-registers one; they are not subagents). Only includes
 * rows that belong to the current session or are one-level children.
 */
export function filterSupervisorList(
  all: readonly SidebarSupervisorRecord[],
  currentSessionId: string,
  sessionStore: { get(id: string): { parentID?: string | null } | undefined },
): SidebarSupervisorRecord[] {
  return all.filter((s) => {
    if (s.mode === "main") return false
    // Runtime machinery (writer/dream/distill) is never a sidebar row; a peer
    // remains a conversation. Same predicate as the session list.
    if (s.mode !== "peer" && isSystemSpawnedAgent(s.agent)) return false
    if (s.session_id === currentSessionId) return true
    // Hordecode: nested subagents (a child's children, any depth up to the supervisor bound) are
    // listed too and grouped under their parent by nestSubagentRows.
    // Departs from MiMo 0.1.11 sidebar (one level).
    return subagentDepth(s.session_id, currentSessionId, sessionStore) !== undefined
  })
}

const MAX_NEST = 8

// Levels between a session and the current session (1 = direct child), or undefined if not a descendant.
export function subagentDepth(
  sessionID: string,
  currentSessionId: string,
  sessionStore: { get(id: string): { parentID?: string | null } | undefined },
): number | undefined {
  let cursor = sessionStore.get(sessionID)?.parentID
  for (let depth = 1; cursor && depth <= MAX_NEST; depth++) {
    if (cursor === currentSessionId) return depth
    cursor = sessionStore.get(cursor)?.parentID
  }
  return undefined
}

// Places every nested row directly under its parent row (newest first) and returns its depth.
// `top` is the already ordered, already bounded list of direct rows (subagentRows).
export function nestSubagentRows<T extends { session_id: string; time_updated?: number; time_created?: number }>(
  top: readonly T[],
  nested: readonly T[],
  sessionStore: { get(id: string): { parentID?: string | null } | undefined },
): { row: T; depth: number }[] {
  return nestBounded(top, nested, sessionStore).rows
}

// Hordecode: the documented "3 newest finished per level" bound applies to nested levels too
// (four finished grandchildren all showed while the direct level was capped). Each
// parent keeps its live children plus its RECENT_FINISHED_LIMIT newest finished ones unless the
// "more done" toggle is open; `hidden` counts what the bound left out on every level.
export function nestSubagentRowsBounded<
  T extends { session_id: string; status: string; time_updated?: number; time_created?: number },
>(
  top: readonly T[],
  nested: readonly T[],
  sessionStore: { get(id: string): { parentID?: string | null } | undefined },
  expanded: boolean,
): { rows: { row: T; depth: number }[]; hidden: number } {
  return nestBounded(top, nested, sessionStore, (list) => subagentRows(list, expanded))
}

function nestBounded<T extends { session_id: string; time_updated?: number; time_created?: number }>(
  top: readonly T[],
  nested: readonly T[],
  sessionStore: { get(id: string): { parentID?: string | null } | undefined },
  bound?: (list: T[]) => { rows: T[]; hidden: number },
): { rows: { row: T; depth: number }[]; hidden: number } {
  const byParent = new Map<string, T[]>()
  for (const row of nested) {
    const parentID = sessionStore.get(row.session_id)?.parentID
    if (!parentID) continue
    const list = byParent.get(parentID) ?? []
    list.push(row)
    byParent.set(parentID, list)
  }
  let hidden = 0
  for (const [parentID, list] of byParent) {
    list.sort((a, b) => (b.time_updated ?? b.time_created ?? 0) - (a.time_updated ?? a.time_created ?? 0))
    if (!bound) continue
    const kept = bound(list)
    hidden += kept.hidden
    byParent.set(parentID, kept.rows)
  }
  const out: { row: T; depth: number }[] = []
  const seen = new Set<string>()
  const walk = (row: T, depth: number) => {
    out.push({ row, depth })
    if (seen.has(row.session_id) || depth >= MAX_NEST) return
    seen.add(row.session_id)
    for (const child of byParent.get(row.session_id) ?? []) walk(child, depth + 1)
  }
  for (const row of top) walk(row, 0)
  return { rows: out, hidden }
}

function glyphFor(status: string) {
  if (status === "pending" || status === "running") return { ch: "*", kind: "working" as const }
  // Same terminal markers as the session list gutter (dialog-session-list.tsx sessionGutterMarker).
  if (status === "completed") return { ch: "✓", kind: "done" as const }
  if (status === "failed") return { ch: "✗", kind: "error" as const }
  if (status === "cancelled") return { ch: "⊘", kind: "muted" as const }
  return { ch: "?", kind: "muted" as const }
}

// Hordecode: every subagent of the session stays listed (live first, then finished, newest first) so
// finished work stays reachable without knowing the session-list key.
// Beyond RECENT_FINISHED_LIMIT finished rows a "more done" toggle expands, like the Tasks section.
export const RECENT_FINISHED_LIMIT = 3
export function subagentRows<T extends { status: string; time_updated?: number; time_created?: number }>(
  list: readonly T[],
  expanded: boolean,
  limit = RECENT_FINISHED_LIMIT,
): { rows: T[]; hidden: number } {
  const live = list.filter((s) => LIVE_STATUSES.has(s.status))
  const finished = list
    .filter((s) => !LIVE_STATUSES.has(s.status))
    .toSorted((a, b) => (b.time_updated ?? b.time_created ?? 0) - (a.time_updated ?? a.time_created ?? 0))
  const shown = expanded ? finished : finished.slice(0, limit)
  return { rows: [...live, ...shown], hidden: finished.length - shown.length }
}

export function View(props: { api: TuiPluginApi; session_id: string }) {
  const [open, setOpen] = createSignal(true)
  const theme = () => props.api.theme.current
  const [expanded, setExpanded] = createSignal(false)
  const visible = createMemo(() =>
    filterSupervisorList(props.api.state.supervisor(), props.session_id, {
      get: (id) => props.api.state.session.get(id) as { parentID?: string | null } | undefined,
    }),
  )
  const store = {
    get: (id: string) => props.api.state.session.get(id) as { parentID?: string | null } | undefined,
  }
  const direct = createMemo(() =>
    visible().filter((s) => s.session_id === props.session_id || subagentDepth(s.session_id, props.session_id, store) === 1),
  )
  const shown = createMemo(() => {
    const top = subagentRows(direct(), expanded())
    const directSet = new Set(direct())
    const nested = nestSubagentRowsBounded(top.rows, visible().filter((s) => !directSet.has(s)), store, expanded())
    return {
      rows: nested.rows,
      hidden: top.hidden + nested.hidden,
    }
  })
  const list = createMemo(() => visible())
  const total = createMemo(() => list().length)
  const active = createMemo(() => list().filter((s) => s.status === "pending" || s.status === "running").length)
  const done = createMemo(() => list().filter((s) => s.status !== "pending" && s.status !== "running" && s.status !== "unknown").length)
  const collapsible = createMemo(() => total() > 2)
  const openRow = (item: SidebarSupervisorRecord) => {
    if (item.session_id === props.session_id) {
      props.api.route.navigate("session", { sessionID: item.session_id, agentID: item.supervisor_id })
      return
    }
    props.api.route.navigate(
      "session",
      item.mode === "subagent" ? { sessionID: item.session_id, agentID: item.supervisor_id } : { sessionID: item.session_id },
    )
  }

  return (
    <Show when={total() > 0}>
      <box flexShrink={0} gap={0}>
        <box flexDirection="row" justifyContent="space-between" onMouseDown={() => collapsible() && setOpen((x) => !x)}>
          <text fg={theme().text}>
            <b>Subagents</b>
          </text>
          <box flexDirection="row" gap={1}>
            <text fg={theme().textMuted}>{`${active()} active, ${done()} done`}</text>
            <Show when={collapsible()}>
              <text fg={theme().textMuted}>{open() ? "▾" : "▸"}</text>
            </Show>
          </box>
        </box>

        <Show when={!collapsible() || open()}>
          <For each={shown().rows}>
            {({ row: item, depth }) => {
              const g = () => glyphFor(item.status)
              const color = () => {
                const k = g().kind
                if (k === "working") return theme().accent
                if (k === "error") return theme().error
                if (k === "done") return theme().success
                return theme().textMuted
              }
              return (
                <box flexDirection="row" gap={1} overflow="hidden" onMouseUp={() => openRow(item)}>
                  <text flexShrink={0} fg={color()}>
                    {(depth > 0 ? "  ".repeat(depth) : "") + g().ch}
                  </text>
                  <text fg={theme().text} wrapMode="none">
                    {/* 30% of field descriptions hold newlines; with wrapMode none the extra line drew
                        outside the sidebar and stayed on screen, so the row is flattened to one line. */}
                    {item.agent} -- {item.description.replace(/\s+/g, " ").trim().slice(0, Math.max(12, SIDEBAR_INNER_WIDTH - item.agent.length - 6 - depth * 2))}
                  </text>
                </box>
              )
            }}
          </For>
          <Show when={shown().hidden > 0 || expanded()}>
            <box flexDirection="row" onMouseDown={() => setExpanded((x) => !x)}>
              <text fg={theme().textMuted}>{expanded() ? "  ▾ fewer done" : `  ▸ ${shown().hidden} more done`}</text>
            </box>
          </Show>
        </Show>
      </box>
    </Show>
  )
}

const tui: TuiPlugin = async (api) => {
  api.slots.register({
    order: 210,
    slots: {
      sidebar_content(_ctx, props) {
        return <View api={api} session_id={props.session_id} />
      },
    },
  })
}

const plugin: BuiltinTuiPlugin = {
  id,
  tui,
}

export default plugin
