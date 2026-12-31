import { CHILD_SESSION_WINDOW, keepOpenSessions, mergeSessionWindows } from "./session-window"
import { loadDescendantRows } from "./descendant-rows"
import type { CronSidebarItem } from "../feature-plugins/sidebar/cron-status"
import type {
  Message,
  Agent,
  Provider,
  Session,
  Part,
  Config,
  Todo,
  Command,
  PermissionRequest,
  QuestionRequest,
  LspStatus,
  McpStatus,
  McpResource,
  FormatterStatus,
  SessionStatus,
  ProviderListResponse,
  ProviderAuthMethod,
  VcsInfo,
  SnapshotFileDiff,
  ConsoleState,
} from "@opencode-ai/sdk/v2"
import { createStore, produce, reconcile, unwrap } from "solid-js/store"
import { useProject } from "./project"
import { useEvent } from "./event"
import { useSDK } from "./sdk"
import { useTuiStartup } from "./runtime"
import { createSimpleContext } from "./helper"
import { useExit } from "./exit"
import { useArgs } from "./args"
import { batch, onCleanup, onMount } from "solid-js"
import { dedupeSupervisors, refreshedSupervisorLists } from "./supervisor-rows"
import { useToast } from "../ui/toast"
import {
  countsRefreshReason,
  createCountsRefresher,
  parseSessionCounts,
  type SessionCounts,
} from "../util/session-counts"

type TuiSidebarContractSync = {
  id: string
  objective: string
  status: string
  reason?: string
  passed: number
  total: number
  reentries: number
  unattended: boolean
}

type TuiSidebarGoalSync = {
  condition?: string
  verdicts: Record<string, {
    ok: boolean
    impossible?: boolean
    reason: string
    attempt: number
    error?: boolean
  }>
  lastMessageID?: string
}

type Task = {
  id: string
  status: string
  summary: string
  owner: string | null
  ended_at: number | null
}
import type { WorkflowNode } from "../component/workflow-tree"
import { sessionListQuery } from "../util/session-directory"

const BOOTSTRAP_TIMEOUT_MS = 15_000


/**
 * A `session.status` event is authoritative for the WHOLE status object.
 * Solid's store setter merges plain objects into the existing node, so
 * writing a bare `{ type: "busy" }` inherits the `message` of whatever
 * status was written before it. `reconcile()` drops the fields the new
 * status omits, so each status stands alone.
 */
function nextSessionStatus(status: SessionStatus) {
  return reconcile(status)
}

const emptyConsoleState: ConsoleState = {
  consoleManagedProviders: [],
  switchableOrgCount: 0,
}

function search<T>(items: T[], target: string, key: (item: T) => string) {
  let left = 0
  let right = items.length - 1
  while (left <= right) {
    const middle = Math.floor((left + right) / 2)
    const value = key(items[middle])
    if (value === target) return { found: true, index: middle }
    if (value < target) left = middle + 1
    else right = middle - 1
  }
  return { found: false, index: left }
}

function compareMessage(a: Message, b: Message) {
  return a.time.created - b.time.created || a.id.localeCompare(b.id)
}

const messageKey = (message: Message) => message.time.created + message.id

export function bucketMessages<M extends { agentID?: string | null }>(msgs: M[]): Record<string, M[]> {
  const out: Record<string, M[]> = {}
  for (const m of msgs) {
    const k = m.agentID ?? "main"
    if (!out[k]) out[k] = []
    out[k].push(m)
  }
  return out
}

export function selectMessages<M extends { id: string }>(
  buckets: Record<string, M[]> | undefined,
  agentID: string,
  sessionID: string,
): M[] {
  if (agentID !== "main" || buckets?.["main"]?.length) return buckets?.[agentID] ?? []
  if (buckets?.[sessionID]?.length) return buckets[sessionID]
  const newest = Object.entries(buckets ?? {})
    .filter(([key, msgs]) => key !== "main" && msgs.length > 0)
    .sort(([, a], [, b]) => (b.at(-1)?.id ?? "").localeCompare(a.at(-1)?.id ?? ""))
    .at(0)
  return newest?.[1] ?? []
}

function abortable<T>(task: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return task
  if (signal.aborted) return Promise.reject(new Error("session sync aborted"))
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new Error("session sync aborted"))
    signal.addEventListener("abort", onAbort, { once: true })
    task.then(
      (value) => {
        signal.removeEventListener("abort", onAbort)
        resolve(value)
      },
      (error) => {
        signal.removeEventListener("abort", onAbort)
        reject(error)
      },
    )
  })
}

export const {
  context: SyncContext,
  use: useSync,
  provider: SyncProvider,
} = createSimpleContext({
  name: "Sync",
  init: () => {
    const startup = useTuiStartup()
    const [store, setStore] = createStore<{
      status: "loading" | "partial" | "complete" | "error"
      bootstrapError: string | null
      provider: Provider[]
      provider_default: Record<string, string>
      provider_next: ProviderListResponse
      console_state: ConsoleState
      provider_auth: Record<string, ProviderAuthMethod[]>
      agent: Agent[]
      command: Command[]
      permission: {
        [sessionID: string]: PermissionRequest[]
      }
      question: {
        [sessionID: string]: QuestionRequest[]
      }
      config: Config
      session: Session[]
      session_status: {
        [sessionID: string]: SessionStatus
      }
      // TS1: whole-session counters, independent of the 100-message window.
      session_counts: {
        [sessionID: string]: SessionCounts
      }
      session_diff: {
        [sessionID: string]: SnapshotFileDiff[]
      }
      task: {
        [sessionID: string]: Task[]
      }
      todo: {
        [sessionID: string]: Todo[]
      }
      // Hordecode: last todo update per session, used to hide a plan from an earlier request.
      todo_updated_at: {
        [sessionID: string]: number
      }
      message: {
        [sessionID: string]: {
          [agentID: string]: Message[]
        }
      }
      part: {
        [messageID: string]: Part[]
      }
      lsp: LspStatus[]
      mcp: {
        [key: string]: McpStatus
      }
      mcp_resource: {
        [key: string]: McpResource
      }
      formatter: FormatterStatus[]
      vcs: VcsInfo | undefined
      instructions: string[]
      session_goal: {
        [sessionID: string]: TuiSidebarGoalSync
      }
      session_contract: {
        [sessionID: string]: TuiSidebarContractSync
      }
      supervisor: {
        [sessionID: string]: {
          supervisor_id: string
          session_id: string
          mode: "subagent" | "peer" | "main"
          status: "pending" | "running" | "completed" | "failed" | "cancelled" | "stuck" | "unknown"
          agent: string
          description: string
          parent_supervisor_id: string | null
          time_created: number
          time_updated: number
          turn_count: number
          last_turn_time: number | null
        }[]
      }
      workflow: {
        [runID: string]: {
          runID: string
          sessionID: string
          name: string
          status: string
          currentPhase?: string
          succeeded: number
          failed: number
          running: number
          error?: string
        }
      }
      workflowTranscript: {
        [runID: string]: { kind: "phase" | "log"; text: string }[]
      }
      workflowStructure: {
        [runID: string]: WorkflowNode[]
      }
      cron: CronSidebarItem[]
    }>({
      provider_next: {
        all: [],
        default: {},
        connected: [],
      },
      console_state: emptyConsoleState,
      provider_auth: {},
      config: {},
      status: "loading",
      bootstrapError: null,
      agent: [],
      permission: {},
      question: {},
      command: [],
      provider: [],
      provider_default: {},
      session: [],
      session_status: {},
      session_counts: {},
      session_diff: {},
      task: {},
      todo: {},
      todo_updated_at: {},
      message: {},
      part: {},
      lsp: [],
      mcp: {},
      mcp_resource: {},
      formatter: [],
      vcs: undefined,
      session_goal: {},
      session_contract: {},
      supervisor: {},
      workflow: {},
      workflowTranscript: {},
      workflowStructure: {},
      instructions: [],
      cron: [],
    })

    const event = useEvent()
    const project = useProject()
    const sdk = useSDK()
    let toast: ReturnType<typeof useToast> | null = null
    try {
      toast = useToast()
    } catch {}
    let lastPollWarning = 0
    function warnPollFailure(message: string, error: unknown) {
      const now = Date.now()
      if (now - lastPollWarning < 30_000) return
      lastPollWarning = now
      console.warn(message, error)
      try {
        const detail = error instanceof Error ? error.message : String(error)
        toast?.show({ variant: "error", message: `${message}: ${detail}`, duration: 6000 })
      } catch {}
    }

    const fullSyncedSessions = new Set<string>()
    const syncingSessions = new Map<string, Promise<void>>()
    // Request IDs already answered or dismissed locally, so a pending
    // question.list response that resolves later cannot resurrect them
    // (opencode 1.19.6 packages/app/src/context/global-sync/bootstrap.ts:498-529).
    const resolvedQuestions = new Set<string>()
    const hydratingSessions = new Map<string, { messages: Set<string>; parts: Set<string> }>()
    // TS1: counts come from the server aggregate, never from the windowed store.
    const countedCompletions = new Set<string>()
    const countsRefresher = createCountsRefresher({
      load: async (sessionID) => {
        const directory = sdk.directory
        const sp = new URLSearchParams()
        if (directory) sp.set("directory", directory)
        const qs = sp.toString() ? `?${sp.toString()}` : ""
        const url = `${sdk.url.replace(/\/$/, "")}/session/${encodeURIComponent(sessionID)}/counts${qs}`
        const res = await sdk.fetch(url, {
          headers: directory ? { "x-opencode-directory": encodeURIComponent(directory) } : undefined,
        })
        if (!res.ok) throw new Error(`session counts failed: ${res.status}`)
        const value = parseSessionCounts(await res.json())
        if (!value) throw new Error("session counts malformed")
        return value
      },
      onValue: (sessionID, value) => setStore("session_counts", sessionID, value),
    })
    const touchMessage = (sessionID: string, messageID: string) => {
      hydratingSessions.get(sessionID)?.messages.add(messageID)
    }
    const touchPart = (sessionID: string, partID: string) => {
      hydratingSessions.get(sessionID)?.parts.add(partID)
    }

    function removePermissionOptimistic(sessionID: string, requestID: string) {
      const requests = store.permission[sessionID]
      if (!requests) return
      const match = search(requests, requestID, (r) => r.id)
      if (!match.found) return
      setStore(
        "permission",
        sessionID,
        produce((draft) => {
          draft.splice(match.index, 1)
        }),
      )
    }

    function removeQuestionOptimistic(sessionID: string, requestID: string) {
      resolvedQuestions.add(requestID)
      const requests = store.question[sessionID]
      if (!requests) return
      const match = search(requests, requestID, (r) => r.id)
      if (!match.found) return
      setStore(
        "question",
        sessionID,
        produce((draft) => {
          draft.splice(match.index, 1)
        }),
      )
    }

    function listQuery() {
      // Never `scope: "project"`; the server scopes by instance directory.
      return sessionListQuery({
        worktree: project.data.instance.path.worktree,
        directory: project.data.instance.path.directory,
      })
    }

    // Hordecode: roots and children load with separate limits, so a day with many subagents cannot push
    // roots out of the 100-row window (sessgroup open decision 1). Children are kept only when their
    // root chain is inside the loaded set; mergeSessionWindows bounds them by CHILD_SESSION_WINDOW.
    // Keep sessions the TUI has open (messages loaded) and their parents across list reloads.
    function withOpenSessions(list: Session[]) {
      return keepOpenSessions(list, store.session, (id) => store.message[id] !== undefined)
    }

    function listSessions() {
      const start = Date.now() - 30 * 24 * 60 * 60 * 1000
      const query = listQuery()
      return Promise.all([
        sdk.client.session.list({ start, ...query, roots: true }),
        sdk.client.session.list({ start, ...query, limit: CHILD_SESSION_WINDOW }),
      ]).then(([roots, all]) =>
        mergeSessionWindows(roots.data ?? [], all.data ?? []).toSorted((a, b) => a.id.localeCompare(b.id)),
      )
    }

    let mcpRefresh: ReturnType<typeof setTimeout> | undefined
    onCleanup(() => clearTimeout(mcpRefresh))
    event.subscribe((event, { workspace }) => {
      // Supervisor/workflow events (compat: supervisor.*) (runtime — may not be in SDK Event union)
      {
        const ext = event as { type: string; properties: Record<string, unknown> }
        if (ext.type === "supervisor.registered") {
          const p = ext.properties as {
            sessionID: string
            supervisorID: string
            mode: string
            agent: string
            description: string
            parentSupervisorID?: string
          }
          const sid = p.sessionID
          const list = store.supervisor[sid] ?? []
          if (!list.find((a) => a.supervisor_id === p.supervisorID)) {
            const entry = {
              supervisor_id: p.supervisorID,
              session_id: sid,
              // The session's own "main" registration must keep its mode so the
              // sidebar filter (mode === "main") can drop it.
              mode: (p.mode === "peer" ? "peer" : p.mode === "main" ? "main" : "subagent") as "subagent" | "peer" | "main",
              status: "pending" as const,
              agent: p.agent,
              description: p.description,
              parent_supervisor_id: p.parentSupervisorID ?? null,
              time_created: Date.now(),
              time_updated: Date.now(),
              turn_count: 0,
              last_turn_time: null,
            }
            setStore("supervisor", sid, [...list, entry].toSorted((a, b) => a.time_created - b.time_created))
          }
          return
        }
        if (ext.type === "supervisor.status") {
          const p = ext.properties as { sessionID: string; supervisorID: string; status: string; lastOutcome?: string }
          const sid = p.sessionID
          const list = store.supervisor[sid] ?? []
          const idx = list.findIndex((a) => a.supervisor_id === p.supervisorID)
          const s =
            p.status === "idle"
              ? p.lastOutcome === "success"
                ? "completed" as const
                : p.lastOutcome === "failure"
                  ? "failed" as const
                  : p.lastOutcome === "cancelled"
                    ? "cancelled" as const
                    : "completed" as const
              : p.status === "pending"
                ? "pending" as const
                : p.status === "running"
                  ? "running" as const
                  : p.lastOutcome === "success"
                    ? "completed" as const
                    : p.lastOutcome === "failure"
                      ? "failed" as const
                      : p.lastOutcome === "cancelled"
                        ? "cancelled" as const
                        : "unknown" as const
          if (idx !== -1) {
            setStore("supervisor", sid, idx, { status: s, time_updated: Date.now() })
          } else {
            // Insert best-effort entry for a supervisor_id not yet in the store
            // (handles missed registered event or SSE frame drop).
            const entry = {
              supervisor_id: p.supervisorID,
              session_id: sid,
              mode: "subagent" as const,
              status: s,
              agent: "unknown",
              description: "",
              parent_supervisor_id: null,
              time_created: Date.now(),
              time_updated: Date.now(),
              turn_count: 0,
              last_turn_time: null,
            }
            setStore("supervisor", sid, [...list, entry].toSorted((a, b) => a.time_created - b.time_created))
          }
          return
        }
        if (ext.type === "supervisor.stuck") {
          const p = ext.properties as { sessionID: string; supervisorID: string; stuckDuration: number }
          const sid = p.sessionID
          const list = store.supervisor[sid] ?? []
          const idx = list.findIndex((a) => a.supervisor_id === p.supervisorID)
          if (idx !== -1) {
            setStore("supervisor", sid, idx, { status: "stuck" as const, time_updated: Date.now() })
          } else {
            const entry = {
              supervisor_id: p.supervisorID,
              session_id: sid,
              mode: "subagent" as const,
              status: "stuck" as const,
              agent: "unknown",
              description: "",
              parent_supervisor_id: null,
              time_created: Date.now(),
              time_updated: Date.now(),
              turn_count: 0,
              last_turn_time: null,
            }
            setStore("supervisor", sid, [...list, entry].toSorted((a, b) => a.time_created - b.time_created))
          }
          return
        }
        if (ext.type === "workflow.started") {
          const p = ext.properties as { runID: string; sessionID: string; name: string; status?: string }
          setStore("workflow", p.runID, {
            runID: p.runID,
            sessionID: p.sessionID,
            name: p.name,
            status: p.status ?? "running",
            currentPhase: undefined,
            succeeded: 0,
            failed: 0,
            running: 0,
          })
          return
        }
        if (ext.type === "workflow.phase") {
          const p = ext.properties as { runID: string; title: string }
          if (store.workflow[p.runID]) setStore("workflow", p.runID, "currentPhase", p.title)
          return
        }
        if (ext.type === "workflow.finished") {
          const p = ext.properties as { runID: string; status: string }
          if (store.workflow[p.runID]) setStore("workflow", p.runID, "status", p.status)
          return
        }
        if (ext.type === "tui.instructions.loaded") {
          const p = ext.properties as { files: string[] }
          setStore("instructions", p.files)
          return
        }
        if (ext.type === "task.created") {
          const p = ext.properties as { sessionID: string; task: Record<string, unknown> }
          const sid = p.sessionID
          // ext.properties.task narrowed from Record<string,unknown> to Task shape
          const task = p.task as Task
          const list = store.task[sid]
          if (!list) {
            setStore("task", sid, [task])
            return
          }
          const idx = list.findIndex((t) => t.id === task.id)
          setStore("task", sid, produce((draft) => {
            if (idx >= 0) draft[idx] = task
            else draft.push(task)
          }))
          return
        }
        if (ext.type === "task.updated") {
          const p = ext.properties as { sessionID: string; task: Record<string, unknown> }
          const sid = p.sessionID
          // ext.properties.task narrowed from Record<string,unknown> to Task shape
          const task = p.task as Task
          const list = store.task[sid]
          if (!list) {
            setStore("task", sid, [task])
            return
          }
          const idx = list.findIndex((t) => t.id === task.id)
          if (idx < 0) {
            setStore("task", sid, produce((draft) => { draft.push(task) }))
            return
          }
          setStore("task", sid, idx, reconcile(task))
          return
        }
        if (ext.type === "session.goal") {
          const p = ext.properties as {
            sessionID: string
            goal?: { condition: string }
            lastVerdict?: {
              messageID: string
              ok: boolean
              impossible?: boolean
              reason: string
              attempt: number
              error?: boolean
            }
          }
          setStore("session_goal", p.sessionID, (prev) => {
            const verdicts = { ...(prev?.verdicts ?? {}) }
            let lastMessageID = prev?.lastMessageID
            if (p.lastVerdict?.messageID) {
              verdicts[p.lastVerdict.messageID] = {
                ok: p.lastVerdict.ok,
                impossible: p.lastVerdict.impossible,
                reason: p.lastVerdict.reason,
                attempt: p.lastVerdict.attempt,
                error: p.lastVerdict.error,
              }
              lastMessageID = p.lastVerdict.messageID
            }
            return { condition: p.goal?.condition, verdicts, lastMessageID }
          })
          return
        }

        // Hordecode-own (UXEYE G12): /contract state for the sidebar (task/src/events.ts ContractUpdated).
        if (ext.type === "session.contract") {
          const p = ext.properties as { sessionID: string; contract?: TuiSidebarContractSync }
          if (p.contract) setStore("session_contract", p.sessionID, reconcile(p.contract))
          else setStore(produce((s) => { delete s.session_contract[p.sessionID] }))
          return
        }

        if (ext.type === "cron.updated") {
          const p = ext.properties as { tasks: CronSidebarItem[] }
          setStore("cron", reconcile(p.tasks ?? []))
          return
        }

        if (ext.type === "bash.interactive.asked") {
          // Track pending interactive session — actual process spawning handled by TUI app
          return
        }
        if (ext.type === "bash.interactive.replied") {
          // Interactive session completed — clear from tracking
          return
        }
      }
      switch (event.type) {
        case "server.instance.disposed":
          void bootstrap().catch(() => {})
          break
        case "permission.replied": {
          const requests = store.permission[event.properties.sessionID]
          if (!requests) break
          const match = search(requests, event.properties.requestID, (r) => r.id)
          if (!match.found) break
          setStore(
            "permission",
            event.properties.sessionID,
            produce((draft) => {
              draft.splice(match.index, 1)
            }),
          )
          break
        }

        case "permission.asked": {
          const request = event.properties
          const requests = store.permission[request.sessionID]
          if (!requests) {
            setStore("permission", request.sessionID, [request])
            break
          }
          const match = search(requests, request.id, (r) => r.id)
          if (match.found) {
            setStore("permission", request.sessionID, match.index, reconcile(request))
            break
          }
          setStore(
            "permission",
            request.sessionID,
            produce((draft) => {
              draft.splice(match.index, 0, request)
            }),
          )
          break
        }

        case "question.replied":
        case "question.rejected": {
          resolvedQuestions.add(event.properties.requestID)
          const requests = store.question[event.properties.sessionID]
          if (!requests) break
          const match = search(requests, event.properties.requestID, (r) => r.id)
          if (!match.found) break
          setStore(
            "question",
            event.properties.sessionID,
            produce((draft) => {
              draft.splice(match.index, 1)
            }),
          )
          break
        }

        case "question.asked": {
          const request = event.properties
          const requests = store.question[request.sessionID]
          if (!requests) {
            setStore("question", request.sessionID, [request])
            break
          }
          const match = search(requests, request.id, (r) => r.id)
          if (match.found) {
            setStore("question", request.sessionID, match.index, reconcile(request))
            break
          }
          setStore(
            "question",
            request.sessionID,
            produce((draft) => {
              draft.splice(match.index, 0, request)
            }),
          )
          break
        }

        case "todo.updated":
          setStore("todo", event.properties.sessionID, event.properties.todos)
          setStore("todo_updated_at", event.properties.sessionID, Date.now())
          break

        case "session.diff":
          setStore("session_diff", event.properties.sessionID, event.properties.diff)
          break

        case "session.deleted": {
          const sid = event.properties.info.id
          const result = search(store.session, sid, (s) => s.id)
          if (result.found) {
            setStore(
              "session",
              produce((draft) => {
                draft.splice(result.index, 1)
              }),
            )
          }
          // Evict every per-session bucket keyed by sessionID so child sessions
          // that end don't leak their message/part/supervisor/task/etc. entries.
          setStore(
            produce((s) => {
              delete s.permission[sid]
              delete s.question[sid]
              delete s.session_status[sid]
              delete s.session_goal[sid]
              delete s.session_contract[sid]
              delete s.session_diff[sid]
              delete s.todo[sid]
              delete s.task[sid]
              delete s.supervisor[sid]
              const agents = s.message[sid]
              if (agents) {
                for (const msgs of Object.values(agents)) {
                  for (const m of msgs) delete s.part[m.id]
                }
              }
              delete s.message[sid]
            }),
          )
          break
        }
        case "session.updated": {
          const result = search(store.session, event.properties.info.id, (s) => s.id)
          if (result.found) {
            setStore("session", result.index, reconcile(event.properties.info))
            break
          }
          setStore(
            "session",
            produce((draft) => {
              draft.splice(result.index, 0, event.properties.info)
            }),
          )
          break
        }

        case "session.next.moved": {
          const result = search(store.session, event.properties.sessionID, (s) => s.id)
          if (!result.found) break
          setStore(
            "session",
            result.index,
            produce((session) => {
              session.directory = event.properties.location.directory
              session.path = event.properties.subdirectory
              session.workspaceID = event.properties.location.workspaceID
              session.time.updated = event.properties.timestamp
            }),
          )
          break
        }

        case "session.status": {
          setStore("session_status", event.properties.sessionID, nextSessionStatus(event.properties.status))
          break
        }

        case "message.updated": {
          touchMessage(event.properties.info.sessionID, event.properties.info.id)
          const sid = event.properties.info.sessionID
          const aid = event.properties.info.agentID ?? "main"
          const info = event.properties.info
          // TS1b: a new user message moves the turn count immediately; an
          // assistant completion moves the step count. Later updates of either
          // do not, and both share the refresher's coalescing.
          const existed =
            store.message[sid] !== undefined &&
            Object.values(store.message[sid]).some((bucket) => bucket.some((message) => message.id === info.id))
          const completed = "completed" in info.time && info.time.completed !== undefined
          if (
            countsRefreshReason(
              { id: info.id, role: info.role, completed, existed },
              countedCompletions,
            )
          ) {
            void countsRefresher.refresh(sid)
          }
          if (!store.message[sid]) {
            setStore("message", sid, { [aid]: [event.properties.info] })
            break
          }
          if (!store.message[sid][aid]) {
            setStore("message", sid, aid, [event.properties.info])
            break
          }
          const messages = store.message[sid][aid]
          const result = search(messages, messageKey(event.properties.info), messageKey)
          if (result.found) {
            setStore("message", sid, aid, result.index, reconcile(event.properties.info))
            break
          }
          setStore(
            "message",
            sid,
            aid,
            produce((draft) => {
              draft.splice(result.index, 0, event.properties.info)
            }),
          )
          const updated = store.message[sid][aid]
          if (updated.length > 100) {
            const oldest = updated[0]
            batch(() => {
              setStore(
                "message",
                sid,
                aid,
                produce((draft) => {
                  draft.shift()
                }),
              )
              setStore(
                "part",
                produce((draft) => {
                  delete draft[oldest.id]
                }),
              )
            })
          }
          break
        }
        case "message.removed": {
          touchMessage(event.properties.sessionID, event.properties.messageID)
          const buckets = store.message[event.properties.sessionID]
          if (!buckets) break
          for (const aid of Object.keys(buckets)) {
            const messages = buckets[aid]
            const index = messages.findIndex((m) => m.id === event.properties.messageID)
            if (index !== -1) {
              setStore(
                "message",
                event.properties.sessionID,
                aid,
                produce((draft) => {
                  draft.splice(index, 1)
                }),
              )
              break
            }
          }
          break
        }
        case "message.part.updated": {
          touchPart(event.properties.part.sessionID, event.properties.part.id)
          const parts = store.part[event.properties.part.messageID]
          if (!parts) {
            setStore("part", event.properties.part.messageID, [event.properties.part])
            break
          }
          const result = search(parts, event.properties.part.id, (p) => p.id)
          if (result.found) {
            setStore("part", event.properties.part.messageID, result.index, reconcile(event.properties.part))
            break
          }
          setStore(
            "part",
            event.properties.part.messageID,
            produce((draft) => {
              draft.splice(result.index, 0, event.properties.part)
            }),
          )
          break
        }

        case "message.part.delta": {
          const parts = store.part[event.properties.messageID]
          if (!parts) break
          const result = search(parts, event.properties.partID, (p) => p.id)
          if (!result.found) break
          touchPart(event.properties.sessionID, event.properties.partID)
          setStore(
            "part",
            event.properties.messageID,
            produce((draft) => {
              const part = draft[result.index]
              const field = event.properties.field as keyof typeof part
              const existing = part[field] as string | undefined
              ;(part[field] as string) = (existing ?? "") + event.properties.delta
            }),
          )
          break
        }

        case "message.part.removed": {
          touchPart(event.properties.sessionID, event.properties.partID)
          const parts = store.part[event.properties.messageID]
          const result = search(parts, event.properties.partID, (p) => p.id)
          if (result.found) {
            setStore(
              "part",
              event.properties.messageID,
              produce((draft) => {
                draft.splice(result.index, 1)
              }),
            )
          }
          break
        }

        case "lsp.updated": {
          const workspace = project.workspace.current()
          void sdk.client.lsp.status({ workspace }).then((x) => setStore("lsp", x.data ?? []))
          break
        }

        // The status was read once at start, so a server that dropped or came back later kept its old line.
        case "mcp.status.changed": {
          clearTimeout(mcpRefresh)
          mcpRefresh = setTimeout(() => {
            const workspace = project.workspace.current()
            void sdk.client.mcp
              .status({ workspace })
              .then((x) => x.data && setStore("mcp", reconcile(x.data)))
              .catch(() => {})
            // A server that came up late brings its prompts as slash commands.
            void sdk.client.command
              .list({ workspace, wait: "false" })
              .then((x) => x.data && setStore("command", reconcile(x.data)))
              .catch(() => {})
          }, 200)
          break
        }

        case "vcs.branch.updated": {
          if (workspace === project.workspace.current()) {
            setStore("vcs", { branch: event.properties.branch })
          }
          break
        }

      }
    })

    const exit = useExit()
    const args = useArgs()

    async function runBootstrap(fatal: boolean, workspace: string | undefined) {
      batch(() => {
        setStore("permission", reconcile({}))
        setStore("question", reconcile({}))
      })
      // Hordecode-own (peer visibility): another session's request may be waiting from before this client
      // listened.
      void sdk.client.permission
        .list({ workspace })
        .then((result) => {
          for (const request of result.data ?? []) {
            if (request.permission !== "peer_inbound") continue
            setStore("permission", request.sessionID, (list = []) =>
              [...list.filter((item) => item.id !== request.id), request].toSorted((a, b) => a.id.localeCompare(b.id)),
            )
          }
        })
        .catch(() => {})
      const directory = sdk.directory
      const stale = () => sdk.directory !== directory
      const guard = <T,>(request: Promise<T>, apply: (value: T) => void) =>
        request.then((value) => {
          if (stale()) return
          apply(value)
        })
      // Hordecode: saved scheduled jobs for the first paint (sidebar Loops, local /loops); later changes come as
      // cron.updated events. A failure leaves the list empty until the first event.
      void (async () => {
        const sp = new URLSearchParams()
        if (directory) sp.set("directory", directory)
        const qs = sp.toString() ? `?${sp.toString()}` : ""
        const res = await sdk.fetch(`${sdk.url.replace(/\/$/, "")}/experimental/cron${qs}`, {
          headers: directory ? { "x-opencode-directory": encodeURIComponent(directory) } : undefined,
          signal: AbortSignal.timeout(10_000),
        })
        if (!res.ok || stale()) return
        const tasks = (await res.json()) as unknown
        if (Array.isArray(tasks) && !stale()) setStore("cron", reconcile(tasks as CronSidebarItem[]))
      })().catch(() => {})
      const projectPromise = project.sync()
      const sessionListPromise = projectPromise.then(() => listSessions())
      const providersPromise = sdk.client.config.providers({ workspace }, { throwOnError: true })
      const providerListPromise = sdk.client.provider.list({ workspace, models: "false" }, { throwOnError: true })
      const consoleStatePromise = sdk.client.experimental.console
        .get({ workspace }, { throwOnError: true })
        .then((x) => x.data)
        .catch(() => emptyConsoleState)
      const agentsPromise = sdk.client.app.agents({ workspace }, { throwOnError: true })
      const configPromise = sdk.client.config.get({ workspace }, { throwOnError: true })
      await Promise.all([
        providersPromise,
        providerListPromise,
        agentsPromise,
        configPromise,
        projectPromise,
        ...(args.continue ? [sessionListPromise] : []),
      ])
        .then(async () => {
          const providersResponse = providersPromise.then((x) => x.data!)
          const providerListResponse = providerListPromise.then((x) => x.data!)
          const consoleStateResponse = consoleStatePromise
          const agentsResponse = agentsPromise.then((x) => x.data ?? [])
          const configResponse = configPromise.then((x) => x.data!)
          const sessionListResponse = args.continue ? sessionListPromise : undefined
          return Promise.all([
            providersResponse,
            providerListResponse,
            consoleStateResponse,
            agentsResponse,
            configResponse,
            ...(sessionListResponse ? [sessionListResponse] : []),
          ]).then((responses) => {
            if (stale()) return
            const providers = responses[0]
            const providerList = responses[1]
            const consoleState = responses[2]
            const agents = responses[3]
            const config = responses[4]
            const sessions = responses[5]
            batch(() => {
              setStore("provider", reconcile(providers.providers))
              setStore("provider_default", reconcile(providers.default))
              setStore("provider_next", reconcile(providerList))
              setStore("console_state", reconcile(consoleState))
              setStore("agent", reconcile(agents))
              setStore("config", reconcile(config))
              if (sessions !== undefined) setStore("session", reconcile(withOpenSessions(sessions)))
            })
          })
        })
        .then(() => {
          if (stale()) return
          if (store.status !== "complete") setStore("status", "partial")
          // Not among the parts that complete the start: it waits for the slowest MCP server.
          void Promise.resolve(
            guard(sdk.client.experimental.resource.list({ workspace }), (x) =>
              setStore("mcp_resource", reconcile(x.data ?? {})),
            ),
          ).catch(() => {})
          void Promise.all([
            ...(args.continue
              ? []
              : [guard(sessionListPromise, (sessions) => setStore("session", reconcile(withOpenSessions(sessions))))]),
            guard(consoleStatePromise, (consoleState) => setStore("console_state", reconcile(consoleState))),
            guard(sdk.client.command.list({ workspace, wait: "false" }), (x) => setStore("command", reconcile(x.data ?? []))),
            guard(sdk.client.lsp.status({ workspace }), (x) => setStore("lsp", reconcile(x.data ?? []))),
            guard(sdk.client.mcp.status({ workspace }), (x) => setStore("mcp", reconcile(x.data ?? {}))),
            guard(sdk.client.formatter.status({ workspace }), (x) => setStore("formatter", reconcile(x.data ?? []))),
            guard(sdk.client.session.status({ workspace }), (x) => {
              setStore("session_status", reconcile(x.data ?? {}))
            }),
            guard(sdk.client.provider.auth({ workspace }), (x) => setStore("provider_auth", reconcile(x.data ?? {}))),
            guard(sdk.client.vcs.get({ workspace }), (x) => setStore("vcs", reconcile(x.data))),
            project.workspace.sync(),
          ])
            .then(() => {
              if (stale()) return
              setStore("status", "complete")
            })
            .catch(() => {})
        })
    }

    async function bootstrap(input: { fatal?: boolean } = {}) {
      const fatal = input.fatal ?? true
      const workspace = project.workspace.current()
      if (store.status === "error") {
        setStore("status", "loading")
        setStore("bootstrapError", null)
      }
      let timeoutHandle: ReturnType<typeof setTimeout> | undefined
      const timeoutPromise = new Promise<never>((_, reject) => {
        timeoutHandle = setTimeout(() => reject(new Error(`Hordecode did not get ready within ${BOOTSTRAP_TIMEOUT_MS / 1000} s. Try again; if it repeats, "horde debug paths" shows the folder with the log.`)), BOOTSTRAP_TIMEOUT_MS)
      })
      try {
        await Promise.race([runBootstrap(fatal, workspace), timeoutPromise])
      } catch (e) {
        if (timeoutHandle) clearTimeout(timeoutHandle)
        const message = e instanceof Error ? e.message : String(e)
        console.error("tui bootstrap failed", {
          error: message,
          name: e instanceof Error ? e.name : undefined,
          stack: e instanceof Error ? e.stack : undefined,
        })
        setStore("status", "error")
        setStore("bootstrapError", message)
        try {
          toast?.show({ variant: "error", message: `Bootstrap failed: ${message}`, duration: 8000 })
        } catch {}
        if (fatal) {
          exit(e)
          return
        }
        throw e
      }
      if (timeoutHandle) clearTimeout(timeoutHandle)
      setStore("bootstrapError", null)
    }

    onMount(() => {
      void bootstrap().catch(() => {})
    })

    const result = {
      data: store,
      set: setStore,
      get status() {
        return store.status
      },
      get ready() {
        if (startup.skipInitialLoading) return true
        return store.status !== "loading"
      },
      get path() {
        return project.instance.path()
      },
      session: {
        get(sessionID: string) {
          const match = search(store.session, sessionID, (s) => s.id)
          if (match.found) return store.session[match.index]
          return undefined
        },
        // TS1: read the server aggregate; refresh is coalesced per session.
        counts(sessionID: string) {
          return store.session_counts[sessionID]
        },
        query() {
          return listQuery()
        },
        async refresh() {
          const list = await listSessions()
          setStore("session", reconcile(withOpenSessions(list)))
        },
        status(sessionID: string) {
          const session = result.session.get(sessionID)
          if (!session) return "idle"
          if (session.time.compacting) return "compacting"
          const messages = store.message[sessionID]?.["main"] ?? []
          const last = messages.at(-1)
          if (!last) return "idle"
          if (last.role === "user") return "working"
          return last.time.completed ? "idle" : "working"
        },
        // Optional abort signal for session open cancellation (opencode 1.19.6 packages/tui/src/context/sync.tsx:846-863).
        async sync(sessionID: string, signal?: AbortSignal) {
          if (fullSyncedSessions.has(sessionID)) {
            return
          }
          const existing = syncingSessions.get(sessionID)
          if (existing) {
            return abortable(existing, signal)
          }
          const tracker = { messages: new Set<string>(), parts: new Set<string>() }
          hydratingSessions.set(sessionID, tracker)
          // One shared hydration task serves every caller; it never carries a caller's signal so
          // one caller's cancellation cannot abort another caller's in-flight sync.
          const task = (async () => {
            const [session, messages, todo, diff, taskList, supervisor, children, questions, , allChildren] = await Promise.all([
              sdk.client.session.get({ sessionID }, { throwOnError: true }),
              // Own (opencode 1.19.6 context/sync.tsx:603 drops the error): a failed load showed an empty session,
              // as if the conversation were gone, and never tried again.
              sdk.client.session.messages({ sessionID, limit: 100, agent_id: "*" }, { throwOnError: true }),
              sdk.client.session.todo({ sessionID }),
              sdk.client.session.diff({ sessionID }),
              (async () => {
                try {
                  const directory = sdk.directory
                  const sp = new URLSearchParams()
                  if (directory) sp.set("directory", directory)
                  const qs = sp.toString() ? `?${sp.toString()}` : ""
                  const url = `${sdk.url.replace(/\/$/, "")}/session/${encodeURIComponent(sessionID)}/task${qs}`
                  const res = await sdk.fetch(url, {
                    headers: directory ? { "x-opencode-directory": encodeURIComponent(directory) } : undefined,
                  })
                  if (!res.ok) return { data: [] as Task[] }
                  const data = (await res.json()) as Task[]
                  return { data }
                } catch {
                  return { data: [] as Task[] }
                }
              })(),
              sdk.client.session.supervisor({ sessionID }).catch((error) => {
                //  Bulgu D: log the catch so an empty supervisor list
                // is diagnosable as "API failed" rather than silently
                // indistinguishable from "no supervisor activity".
                console.warn("tui supervisor fetch failed", { sessionID, error })
                return { data: [] }
              }),
              // MiMo 0.1.11 context/sync.tsx:985-995 merges visible peer children only.
              sdk.client.session.children({ sessionID, visible: "true" }).catch(() => undefined),
              // Rehydrate pending questions for this session and its visible
              // children when the session opens (opencode 1.19.6 packages/app/src/context/global-sync/bootstrap.ts:498-529).
              sdk.client.question.list().catch(() => undefined),
              // TS1: on session load, before the first completed assistant event.
              countsRefresher.refresh(sessionID),
              // Hordecode: every descendant row, hidden ones (checkpoint writer) included, so the
              // reopened sidebar cost matches the live one and the server's tree cap, which walks
              // the whole tree (reopen showed $0.03 while the cap read $0.0583).
              loadDescendantRows(sessionID, (id) =>
                sdk.client.session.children({ sessionID: id }).then((r) => r.data ?? []),
              ).then((data) => ({ data }), () => undefined),
            ])
            const diffData = diff.data ?? []
            setStore(
              produce((draft) => {
                const match = search(draft.session, sessionID, (s) => s.id)
                if (match.found) draft.session[match.index] = session.data!
                if (!match.found) draft.session.splice(match.index, 0, session.data!)
                const visibleChildIDs = new Set((children?.data ?? []).map((child) => child.id))
                const spendRows = (allChildren?.data ?? []).filter((child) => !visibleChildIDs.has(child.id))
                for (const child of [...(children?.data ?? []), ...spendRows]) {
                  const childMatch = search(draft.session, child.id, (s) => s.id)
                  if (childMatch.found) draft.session[childMatch.index] = child
                  if (!childMatch.found) draft.session.splice(childMatch.index, 0, child)
                }
                draft.todo[sessionID] = todo.data ?? []
                draft.task[sessionID] = (taskList.data ?? []) as Task[]
                const questionScope = new Set([sessionID, ...(children?.data ?? []).map((child) => child.id)])
                const partsForMessage = (messageID: string) => [
                  ...(store.part[messageID] ?? []),
                  ...(messages.data?.find((message) => message.info.id === messageID)?.parts ?? []),
                ]
                const pendingQuestions = (questions?.data ?? []).filter(
                  (request) =>
                    questionScope.has(request.sessionID) &&
                    !resolvedQuestions.has(request.id) &&
                    !(
                      request.tool &&
                      partsForMessage(request.tool.messageID).some(
                        (part) =>
                          part.type === "tool" &&
                          part.callID === request.tool!.callID &&
                          (part.state.status === "completed" || part.state.status === "error"),
                      )
                    ),
                )
                for (const request of pendingQuestions) {
                  const existing = draft.question[request.sessionID] ?? []
                  if (existing.some((item) => item.id === request.id)) continue
                  const next = [...existing, request].toSorted((a, b) => a.id.localeCompare(b.id))
                  draft.question[request.sessionID] = next
                }
                const supervisorRows = (
                  ((supervisor as { data?: unknown[] }).data ?? []) as typeof draft.supervisor[string]
                ).toSorted((a, b) => a.time_created - b.time_created)
                draft.supervisor[sessionID] = supervisorRows
                for (const row of supervisorRows) {
                  if (!row.session_id || row.session_id === sessionID) continue
                  draft.supervisor[row.session_id] = dedupeSupervisors([
                    ...(draft.supervisor[row.session_id] ?? []),
                    row,
                  ]).toSorted((a, b) => a.time_created - b.time_created)
                }
                const currentMessages: Message[] = Object.values(draft.message[sessionID] ?? {}).flat() as Message[]
                const infos = (messages.data ?? []).flatMap((message) => {
                  if (!tracker.messages.has(message.info.id)) return [message.info]
                  const current = currentMessages.find((item) => item.id === message.info.id)
                  return current ? [current] : []
                })
                infos.push(
                  ...currentMessages.filter(
                    (message) => tracker.messages.has(message.id) && !infos.some((item) => item.id === message.id),
                  ),
                )
                infos.sort(compareMessage)
                const removed = infos.slice(0, -100)
                const visible = infos.slice(-100)
                const visibleIDs = new Set(visible.map((message) => message.id))
                for (const message of messages.data ?? []) {
                  if (!visibleIDs.has(message.info.id)) {
                    delete draft.part[message.info.id]
                    continue
                  }
                  const currentParts = draft.part[message.info.id] ?? []
                  const parts = message.parts.flatMap((part) => {
                    const current = currentParts.find((item) => item.id === part.id)
                    if (tracker.parts.has(part.id)) return current ? [current] : []
                    if (
                      current &&
                      (part.type === "text" || part.type === "reasoning") &&
                      (current.type === "text" || current.type === "reasoning") &&
                      part.text.length === 0 &&
                      current.text.length > 0
                    ) {
                      return [current]
                    }
                    return [part]
                  })
                  parts.push(
                    ...currentParts.filter(
                      (part) => tracker.parts.has(part.id) && !parts.some((item) => item.id === part.id),
                    ),
                  )
                  draft.part[message.info.id] = parts
                }
                for (const message of removed) delete draft.part[message.id]
                draft.message[sessionID] = bucketMessages(visible)
                draft.session_diff[sessionID] = diffData
              }),
            )
            fullSyncedSessions.add(sessionID)
          })()
            .catch((error) => {
              throw error
            })
            .finally(() => {
              syncingSessions.delete(sessionID)
              hydratingSessions.delete(sessionID)
            })
          syncingSessions.set(sessionID, task)
          return abortable(task, signal)
        },
        async refreshSupervisor(sessionID: string) {
          try {
            const result = await sdk.client.session.supervisor(
              { sessionID },
              { throwOnError: true, signal: AbortSignal.timeout(10_000) },
            )
            const lists = refreshedSupervisorLists(
              unwrap(store.supervisor),
              sessionID,
              (result.data ?? []) as typeof store.supervisor[string],
            )
            // One update for all lists: every separate write made each reader of the rows run again.
            batch(() => {
              for (const [key, rows] of lists) setStore("supervisor", key, rows)
            })
          } catch (error) {
            warnPollFailure("supervisor refresh failed", error)
          }
        },
      },
      bootstrap,
      removePermissionOptimistic,
      removeQuestionOptimistic,
      // Workflow/supervisor helpers (server routes ported in  item-1)
      loadWorkflows(sessionID: string) {
        void sdk.client.workflow
          .list({ sessionID }, { throwOnError: true, signal: AbortSignal.timeout(10_000) })
          .then((x) => {
            const runs = (x.data ?? []) as Array<{
              runID: string
              sessionID: string
              name: string
              status: string
              currentPhase?: string
              succeeded: number
              failed: number
              running: number
              error?: string
            }>
            for (const run of runs) {
              if (!run.runID) continue
              setStore("workflow", run.runID, run)
            }
          })
          .catch((error) => {
            warnPollFailure("workflow list refresh failed", error)
          })
      },
      resumeWorkflow(runID: string) {
        return sdk.client.workflow
          .resume({ runID }, { throwOnError: true })
          .then((x) => x.data ?? { runID, resumed: false })
      },
      loadWorkflowTranscript(runID: string) {
        void sdk.client.workflow
          .transcript({ runID }, { throwOnError: true, signal: AbortSignal.timeout(10_000) })
          .then((x) => {
            const transcript = x.data?.transcript
            if (transcript) setStore("workflowTranscript", runID, transcript)
          })
          .catch((error) => {
            warnPollFailure("workflow transcript refresh failed", error)
          })
      },
      loadWorkflowStructure(runID: string) {
        void sdk.client.workflow
          .structure({ runID }, { throwOnError: true, signal: AbortSignal.timeout(10_000) })
          .then((x) => {
            const nodes = x.data?.nodes
            if (nodes) setStore("workflowStructure", runID, nodes as WorkflowNode[])
          })
          .catch((error) => {
            warnPollFailure("workflow structure refresh failed", error)
          })
      },
    }
    return result
  },
})
