import { useDialog } from "../ui/dialog"
import { DialogSelect, type DialogSelectOption } from "../ui/dialog-select"
import { useRoute } from "../context/route"
import { useSync } from "../context/sync"
import { createMemo, onCleanup, onMount } from "solid-js"

// 1 s for the first 5 minutes, then a bounded backoff up to 10 s between polls.
export function workflowPollDelay(polls: number) {
  if (polls < 300) return 1000
  return Math.min(10_000, 1000 + (polls - 300) * 500)
}

// A run the boot sweep settled after a killed process reads "interrupted" (workflow/src/persistence.ts).
export function workflowStatusLabel(run: { status: string; error?: string }) {
  if (run.status === "failed" && run.error?.startsWith("interrupted")) return "interrupted"
  return run.status
}

// Hordecode-own: the home screen has no session, and the workflow list route takes a session as its
// access boundary, so home lists the runs of the most recently updated root sessions of this project
// (interrupted runs included). One list request per session, HOME_WORKFLOW_SESSIONS at most.
export const HOME_WORKFLOW_SESSIONS = 10
export function recentRootSessionIDs(
  sessions: readonly { id: string; parentID?: string | null; time: { updated: number } }[],
  limit = HOME_WORKFLOW_SESSIONS,
) {
  return sessions
    .filter((s) => !s.parentID)
    .toSorted((a, b) => b.time.updated - a.time.updated)
    .slice(0, limit)
    .map((s) => s.id)
}

export function DialogWorkflows() {
  const dialog = useDialog()
  const route = useRoute()
  const sync = useSync()

  const currentSessionID = createMemo(() => (route.data.type === "session" ? route.data.sessionID : undefined))

  const TERMINAL = new Set(["completed", "failed", "cancelled"])

  // Initial fetch + poll-while-open for live counters. The DB-mirrored counters
  // (OK/X/pending) update faster than the bus phase/finished deltas, so a light poll
  // keeps the rows fresh while the dialog is on screen; cleared on close.
  // Hordecode: polling no longer stops at 300 s while a run is still active (long deep-research runs froze);
  // it backs off to workflowPollDelay's bounded interval instead and stops once every run is terminal.
  // First load on home asks every recent session; later polls only the sessions with an active run.
  const load = (first = false) => {
    const sid = currentSessionID()
    if (sid) return sync.loadWorkflows(sid)
    const ids = first
      ? recentRootSessionIDs(sync.data.session)
      : Array.from(new Set(runs().filter((r) => !TERMINAL.has(r.status)).map((r) => r.sessionID)))
    for (const id of ids) sync.loadWorkflows(id)
  }
  onMount(() => {
    load(true)
    let polls = 0
    let timer: ReturnType<typeof setTimeout> | undefined
    const tick = () => {
      polls += 1
      const current = runs()
      const active = current.some((r) => !TERMINAL.has(r.status))
      if (!active && polls >= 3) return
      load()
      timer = setTimeout(tick, workflowPollDelay(polls))
    }
    timer = setTimeout(tick, workflowPollDelay(0))
    onCleanup(() => timer && clearTimeout(timer))
  })

  const runs = createMemo(() => {
    const sid = currentSessionID()
    const home = sid ? undefined : new Set(recentRootSessionIDs(sync.data.session))
    return Object.values(sync.data.workflow)
      .filter((r) => (sid ? r.sessionID === sid : home!.has(r.sessionID)))
      .toSorted((a, b) => (a.runID < b.runID ? -1 : 1)) // descending ULID: newest run = smallest string → ascending sort = newest first
  })

  const options = createMemo<DialogSelectOption<string>[]>(() => {
    const list = runs()
    if (list.length === 0)
      return [{ title: "(no workflow runs)", value: "empty", onSelect: (d) => d.clear() }]
    return list.map((r) => ({
      title: `${r.name}  ${workflowStatusLabel(r)}  ${r.currentPhase ?? "-"}  ${r.succeeded}✓ ${r.failed}✗ ${r.running}⟳`,
      value: r.runID,
      // Navigate to the full-screen workflow page (replaces the conversation view,
      // like opening a subagent). Mirrors DialogSubagent's route.navigate.
      onSelect: (d) => {
        if (route.data.type === "session") route.navigate({ ...route.data, workflowRunID: r.runID })
        else route.navigate({ type: "session", sessionID: r.sessionID, workflowRunID: r.runID })
        d.clear()
      },
    }))
  })

  return <DialogSelect title="Workflows" options={options()} />
}
