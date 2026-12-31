import type { TuiPlugin, TuiPluginApi, TuiPluginModule, TuiSidebarTaskItem } from "@opencode-ai/plugin/tui"
import type { BuiltinTuiPlugin } from "../builtins"
import { createMemo, Index, Show, createSignal } from "solid-js"
import { TaskItem } from "../../component/task-item"
import { filterSupervisorList } from "./supervisor"
import { DialogTaskDetail } from "../../component/dialog-task-detail"

const id = "internal:sidebar-task"

function depthOf(taskId: string): number {
  return taskId.match(/\./g)?.length ?? 0
}

const STATUS_ORDER: Record<string, number> = { in_progress: 0, open: 1, blocked: 2 }

// The newest user message marks the start of the current request (used by the Todo section).
export function currentRequestStart(
  messages: ReadonlyArray<{ role?: string; time?: { created?: number } }>,
): number | undefined {
  return messages.reduce<number | undefined>((start, message) => {
    if (message.role !== "user") return start
    const created = message.time?.created
    if (typeof created !== "number") return start
    return start === undefined || created > start ? created : start
  }, undefined)
}

// Hordecode-own (UXEYE G5). Finished tasks no longer drop at the next user message (a cron fire or
// an inbox wake also counts as one); the sidebar keeps a bounded recent list instead.
export const ACTIVE_LIMIT = 8
export const FINISHED_LIMIT = 3
export const FINISHED_EXPANDED_LIMIT = 20
export const STALE_MS = 7 * 24 * 60 * 60 * 1000

const collator = new Intl.Collator("en", { numeric: true })
// Natural id order: T2 before T10, T1.2 before T1.10.
export const compareTaskID = (a: string, b: string) => collator.compare(a, b)

type SidebarTask = {
  id: string
  status: string
  ended_at: number | null
  last_event_at?: number
  created_at?: number
}

export function isStaleTask(task: SidebarTask, now: number) {
  if (task.status !== "open" && task.status !== "in_progress" && task.status !== "blocked") return false
  const last = task.last_event_at ?? task.created_at
  return typeof last === "number" && now - last > STALE_MS
}

export function taskSidebarRows<T extends SidebarTask>(
  tasks: ReadonlyArray<T>,
  now: number,
  expanded: { active: boolean; finished: boolean },
) {
  const activeAll = tasks
    .filter((t) => t.status === "open" || t.status === "in_progress" || t.status === "blocked")
    .map((task) => ({ task, stale: isStaleTask(task, now) }))
    // Stale rows sort after fresh ones before the cap, so old rows never push current work out.
    .sort(
      (a, b) =>
        Number(a.stale) - Number(b.stale) ||
        (STATUS_ORDER[a.task.status] ?? 9) - (STATUS_ORDER[b.task.status] ?? 9) ||
        compareTaskID(a.task.id, b.task.id),
    )
  const finishedAll = tasks
    .filter((t) => t.status === "done" || t.status === "abandoned")
    .sort((a, b) => (b.ended_at ?? 0) - (a.ended_at ?? 0) || compareTaskID(a.id, b.id))
  const active = expanded.active ? activeAll : activeAll.slice(0, ACTIVE_LIMIT)
  const finished = finishedAll.slice(0, expanded.finished ? FINISHED_EXPANDED_LIMIT : FINISHED_LIMIT)
  return {
    active,
    finished,
    hiddenActive: activeAll.length - active.length,
    activeOverflow: activeAll.length > ACTIVE_LIMIT,
    hiddenFinished: Math.min(finishedAll.length, FINISHED_EXPANDED_LIMIT) - finished.length,
    finishedOverflow: finishedAll.length > FINISHED_LIMIT,
  }
}

type TreeState = {
  supervisor: () => Parameters<typeof filterSupervisorList>[0]
  session: {
    get(id: string): { parentID?: string | null } | undefined
    status(id: string): { type: string } | undefined
  }
}

// True while the session, or one of its subagent sessions (the same rows the Subagents panel lists:
// filterSupervisorList, one level deep), is busy or retrying. Reads only the stores the sidebar already
// subscribes to, so it adds no timer.
export function sessionTreeBusy(sessionID: string, state: TreeState): boolean {
  const working = (id: string) => {
    const type = state.session.status(id)?.type
    return type === "busy" || type === "retry"
  }
  if (working(sessionID)) return true
  const children = filterSupervisorList(state.supervisor(), sessionID, {
    get: (id) => state.session.get(id),
  })
  return children.some((row) => row.session_id !== sessionID && working(row.session_id))
}

function View(props: { api: TuiPluginApi; session_id: string }) {
  const [open, setOpen] = createSignal(true)
  const [activeExpanded, setActiveExpanded] = createSignal(false)
  const [finishedExpanded, setFinishedExpanded] = createSignal(false)
  const theme = () => props.api.theme.current
  const busy = createMemo(() => sessionTreeBusy(props.session_id, props.api.state))
  // Date.now() is read when the task list changes; no timer (stale is a 7-day threshold).
  const view = createMemo(() =>
    taskSidebarRows(props.api.state.session.task(props.session_id), Date.now(), {
      active: activeExpanded(),
      finished: finishedExpanded(),
    }),
  )
  const rows = createMemo(() => [
    ...view().active.map((row) => ({ task: row.task, stale: row.stale })),
    ...view().finished.map((task) => ({ task, stale: false })),
  ])
  const show = createMemo(() => rows().length > 0)
  const collapsible = createMemo(() => rows().length > 2 || view().hiddenActive > 0 || view().hiddenFinished > 0)

  const openTask = (task: TuiSidebarTaskItem) => {
    const record = task.owner
      ? props.api.state.supervisor().find((r) => r.supervisor_id === task.owner && r.mode !== "main")
      : undefined
    props.api.ui.dialog.replace(() => (
      <DialogTaskDetail
        task={task}
        owner={
          record
            ? {
                label: `${record.agent} session`,
                open: () => props.api.route.navigate("session", { sessionID: record.session_id, agentID: record.supervisor_id }),
              }
            : undefined
        }
      />
    ))
  }

  return (
    <Show when={show()}>
      <box>
        <box flexDirection="row" gap={1} onMouseDown={() => collapsible() && setOpen((x) => !x)}>
          <Show when={collapsible()}>
            <text fg={theme().text}>{open() ? "▼" : "▶"}</text>
          </Show>
          <text fg={theme().text}>
            <b>Tasks</b>
          </text>
        </box>
        <Show when={!collapsible() || open()}>
          <Index each={view().active}>
            {(item) => (
              <box onMouseUp={() => openTask(item().task)}>
                <TaskItem
                  id={item().task.id}
                  status={item().task.status}
                  summary={item().task.summary}
                  owner={item().task.owner ?? undefined}
                  depth={depthOf(item().task.id)}
                  busy={busy()}
                  stale={item().stale}
                />
              </box>
            )}
          </Index>
          <Show when={view().activeOverflow}>
            <box flexDirection="row" gap={0} onMouseDown={() => setActiveExpanded((x) => !x)}>
              <text fg={theme().textMuted}>
                {activeExpanded() ? "  ▾ fewer open" : `  ▸ ${view().hiddenActive} more open`}
              </text>
            </box>
          </Show>
          <Index each={view().finished}>
            {(item) => (
              <box onMouseUp={() => openTask(item())}>
                <TaskItem
                  id={item().id}
                  status={item().status}
                  summary={item().summary}
                  owner={item().owner ?? undefined}
                  depth={depthOf(item().id)}
                  busy={busy()}
                />
              </box>
            )}
          </Index>
          <Show when={view().finishedOverflow}>
            <box flexDirection="row" gap={0} onMouseDown={() => setFinishedExpanded((x) => !x)}>
              <text fg={theme().textMuted}>
                {finishedExpanded() ? "  ▾ fewer finished" : `  ▸ ${view().hiddenFinished} more finished`}
              </text>
            </box>
          </Show>
        </Show>
      </box>
    </Show>
  )
}

const tui: TuiPlugin = async (api) => {
  api.slots.register({
    order: 400,
    slots: {
      sidebar_content(_ctx, props) {
        return <View api={api} session_id={props.session_id} />
      },
    },
  })
}

const plugin: BuiltinTuiPlugin & { id: string } = {
  id,
  tui,
}

export default plugin
