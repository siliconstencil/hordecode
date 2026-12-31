import { JumpToEnd, whileTyping } from "./jump-to-end"
import { peerNoteView, hasOpenExchange, peerToolView, peerReply, peerUserView, peerPreview, peerWaiting, peerAnswered } from "./peer-view"
import {
  batch,
  createContext,
  createEffect,
  createMemo,
  createSignal,
  For,
  Match,
  on,
  onCleanup,
  onMount,
  Show,
  Switch,
  untrack,
  useContext,
} from "solid-js"
import path from "node:path"
import { mkdir, writeFile } from "node:fs/promises"

import { useRoute, useRouteData, useCurrentAgentID } from "../../context/route"
import { useProject } from "../../context/project"
import { selectMessages, useSync } from "../../context/sync"
import { dedupeSupervisors, supervisorRowsBySession } from "../../context/supervisor-rows"
import { useEvent } from "../../context/event"
import { SplitBorder } from "../../ui/border"
import { useTuiPaths, useTuiTerminalEnvironment } from "../../context/runtime"
import { Spinner } from "../../component/spinner"
import { storedVerdict } from "../../component/goal-verdict"
import { openSideQuestion } from "../../component/btw"
import { createSyntaxStyleMemo, generateSubtleSyntax, selectedForeground, useTheme } from "../../context/theme"
import { BoxRenderable, ScrollBoxRenderable, addDefaultParsers, TextAttributes, RGBA, MouseEvent, type KeyEvent, type Renderable } from "@opentui/core"
import type { CommandContext } from "@opentui/keymap"
import { Prompt, type PromptRef } from "../../component/prompt"
import type {
  AssistantMessage,
  CheckpointPart,
  Part,
  Provider,
  ToolPart,
  UserMessage,
  TextPart,
  ReasoningPart,
} from "@opencode-ai/sdk/v2"
import { useLocal } from "../../context/local"
import { Locale } from "../../util/locale"
import { webSearchProviderLabel } from "../../util/tool-display"
import { Dynamic, useRenderer, useTerminalDimensions, type JSX } from "@opentui/solid"
import { useSDK } from "../../context/sdk"
// Shared Ctrl+C and /exit intent (opencode 1.19.6 packages/tui/src/routes/session/index.tsx:1204-1225).
import { isCtrlCPress, useExitIntent } from "../../exit-intent"
import { useEditorContext } from "../../context/editor"
import { openEditor } from "../../editor"
import { useDialog } from "../../ui/dialog"
import { DialogAlert } from "../../ui/dialog-alert"
import { DialogTaskDetail, type TaskDetail } from "../../component/dialog-task-detail"
import { isOwnTool, ownToolChildSession, ownToolSummary } from "./own-tool-summary"
import { TodoItem } from "../../component/todo-item"
import { AdvisorNote } from "../../component/advisor-note"
import { DialogMessage } from "./dialog-message"
import type { PromptInfo } from "../../component/prompt/history"
import { DialogConfirm } from "../../ui/dialog-confirm"
import { DialogTimeline } from "./dialog-timeline"
import { DialogForkFromTimeline } from "./dialog-fork-from-timeline"
import { DialogSessionRename } from "../../component/dialog-session-rename"
import { Sidebar } from "./sidebar"
import { SubagentFooter } from "./subagent-footer.tsx"
import { DialogSubagent, navigateTarget } from "./dialog-subagent"
import { filterSupervisorList } from "../../feature-plugins/sidebar/supervisor"
import { classifySession, classifySessionListing, verifySessionRenderable } from "@opencode-ai/core/session/visibility"
import { isChildSessionView } from "./child-view"
import { childSidebarToast, systemSessionNote } from "./system-session"
import { filetype } from "../../util/filetype"
import { supervisorSyncActive, workflowPollActive } from "../../util/idle-timers"
import parsers from "../../parsers-config"
import { errorMessage } from "../../util/error"
import { Toast, useToast } from "../../ui/toast"
import { DialogSelect } from "../../ui/dialog-select"
import { useKV } from "../../context/kv.tsx"
import stripAnsi from "strip-ansi"
import { usePromptRef } from "../../context/prompt"
import { useEpilogue } from "../../context/epilogue"
import { normalizePath } from "../../util/path"
import { PermissionPrompt } from "./permission"
import { QuestionPrompt } from "./question"
import { UnansweredQuestionReminder } from "./unanswered-question"
import { RecapNote } from "./recap"
import { lastActivity, recapEligible, shouldRequestRecap } from "../../util/recap"
import { createRecapClock } from "../../util/recap-clock"
import { Footer } from "../session/footer"
import { isSupervisorToolRunning } from "./supervisor-tool-state"
import { isRateLimitMessage } from "@opencode-ai/core/session/rate-limit-message"
import { Identifier } from "@opencode-ai/core/id/id"
import { DialogExportOptions } from "../../ui/dialog-export-options"
import * as Model from "../../util/model"
import { formatTranscript } from "../../util/transcript"
import { sessionEpilogue } from "../../util/presentation"
import { setPreLayoutSiblingMargin } from "../../util/layout"
import { useTuiConfig } from "../../config"
import { useClipboard } from "../../context/clipboard"
import * as Selection from "../../util/selection"
import { nextThinkingMode, reasoningSummary, thinkingLabel, useThinkingMode, type ThinkingMode } from "../../context/thinking"
import { getScrollAcceleration } from "../../util/scroll"
import { collapseToolOutput } from "../../util/collapse-tool-output"
import { displayText, stripSystemReminderBlocks } from "../../util/strip-system-reminder"
import { usePluginRuntime } from "../../plugin/runtime"
import { WorkflowTree } from "../../component/workflow-tree"
import { getRevertDiffFiles } from "../../util/revert-diff"
import { OPENCODE_BASE_MODE, useBindings, useCommandShortcut, useOpencodeKeymap } from "../../keymap"
import { PathFormatterProvider, usePathFormatter } from "../../context/path-format"
import { LocationProvider } from "../../context/location"
import { findMatches, findParts, findPattern, findRanges, matchRow, sameFindMatch, type FindMatch } from "./find"
import { FindBar, HighlightText } from "./find-view"
import { interruptedByExit, recoverText } from "./recover"
import * as OpenElsewhere from "./open-elsewhere"
import { findRequest, setFindRequest } from "./find-request"
import { QUEUE_LEFT_TEXT, queuedMessages, queuedText, requestFailed, takeQueued } from "../../component/prompt/queued"

addDefaultParsers(parsers.parsers)

const sessionBindingCommands = [
  "session.rename",
  "session.timeline",
  "session.fork",
  "session.compact",
  "session.undo",
  "session.redo",
  "session.sidebar.toggle",
  "session.toggle.conceal",
  "session.toggle.timestamps",
  "session.toggle.thinking",
  "session.toggle.actions",
  "session.toggle.scrollbar",
  "session.toggle.generic_tool_output",
  "session.first",
  "session.last",
  "session.messages_last_user",
  "session.message.next",
  "session.message.previous",
  "messages.copy",
  "session.copy",
  "session.export",
  "session.child.first",
  "session.parent",
  "session.child.next",
  "session.child.previous",
] as const

const sessionGlobalBindingCommands = [
  "session.page.up",
  "session.page.down",
  "session.line.up",
  "session.line.down",
  "session.half.page.up",
  "session.half.page.down",
] as const

const sessionGlobalUnfocusedBindingCommands = ["session.first", "session.last"] as const

const context = createContext<{
  width: number
  sessionID: string
  conceal: () => boolean
  thinkingMode: () => ThinkingMode
  showThinking: () => boolean
  showTimestamps: () => boolean
  showDetails: () => boolean
  showGenericToolOutput: () => boolean
  userMessageIDs: () => ReadonlySet<string>
  diffWrapMode: () => "word" | "none"
  providers: () => ReadonlyMap<string, Provider>
  sync: ReturnType<typeof useSync>
  tui: ReturnType<typeof useTuiConfig>
  find: {
    pattern: () => RegExp | undefined
    current: () => FindMatch | undefined
  }
}>()

function use() {
  const ctx = useContext(context)
  if (!ctx) throw new Error("useContext must be used within a Session component")
  return ctx
}

// Where the "Go to parent session" command leads. A subagent runs in its own
// child session, so the real parent is the current session's parentID; dropping
// agentID alone only leaves the slice view and strands the viewer in that same
// child session. Kept module-scope so a test can pin every row of the table.
export function parentNavigateTarget(input: { sessionID: string; agentID?: string; parentID?: string }) {
  if (input.parentID) return { type: "session" as const, sessionID: input.parentID }
  if (input.agentID) return { type: "session" as const, sessionID: input.sessionID }
  return undefined
}

type ChildSession = { id: string; parentID?: string | null }

/**
 * Child-cycle neighbours, ported verbatim from opencode
 * routes/session/index.tsx:207-213 (`children`) and :442-456
 * (`moveFirstChild`/`moveChild`). Used when the view carries no agentID -- a
 * subagent's own child session -- where the supervisor registry has no
 * row for the current session and index lookups would resolve to -1.
 */
// Child cycle also skips runtime-spawned hosts (writer), MiMo 0.1.11 index.tsx:207-213.
export function childSessions(
  sessions: readonly ChildSession[],
  current: ChildSession | undefined,
  isVisible: (session: ChildSession) => boolean = () => true,
) {
  const parentID = current?.parentID ?? current?.id
  return sessions
    .filter((x) => x.parentID === parentID || x.id === parentID)
    .filter(isVisible)
    .toSorted((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
}

export function firstChildTarget(
  sessions: readonly ChildSession[],
  current: ChildSession | undefined,
  isVisible: (session: ChildSession) => boolean = () => true,
) {
  const children = childSessions(sessions, current, isVisible)
  if (children.length === 1) return undefined
  return children.find((x) => !!x.parentID)?.id
}

export function childCycleTarget(
  sessions: readonly ChildSession[],
  current: ChildSession | undefined,
  direction: number,
  isVisible: (session: ChildSession) => boolean = () => true,
) {
  const children = childSessions(sessions, current, isVisible)
  if (children.length === 1) return undefined
  const kids = children.filter((x) => !!x.parentID)
  // opencode subtracts the direction (`findIndex(...) - direction`); the arrow
  // mapping in config/keybind.ts is unchanged, so keep its arithmetic as-is.
  const index = kids.findIndex((x) => x.id === current?.id) - direction
  if (index >= kids.length) return kids[0]?.id
  if (index < 0) return kids[kids.length - 1]?.id
  return kids[index]?.id
}

// Bounded session open with cleanup abort (opencode 1.19.6 packages/tui/src/routes/session/index.tsx:288,311).
export const SESSION_OPEN_TIMEOUT_MS = 10_000
const SESSION_OPEN_RETRY_MS = [500, 1_500]
class SessionOpenTimeout extends Error {}

export async function withSessionTimeout<T>(promise: Promise<T>, sessionID: string, signal: AbortSignal): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  let onAbort: (() => void) | undefined
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(
          () => reject(new SessionOpenTimeout(`Session ${sessionID} failed to load: timed out after ${SESSION_OPEN_TIMEOUT_MS / 1000}s`)),
          SESSION_OPEN_TIMEOUT_MS,
        )
        onAbort = () => reject(new Error("Session open aborted"))
        if (signal.aborted) onAbort()
        else signal.addEventListener("abort", onAbort, { once: true })
      }),
    ])
  } finally {
    if (timer) clearTimeout(timer)
    if (onAbort) signal.removeEventListener("abort", onAbort)
  }
}

export type SessionOpenDeps = {
  sessionID: string
  signal: AbortSignal
  previousWorkspace: string | undefined
  getSession: (signal: AbortSignal) => Promise<{
    data?: { id?: string; parentID?: string | null; workspaceID?: string; directory?: string } | undefined
  }>
  getSupervisors: (
    sessionID: string,
    signal: AbortSignal,
  ) => Promise<readonly { mode: string; agent: string }[]>
  setWorkspace: (workspaceID: string | undefined) => void
  bootstrap: () => Promise<unknown>
  reconnectEditor: (directory: string | undefined) => void
  syncSession: (signal: AbortSignal) => Promise<unknown>
  onLoaded: () => void
  onMissing: () => void
  onUnrenderable: (reason: string) => void
  onError: (error: unknown) => void
}

export async function openSession(deps: SessionOpenDeps) {
  try {
    const result = await withSessionTimeout(deps.getSession(deps.signal), deps.sessionID, deps.signal)
    if (deps.signal.aborted) return
    if (!result.data) {
      deps.onMissing()
      return
    }
    // MiMo 0.1.11 routes/session/index.tsx:262-291 refuses runtime-spawned hosts before sync.
    const verdict = await verifySessionRenderable(
      { id: result.data.id ?? deps.sessionID, parentID: result.data.parentID },
      (id) => deps.getSupervisors(id, deps.signal),
    )
    if (deps.signal.aborted) return
    if (!verdict.renderable) {
      deps.onUnrenderable(verdict.reason)
      return
    }

    if (result.data.workspaceID !== deps.previousWorkspace) {
      deps.setWorkspace(result.data.workspaceID)

      // Sync all the data for this workspace. Note that this
      // workspace may not exist anymore which is why this is not
      // fatal. If it doesn't we still want to show the session
      // (which will be non-interactive). Bounded with a timeout so a
      // stuck bootstrap call (hang, not throw) can't block session
      // open indefinitely — this was silently freezing the session
      // view on cold start with zero error surfaced.
      try {
        await Promise.race([
          deps.bootstrap(),
          new Promise((_resolve, reject) =>
            setTimeout(() => reject(new Error("workspace re-bootstrap timed out after 5s")), 5000),
          ),
        ])
      } catch (error) {
        console.error("[session-open] workspace re-bootstrap failed or timed out", error)
      }
    }
    if (deps.signal.aborted) return
    deps.reconnectEditor(result.data.directory)
    // A busy moment (one failed answer) must not throw the user out of the session. A timeout is not tried again: it
    // has already waited its ten seconds.
    for (const wait of [...SESSION_OPEN_RETRY_MS, undefined]) {
      try {
        await withSessionTimeout(deps.syncSession(deps.signal), deps.sessionID, deps.signal)
        break
      } catch (error) {
        if (wait === undefined || deps.signal.aborted || error instanceof SessionOpenTimeout) throw error
        await new Promise((resolve) => setTimeout(resolve, wait))
        if (deps.signal.aborted) return
      }
    }
    if (deps.signal.aborted) return
    deps.onLoaded()
  } catch (error) {
    if (deps.signal.aborted) return
    deps.onError(error)
  }
}

export function Session() {
  const setEpilogue = useEpilogue()
  const clipboard = useClipboard()
  const writeExport = async (file: string, content: string) => {
    await mkdir(path.dirname(file), { recursive: true })
    await writeFile(file, content)
  }
  const pluginRuntime = usePluginRuntime()
  const route = useRouteData("session")
  const { navigate } = useRoute()
  const sync = useSync()
  const sdk = useSDK()
  const event = useEvent()
  const project = useProject()
  const paths = useTuiPaths()
  const tuiConfig = useTuiConfig()
  const kv = useKV()
  const { theme } = useTheme()
  const promptRef = usePromptRef()
  const session = createMemo(() => sync.session.get(route.sessionID))
  const location = createMemo(() => {
    const current = session()
    return current ? { directory: current.directory, workspaceID: current.workspaceID } : undefined
  })

  createEffect(() => {
    const title = Locale.truncate(session()?.title ?? "", 50)
    setEpilogue(sessionEpilogue({ title, sessionID: session()?.id }))
  })
  onCleanup(() => setEpilogue())
  const supervisorRows = createMemo(() => supervisorRowsBySession(sync.data.supervisor))
  const visibleSession = (session: { id: string; parentID?: string | null }) =>
    classifySession(
      session,
      supervisorRows()(session.id).map((row) => ({
        mode: row.mode ?? "",
        agent: row.agent ?? "",
      })),
    ).renderable
  const children = createMemo(() => childSessions(sync.data.session, session(), visibleSession))
  const messages = createMemo(() => selectMessages(sync.data.message[route.sessionID], route.agentID ?? "main", route.sessionID))
  const messagesBeforeRevert = () => {
    const messageID = session()?.revert?.messageID
    if (!messageID) return messages()
    const index = messages().findIndex((message) => message.id === messageID)
    return index === -1 ? messages() : messages().slice(0, index)
  }
  const foregroundTasks = createMemo(() =>
    messages().flatMap((message) =>
      (sync.data.part[message.id] ?? []).filter(
        (part): part is ToolPart =>
          part.type === "tool" &&
          part.tool === "supervisor" &&
          part.state.status === "running" &&
          part.state.metadata?.background !== true,
      ),
    ),
  )
  const userMessageIDs = createMemo(
    () =>
      new Set(
        messages()
          .filter((message) => message.role === "user")
          .map((message) => message.id),
      ),
  )
  const permissions = createMemo(() => {
    // Hordecode-own (peer visibility): another session's request is answered where its target is on screen.
    if (session()?.parentID)
      return (sync.data.permission[route.sessionID] ?? []).filter((item) => item.permission === "peer_inbound")
    return children().flatMap((x) => sync.data.permission[x.id] ?? [])
  })
  const questions = createMemo(() => {
    if (session()?.parentID) return []
    return children().flatMap((x) => sync.data.question[x.id] ?? [])
  })
  const currentAgentID = useCurrentAgentID()
  // Hordecode: an automatic memory-curator session (dream/distill, or a checkpoint writer) opened from
  // the System group is shown read-only: no composer, one note instead. The API is unchanged; MiMo v0.1.11
  // runs these curators as runtime-spawned sessions with no human turn (agent/config.ts SYSTEM_SPAWNED_AGENT_TYPES).
  const newSessionShortcut = useCommandShortcut("session.new")
  const sessionListShortcut = useCommandShortcut("session.list")
  const paletteShortcut = useCommandShortcut("command.palette.show")
  const parentShortcut = useCommandShortcut("session.parent")
  const curator = createMemo(() =>
    systemSessionNote(session()?.agent, {
      newSession: newSessionShortcut(),
      sessionList: sessionListShortcut(),
      palette: paletteShortcut(),
    }),
  )
  const visible = createMemo(
    () =>
      !session()?.parentID &&
      !curator() &&
      currentAgentID() === "main" &&
      permissions().length === 0 &&
      questions().length === 0,
  )
  const disabled = createMemo(() => permissions().length > 0 || questions().length > 0)

  const pending = createMemo(() => {
    const completed = messages().findLastIndex((message) => message.role === "assistant" && message.time.completed)
    const pending = messages().findLastIndex(
      (message, index) => index > completed && message.role === "assistant" && !message.time.completed,
    )
    return pending === -1 ? undefined : pending
  })

  // Hordecode (component/prompt/queued.ts): Send now / Stop and edit for a queued prompt.
  const handleQueued = async (action: "send" | "edit") => {
    const sessionID = route.sessionID
    const first = queuedMessages(messages())[0] as
      | { agent?: string; model?: { providerID: string; modelID: string }; variant?: string }
      | undefined
    const taken = await takeQueued({
      client: sdk.client,
      sessionID,
      messages: () => messages(),
      parts: (id) => (sync.data.part[id] ?? []) as Parameters<typeof queuedText>[1] extends (id: string) => infer R ? R : never,
      idle: () => (sync.data.session_status?.[sessionID]?.type ?? "idle") === "idle",
    })
    if (taken && taken.left > 0) toast.show({ message: QUEUE_LEFT_TEXT, variant: "warning" })
    if (!taken?.text) return
    const content = { input: taken.text, parts: taken.parts as PromptInfo["parts"] }
    const giveBack = () => (prompt?.prepend ? prompt.prepend(content) : prompt?.set(content))
    if (action === "edit") {
      giveBack()
      prompt?.focus()
      return
    }
    // The queued message is already deleted, so a refused send must hand it back.
    const sent = await sdk.client.session
      .promptAsync({
        sessionID,
        agent: first?.agent,
        model: first?.model,
        variant: first?.variant,
        parts: [{ type: "text", text: taken.text }, ...content.parts],
      })
      .catch((error: unknown) => ({ error }))
    if (!requestFailed(sent)) return
    giveBack()
    toast.show({ message: "The message was not sent. It is back in the prompt.", variant: "error" })
  }

  const lastAssistant = createMemo(() => {
    return messages().findLast((x) => x.role === "assistant")
  })
  // Hordecode-own /recover (recover.ts): the last turn was cut off by a process exit.
  const interrupted = createMemo(() => interruptedByExit(messages() as Parameters<typeof interruptedByExit>[0]))
  // A small line while a peer message from this session waits for an answer.
  const [waitTick, setWaitTick] = createSignal(Date.now())
  const waitTimer = setInterval(() => setWaitTick(Date.now()), 15_000)
  onCleanup(() => clearInterval(waitTimer))
  const waitingLine = createMemo(() => {
    const list = peerWaiting(
      messages().map((message) => ({ time: message.time.created, parts: sync.data.part[message.id] ?? [] })),
      waitTick(),
    )
    if (list.length === 0) return undefined
    const minutes = (since: number) => Math.max(0, Math.round((waitTick() - since) / 60_000))
    return list.map((item) => `No reply yet from @${item.name} (sent ${minutes(item.since)}m ago)`).join(" · ")
  })
  const [dismissed, setDismissed] = createSignal(new Set<string>())
  const answeredLine = createMemo(() =>
    peerAnswered(
      messages().map((message) => ({ id: message.id, time: message.time.created, parts: sync.data.part[message.id] ?? [] })),
      waitTick(),
    ).filter((item) => !dismissed().has(item.messageID)),
  )
  const jumpAnswered = (messageID: string) => {
    setDismissed((set) => new Set([...set, messageID]))
    const node = scroll?.findDescendantById(messageID)
    if (node) scroll.scrollBy(node.y - scroll.y - 1)
  }
  // Warn while the same session is open in another live window.
  const [elsewhere, setElsewhere] = createSignal<number[]>([])
  createEffect(
    on(
      () => route.sessionID,
      (sessionID) => {
        OpenElsewhere.mark(sessionID)
        const check = () => {
          const next = OpenElsewhere.others(sessionID)
          if (next.join(",") !== elsewhere().join(",")) setElsewhere(next)
        }
        check()
        const timer = setInterval(check, OpenElsewhere.POLL_MS)
        onCleanup(() => {
          clearInterval(timer)
          OpenElsewhere.clear(sessionID)
        })
      },
    ),
  )

  // Local return recap note triggered once per idle gap; the stored ignored part is the cache
  // (no upstream equivalent in opencode 1.19.6 or MiMo 0.1.11/0.1.12).
  const lastActivityAt = createMemo(() => lastActivity(messages(), session()?.time.updated ?? 0))
  let recapRequest: { sessionID: string; lastActivity: number } | undefined
  // Hordecode: nothing reactive changes while the user is away, so a timer at lastActivity + gap (and a
  // terminal focus-in) bumps recapClock to re-run the check on an idle open screen. One timer per
  // activity value, cleared on change/cleanup; no polling.
  const recapWake = createRecapClock(lastActivityAt)
  {
    const recapRenderer = useRenderer()
    recapRenderer.on("focus", recapWake.wake)
    onCleanup(() => recapRenderer.off("focus", recapWake.wake))
  }
  createEffect(() => {
    recapWake.clock()
    const current = session()
    if (!current) return
    const status = sync.session.status(route.sessionID)
    const eventStatus = sync.data.session_status?.[route.sessionID]?.type
    const activity = lastActivityAt()
    const eligible = recapEligible({
      enabled: tuiConfig.recap.enabled,
      isRoot: !current.parentID && !route.agentID && classifySessionListing(current).renderable,
      isMainAgent: currentAgentID() === "main",
      working: status !== "idle" || eventStatus === "busy" || eventStatus === "retry",
      pendingAssistant: pending() !== undefined,
      lastActivity: activity,
      now: Date.now(),
    })
    if (!eligible) return
    const parts = messages().flatMap((message) => sync.data.part[message.id] ?? [])
    if (!shouldRequestRecap({ eligible, parts, activity, sessionID: route.sessionID, lastRequest: recapRequest })) return
    recapRequest = { sessionID: route.sessionID, lastActivity: activity }
    void sdk.client.session.recap({ sessionID: route.sessionID }).catch(() => undefined)
  })

  const dimensions = useTerminalDimensions()
  const [sidebar, setSidebar] = kv.signal<"auto" | "hide">("sidebar", "auto")
  const [sidebarOpen, setSidebarOpen] = createSignal(false)
  const [conceal, setConceal] = createSignal(true)
  const [findOpen, setFindOpen] = createSignal(false)
  const [findQuery, setFindQuery] = createSignal("")
  const [findSelected, setFindSelected] = createSignal<FindMatch>()
  const thinking = useThinkingMode()
  const thinkingMode = thinking.mode
  const showThinking = createMemo(() => true)
  const [timestamps, setTimestamps] = kv.signal<"hide" | "show">("timestamps", "hide")
  const [showDetails, setShowDetails] = kv.signal("tool_details_visibility", true)
  const [showAssistantMetadata, _setShowAssistantMetadata] = kv.signal("assistant_metadata_visibility", true)
  const [showScrollbar, setShowScrollbar] = kv.signal("scrollbar_visible", false)
  const [scrolling, setScrolling] = createSignal(false)
  let scrollHideTimer: ReturnType<typeof setTimeout> | undefined
  const scrollbarVisible = createMemo(() => showScrollbar() || scrolling())
  const onWheel = (evt: MouseEvent) => {
    if (evt.type !== "scroll") return
    setScrolling(true)
    if (scrollHideTimer) clearTimeout(scrollHideTimer)
    scrollHideTimer = setTimeout(() => setScrolling(false), 1000)
  }
  onCleanup(() => {
    if (scrollHideTimer) clearTimeout(scrollHideTimer)
  })
  const [diffWrapMode] = kv.signal<"word" | "none">("diff_wrap_mode", "word")
  const [_animationsEnabled, _setAnimationsEnabled] = kv.signal("animations_enabled", true)
  const [showGenericToolOutput, setShowGenericToolOutput] = kv.signal("generic_tool_output_visibility", false)

  const wide = createMemo(() => dimensions().width > 120)
  const sidebarVisible = createMemo(() => {
    if (session()?.parentID) return false
    if (sidebarOpen()) return true
    if (sidebar() === "auto" && wide()) return true
    return false
  })
  const showTimestamps = createMemo(() => timestamps() === "show")
  const contentWidth = createMemo(() => dimensions().width - (sidebarVisible() ? 42 : 0) - 4)
  const providers = createMemo(() => Model.index(sync.data.provider))

  const scrollAcceleration = createMemo(() => getScrollAcceleration(tuiConfig))
  const toast = useToast()
  const exitIntent = useExitIntent()
  const editor = useEditorContext()

  // Periodic supervisor reconciliation: re-fetch every 15s, but only while a turn runs or a supervisor row is live.
  createEffect(() => {
    const sessionID = route.sessionID
    if (
      !supervisorSyncActive({
        sessionStatus: sync.data.session_status[sessionID]?.type,
        supervisors: sync.data.supervisor[sessionID] ?? [],
      })
    )
      return
    let polls = 0
    const supervisorInterval = setInterval(() => {
      polls += 1
      if (polls > 240) {
        clearInterval(supervisorInterval)
        console.warn(`supervisor polling stopped after 240 attempts for ${sessionID}`)
        try {
          toast.show({ variant: "error", message: "Supervisor status sync stopped after the polling limit", duration: 6000 })
        } catch {}
        return
      }
      void sync.session.refreshSupervisor(sessionID)
    }, 15_000)
    onCleanup(() => clearInterval(supervisorInterval))
  })

  createEffect(() => {
    const sessionID = route.sessionID
    const ctrl = new AbortController()
    onCleanup(() => ctrl.abort())
    const previousWorkspace = untrack(() => project.workspace.current())
    void openSession({
      sessionID,
      signal: ctrl.signal,
      previousWorkspace,
      getSession: (signal) => sdk.client.session.get({ sessionID }, { throwOnError: true, signal }),
      getSupervisors: (id, signal) =>
        sdk.client.session.supervisor({ sessionID: id }, { throwOnError: true, signal }).then((result) =>
          (result.data ?? []).map((row) => ({ mode: row.mode, agent: row.agent })),
        ),
      setWorkspace: (workspaceID) => project.workspace.set(workspaceID),
      bootstrap: () => sync.bootstrap({ fatal: false }),
      reconnectEditor: (directory) => editor.reconnect(directory),
      syncSession: (signal) => sync.session.sync(sessionID, signal),
      onLoaded: () => {
        if (route.sessionID === sessionID && scroll) scroll.scrollBy(100_000)
      },
      onMissing: () => {
        toast.show({
          message: `Session not found: ${sessionID}`,
          variant: "error",
          duration: 5000,
        })
        navigate({ type: "home" })
      },
      onUnrenderable: (reason) => {
        toast.show({
          message: `Cannot open session: ${reason}`,
          variant: "error",
          duration: 5000,
        })
        navigate({ type: "home" })
      },
      onError: (error) => {
        if (ctrl.signal.aborted || route.sessionID !== sessionID) return
        toast.show({
          message: errorMessage(error),
          variant: "error",
          // Long enough to read a file path and what to do with it.
          duration: 15_000,
        })
        navigate({ type: "home" })
      },
    })
  })

  let lastSwitch: string | undefined = undefined
  event.on("message.part.updated", (evt) => {
    const part = evt.properties.part
    if (part.type !== "tool") return
    if (part.sessionID !== route.sessionID) return
    if (part.state.status !== "completed") return
    if (part.id === lastSwitch) return

    if (part.tool === "plan_exit") {
      local.agent.set("build")
      lastSwitch = part.id
    } else if (part.tool === "plan_enter") {
      local.agent.set("plan")
      lastSwitch = part.id
    }
  })

  let seeded = false
  let scroll: ScrollBoxRenderable
  const [scrollRef, setScrollRef] = createSignal<ScrollBoxRenderable>()
  let prompt: PromptRef | undefined
  const bind = (r: PromptRef | undefined) => {
    prompt = r
    promptRef.set(r)
    if (seeded || !route.prompt || !r) return
    seeded = true
    r.set(route.prompt)
  }
  const keymap = useOpencodeKeymap()
  const dialog = useDialog()
  const renderer = useRenderer()


  // Helper: Find next visible message boundary in direction
  const findNextVisibleMessage = (direction: "next" | "prev"): string | null => {
    const children = scroll.getChildren()
    const messagesList = messages()
    const scrollTop = scroll.y

    // Get visible messages sorted by position, filtering for valid non-synthetic, non-ignored content
    const visibleMessages = children
      .filter((c) => {
        if (!c.id) return false
        const message = messagesList.find((m) => m.id === c.id)
        if (!message) return false

        // Check if message has valid non-synthetic, non-ignored text parts
        const parts = sync.data.part[message.id]
        if (!parts || !Array.isArray(parts)) return false

        return parts.some((part) => part && part.type === "text" && !part.synthetic && !part.ignored)
      })
      .sort((a, b) => a.y - b.y)

    if (visibleMessages.length === 0) return null

    if (direction === "next") {
      // Find first message below current position
      return visibleMessages.find((c) => c.y > scrollTop + 10)?.id ?? null
    }
    // Find last message above current position
    return [...visibleMessages].reverse().find((c) => c.y < scrollTop - 10)?.id ?? null
  }

  // Helper: Scroll to message in direction or fallback to page scroll
  const scrollToMessage = (direction: "next" | "prev", dialog: ReturnType<typeof useDialog>) => {
    const targetID = findNextVisibleMessage(direction)

    if (!targetID) {
      scroll.scrollBy(direction === "next" ? scroll.height : -scroll.height)
      dialog.clear()
      return
    }

    const child = scroll.getChildren().find((c) => c.id === targetID)
    if (child) scroll.scrollBy(child.y - scroll.y - 1)
    dialog.clear()
  }

  function toBottom() {
    setTimeout(() => {
      if (!scroll || scroll.isDestroyed) return
      scroll.scrollTo(scroll.scrollHeight)
    }, 50)
  }

  const local = useLocal()

  function enterChild(sessionID: string) {
    navigate({
      type: "session",
      sessionID,
    })
    const status = sync.data.session_status[sessionID]
    if (status?.type === "retry") void DialogAlert.show(dialog, "Retry Error", status.message)
  }

  function moveFirstChild() {
    // No agentID: standing in a subagent's own child session. Walk the
    // session tree and navigate agentID-less, as opencode
    // routes/session/index.tsx:442-446 does; the registry path below only applies
    // inside an agentID slice view.
    if (
      !route.agentID ||
      isChildSessionView(session(), route.agentID, dedupeSupervisors(Object.values(sync.data.supervisor).flat()))
    ) {
      const child = firstChildTarget(sync.data.session, session(), visibleSession)
      if (child) enterChild(child)
      return
    }
    const list = filterSupervisorList(
      dedupeSupervisors(Object.values(sync.data.supervisor).flat()),
      route.sessionID,
      { get: (id) => sync.session.get(id) },
    )
      .filter((a) => a.mode === "subagent")
      .toSorted((a, b) => (a.time_created ?? 0) - (b.time_created ?? 0))
    if (list.length === 0) {
      dialog.replace(() => <DialogSubagent sessionID={route.sessionID} />)
      return
    }
    const target = navigateTarget(list[0], route.sessionID, route)
    if (target) navigate(target)
  }

  function moveChild(direction: number) {
    // Same split as moveFirstChild: opencode routes/session/index.tsx:448-456
    // cycles sibling child sessions when the view carries no agentID.
    if (
      !route.agentID ||
      isChildSessionView(session(), route.agentID, dedupeSupervisors(Object.values(sync.data.supervisor).flat()))
    ) {
      const child = childCycleTarget(sync.data.session, session(), direction, visibleSession)
      if (child) enterChild(child)
      return
    }
    const list = filterSupervisorList(
      dedupeSupervisors(Object.values(sync.data.supervisor).flat()),
      route.sessionID,
      { get: (id) => sync.session.get(id) },
    )
      .filter((a) => a.mode === "subagent")
      .toSorted((a, b) => (a.time_created ?? 0) - (b.time_created ?? 0))
    if (list.length === 0) return
    const cur = route.agentID
    const idx = list.findIndex((a) => a.supervisor_id === cur)
    const next = idx === -1 ? (direction === 1 ? 0 : list.length - 1) : (idx + direction + list.length) % list.length
    const target = list[next]
    if (!target) return
    const nav = navigateTarget(target, route.sessionID, route)
    if (nav) navigate(nav)
  }

  function childSessionHandler(func: () => void) {
    return () => {
      if (dialog.stack.length > 0) return
      const isSubagentView =
        !!route.agentID &&
        filterSupervisorList(
          dedupeSupervisors(Object.values(sync.data.supervisor).flat()),
          route.sessionID,
          { get: (id) => sync.session.get(id) },
        ).some((a) => a.supervisor_id === route.agentID)
      const isChildSession = !!session()?.parentID
      if (!isSubagentView && !isChildSession) return
      func()
    }
  }

  const sessionCommandList = createMemo(() => [
    {
      title: "Rename session",
      value: "session.rename",
      keybind: "session_rename",
      category: "Session",
      slash: {
        name: "rename",
      },
      run: () => {
        dialog.replace(() => <DialogSessionRename session={route.sessionID} />)
      },
    },
    {
      title: "Jump to message",
      value: "session.timeline",
      keybind: "session_timeline",
      category: "Session",
      slash: {
        name: "timeline",
      },
      run: () => {
        dialog.replace(() => (
          <DialogTimeline
            onMove={(messageID) => {
              const child = scroll.getChildren().find((child) => {
                return child.id === messageID
              })
              if (child) scroll.scrollBy(child.y - scroll.y - 1)
            }}
            sessionID={route.sessionID}
            setPrompt={(promptInfo) => prompt?.set(promptInfo)}
          />
        ))
      },
    },
    {
      title: "Continue interrupted turn",
      value: "session.recover",
      category: "Session",
      suggested: interrupted(),
      slash: {
        name: "recover",
      },
      run: () => {
        dialog.clear()
        if (!interrupted()) {
          toast.show({ message: "No turn was interrupted by a restart.", variant: "info" })
          return
        }
        void sdk.client.session
          .promptAsync({
            sessionID: route.sessionID,
            // Continue in the interrupted turn's own mode and model, not the default agent.
            ...(() => {
              const user = messages().findLast((m) => m.role === "user") as
                | { agent?: string; model?: { providerID: string; modelID: string }; variant?: string }
                | undefined
              return { agent: user?.agent, model: user?.model, variant: user?.variant }
            })(),
            parts: [{ type: "text", text: recoverText((sync.data.part[lastAssistant()?.id ?? ""] ?? []) as Parameters<typeof recoverText>[0]) }],
          })
          .catch((error) => toast.error(error))
      },
    },
    {
      title: "Find in session",
      value: "session.find",
      category: "Session",
      slash: {
        name: "find",
      },
      run: () => {
        dialog.clear()
        const requested = findRequest()
        setFindRequest(undefined)
        batch(() => {
          setFindOpen(true)
          if (requested) {
            setFindQuery(requested)
            setFindSelected(undefined)
          } else if (!findQuery()) setFindSelected(undefined)
        })
      },
    },
    {
      title: "Fork session",
      value: "session.fork",
      keybind: "session_fork",
      category: "Session",
      slash: {
        name: "fork",
      },
      run: () => {
        dialog.replace(() => (
          <DialogForkFromTimeline
            onMove={(messageID) => {
              if (!messageID) return
              const child = scroll.getChildren().find((child) => {
                return child.id === messageID
              })
              if (child) scroll.scrollBy(child.y - scroll.y - 1)
            }}
            sessionID={route.sessionID}
          />
        ))
      },
    },
    // BTW: palette command and `/btw` slash, same surface as MiMo 0.1.16
    // packages/cli/src/cli/cmd/tui/routes/session/index.tsx:694-745.
    {
      title: "Ask a side question",
      description: "Ask the current session a question without disrupting it",
      value: "session.ask",
      category: "Session",
      slash: {
        name: "btw",
      },
      run: () => {
        const selectedModel = local.model.current()
        void openSideQuestion({
          dialog,
          client: sdk.client,
          sessionID: route.sessionID,
          model: selectedModel
            ? { providerID: selectedModel.providerID, modelID: selectedModel.modelID }
            : undefined,
          busyText: "Thinking...",
          placeholder: "Ask a side question...",
          onError: (message) => toast.show({ message, variant: "error" }),
          onStart: () => toast.show({ message: "/btw: answering in the background; keep working", variant: "info" }),
        })
      },
    },
    {
      title: "Compact session",
      value: "session.compact",
      keybind: "session_compact",
      category: "Session",
      slash: {
        name: "compact",
        aliases: ["summarize"],
      },
      run: () => {
        const selectedModel = local.model.current()
        if (!selectedModel) {
          toast.show({
            variant: "warning",
            message: "Connect a provider to summarize this session",
            duration: 3000,
          })
          return
        }
        void sdk.client.session.summarize({
          sessionID: route.sessionID,
          modelID: selectedModel.modelID,
          providerID: selectedModel.providerID,
        })
        dialog.clear()
      },
    },
    {
      title: "Undo previous message",
      value: "session.undo",
      keybind: "messages_undo",
      category: "Session",
      slash: {
        name: "undo",
      },
      run: async () => {
        const status = sync.data.session_status?.[route.sessionID]
        if (status?.type !== "idle") await sdk.client.session.abort({ sessionID: route.sessionID }).catch(() => {})
        const message = messagesBeforeRevert().findLast((item) => item.role === "user")
        if (!message) return
        void sdk.client.session
          .revert({
            sessionID: route.sessionID,
            messageID: message.id,
          })
          .then(() => {
            toBottom()
          })
        const parts = sync.data.part[message.id]
        prompt?.set(
          parts.reduce(
            (agg, part) => {
              if (part.type === "text") {
                if (!part.synthetic) agg.input += part.text
              }
              if (part.type === "file") agg.parts.push(part)
              return agg
            },
            { input: "", parts: [] as PromptInfo["parts"] },
          ),
        )
        dialog.clear()
      },
    },
    {
      title: "Redo",
      value: "session.redo",
      keybind: "messages_redo",
      category: "Session",
      enabled: !!session()?.revert?.messageID,
      slash: {
        name: "redo",
      },
      run: () => {
        dialog.clear()
        const messageID = session()?.revert?.messageID
        if (!messageID) return
        const message = messages().find((x) => x.role === "user" && x.id > messageID)
        if (!message) {
          void sdk.client.session.unrevert({
            sessionID: route.sessionID,
          })
          prompt?.set({ input: "", parts: [] })
          return
        }
        void sdk.client.session.revert({
          sessionID: route.sessionID,
          messageID: message.id,
        })
      },
    },
    {
      title: sidebarVisible() ? "Hide sidebar" : "Show sidebar",
      value: "session.sidebar.toggle",
      keybind: "sidebar_toggle",
      category: "Session",
      run: () => {
        // Hordecode: a child session never shows the sidebar (upstream behavior); say so instead of a silent no-op.
        if (session()?.parentID) {
          toast.show({ message: childSidebarToast(parentShortcut()), variant: "info" })
          dialog.clear()
          return
        }
        batch(() => {
          const isVisible = sidebarVisible()
          setSidebar(() => (isVisible ? "hide" : "auto"))
          setSidebarOpen(!isVisible)
        })
        dialog.clear()
      },
    },
    {
      title: conceal() ? "Disable code concealment" : "Enable code concealment",
      value: "session.toggle.conceal",
      keybind: "messages_toggle_conceal",
      category: "Session",
      run: () => {
        setConceal((prev) => !prev)
        dialog.clear()
      },
    },
    {
      title: showTimestamps() ? "Hide timestamps" : "Show timestamps",
      value: "session.toggle.timestamps",
      category: "Session",
      slash: {
        name: "timestamps",
        aliases: ["toggle-timestamps"],
      },
      run: () => {
        setTimestamps((prev) => (prev === "show" ? "hide" : "show"))
        dialog.clear()
      },
    },
    {
      title: (() => {
        const next = nextThinkingMode(thinkingMode())
        if (next === "hide") return "Collapse thinking"
        return "Expand thinking"
      })(),
      value: "session.toggle.thinking",
      keybind: "display_thinking",
      category: "Session",
      slash: {
        name: "thinking",
        aliases: ["toggle-thinking"],
      },
      run: () => {
        thinking.set(nextThinkingMode(thinkingMode()))
        dialog.clear()
      },
    },
    {
      title: showDetails() ? "Hide tool details" : "Show tool details",
      value: "session.toggle.actions",
      keybind: "tool_details",
      category: "Session",
      run: () => {
        setShowDetails((prev) => !prev)
        dialog.clear()
      },
    },
    {
      title: "Toggle session scrollbar",
      value: "session.toggle.scrollbar",
      keybind: "scrollbar_toggle",
      category: "Session",
      run: () => {
        setShowScrollbar((prev) => !prev)
        dialog.clear()
      },
    },
    {
      title: showGenericToolOutput() ? "Hide generic tool output" : "Show generic tool output",
      value: "session.toggle.generic_tool_output",
      category: "Session",
      run: () => {
        setShowGenericToolOutput((prev) => !prev)
        dialog.clear()
      },
    },
    {
      title: "Page up",
      value: "session.page.up",
      keybind: "messages_page_up",
      category: "Session",
      hidden: true,
      run: () => {
        scroll.scrollBy(-scroll.height / 2)
        dialog.clear()
      },
    },
    {
      title: "Page down",
      value: "session.page.down",
      keybind: "messages_page_down",
      category: "Session",
      hidden: true,
      run: () => {
        scroll.scrollBy(scroll.height / 2)
        dialog.clear()
      },
    },
    {
      title: "Line up",
      value: "session.line.up",
      keybind: "messages_line_up",
      category: "Session",
      hidden: true,
      run: () => {
        scroll.scrollBy(-1)
        dialog.clear()
      },
    },
    {
      title: "Line down",
      value: "session.line.down",
      keybind: "messages_line_down",
      category: "Session",
      hidden: true,
      run: () => {
        scroll.scrollBy(1)
        dialog.clear()
      },
    },
    {
      title: "Half page up",
      value: "session.half.page.up",
      keybind: "messages_half_page_up",
      category: "Session",
      hidden: true,
      run: () => {
        scroll.scrollBy(-scroll.height / 4)
        dialog.clear()
      },
    },
    {
      title: "Half page down",
      value: "session.half.page.down",
      keybind: "messages_half_page_down",
      category: "Session",
      hidden: true,
      run: () => {
        scroll.scrollBy(scroll.height / 4)
        dialog.clear()
      },
    },
    {
      title: "First message",
      value: "session.first",
      keybind: "messages_first",
      category: "Session",
      hidden: true,
      run: () => {
        scroll.scrollTo(0)
        dialog.clear()
      },
    },
    {
      title: "Last message",
      value: "session.last",
      keybind: "messages_last",
      category: "Session",
      hidden: true,
      run: () => {
        scroll.scrollTo(scroll.scrollHeight)
        dialog.clear()
      },
    },
    {
      title: "Jump to last user message",
      value: "session.messages_last_user",
      keybind: "messages_last_user",
      category: "Session",
      hidden: true,
      run: () => {
        const messages = selectMessages(sync.data.message[route.sessionID], route.agentID ?? "main", route.sessionID)
        if (!messages || !messages.length) return

        // Find the most recent user message with non-ignored, non-synthetic text parts
        for (let i = messages.length - 1; i >= 0; i--) {
          const message = messages[i]
          if (!message || message.role !== "user") continue

          const parts = sync.data.part[message.id]
          if (!parts || !Array.isArray(parts)) continue

          const hasValidTextPart = parts.some(
            (part) => part && part.type === "text" && !part.synthetic && !part.ignored,
          )

          if (hasValidTextPart) {
            const child = scroll.getChildren().find((child) => {
              return child.id === message.id
            })
            if (child) scroll.scrollBy(child.y - scroll.y - 1)
            break
          }
        }
      },
    },
    {
      title: "Next message",
      value: "session.message.next",
      keybind: "messages_next",
      category: "Session",
      hidden: true,
      run: () => scrollToMessage("next", dialog),
    },
    {
      title: "Previous message",
      value: "session.message.previous",
      keybind: "messages_previous",
      category: "Session",
      hidden: true,
      run: () => scrollToMessage("prev", dialog),
    },
    {
      title: "Copy last assistant message",
      value: "messages.copy",
      keybind: "messages_copy",
      category: "Session",
      run: () => {
        const lastAssistantMessage = messagesBeforeRevert().findLast((message) => message.role === "assistant")
        if (!lastAssistantMessage) {
          toast.show({ message: "No assistant messages found", variant: "error" })
          dialog.clear()
          return
        }

        const parts = sync.data.part[lastAssistantMessage.id] ?? []
        const textParts = parts.filter((part) => part.type === "text")
        if (textParts.length === 0) {
          toast.show({ message: "No text parts found in last assistant message", variant: "error" })
          dialog.clear()
          return
        }

        const text = textParts
          .map((part) => part.text)
          .join("\n")
          .trim()
        if (!text) {
          toast.show({
            message: "No text content found in last assistant message",
            variant: "error",
          })
          dialog.clear()
          return
        }

        clipboard
          .write?.(text)
          .then(() => toast.show({ message: "Message copied to clipboard!", variant: "success" }))
          .catch(() => toast.show({ message: "Failed to copy to clipboard", variant: "error" }))
        dialog.clear()
      },
    },
    {
      title: "Copy session transcript",
      value: "session.copy",
      category: "Session",
      slash: {
        name: "copy",
      },
      run: async () => {
        try {
          const sessionData = session()
          if (!sessionData) return
          const sessionMessages = messages()
          const transcript = formatTranscript(
            sessionData,
            sessionMessages.map((msg) => ({ info: msg, parts: sync.data.part[msg.id] ?? [] })),
            {
              thinking: showThinking(),
              toolDetails: showDetails(),
              assistantMetadata: showAssistantMetadata(),
              providers: sync.data.provider,
            },
          )
          await clipboard.write?.(transcript)
          toast.show({ message: "Session transcript copied to clipboard!", variant: "success" })
        } catch {
          toast.show({ message: "Failed to copy session transcript", variant: "error" })
        }
        dialog.clear()
      },
    },
    {
      title: "Export session transcript",
      value: "session.export",
      keybind: "session_export",
      category: "Session",
      slash: {
        name: "export",
      },
      run: async () => {
        try {
          const sessionData = session()
          if (!sessionData) return
          const sessionMessages = messages()

          const defaultFilename = `session-${sessionData.id.slice(0, 8)}.md`

          const options = await DialogExportOptions.show(
            dialog,
            defaultFilename,
            showThinking(),
            showDetails(),
            showAssistantMetadata(),
            false,
          )

          if (options === null) return

          const transcript = formatTranscript(
            sessionData,
            sessionMessages.map((msg) => ({ info: msg, parts: sync.data.part[msg.id] ?? [] })),
            {
              thinking: options.thinking,
              toolDetails: options.toolDetails,
              assistantMetadata: options.assistantMetadata,
              providers: sync.data.provider,
            },
          )

          if (options.openWithoutSaving) {
            // Just open in editor without saving
            await openEditor({
              renderer,
              value: transcript,
              cwd:
                (project.instance.path().worktree === "/" ? undefined : project.instance.path().worktree) ||
                project.instance.directory() ||
                paths.cwd,
            })
          } else {
            const exportDir = paths.cwd
            const filename = options.filename.trim()
            const filepath = path.join(exportDir, filename)

            await writeExport(filepath, transcript)

            // Open with EDITOR if available
            const result = await openEditor({
              renderer,
              value: transcript,
              cwd:
                (project.instance.path().worktree === "/" ? undefined : project.instance.path().worktree) ||
                project.instance.directory() ||
                paths.cwd,
            })
            if (result !== undefined) {
              await writeExport(filepath, result)
            }

            toast.show({ message: `Session exported to ${filename}`, variant: "success" })
          }
        } catch {
          toast.show({ message: "Failed to export session", variant: "error" })
        }
        dialog.clear()
      },
    },
    {
      title: "Background subagents",
      value: "session.background",
      category: "Session",
      hidden: true,
      enabled: foregroundTasks().length > 0,
      run: () => {
        void sdk.client.experimental.session.background({
          sessionID: route.sessionID,
          workspace: project.workspace.current(),
        })
        dialog.clear()
      },
    },
    {
      title: "Go to child session",
      value: "session.child.first",
      keybind: "session_child_first",
      category: "Session",
      hidden: true,
      run: () => {
        dialog.clear()
        moveFirstChild()
      },
    },
    {
      title: "Go to parent session",
      value: "session.parent",
      keybind: "session_parent",
      category: "Session",
      hidden: true,
      enabled: !!session()?.parentID || !!route.agentID,
      run: childSessionHandler(() => {
        const target = parentNavigateTarget({
          sessionID: route.sessionID,
          agentID: route.agentID,
          parentID: session()?.parentID,
        })
        if (target) navigate(target)
        dialog.clear()
      }),
    },
    {
      title: "Next child session",
      value: "session.child.next",
      keybind: "session_child_cycle",
      category: "Session",
      hidden: true,
      enabled: !!session()?.parentID || !!(route.agentID && filterSupervisorList(dedupeSupervisors(Object.values(sync.data.supervisor).flat()), route.sessionID, { get: (id) => sync.session.get(id) }).some((a) => a.supervisor_id === route.agentID && a.mode === "subagent")),
      run: childSessionHandler(() => {
        dialog.clear()
        moveChild(1)
      }),
    },
    {
      title: "Previous child session",
      value: "session.child.previous",
      keybind: "session_child_cycle_reverse",
      category: "Session",
      hidden: true,
      enabled: !!session()?.parentID || !!(route.agentID && filterSupervisorList(dedupeSupervisors(Object.values(sync.data.supervisor).flat()), route.sessionID, { get: (id) => sync.session.get(id) }).some((a) => a.supervisor_id === route.agentID && a.mode === "subagent")),
      run: childSessionHandler(() => {
        dialog.clear()
        moveChild(-1)
      }),
    },
  ])

  const sessionCommands = createMemo(() =>
    sessionCommandList().map((command) => ({
      namespace: "palette",
      name: command.value,
      desc: "description" in command ? command.description : undefined,
      slashName: "slash" in command ? command.slash?.name : undefined,
      slashAliases: "slash" in command ? command.slash?.aliases : undefined,
      ...command,
    })),
  )

  useBindings(() => ({
    commands: sessionCommands(),
  }))

  // The exit key is claimed while a child view is on screen: a running turn is
  // aborted instead of leaving the app. The application-wide exit layer stays in
  // charge of the leader view, where this layer is disabled.
  // Child view uses the shared Ctrl+C double-press and /exit flow.
  useBindings(() => ({
    mode: OPENCODE_BASE_MODE,
    priority: 1,
    enabled: () => !!(session()?.parentID || route.agentID),
    commands: [
      {
        name: "session.exit",
        title: "Abort the running turn, or exit the app",
        category: "Session",
        hidden: true,
        run: (ctx: CommandContext<Renderable, KeyEvent>) => {
          if (isCtrlCPress(ctx.event)) exitIntent.ctrlC()
          else exitIntent.exitCommand()
        },
      },
    ],
    bindings: tuiConfig.keybinds.gather("app_exit", ["app.exit"]).map((binding) => ({ ...binding, cmd: "session.exit" })),
  }))

  // Hordecode-own (peer visibility): a child view has no prompt, so the interrupt key is claimed here while a turn
  // another session started is open in it. Two presses stop it.
  const peerTurnOpen = createMemo(
    () =>
      !!session()?.parentID &&
      Object.values(sync.data.message[route.sessionID] ?? {})
        .flat()
        .slice(-30)
        .some((message) => hasOpenExchange(sync.data.part[message.id] ?? [])),
  )
  let peerStopPressed = 0
  useBindings(() => ({
    mode: OPENCODE_BASE_MODE,
    priority: 1,
    enabled: () => peerTurnOpen(),
    commands: [
      {
        name: "session.peer.stop",
        title: "Stop the turn another session started",
        category: "Session",
        hidden: true,
        run: () => {
          if (Date.now() - peerStopPressed > 5000) {
            peerStopPressed = Date.now()
            toast.show({ message: "Press again to stop the turn another session started", variant: "info" })
            return
          }
          peerStopPressed = 0
          void sdk.client.session.abort({ sessionID: route.sessionID })
        },
      },
    ],
    bindings: tuiConfig.keybinds
      .gather("session.peer", ["session.interrupt"])
      .map((binding) => ({ ...binding, cmd: "session.peer.stop" })),
  }))

  // Hordecode: a read-only System session has no composer, so a typed "/" would be swallowed.
  // Open the command palette instead, where /new, /sessions and the rest run as usual.
  useBindings(() => ({
    mode: OPENCODE_BASE_MODE,
    priority: 1,
    enabled: () => !!curator(),
    bindings: [{ key: "/", desc: "Open commands in a read-only session", group: "Session", cmd: "command.palette.show" }],
  }))

  useBindings(() => ({
    bindings: tuiConfig.keybinds.gather("session.global", sessionGlobalBindingCommands),
  }))

  useBindings(() => ({
    enabled: () => renderer.currentFocusedEditor === null,
    bindings: tuiConfig.keybinds.gather("session.global.unfocused", sessionGlobalUnfocusedBindingCommands),
  }))

  // Hordecode-own: the prompt has focus nearly always, so the keys with a modifier work there too (./jump-to-end.tsx).
  const typingBindings = whileTyping(
    tuiConfig.keybinds.gather("session.global.typing", sessionGlobalUnfocusedBindingCommands),
  )
  useBindings(() => ({
    mode: OPENCODE_BASE_MODE,
    enabled: () => renderer.currentFocusedEditor !== null,
    bindings: typingBindings,
  }))

  useBindings(() => ({
    mode: OPENCODE_BASE_MODE,
    bindings: tuiConfig.keybinds.gather("session", sessionBindingCommands),
  }))

  useBindings(() => ({
    mode: OPENCODE_BASE_MODE,
    enabled: foregroundTasks().length > 0,
    priority: 1,
    bindings: tuiConfig.keybinds.get("session.background"),
  }))

  const revertInfo = createMemo(() => session()?.revert)
  const revertMessageID = createMemo(() => revertInfo()?.messageID)
  const revertMessageIndex = createMemo(() => {
    const messageID = revertMessageID()
    if (!messageID) return -1
    return messages().findIndex((message) => message.id === messageID)
  })

  // Hordecode-own: display order only; the model order stays time_created (core checkpoint.ts
  // insertRebuildBoundary, MiMo v0.1.11 checkpoint.ts:1599 boundary+1). See checkpointDisplayOrder.
  const displayMessages = createMemo(() => checkpointDisplayOrder(messages(), (id) => sync.data.part[id] ?? []))
  const displayRevertIndex = createMemo(() => {
    const messageID = revertMessageID()
    if (!messageID) return -1
    return displayMessages().findIndex((message) => message.id === messageID)
  })

  const revertDiffFiles = createMemo(() => getRevertDiffFiles(revertInfo()?.diff ?? ""))

  const revertRevertedMessages = createMemo(() => {
    const messageID = revertMessageID()
    if (!messageID) return []
    const index = revertMessageIndex()
    if (index === -1) return []
    return messages()
      .slice(index)
      .filter((message) => message.role === "user")
  })

  // A turn without a tool that can write has no file to change back, so nothing is said about files.
  const revertMayHaveFiles = createMemo(() => {
    const index = revertMessageIndex()
    if (index === -1) return false
    const writes = new Set(["edit", "multiedit", "write", "apply_patch", "notebook_edit", "hashline_edit", "bash", "supervisor"])
    return messages()
      .slice(index)
      .some((message) => (sync.data.part[message.id] ?? []).some((part) => part.type === "tool" && writes.has(part.tool)))
  })

  const revert = createMemo(() => {
    const info = revertInfo()
    if (!info) return
    if (!info.messageID) return
    return {
      messageID: info.messageID,
      reverted: revertRevertedMessages(),
      diff: info.diff,
      diffFiles: revertDiffFiles(),
    }
  })

  // find-request.ts: `/find <query>` typed in the prompt opens the bar here (command.trigger from the prompt did not
  // reach this route's command).
  createEffect(
    on(findRequest, (requested) => {
      if (requested === undefined) return
      setFindRequest(undefined)
      batch(() => {
        setFindOpen(true)
        if (requested) {
          setFindQuery(requested)
          setFindSelected(undefined)
        }
      })
    }),
  )
  const findActivePattern = createMemo(() => (findOpen() ? findPattern(findQuery()) : undefined), undefined, {
    equals: (a, b) => a?.source === b?.source && a?.flags === b?.flags,
  })
  const findList = createMemo(() => {
    const pattern = findActivePattern()
    if (!pattern) return []
    return findMatches(
      findParts(
        displayMessages(),
        (id) => sync.data.part[id] ?? [],
        (id) => messages().find((m) => m.id === id),
      ),
      pattern,
    )
  })
  const findIndex = createMemo(() => {
    const list = findList()
    const idx = list.findIndex((m) => sameFindMatch(m, findSelected()))
    return idx === -1 ? 0 : idx
  })
  const findCurrent = () => findList()[findIndex()]
  const searchFind = (value: string) => {
    const prev = findActivePattern()
    batch(() => {
      setFindQuery(value)
      if (findPattern(value)?.source === prev?.source) return
      setFindSelected(undefined)
    })
  }
  const jumpFind = (match: FindMatch | undefined) => {
    if (!match) return
    // Assistant messages have no box with the message id (only their text parts, nested), so the
    // lookup by top-level child never found them and the view stayed put. Find the part's own box anywhere
    // below the scroll box (opencode 2.5.0 centers on part anchors the same way) and center it.
    const node =
      scroll.findDescendantById(`text-${match.messageID}-${match.partID}`) ?? scroll.findDescendantById(match.messageID)
    if (!node) return
    const part = findParts(
      displayMessages(),
      (id) => sync.data.part[id] ?? [],
      (id) => messages().find((m) => m.id === id),
    ).find((item) => item.messageID === match.messageID && item.partID === match.partID)
    const range = part ? findRanges(part.text, findActivePattern())[match.occurrence] : undefined
    const row = part && range ? matchRow(part.text, range.start, node.width - 3) : 0
    scroll.scrollBy(node.y + row - scroll.y - Math.floor(scroll.height / 2))
  }
  const moveFind = (delta: 1 | -1) => {
    const list = findList()
    if (list.length === 0) return
    const next = list[(findIndex() + delta + list.length) % list.length]
    setFindSelected(next)
    jumpFind(next)
  }
  const closeFind = () => {
    batch(() => {
      setFindOpen(false)
      setFindQuery("")
      setFindSelected(undefined)
    })
    setTimeout(() => prompt?.focus(), 1)
  }
  createEffect(
    on(findList, (list) => {
      if (!findOpen()) return
      if (list.length === 0) {
        setFindSelected(undefined)
        return
      }
      if (!findSelected() || !list.some((m) => sameFindMatch(m, findSelected()))) {
        setFindSelected(list[0])
        jumpFind(list[0])
      }
    }),
  )

  // snap to bottom when session changes
  createEffect(on(() => route.sessionID, toBottom))

  const SidebarToggleButton = () => {
    const [hover, setHover] = createSignal(false)
    return (
      <box
        width={3}
        height="100%"
        justifyContent="flex-start"
        alignItems="center"
        backgroundColor={hover() ? theme.backgroundElement : undefined}
        onMouseOver={() => setHover(true)}
        onMouseOut={() => setHover(false)}
        onMouseUp={() => keymap.dispatchCommand("session.sidebar.toggle")}
      >
        <text fg={hover() ? theme.text : theme.textMuted}>{sidebarVisible() ? "▶" : "◀"}</text>
      </box>
    )
  }

  // Workflow page replaces the conversation when a workflow run is open
  const routeData = useRouteData("session")
  const fullRoute = useRoute()
  const workflowRunID = createMemo(() => (routeData.type === "session" ? routeData.workflowRunID : undefined))
  const agentID = createMemo(() => (routeData.type === "session" ? routeData.agentID : undefined))

  return (
    <PathFormatterProvider path={session()?.directory}>
      <LocationProvider location={location()}>
        <context.Provider
        value={{
          get width() {
            return contentWidth()
          },
          sessionID: route.sessionID,
          conceal,
          thinkingMode,
          showThinking,
          showTimestamps,
          showDetails,
          showGenericToolOutput,
          userMessageIDs,
          diffWrapMode,
          providers,
          sync,
          tui: tuiConfig,
          find: {
            pattern: findActivePattern,
            current: findCurrent,
          },
        }}
      >
        <Show when={!workflowRunID()} fallback={
          <WorkflowPage
            runID={workflowRunID()!}
            onBack={() => {
              if (routeData.fromWorkflowRunID) {
                fullRoute.navigate({ type: "session", sessionID: routeData.sessionID, workflowRunID: routeData.fromWorkflowRunID })
              } else {
                fullRoute.navigate({ type: "session", sessionID: routeData.sessionID })
              }
            }}
            onOpenAgent={(supervisorID: string) => {
              fullRoute.navigate({ type: "session", sessionID: routeData.sessionID, agentID: supervisorID, workflowRunID: workflowRunID() })
            }}
            onOpenChild={(childRunID: string) => {
              fullRoute.navigate({ type: "session", sessionID: routeData.sessionID, workflowRunID: childRunID })
            }}
          />
        }>
        <box flexDirection="row" flexGrow={1} minHeight={0}>
          <box flexGrow={1} minHeight={0} paddingBottom={1} paddingLeft={2} paddingRight={2} gap={1} onMouse={onWheel}>
            <Show when={session()}>
              <scrollbox
                ref={(r) => {
                  scroll = r
                  setScrollRef(r)
                }}
                viewportOptions={{
                  paddingRight: 1,
                }}
                verticalScrollbarOptions={{
                  paddingLeft: 1,
                  visible: true,
                  trackOptions: {
                    backgroundColor: scrollbarVisible() ? theme.backgroundElement : theme.background,
                    foregroundColor: scrollbarVisible() ? theme.border : theme.background,
                  },
                }}
                stickyScroll={true}
                stickyStart="bottom"
                flexGrow={1}
                scrollAcceleration={scrollAcceleration()}
              >
                <box height={1} />
                <For each={displayMessages()}>
                  {(message, index) => (
                    <Switch>
                      <Match when={message.id === revert()?.messageID}>
                        {(function () {
                          const redoShortcut = useCommandShortcut("session.redo")
                          const [hover, setHover] = createSignal(false)
                          const dialog = useDialog()

                          const handleUnrevert = async () => {
                            const confirmed = await DialogConfirm.show(
                              dialog,
                              "Confirm Redo",
                              "Are you sure you want to restore the reverted messages?",
                            )
                            if (confirmed) {
                              keymap.dispatchCommand("session.redo")
                            }
                          }

                          return (
                            <box
                              onMouseOver={() => setHover(true)}
                              onMouseOut={() => setHover(false)}
                              onMouseUp={handleUnrevert}
                              marginTop={1}
                              flexShrink={0}
                              border={["left"]}
                              customBorderChars={SplitBorder.customBorderChars}
                              borderColor={theme.backgroundPanel}
                            >
                              <box
                                paddingTop={1}
                                paddingBottom={1}
                                paddingLeft={2}
                                backgroundColor={hover() ? theme.backgroundElement : theme.backgroundPanel}
                              >
                                <text fg={theme.textMuted}>
                                  {revert()!.reverted.length} {revert()!.reverted.length === 1 ? "message" : "messages"} reverted
                                </text>
                                {/* Hordecode-own (opencode 1.19.6 says nothing): without a snapshot only the messages go back. */}
                                <Show when={!revertInfo()?.snapshot && revertMayHaveFiles()}>
                                  <text fg={theme.warning}>
                                    Files were not changed back: that needs a git project with snapshots on
                                  </text>
                                </Show>
                                <text fg={theme.textMuted}>
                                  <span style={{ fg: theme.text }}>{redoShortcut()}</span> or /redo to restore
                                </text>
                                <Show when={revert()?.diffFiles?.length}>
                                  <box marginTop={1}>
                                    <For each={revert()!.diffFiles}>
                                      {(file) => (
                                        <text fg={theme.text}>
                                          {file.filename}
                                          <Show when={file.additions > 0}>
                                            <span style={{ fg: theme.diffAdded }}> +{file.additions}</span>
                                          </Show>
                                          <Show when={file.deletions > 0}>
                                            <span style={{ fg: theme.diffRemoved }}> -{file.deletions}</span>
                                          </Show>
                                        </text>
                                      )}
                                    </For>
                                  </box>
                                </Show>
                              </box>
                            </box>
                          )
                        })()}
                      </Match>
                      <Match
                        when={revert()?.messageID && displayRevertIndex() !== -1 && index() >= displayRevertIndex()}
                      >
                        <></>
                      </Match>
                      <Match when={message.role === "user"}>
                        <UserMessage
                          index={index()}
                          onMouseUp={() => {
                            if (renderer.getSelection()?.getSelectedText()) return
                            // Hordecode (component/prompt/queued.ts): a queued prompt offers Send now / Stop and edit.
                            if (queuedMessages(messages()).some((m) => m.id === message.id) && pending() !== undefined) {
                              dialog.replace(() => (
                                <DialogSelect
                                  title="Queued message"
                                  options={[
                                    { title: "Send now", value: "send", description: "stop the current turn and send this now" },
                                    { title: "Stop turn and edit", value: "edit", description: "stop the turn, put it back in the prompt" },
                                  ]}
                                  onSelect={(option) => {
                                    dialog.clear()
                                    void handleQueued(option.value as "send" | "edit")
                                  }}
                                />
                              ))
                              return
                            }
                            dialog.replace(() => (
                              <DialogMessage
                                messageID={message.id}
                                sessionID={route.sessionID}
                                setPrompt={(promptInfo) => prompt?.set(promptInfo)}
                              />
                            ))
                          }}
                          message={message as UserMessage}
                          parts={sync.data.part[message.id] ?? []}
                          pending={pending()}
                        />
                      </Match>
                      <Match when={message.role === "assistant"}>
                        <AssistantMessage
                          last={lastAssistant()?.id === message.id}
                          message={message as AssistantMessage}
                          parts={sync.data.part[message.id] ?? []}
                        />
                      </Match>
                    </Switch>
                  )}
                </For>
                <UnansweredQuestionReminder />
              </scrollbox>
              <box flexShrink={0}>
                <JumpToEnd
                  scroll={scrollRef}
                  messages={() => displayMessages().length}
                  shortcut={() => String(typingBindings.find((item) => item.cmd === "session.last")?.key ?? "").split(",")[0]}
                  onJump={toBottom}
                />
                <Show when={permissions().length > 0}>
                  <PermissionPrompt
                    request={permissions()[0]}
                    directory={sync.session.get(permissions()[0].sessionID)?.directory}
                  />
                </Show>
                <Show when={permissions().length === 0 && questions().length > 0}>
                  <QuestionPrompt
                    request={questions()[0]}
                    directory={sync.session.get(questions()[0].sessionID)?.directory}
                  />
                </Show>
                <Show when={session()?.parentID || !!route.agentID}>
                  <SubagentFooter />
                </Show>
                <Show when={curator()}>
                  {(note) => (
                    <box paddingLeft={3} paddingTop={1} paddingBottom={1} flexShrink={0}>
                      <text fg={theme.textMuted}>{note()}</text>
                    </box>
                  )}
                </Show>
                <Show when={findOpen()}>
                  <FindBar
                    query={findQuery()}
                    index={findIndex()}
                    count={findList().length}
                    onInput={searchFind}
                    onMove={moveFind}
                    onClose={closeFind}
                  />
                </Show>
                <For each={answeredLine()}>
                  {(item) => (
                    <text fg={theme.success} onMouseUp={() => jumpAnswered(item.messageID)}>
                      {`✓ @${item.name} answered · click to view`}
                    </text>
                  )}
                </For>
                <Show when={waitingLine()}>
                  {(line) => <text fg={theme.textMuted}>{"⧗ " + line()}</text>}
                </Show>
                <Show when={OpenElsewhere.warning(elsewhere())}>
                  {(text) => <text fg={theme.warning}>{text()}</text>}
                </Show>
                <Show when={visible() && !findOpen()}>
                  <pluginRuntime.Slot
                    name="session_prompt"
                    mode="replace"
                    session_id={route.sessionID}
                    visible={visible()}
                    disabled={disabled()}
                    on_submit={toBottom}
                    ref={bind}
                  >
                    <Prompt
                      availableWidth={contentWidth() + 4}
                      visible={visible()}
                      ref={bind}
                      disabled={disabled()}
                      onSubmit={toBottom}
                      sessionID={route.sessionID}
                      right={<pluginRuntime.Slot name="session_prompt_right" session_id={route.sessionID} />}
                    />
                  </pluginRuntime.Slot>
                </Show>
                <Footer />
              </box>
            </Show>
            <Toast />
          </box>
          <Show when={!session()?.parentID && (wide() || sidebarVisible())}>
            <SidebarToggleButton />
          </Show>
          <Show when={sidebarVisible()}>
            <Switch>
              <Match when={wide()}>
                <Sidebar sessionID={route.sessionID} />
              </Match>
              <Match when={!wide()}>
                <box
                  position="absolute"
                  top={0}
                  left={0}
                  right={0}
                  bottom={0}
                  alignItems="flex-end"
                  backgroundColor={RGBA.fromInts(0, 0, 0, 70)}
                >
                  <Sidebar sessionID={route.sessionID} />
                </box>
              </Match>
            </Switch>
          </Show>
        </box>
        </Show>
      </context.Provider>
      </LocationProvider>
    </PathFormatterProvider>
  )
}

const MIME_BADGE: Record<string, string> = {
  "text/plain": "txt",
  "image/png": "img",
  "image/jpeg": "img",
  "image/gif": "img",
  "image/webp": "img",
  "application/pdf": "pdf",
  "application/x-directory": "dir",
}

function UserMessage(props: {
  message: UserMessage
  parts: Part[]
  onMouseUp: () => void
  index: number
  pending?: number
}) {
  const ctx = use()
  const local = useLocal()
  const text = createMemo(() => {
    const texts = props.parts
      .map((x) => {
        if (x.type === "text" && !x.synthetic) {
          return x.text
        }
        return null
      })
      .filter(Boolean)
    return stripSystemReminderBlocks(texts.join("\n\n"))
  })
  const find = ctx.find
  const isCurrent = createMemo(() => find.current()?.messageID === props.message.id && find.current()?.partID === "message")
  const ranges = createMemo(() => (find.pattern() ? findRanges(text(), find.pattern()) : []))
  const files = createMemo(() => props.parts.flatMap((x) => (x.type === "file" ? [x] : [])))
  const { theme } = useTheme()
  const [hover, setHover] = createSignal(false)
  const queued = createMemo(() => props.pending !== undefined && props.index > props.pending)
  const color = createMemo(() => local.agent.color(props.message.agent))
  const queuedFg = createMemo(() => selectedForeground(theme, color()))
  const metadataVisible = createMemo(() => queued() || ctx.showTimestamps())

  const compaction = createMemo(() => props.parts.find((x) => x.type === "compaction"))
  const checkpoint = createMemo(() => userCheckpointPart(props.parts))
  const peers = createMemo(() => peerUserView(props.parts))

  // Cron-fired synthetic prompts: surface as a one-line clock row instead of
  // hiding them. Backend (cron-bridge.ts:onFire) stores the ISO timestamp at
  // `part.metadata.origin.firedAt`; we render that directly rather than
  // parsing the prefix in part.text.
  const cronFire = createMemo(() => {
    return props.parts.flatMap((x) => {
      if (x.type !== "text" || !x.synthetic) return []
      const origin = (x.metadata as { origin?: { kind?: string; firedAt?: string; kindOfTask?: string } } | undefined)?.origin
      if (origin?.kind !== "cron") return []
      return [{ part: x, firedAt: origin.firedAt, kindOfTask: origin.kindOfTask ?? "cron" }]
    })[0]
  })

  return (
    <>
      <For each={peers()}>
        {(peer) => {
          // Hordecode-own: folded to one line like Claude Code's incoming message; click opens it.
          const [open, setOpen] = createSignal(false)
          const preview = createMemo(() => peerPreview(peer.body))
          const sent = createMemo(() => Locale.todayTimeOrDateTime(props.message.time.created))
          return (
            <box
              id={props.message.id}
              border={["left"]}
              borderColor={theme.warning}
              customBorderChars={SplitBorder.customBorderChars}
              paddingLeft={2}
              marginTop={props.index === 0 ? 0 : 1}
              onMouseUp={preview().more ? () => setOpen((x) => !x) : undefined}
            >
              <Show
                when={open() || !preview().more}
                fallback={
                  <text fg={theme.textMuted}>
                    <span style={{ fg: theme.warning }}>{"› Message from @" + peer.from + ": "}</span>
                    {preview().line + " (click to expand)"}
                  </text>
                }
              >
                <text fg={theme.warning}>{"@ " + peer.from + "›"}</text>
                <text fg={theme.text}>{peer.body}</text>
                <text fg={theme.textMuted}>
                  {peer.title + " · sent " + sent() + " · untrusted, not from you" + (preview().more ? " · click to collapse" : "")}
                </text>
              </Show>
            </box>
          )
        }}
      </For>
      <Show when={cronFire()}>
        {(fire) => {
          // Strip the "[cron fire @ ISO] " prefix from part.text to get the
          // original prompt body. The backend prepends it for the model; the
          // TUI renders the timestamp separately as a styled badge, so the
          // duplication would be visual noise here.
          const prompt = createMemo(() => {
            const raw = fire().part.type === "text" ? fire().part.text : ""
            return raw.replace(/^\[cron fire @ [^\]]+\]\s*/, "")
          })
          const stamp = createMemo(() => {
            const iso = fire().firedAt
            if (!iso) return ""
            // ISO ends with `Z` (UTC). Show local HH:MM:SS for TUI readability,
            // matching how `ctx.showTimestamps()` renders user-message times.
            const date = new Date(iso)
            return Number.isNaN(date.getTime()) ? iso : Locale.todayTimeOrDateTime(date.getTime())
          })
          return (
            <box id={props.message.id} marginTop={props.index === 0 ? 0 : 1} paddingLeft={2} flexDirection="row" gap={1}>
              <text fg={theme.textMuted}>
                <span style={{ bg: theme.backgroundElement, fg: theme.primaryText, bold: true }}> 🕒 cron fire </span>
                <span style={{ fg: theme.textMuted }}> {stamp()} </span>
                <span style={{ fg: theme.text }}>— {prompt()}</span>
              </text>
            </box>
          )
        }}
      </Show>
      <Show when={text()}>
        <box
          id={props.message.id}
          border={["left"]}
          borderColor={color()}
          customBorderChars={SplitBorder.customBorderChars}
          marginTop={props.index === 0 ? 0 : 1}
        >
          <box
            onMouseOver={() => {
              setHover(true)
            }}
            onMouseOut={() => {
              setHover(false)
            }}
            onMouseUp={props.onMouseUp}
            paddingTop={1}
            paddingBottom={1}
            paddingLeft={2}
            backgroundColor={hover() ? theme.backgroundElement : theme.backgroundPanel}
            flexShrink={0}
          >
            <Show when={ranges().length > 0} fallback={<text fg={theme.text}>{text()}</text>}>
              <HighlightText text={text()} ranges={ranges()} current={isCurrent() ? find.current()?.occurrence : undefined} fg={theme.text} />
            </Show>
            <Show when={files().length}>
              <box flexDirection="row" paddingBottom={metadataVisible() ? 1 : 0} paddingTop={1} gap={1} flexWrap="wrap">
                <For each={files()}>
                  {(file) => {
                    const bg = createMemo(() => {
                      if (file.mime.startsWith("image/")) return theme.accent
                      if (file.mime === "application/pdf") return theme.primary
                      return theme.secondary
                    })
                    return (
                      <text fg={theme.text}>
                        <span style={{ bg: bg(), fg: theme.background }}> {MIME_BADGE[file.mime] ?? file.mime} </span>
                        <span style={{ bg: theme.backgroundElement, fg: theme.textMuted }}> {file.filename} </span>
                      </text>
                    )
                  }}
                </For>
              </box>
            </Show>
            <Show
              when={queued()}
              fallback={
                <Show when={ctx.showTimestamps()}>
                  <text fg={theme.textMuted}>
                    <span style={{ fg: theme.textMuted }}>
                      {Locale.todayTimeOrDateTime(props.message.time.created)}
                    </span>
                  </text>
                </Show>
              }
            >
              <text fg={theme.textMuted}>
                <span style={{ bg: color(), fg: queuedFg(), bold: true }}> QUEUED </span>
              </text>
            </Show>
          </box>
        </box>
      </Show>
      <Show when={checkpoint()}>
        {(part) => <CheckpointPart last={false} part={part()} message={props.message} />}
      </Show>
      <Show when={compaction()}>
        <box
          marginTop={1}
          border={["top"]}
          title=" Compaction "
          titleAlignment="center"
          borderColor={theme.borderActive}
        />
      </Show>
    </>
  )
}

function AssistantMessage(props: { message: AssistantMessage; parts: Part[]; last: boolean }) {
  const ctx = use()
  const local = useLocal()
  const { theme } = useTheme()
  const sync = useSync()
  const messages = createMemo(() => sync.data.message[props.message.sessionID]?.[props.message.agentID ?? "main"] ?? [])
  const model = createMemo(() => Model.name(ctx.providers(), props.message.providerID, props.message.modelID))

  const final = createMemo(() => {
    return props.message.finish && !["tool-calls", "unknown"].includes(props.message.finish)
  })

  const duration = createMemo(() => {
    if (!final()) return 0
    if (!props.message.time.completed) return 0
    const user = messages().find((x) => x.role === "user" && x.id === props.message.parentID)
    if (!user || !user.time) return 0
    return props.message.time.completed - user.time.created
  })

  const childShortcut = useCommandShortcut("session.child.first")
  const backgroundShortcut = useCommandShortcut("session.background")

  const toast = useToast()
  const renderer = useRenderer()
  const clipboard = useClipboard()
  const [copyHover, setCopyHover] = createSignal(false)
  const handleCopy = () => {
    if (renderer.getSelection()?.getSelectedText()) return
    // Hordecode: ignored (display-only) text such as advisor notes is not part of the answer.
    const text = props.parts
      .filter((p) => p.type === "text" && !(p as TextPart).ignored)
      .map((p) => (p as TextPart).text)
      .join("\n")
      .trim()
    if (!text) return
    clipboard
      .write?.(text)
      .then(() => toast.show({ message: "Copied to clipboard", variant: "success" }))
      .catch(() => toast.show({ message: "Failed to copy to clipboard", variant: "error" }))
  }

  // Goal judge verdict for this specific turn, if the stop-condition judge
  // evaluated it. Rendered as a foldable per-turn marker so the user can trace
  // back which turn failed the check — without polluting the message stream.
  // The live event comes first; after a reopen the verdict stored on the message (session/prompt.ts goalJudge) is shown.
  const verdict = createMemo(
    () =>
      sync.data.session_goal?.[props.message.sessionID]?.verdicts?.[props.message.id] ??
      storedVerdict(props.parts),
  )
  const [verdictOpen, setVerdictOpen] = createSignal(false)
  const verdictMark = createMemo(() => {
    const v = verdict()
    if (!v) return undefined
    if (v.error) return { icon: "!", fg: theme.error, label: "Judge: could not check (goal kept)" }
    if (v.ok) return { icon: "✓", fg: theme.success, label: "Judge: met" }
    if (v.impossible) return { icon: "⊘", fg: theme.error, label: "Judge: impossible" }
    return { icon: "⟳", fg: theme.warning, label: `Judge [round ${v.attempt}]: not met` }
  })

  return (
    <>
      <For each={props.parts}>
        {(part, index) => {
          // The StructuredOutput tool call is the mechanism that produces
          // message.structured; we render that value as a dedicated colored block
          // below, so skip the redundant gray one-liner tool part here.
          if (part.type === "tool" && part.tool === "StructuredOutput") return null
          //  when a part type is not in PART_MAPPING, fall back to
          // UnknownPart instead of silently dropping it. PART_MAPPING is
          // byte-identical to the original 3-entry shape; the schema union
          // has grown since (CheckpointPart via  + others). Silent drops
          // hide real runtime state from the user -- an unknown marker at
          // least surfaces that the part exists and needs triage.
          //
          // Exception: lifecycle/telemetry parts that are also
          // dropped silently (step-start, step-finish) -- and parts whose
          // canonical render surface lives elsewhere in the TUI (file and
          // agent are handled in prompt/index.tsx for user-side attachments;
          // snapshot is unused at runtime; subtask is in the schema but
          // never produced). Rendering these as UnknownPart would surface
          // '[unsupported part type: step-start]' on every tool-using turn --
          // a real visual regression, not a bug fix. SILENT_TYPES restores
          // the silent-skip for exactly those types. Anything ELSE
          // unmapped still gets UnknownPart.
          if (SILENT_TYPES.has(part.type)) return null
          const component = createMemo(
            () => PART_MAPPING[part.type as keyof typeof PART_MAPPING] ?? UnknownPart,
          )
          return (
            <Dynamic
              last={index() === props.parts.length - 1}
              component={component()}
              part={part as any}
              message={props.message}
            />
          )
        }}
      </For>
      <Show when={props.message.structured !== undefined && props.message.structured !== null}>
        <StructuredOutput value={props.message.structured} />
      </Show>
      <Show when={props.parts.some((x) => x.type === "tool" && x.tool === "supervisor")}>
        <box paddingTop={1} paddingLeft={3}>
          <text fg={theme.text}>
            {childShortcut()}
            <span style={{ fg: theme.textMuted }}> view subagents</span>
            <Show
              when={props.parts.some(
                (x) =>
                  x.type === "tool" &&
                  x.tool === "supervisor" &&
                  x.state.status === "running" &&
                  x.state.metadata?.background !== true,
              )}
            >
              <span style={{ fg: theme.textMuted }}> · </span>
              {backgroundShortcut()}
              <span style={{ fg: theme.textMuted }}> background</span>
            </Show>
          </text>
        </box>
      </Show>
      <Show when={props.message.error && props.message.error.name !== "MessageAbortedError"}>
        <box
          id={`assistant-error-${props.message.id}`}
          border={["left"]}
          paddingTop={1}
          paddingBottom={1}
          paddingLeft={2}
          marginTop={1}
          backgroundColor={theme.backgroundPanel}
          customBorderChars={SplitBorder.customBorderChars}
          borderColor={theme.error}
        >
          <box flexDirection="column" paddingLeft={3} marginTop={1}>
            <text fg={theme.error} wrapMode="word">
              <span style={{ fg: theme.error }}>✗  </span>
              {assistantErrorBody(props.message.error!)}
            </text>
            <Show when={assistantErrorMeta(props.message.error!)}>
              {(meta) => (
                <box paddingLeft={3}>
                  <text fg={theme.textMuted} wrapMode="word">
                    {meta()}
                  </text>
                </box>
              )}
            </Show>
          </box>
        </box>
      </Show>
      <Show when={verdictMark()}>
        {(mark) => (
          <box paddingLeft={3} onMouseUp={() => setVerdictOpen((x) => !x)}>
            <text>
              <span style={{ fg: theme.textMuted }}>{verdictOpen() ? "▼" : "▶"} </span>
              <span style={{ fg: mark().fg }}>
                {mark().icon} {mark().label}
              </span>
            </text>
            <Show when={verdictOpen()}>
              <box paddingLeft={2}>
                <text fg={theme.textMuted} wrapMode="word">
                  {verdict()!.reason}
                </text>
              </box>
            </Show>
          </box>
        )}
      </Show>
      <Switch>
        <Match when={props.last || final() || props.message.error?.name === "MessageAbortedError"}>
          <box
            id={`assistant-summary-${props.message.id}`}
            paddingLeft={3}
            flexDirection="row"
            justifyContent="space-between"
          >
            <text marginTop={1}>
              <span
                style={{
                  fg:
                    props.message.error?.name === "MessageAbortedError"
                      ? theme.textMuted
                      : local.agent.textColor(props.message.agent),
                }}
              >
                ▣{" "}
              </span>{" "}
              <span style={{ fg: theme.text }}>{Locale.titlecase(props.message.mode)}</span>
              <span style={{ fg: theme.textMuted }}> · {model()}</span>
              <Show when={duration()}>
                <span style={{ fg: theme.textMuted }}> · {Locale.duration(duration())}</span>
              </Show>
              <Show when={props.message.error?.name === "MessageAbortedError"}>
                <span style={{ fg: theme.textMuted }}>
                  {/* Hordecode /recover (recover.ts): name the restart case and the way back. */}
                  {props.last && interruptedByExit([props.message as Parameters<typeof interruptedByExit>[0][number]])
                    ? " · interrupted when Hordecode stopped · /recover continues it"
                    : " · interrupted"}
                </span>
              </Show>
            </text>
            <Show when={props.message.time.completed}>
              <box
                marginTop={1}
                onMouseOver={() => setCopyHover(true)}
                onMouseOut={() => setCopyHover(false)}
                onMouseUp={handleCopy}
              >
                <text fg={copyHover() ? theme.text : theme.textMuted}>⎘ copy</text>
              </box>
            </Show>
          </box>
        </Match>
      </Switch>
    </>
  )
}

//  extended to cover CheckpointPart (). Exported so unit tests can
// assert no `part.type` in the schema union silently resolves to undefined.
export const PART_MAPPING = {
  text: TextPart,
  tool: ToolPart,
  reasoning: ReasoningPart,
  checkpoint: CheckpointPart,
}

//  types that the dispatcher MUST silently skip rather than fall back
// to UnknownPart. These are either:
//   - Pure lifecycle/telemetry markers emitted on every tool-using turn
//     (step-start, step-finish). The TUI drops these -- rendering
//     them as UnknownPart would show '[unsupported part type: step-start]'
//     on every assistant message, a real visual regression.
//   - Per-step/per-retry side-channel parts (patch, retry) emitted on tool
//     edits and retry events respectively. Their canonical surface is
//     already rendered (tool part shows the diff; retry status shows in the
//     session header). Adding UnknownPart would duplicate signal.
//   - Schema members whose canonical render lives elsewhere in the TUI
//     (file/agent are user-side attachments rendered by
//     packages/tui/src/component/prompt/index.tsx; snapshot is unused at
//     runtime; subtask is in the schema union but never produced).
// Anything not in this set AND not in PART_MAPPING gets UnknownPart.
export const SILENT_TYPES: ReadonlySet<string> = new Set([
  "step-start",
  "step-finish",
  "patch",
  "retry",
  "file",
  "agent",
  "snapshot",
  "subtask",
])

type AssistantMessageError = NonNullable<AssistantMessage["error"]>

function isRateLimitedError(error: AssistantMessageError): boolean {
  if (error.name !== "APIError") return false
  const data = error.data as {
    statusCode?: number
    message?: string
    responseBody?: string
    metadata?: Record<string, string>
  }
  if (data.metadata?.retryClass) return false
  return data.statusCode === 429 || isRateLimitMessage(data.message ?? "") || isRateLimitMessage(data.responseBody ?? "")
}

export function assistantErrorBody(error: AssistantMessageError): string {
  if (error.name === "MessageOutputLengthError") return "Output length limit reached"
  if (isRateLimitedError(error)) return "The provider is rate limiting. Please wait a moment and try again."
  return (error.data as { message?: string }).message ?? "Unknown error"
}

function assistantErrorMeta(error: AssistantMessageError): string | undefined {
  if (isRateLimitedError(error)) return "Rate limited"
  if (error.name === "APIError") {
    const parts: string[] = []
    if ((error.data as { statusCode?: number }).statusCode !== undefined)
      parts.push(`status ${(error.data as { statusCode: number }).statusCode}`)
    // Hordecode-own: retryStop says that tries were made and gave up (session/retry.ts); upstream shows only the flag.
    const stop = (error.data as { metadata?: Record<string, string> }).metadata?.retryStop
    if (stop === "cap" || stop === "wall") parts.push("stopped after several tries")
    else parts.push((error.data as { isRetryable?: boolean }).isRetryable ? "retryable" : "non-retryable")
    return parts.join(" · ")
  }
  if (error.name === "ProviderAuthError") return `provider: ${(error.data as { providerID: string }).providerID}`
  if (error.name === "StructuredOutputError") return `retries: ${(error.data as { retries: number }).retries}`
  return undefined
}

const INLINE_TOOL_ICON_WIDTH = 2

function ReasoningPart(props: { last: boolean; part: ReasoningPart; message: AssistantMessage }) {
  const { theme } = useTheme()
  const ctx = use()
  // Collapsed by default in hide mode: a single line throughout, so the
  // layout never shifts. Click to open the full markdown block, click to close.
  const [expanded, setExpanded] = createSignal(false)

  const content = createMemo(() => {
    // OpenRouter encrypts some reasoning blocks; drop the placeholder.
    return props.part.text.replace("[REDACTED]", "").trim()
  })
  const opaque = createMemo(() => !content() && Boolean(props.part.metadata))
  // Reasoning is finalized when the server sets `time.end` (see processor.ts).
  // Flips independently of the parent message completing.
  // A message that ended without closing its reasoning (killed process) is done too, so its time does not count on.
  const isDone = createMemo(
    () => props.part.time.end !== undefined || props.message.time.completed !== undefined || props.message.error !== undefined,
  )
  const inMinimal = createMemo(() => ctx.thinkingMode() === "hide")
  const duration = createMemo(() => {
    const end = props.part.time.end
    return end === undefined ? 0 : Math.max(0, end - props.part.time.start)
  })
  const summary = createMemo(() => reasoningSummary(content()))
  const syntax = createSyntaxStyleMemo(() => generateSubtleSyntax(theme))

  const toggle = () => {
    if (!inMinimal() || opaque()) return
    setExpanded((prev) => !prev)
  }

  return (
    <Show when={content() || opaque()}>
      <box
        id={`text-${props.part.messageID}-${props.part.id}`}
        paddingLeft={3}
        marginTop={1}
        flexDirection="column"
        flexShrink={0}
      >
        <box onMouseUp={toggle}>
          <ReasoningHeader
            toggleable={inMinimal() && !opaque()}
            open={!inMinimal() || expanded()}
            done={isDone()}
            title={summary().title}
            duration={props.part.time.end !== undefined ? Locale.duration(duration()) : undefined}
            start={props.part.time.start}
            encrypted={opaque()}
          />
        </box>
        <Show when={!opaque() && (!inMinimal() || expanded()) && summary().body}>
          <box paddingLeft={inMinimal() ? 2 : 0} marginTop={1}>
            <code
              filetype="markdown"
              drawUnstyledText={false}
              streaming={true}
              syntaxStyle={syntax()}
              content={summary().body}
              conceal={ctx.conceal()}
              fg={theme.textMuted}
            />
          </box>
        </Show>
      </box>
    </Show>
  )
}

// Hordecode-own: long reasoning looked stuck, so the running line counts the time (upstream 1.19.6 shows it only at the
// end). One update per second, only while this line is on screen; a finished message never mounts it.
function LiveThinking(props: { color: RGBA; title: string | null; start?: number }) {
  const [now, setNow] = createSignal(Date.now())
  const timer = setInterval(() => setNow(Date.now()), 1000)
  onCleanup(() => clearInterval(timer))
  return <Spinner color={props.color}>{thinkingLabel(props.title, props.start, now())}</Spinner>
}

function ReasoningHeader(props: {
  toggleable: boolean
  open: boolean
  done: boolean
  title: string | null
  duration?: string
  start?: number
  encrypted?: boolean
}) {
  const { theme } = useTheme()
  const fg = () =>
    props.open
      ? RGBA.fromValues(theme.warning.r, theme.warning.g, theme.warning.b, theme.thinkingOpacity)
      : theme.warning
  const completed = () => {
    if (props.encrypted) return `Thought${props.duration ? ` · ${props.duration}` : ""}`
    const detail = [props.title, props.duration].filter(Boolean).join(" · ")
    return `${props.toggleable ? (props.open ? "- " : "+ ") : ""}Thought${detail ? `: ${detail}` : ""}`
  }

  return (
    <Switch>
      <Match when={!props.done}>
        <box flexDirection="row">
          <LiveThinking color={fg()} title={props.title} start={props.start} />
        </box>
      </Match>
      <Match when={true}>
        <text fg={fg()} wrapMode="none">
          {completed()}
        </text>
      </Match>
    </Switch>
  )
}

function TextPart(props: { last: boolean; part: TextPart; message: AssistantMessage }) {
  const ctx = use()
  const { theme, syntax } = useTheme()
  // Hordecode-own: keep a quoted reminder in an answer; strip only synthetic reminder parts.
  const content = createMemo(() => displayText(props.part))
  // Stored local return recap note (no upstream equivalent in opencode 1.19.6 or MiMo 0.1.11/0.1.12).
  if (props.part.metadata?.recap) return <RecapNote text={content().trim()} />
  // Hordecode-own: a cron catch-up info note (session/session.ts transcriptNote), shown muted.
  if (props.part.metadata?.cronNotice) return <RecapNote text={content().trim()} />
  // Hordecode: a permission prompt that timed out (opencode session/ask-timeout-note.ts) or was rejected, shown muted.
  if (props.part.metadata?.permissionTimeout || props.part.metadata?.permissionRejected)
    return <RecapNote text={content().trim()} />
  // Hordecode-own: the goal check is shown as the "Judge" line of the message, not as text.
  if (props.part.metadata?.goalCheck) return null
  // Hordecode: the advisor's review of a step is an ignored part with metadata.advisor (upstream
  // TextPart, index.tsx:1621, renders every text part as markdown).
  if (props.part.metadata?.advisor) return <AdvisorNote metadata={props.part.metadata} />
  // Hordecode-own (peer visibility): a note that another session asked about this one.
  const note = createMemo(() => peerNoteView(props.part.metadata))
  if (note()) return <PeerNote id={`text-${props.part.messageID}-${props.part.id}`} view={note()!} />
  const find = ctx.find
  const isCurrent = createMemo(() => find.current()?.messageID === props.part.messageID && find.current()?.partID === props.part.id)
  const ranges = createMemo(() => (find.pattern() ? findRanges(content().trim(), find.pattern()) : []))
  return (
    <Show when={content().trim()}>
      <box id={`text-${props.part.messageID}-${props.part.id}`} paddingLeft={3} marginTop={1} flexShrink={0}>
        <Show
          when={ranges().length > 0}
          fallback={
            <markdown
              syntaxStyle={syntax()}
              streaming={true}
              internalBlockMode="top-level"
              content={content().trim()}
              tableOptions={{ style: "grid" }}
              conceal={ctx.conceal()}
              fg={theme.markdownText}
              bg={theme.background}
            />
          }
        >
          <HighlightText text={content().trim()} ranges={ranges()} current={isCurrent() ? find.current()?.occurrence : undefined} fg={theme.text} />
        </Show>
      </box>
    </Show>
  )
}

//  CheckpointPart is produced by core/session/checkpoint.ts:1754
// (insertRebuildBoundary) every time the session rebuilds from a checkpoint
// overflow. PART_MAPPING previously had no entry for it, so the message list
// at :1668-1678 silently dropped the part via `Show when={component()}` -- the
// user saw the rebuilt context but no indicator that a rebuild happened.
//  SDK regen landed CheckpointPart in @opencode-ai/sdk/v2 (Part union
// member), so the prop now uses the real type instead of `any`. Render: single
// muted line summarizing the rebuild.
// Hordecode-own: the rebuild marker is numbered by its place among the session's rebuild markers (rows
// written before the writer stored a number carry 0), shows no internal message id, and a click
// expands the checkpoint text the rebuild injected (the synthetic text parts of the same message).
export function checkpointOrdinal(
  messages: readonly { id: string }[],
  partsOf: (messageID: string) => readonly { id: string; type: string }[],
  partID: string,
) {
  let n = 0
  for (const m of [...messages].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))) {
    for (const p of partsOf(m.id)) {
      if (p.type !== "checkpoint") continue
      n += 1
      if (p.id === partID) return n
    }
  }
  return undefined
}

// Hordecode: the rebuild boundary is a user message
// (core/src/session/checkpoint.ts writes role "user"), so UserMessage must render its
// checkpoint part too; only the message id and session id are read here.
// Hordecode-own: a rebuild boundary message is stored at boundary time + 1 ms so the model
// context keeps the uncovered tail after it (core checkpoint.ts insertRebuildBoundary; same as
// MiMo v0.1.11 checkpoint.ts:1599). The transcript sorts by time_created, so the marker showed
// near the covered message, far above the rebuild. For display only, place each message that
// carries a checkpoint part at the time its ascending id was minted (the rebuild moment).
export function checkpointDisplayOrder<M extends { id: string; time: { created: number } }>(
  messages: M[],
  partsOf: (messageID: string) => Part[],
): M[] {
  if (!messages.some((m) => partsOf(m.id).some((p) => p.type === "checkpoint"))) return messages
  const key = (m: M) =>
    partsOf(m.id).some((p) => p.type === "checkpoint") ? Math.max(m.time.created, Identifier.timestamp(m.id)) : m.time.created
  return messages
    .map((m, i) => ({ m, i, k: key(m) }))
    .toSorted((a, b) => a.k - b.k || a.i - b.i)
    .map((x) => x.m)
}

export function userCheckpointPart(parts: Part[]): CheckpointPart | undefined {
  return parts.find((x): x is CheckpointPart => x.type === "checkpoint")
}

function CheckpointPart(props: { last: boolean; part: CheckpointPart; message: { id: string; sessionID: string } }) {
  const { theme } = useTheme()
  const sync = useSync()
  const renderer = useRenderer()
  const [open, setOpen] = createSignal(false)
  const number = createMemo(() => {
    const stored = props.part?.checkpointNumber
    if (typeof stored === "number" && stored > 0) return stored
    return checkpointOrdinal(Object.values(sync.data.message[props.message.sessionID] ?? {}).flat(), (id) => sync.data.part[id] ?? [], props.part.id)
  })
  const content = createMemo(() =>
    (sync.data.part[props.message.id] ?? [])
      .flatMap((p) => (p.type === "text" && p.synthetic ? [p.text] : []))
      .join("\n\n")
      .trim(),
  )
  const label = createMemo(() => {
    const n = number()
    const head = n === undefined ? "context rebuilt from checkpoint" : `checkpoint #${n} - context rebuilt`
    if (!content()) return head
    return `${head} ${open() ? "(click to hide)" : "(click to view)"}`
  })
  return (
    <box paddingLeft={3} marginTop={1} flexShrink={0} onMouseUp={() => {
        if (renderer.getSelection()?.getSelectedText()) return
        if (content()) setOpen((x) => !x)
      }}>
      <text fg={theme.textMuted}>
        <span style={{ fg: theme.textMuted }}>{label()}</span>
      </text>
      <Show when={open() && content()}>
        <box paddingLeft={2} marginTop={1}>
          <text fg={theme.textMuted} wrapMode="word">
            {content()}
          </text>
        </box>
      </Show>
    </box>
  )
}

//  defensive fallback for any future Part types that arrive without a
// dedicated component. Surfaces the part's existence instead of silently
// dropping it (the pre-fix behavior -- the user could not see the rebuild
// marker even though it was emitted). Not a substitute for a proper
// component; the long-term fix is to add typed renderers per part kind.
function UnknownPart(props: { last: boolean; part: Part; message: AssistantMessage }) {
  const { theme } = useTheme()
  const typeName = createMemo(() => String(props.part?.type ?? "unknown"))
  return (
    <box paddingLeft={3} marginTop={1} flexShrink={0}>
      <text fg={theme.textMuted}>
        <span style={{ fg: theme.textMuted }}>[unsupported part type: {typeName()}]</span>
      </text>
    </box>
  )
}

// Pending messages moved to individual tool pending functions

function ToolPart(props: { last: boolean; part: ToolPart; message: AssistantMessage }) {
  const ctx = use()
  const display = createMemo(() => toolDisplay(props.part.tool))

  // Hide tool if showDetails is false and tool completed successfully
  const shouldHide = createMemo(() => {
    if (ctx.showDetails()) return false
    if (props.part.state.status !== "completed") return false
    return true
  })

  const peerView = createMemo(() =>
    peerToolView({
      tool: props.part.tool,
      metadata: props.part.state.status === "pending" ? {} : props.part.state.metadata,
      output: props.part.state.status === "completed" ? props.part.state.output : undefined,
    }),
  )

  const toolprops = {
    get metadata() {
      return props.part.state.status === "pending" ? {} : (props.part.state.metadata ?? {})
    },
    get input() {
      return props.part.state.input ?? {}
    },
    get output() {
      return props.part.state.status === "completed" ? props.part.state.output : undefined
    },
    get tool() {
      return props.part.tool
    },
    get part() {
      return props.part
    },
  }

  return (
    <Show when={!shouldHide() || peerView()}>
      <Switch>
        <Match when={peerView()}>{(view) => <PeerTool view={view()} part={props.part} />}</Match>
        <Match when={display() === "bash"}>
          <Shell {...toolprops} />
        </Match>
        <Match when={display() === "glob"}>
          <Glob {...toolprops} />
        </Match>
        <Match when={display() === "read"}>
          <Read {...toolprops} />
        </Match>
        <Match when={display() === "grep"}>
          <Grep {...toolprops} />
        </Match>
        <Match when={display() === "webfetch"}>
          <WebFetch {...toolprops} />
        </Match>
        <Match when={display() === "websearch"}>
          <WebSearch {...toolprops} />
        </Match>
        <Match when={display() === "view_image"}>
          <ViewImage {...toolprops} />
        </Match>
        <Match when={display() === "write"}>
          <Write {...toolprops} />
        </Match>
        <Match when={display() === "edit"}>
          <Edit {...toolprops} />
        </Match>
        <Match when={display() === "supervisor"}>
          <SupervisorTask {...toolprops} />
        </Match>
        <Match when={display() === "task"}>
          <Task {...toolprops} />
        </Match>
        <Match when={display() === "apply_patch"}>
          <ApplyPatch {...toolprops} />
        </Match>
        <Match when={display() === "todowrite"}>
          <TodoWrite {...toolprops} />
        </Match>
        <Match when={display() === "question"}>
          <Question {...toolprops} />
        </Match>
        <Match when={display() === "skill"}>
          <Skill {...toolprops} />
        </Match>
        <Match when={display() === "plan_exit"}>
          <PlanExit {...toolprops} />
        </Match>
        <Match when={display() === "workflow"}>
          <Workflow {...toolprops} />
        </Match>
        <Match when={isOwnTool(props.part.tool)}>
          <OwnTool {...toolprops} />
        </Match>
        <Match when={true}>
          <GenericTool {...toolprops} />
        </Match>
      </Switch>
    </Show>
  )
}

type ToolProps = {
  input: Record<string, unknown>
  metadata: Record<string, unknown>
  tool: string
  output?: string
  part: ToolPart
}
// Hordecode-own (peer visibility): a message to another session is always shown. Starts
// folded to one line (like Claude Code's message cards), click expands.
function PeerTool(props: { view: NonNullable<ReturnType<typeof peerToolView>>; part: ToolPart }) {
  const { theme } = useTheme()
  const [collapsed, setCollapsed] = createSignal(true)
  const sync = useSync()
  const replied = createMemo(() =>
    peerReply(
      Object.values(sync.data.message[props.part.sessionID] ?? {})
        .flat()
        .flatMap((message) => sync.data.part[message.id] ?? []),
      props.view.to,
      props.view.messageID,
    ),
  )
  return (
    <BlockTool
      title={props.view.title + (props.view.cost === undefined ? "" : ` · $${props.view.cost.toFixed(4)}`)}
      part={props.part}
      spinner={props.part.state.status === "running"}
      onClick={() => setCollapsed((value) => !value)}
    >
      <Show
        when={!collapsed()}
        fallback={
          <text fg={theme.textMuted}>
            {oneLine(props.view.reply ? `${props.view.replyLabel}: ${props.view.reply}` : replied() ? "reply received: " + replied() : "sent: " + props.view.sent) +
              " (click to expand)"}
          </text>
        }
      >
        <box gap={1}>
          <text fg={theme.text}>{"sent: " + props.view.sent}</text>
          <Show when={props.view.reply}>
            <text fg={theme.text}>{`${props.view.replyLabel}: ${props.view.reply}`}</text>
          </Show>
          <Show when={replied()}>
            <text fg={theme.text}>{"reply received: " + replied()}</text>
          </Show>
          <Show when={props.view.state}>
            <text fg={theme.textMuted}>{"state: " + props.view.state}</text>
          </Show>
        </box>
      </Show>
    </BlockTool>
  )
}

// The asked side showed the whole question as a wall of text; fold to one line, click expands.
function oneLine(text: string, max = 110) {
  const flat = text.replace(/\s+/g, " ").trim()
  return flat.length > max ? flat.slice(0, max - 3) + "..." : flat
}
function PeerNote(props: { id: string; view: NonNullable<ReturnType<typeof peerNoteView>> }) {
  const { theme } = useTheme()
  const [open, setOpen] = createSignal(false)
  return (
    <box id={props.id} border={["left"]} borderColor={theme.warning} customBorderChars={SplitBorder.customBorderChars} paddingLeft={2} marginTop={1} flexShrink={0} onMouseUp={() => setOpen((v) => !v)}>
      <Show
        when={open()}
        fallback={
          <text fg={theme.warning}>
            {"› " + props.view.short + ": " + oneLine(props.view.question) + " · " + props.view.state + (props.view.state === "answering" ? " · esc twice to stop" : "") + " (click to expand)"}
          </text>
        }
      >
      <text fg={theme.warning}>{props.view.title + " · untrusted, not from you · click to collapse"}</text>
      <text fg={theme.text}>{"asked: " + props.view.question}</text>
      <Show when={props.view.tools.length > 0}>
        <text fg={theme.textMuted}>{"tools run: " + props.view.tools.join(", ")}</text>
      </Show>
      <Show when={props.view.reply}>
        <text fg={theme.text}>{"reply sent: " + props.view.reply}</text>
      </Show>
      <text fg={theme.textMuted}>
        {props.view.state +
          (props.view.state === "answering" ? " · esc twice to stop" : "") +
          (props.view.durationMs === undefined ? "" : " · " + Locale.duration(props.view.durationMs)) +
          (props.view.cost === undefined ? "" : ` · $${props.view.cost.toFixed(4)}`)}
      </text>
      </Show>
    </box>
  )
}

function GenericTool(props: ToolProps) {
  const { theme } = useTheme()
  const ctx = use()
  const output = createMemo(() => props.output?.trim() ?? "")
  const [expanded, setExpanded] = createSignal(false)
  const maxLines = 3
  const maxChars = createMemo(() => maxLines * Math.max(20, ctx.width - 6))
  const collapsed = createMemo(() => collapseToolOutput(output(), maxLines, maxChars()))
  const limited = createMemo(() => {
    if (expanded() || !collapsed().overflow) return output()
    return collapsed().output
  })

  return (
    <Show
      when={props.output && ctx.showGenericToolOutput()}
      fallback={
        <InlineTool icon="⚙" pending="Writing command…" complete={true} part={props.part}>
          {props.tool} {input(props.input)}
        </InlineTool>
      }
    >
      <BlockTool
        title={`# ${props.tool} ${input(props.input)}`}
        part={props.part}
        onClick={collapsed().overflow ? () => setExpanded((prev) => !prev) : undefined}
      >
        <box gap={1}>
          <text fg={theme.text}>{limited()}</text>
          <Show when={collapsed().overflow}>
            <text fg={theme.textMuted}>{expanded() ? "Click to collapse" : "Click to expand"}</text>
          </Show>
        </box>
      </BlockTool>
    </Show>
  )
}

// Hordecode-own (UXEYE G1/G4): fork tools fall to GenericTool upstream (opencode-1.19.6 packages/tui
// src/routes/session/index.tsx GenericTool, input only). Here the collapsed row shows a result summary
// from the part state; a click expands the full output inline, or opens the child session of a
// `session` tool row, like a Task row. No request is made.
function OwnTool(props: ToolProps) {
  const { theme } = useTheme()
  const ctx = use()
  const { navigate } = useRoute()
  const [expanded, setExpanded] = createSignal(false)
  const output = createMemo(() => props.output?.trim() ?? "")
  const title = createMemo(() =>
    props.part.state.status === "completed" || props.part.state.status === "running" ? props.part.state.title : undefined,
  )
  const summary = createMemo(() =>
    ownToolSummary({ tool: props.tool, input: props.input, metadata: props.metadata, output: props.output, title: title() }),
  )
  const child = createMemo(() =>
    ownToolChildSession({ tool: props.tool, metadata: props.metadata, sessionID: props.part.sessionID }),
  )
  const expandable = createMemo(() => output().length > 0)
  const onClick = createMemo(() => {
    const target = child()
    if (target) return () => navigate({ type: "session", sessionID: target })
    if (expandable()) return () => setExpanded((prev) => !prev)
    return undefined
  })
  const open = createMemo(() => !child() && expandable() && (expanded() || ctx.showGenericToolOutput()))

  return (
    <Show
      when={open()}
      fallback={
        <InlineTool icon="⚙" pending="Running…" complete={summary() ?? true} part={props.part} onClick={onClick()}>
          {props.tool} {summary() ?? input(props.input)}
        </InlineTool>
      }
    >
      <BlockTool title={`# ${props.tool} ${summary() ?? input(props.input)}`} part={props.part} onClick={() => setExpanded(false)}>
        <box gap={1}>
          <text fg={theme.text}>{output()}</text>
          <text fg={theme.textMuted}>Click to collapse</text>
        </box>
      </BlockTool>
    </Show>
  )
}

// Inline rendering for a `plan_exit` tool call. Shown as a compact one-liner
// unless the agent left feedback text ("switched === false" — user cancelled the
// plan switch), in which case the feedback displays below the tool line.
function PlanExit(props: ToolProps) {
  const { theme } = useTheme()
  const dismissed = createMemo(
    () => props.part.state.status === "completed" && props.part.state.metadata?.switched === false,
  )
  const feedback = createMemo(() => (dismissed() ? props.metadata.feedback : undefined))

  return (
    <>
      <InlineTool icon="⚙" pending="Asking..." complete={true} part={props.part} dismissed={dismissed()}>
        plan_exit
      </InlineTool>
      <Show when={feedback()}>
        <box paddingLeft={6}>
          <text fg={theme.textMuted}>{feedback() as string}</text>
        </box>
      </Show>
    </>
  )
}

/** Wall-clock duration of a finished tool part (completed or error), or undefined while pending/running. */
function toolDuration(part: ToolPart | undefined): string | undefined {
  if (!part) return undefined
  const state = part.state
  if (state.status !== "completed" && state.status !== "error") return undefined
  const time = state.time
  if (typeof time?.start !== "number" || typeof time?.end !== "number") return undefined
  return Locale.duration(time.end - time.start)
}

function InlineTool(props: {
  icon: string
  iconColor?: RGBA
  color?: RGBA
  complete: unknown
  pending: string
  failure?: string
  spinner?: boolean
  subagent?: boolean
  dismissed?: boolean
  children: JSX.Element
  part: ToolPart
  onClick?: () => void
}) {
  const { theme } = useTheme()
  const ctx = use()
  const sync = useSync()
  const renderer = useRenderer()
  const [hover, setHover] = createSignal(false)
  const [errorExpanded, setErrorExpanded] = createSignal(false)

  const permission = createMemo(() => {
    const callID = sync.data.permission[ctx.sessionID]?.at(0)?.tool?.callID
    if (!callID) return false
    return callID === props.part.callID
  })

  const error = createMemo(() => (props.part.state.status === "error" ? props.part.state.error : undefined))

  const denied = createMemo(
    () =>
      error()?.includes("QuestionRejectedError") ||
      error()?.includes("rejected permission") ||
      error()?.includes("specified a rule") ||
      error()?.includes("user dismissed"),
  )

  const recoverable = createMemo(() => props.part.state.status === "error" && props.part.state.metadata?.recoverable === true)

  const failed = createMemo(() => Boolean(error() && !denied() && !recoverable()))

  const strikethrough = createMemo(() => Boolean(denied() || recoverable() || props.dismissed))
  const effectiveComplete = createMemo(() => {
    if (props.complete) return props.complete
    if (props.part.state.status === "completed") return true
    return undefined
  })

  const clickable = createMemo(() => Boolean(props.onClick || failed()))
  const duration = createMemo(() => toolDuration(props.part))
  const fg = createMemo(() => {
    if (props.color) return props.color
    if (permission()) return theme.warning
    if (failed()) return theme.error
    if (hover() && props.onClick) return theme.text
    if (effectiveComplete()) return theme.textMuted
    return theme.text
  })

  return (
    <InlineToolRow
      id={`tool-inline-${props.subagent ? "subagent-" : ""}${props.part.messageID}-${props.part.id}`}
      icon={props.icon}
      iconColor={props.iconColor}
      color={fg()}
      errorColor={theme.error}
      failed={failed()}
      denied={strikethrough()}
      error={error()}
      errorExpanded={errorExpanded()}
      complete={effectiveComplete()}
      pending={props.pending}
      failure={props.failure}
      duration={duration()}
      spinner={props.spinner}
      subagent={props.subagent}
      separateAfter={(id) => id !== undefined && ctx.userMessageIDs().has(id)}
      onMouseOver={() => clickable() && setHover(true)}
      onMouseOut={() => setHover(false)}
      onMouseUp={() => {
        if (renderer.getSelection()?.getSelectedText()) return
        if (failed()) {
          setErrorExpanded((value) => !value)
          return
        }
        props.onClick?.()
      }}
    >
      {props.children}
    </InlineToolRow>
  )
}

export function InlineToolRow(props: {
  id?: string
  icon: string
  iconColor?: RGBA
  color?: RGBA
  errorColor?: RGBA
  failed?: boolean
  denied?: boolean
  error?: string
  errorExpanded?: boolean
  complete: unknown
  pending: string
  failure?: string
  duration?: string
  spinner?: boolean
  subagent?: boolean
  separate?: boolean
  children: JSX.Element
  separateAfter?: (id: string | undefined) => boolean
  onMouseOver?: () => void
  onMouseOut?: () => void
  onMouseUp?: () => void
}) {
  return (
    <box
      id={props.id}
      paddingLeft={3}
      onMouseOver={props.onMouseOver}
      onMouseOut={props.onMouseOut}
      onMouseUp={props.onMouseUp}
      ref={(el: BoxRenderable) => {
        setPreLayoutSiblingMargin(el, (previous) => {
          const previousInline = previous?.id.startsWith("tool-inline-") ?? false
          const previousSubagent = previous?.id.startsWith("tool-inline-subagent-") ?? false
          return props.separate ||
            previous?.id.startsWith("text-") ||
            previous?.id.startsWith("tool-block-") ||
            previous?.id.startsWith("assistant-error-") ||
            previous?.id.startsWith("assistant-summary-") ||
            (previousInline && previousSubagent !== Boolean(props.subagent)) ||
            props.separateAfter?.(previous?.id)
            ? 1
            : 0
        })
      }}
    >
      <Switch>
        <Match when={props.spinner}>
          <Spinner color={props.color} children={props.children} />
        </Match>
        <Match when={true}>
          <Show
            fallback={
              <text
                paddingLeft={3}
                fg={props.color}
                attributes={props.denied ? TextAttributes.STRIKETHROUGH : undefined}
              >
                ~ {props.pending}
              </text>
            }
            when={props.complete || props.failed}
          >
            <box flexDirection="row">
              <text
                width={INLINE_TOOL_ICON_WIDTH}
                fg={props.failed ? props.errorColor : (props.iconColor ?? props.color)}
                attributes={props.denied ? TextAttributes.STRIKETHROUGH : undefined}
              >
                {props.icon}
              </text>
              <text
                flexGrow={1}
                fg={props.failed ? props.errorColor : props.color}
                attributes={props.denied ? TextAttributes.STRIKETHROUGH : undefined}
              >
                {props.failed && !props.complete ? (props.failure ?? props.children) : props.children}
              </text>
              <Show when={props.duration && props.complete}>
                <text fg={props.failed ? props.errorColor : props.color} attributes={props.denied ? TextAttributes.STRIKETHROUGH : undefined}>
                  {" · "}
                  {props.duration}
                </text>
              </Show>
            </box>
          </Show>
        </Match>
      </Switch>
      <Show when={props.failed && props.errorExpanded}>
        <box paddingLeft={INLINE_TOOL_ICON_WIDTH}>
          <text fg={props.errorColor}>{props.error}</text>
        </box>
      </Show>
    </box>
  )
}

// Structured output is a message-level field (AssistantMessage.structured), not a
// part, so the parts loop never shows it. Agents called with a schema (common in
// workflows) put their whole answer here — render it as syntax-highlighted JSON so
// it's not invisible. Collapsible for large payloads.
function StructuredOutput(props: { value: unknown }) {
  const { theme, syntax } = useTheme()
  const [collapsed, setCollapsed] = createSignal(false)
  const json = createMemo(() => {
    try {
      return JSON.stringify(props.value, null, 2)
    } catch {
      return String(props.value)
    }
  })
  const lineCount = createMemo(() => json().split("\n").length)
  const overflow = createMemo(() => lineCount() > 20)
  const shown = createMemo(() => (collapsed() ? json().split("\n").slice(0, 20).join("\n") + "\n…" : json()))
  return (
    <box paddingLeft={3} marginTop={1} flexDirection="column" flexShrink={0}>
      <box flexDirection="row" gap={1} onMouseUp={() => overflow() && setCollapsed((p) => !p)}>
        <text fg={theme.accent} attributes={TextAttributes.BOLD}>
          ⊟ structured output
        </text>
        <Show when={overflow()}>
          <text fg={theme.textMuted}>
            · {lineCount()} lines{collapsed() ? " · click to expand" : ""}
          </text>
        </Show>
      </box>
      <box marginTop={1}>
        <code filetype="json" drawUnstyledText={false} syntaxStyle={syntax()} content={shown()} fg={theme.text} />
      </box>
    </box>
  )
}

function CollapsibleError(props: { error: string; paddingLeft?: number }) {
  const { theme } = useTheme()
  const renderer = useRenderer()
  const [expanded, setExpanded] = createSignal(false)
  const lineCount = createMemo(() => props.error.split("\n").length)

  return (
    <box
      paddingLeft={props.paddingLeft}
      onMouseUp={(evt) => {
        evt.stopPropagation()
        if (renderer.getSelection()?.getSelectedText()) return
        setExpanded((prev) => !prev)
      }}
    >
      <Show
        when={expanded()}
        fallback={
          <text fg={theme.error}>
            + Error ({lineCount()} {lineCount() === 1 ? "line" : "lines"})
          </text>
        }
      >
        <text fg={theme.error}>- Error</text>
        <box paddingLeft={2}>
          <text fg={theme.error}>{props.error}</text>
        </box>
      </Show>
    </box>
  )
}

// Workflow tool — inline panel showing live progress of a workflow run.
function Workflow(props: ToolProps) {
  const sync = useSync()
  const fullRoute = useRoute()

  const operation = createMemo(() => {
    const op = (props.input as { operation?: string }).operation
    return typeof op === "string" ? op : "run"
  })

  const runID = createMemo(
    () => (props.metadata.runID as string | undefined) ?? (props.input as { run_id?: string }).run_id,
  )

  const run = createMemo(() => {
    const id = runID()
    if (!id) return undefined
    return sync.data.workflow[id]
  })

  const isRunning = createMemo(() => {
    if (props.part.state.status === "running") return true
    const r = run()
    return r?.status === "running"
  })

  const transcript = createMemo(() => {
    const t = (props.metadata as { transcript?: { kind: "phase" | "log"; text: string }[] }).transcript
    return Array.isArray(t) ? t : []
  })

  const name = createMemo(() => run()?.name ?? (props.input as { name?: string }).name ?? "inline")
  const status = createMemo(() => run()?.status ?? (props.metadata.status as string | undefined))

  const counters = createMemo(() => {
    const m = (props.metadata as { counters?: { running: number; succeeded: number; failed: number } }).counters
    if (m) return m
    const r = run()
    return r ? { running: r.running, succeeded: r.succeeded, failed: r.failed } : undefined
  })
  const currentPhase = createMemo(
    () => (props.metadata as { currentPhase?: string }).currentPhase ?? run()?.currentPhase,
  )

  return (
    <Show when={operation() === "run"} fallback={
      <InlineTool icon="⚡" spinner={isRunning()} pending="Starting workflow..." complete={true} part={props.part}>
        {`workflow ${operation()}${runID() ? ` ${runID()}` : ""}`}
      </InlineTool>
    }>
      <WorkflowPanel
        name={name()}
        status={status()}
        counters={counters()}
        currentPhase={currentPhase()}
        transcript={transcript()}
        running={isRunning()}
        part={props.part}
        onOpen={
          runID() && fullRoute.data.type === "session"
            ? () => {
                const d = fullRoute.data
                if (d.type === "session") fullRoute.navigate({ ...d, workflowRunID: runID() })
              }
            : undefined
        }
      />
    </Show>
  )
}

const WORKFLOW_PANEL_TAIL = 12
const workflowScrollByRun = new Map<string, number>()

function WorkflowPanel(props: {
  name: string
  status?: string
  counters?: { succeeded: number; failed: number; running: number }
  currentPhase?: string
  transcript: { kind: "phase" | "log"; text: string }[]
  running: boolean
  part: ToolPart
  onOpen?: () => void
}) {
  const { theme } = useTheme()
  const renderer = useRenderer()
  const [collapsed, setCollapsed] = createSignal(false)
  const [openHover, setOpenHover] = createSignal(false)

  const statusColor = createMemo(() => {
    const s = props.status
    if (s === "completed") return theme.success
    if (s === "failed") return theme.error
    if (s === "cancelled") return theme.textMuted
    return theme.warning
  })

  const hiddenCount = createMemo(() => Math.max(0, props.transcript.length - WORKFLOW_PANEL_TAIL))
  const entries = createMemo(() => (collapsed() ? [] : props.transcript.slice(-WORKFLOW_PANEL_TAIL)))

  return (
    <box
      border={["left"]}
      paddingTop={1}
      paddingBottom={1}
      paddingLeft={2}
      marginTop={1}
      gap={1}
      backgroundColor={theme.backgroundPanel}
      customBorderChars={SplitBorder.customBorderChars}
      borderColor={statusColor()}
      onMouseUp={() => {
        if (renderer.getSelection()?.getSelectedText()) return
        setCollapsed((p) => !p)
      }}
    >
      <box flexDirection="row" gap={1} paddingLeft={3}>
        <Show when={props.running} fallback={<text fg={theme.accent} attributes={TextAttributes.BOLD}>⚡</text>}>
          <Spinner color={theme.accent} />
        </Show>
        <text attributes={TextAttributes.BOLD} fg={theme.accent}>
          {props.name}
        </text>
        <Show when={props.status}>
          <text fg={statusColor()} attributes={TextAttributes.BOLD}>
            {props.status}
          </text>
        </Show>
        <Show when={props.currentPhase}>
          <text fg={theme.textMuted}>· {props.currentPhase}</text>
        </Show>
        <Show when={props.counters}>
          <text fg={theme.success}>{props.counters!.succeeded}✓</text>
          <text fg={props.counters!.failed > 0 ? theme.error : theme.textMuted}>{props.counters!.failed}✗</text>
          <text fg={props.counters!.running > 0 ? theme.warning : theme.textMuted}>{props.counters!.running}⟳</text>
        </Show>
        <Show when={props.onOpen}>
          <box flexGrow={1} />
          <text
            fg={openHover() ? theme.text : theme.markdownLink}
            onMouseOver={() => setOpenHover(true)}
            onMouseOut={() => setOpenHover(false)}
            onMouseUp={(evt) => {
              evt.stopPropagation()
              if (renderer.getSelection()?.getSelectedText()) return
              props.onOpen?.()
            }}
          >
            open ↗
          </text>
        </Show>
      </box>
      <Show
        when={!collapsed()}
        fallback={
          <text paddingLeft={3} fg={theme.textMuted}>
            {props.transcript.length} lines · click to expand
          </text>
        }
      >
        <box paddingLeft={3}>
          <Show when={hiddenCount() > 0}>
            <text fg={theme.textMuted}>+{hiddenCount()} earlier lines · open detail for full history</text>
          </Show>
          <For each={entries()}>
            {(e) => (
              <Show
                when={e.kind === "phase"}
                fallback={<text fg={theme.text}>{e.text}</text>}
              >
                <text fg={theme.accent} attributes={TextAttributes.BOLD}>
                  ▸ {e.text}
                </text>
              </Show>
            )}
          </For>
        </box>
      </Show>
    </box>
  )
}

// Full-screen workflow detail page — occupies the conversation column and shows
// one run's structure tree + transcript, live while running.
function WorkflowPage(props: {
  runID: string
  onBack: () => void
  onOpenAgent: (supervisorID: string) => void
  onOpenChild: (childRunID: string) => void
}) {
  const sync = useSync()
  const toast = useToast()
  const dialog = useDialog()
  const { theme } = useTheme()
  const renderer = useRenderer()
  const tuiConfig = useTuiConfig()
  const scrollAcceleration = createMemo(() => getScrollAcceleration(tuiConfig))
  let pageScroll: ScrollBoxRenderable | undefined

  const run = createMemo(() => sync.data.workflow[props.runID])

  const liveActivity = (_supervisorID: string): string | undefined => {
    const sid = run()?.sessionID
    if (!sid) return undefined
    const buckets = sync.data.message[sid]
    const msgs = buckets ? Object.values(buckets).flat() : undefined
    if (!msgs) return undefined
    const last = msgs[msgs.length - 1]
    if (!last) return undefined
    const parts = sync.data.part[last.id] ?? []
    for (let i = parts.length - 1; i >= 0; i--) {
      const p = parts[i] as { type?: string; tool?: string; text?: string }
      if (p.type === "tool" && p.tool) return `⚙ ${p.tool}`
      if (p.type === "text" && p.text) return p.text
    }
    return undefined
  }
  const transcript = createMemo(() => sync.data.workflowTranscript[props.runID] ?? [])
  const structure = createMemo(() => sync.data.workflowStructure[props.runID] ?? [])

  createEffect(
    on(
      () => props.runID,
      (runID) => {
        sync.loadWorkflowTranscript(runID)
        sync.loadWorkflowStructure(runID)
        const saved = workflowScrollByRun.get(runID)
        if (saved) {
          let tries = 0
          const restore = () => {
            if (pageScroll) pageScroll.scrollTop = saved
            if (++tries < 5 && (pageScroll?.scrollTop ?? 0) < saved - 1) setTimeout(restore, 60)
          }
          setTimeout(restore, 0)
        } else if (pageScroll) {
          pageScroll.scrollTop = 0
        }
        onCleanup(() => {
          if (pageScroll) workflowScrollByRun.set(runID, pageScroll.scrollTop)
        })
      },
    ),
  )

  // Poll a run's structure and transcript once a second until it reaches a terminal status.
  createEffect(() => {
    const runID = props.runID
    const status = run()?.status
    if (!workflowPollActive(status)) {
      // Final fetch so the view matches the terminal state it just reached.
      sync.loadWorkflowStructure(runID)
      sync.loadWorkflowTranscript(runID)
      return
    }
    const unknown = !status
    const limit = unknown ? 60 : 1800
    let polls = 0
    const interval = setInterval(() => {
      polls += 1
      if (polls > limit) {
        clearInterval(interval)
        console.warn(`workflow polling stopped after ${limit} attempts for ${runID}`)
        try {
          toast.show({
            variant: "error",
            message: `Workflow status polling stopped after ${limit} attempts`,
            duration: 6000,
          })
        } catch {}
        return
      }
      sync.loadWorkflowStructure(runID)
      sync.loadWorkflowTranscript(runID)
    }, 1000)
    onCleanup(() => clearInterval(interval))
  })

  const statusColor = createMemo(() => {
    const s = run()?.status
    if (s === "completed") return theme.success
    if (s === "failed") return theme.error
    if (s === "cancelled") return theme.textMuted
    return theme.warning
  })

  const resumable = createMemo(() => {
    const s = run()?.status
    return s === "running" || s === "failed" || s === "cancelled"
  })
  const resume = async () => {
    const ok = await DialogConfirm.show(
      dialog,
      "Resume workflow",
      `Re-run "${run()?.name ?? props.runID}"? This re-executes the workflow and may incur cost.`,
    )
    if (ok === true) void sync.resumeWorkflow(props.runID)
  }

  return (
    <box flexGrow={1} gap={1}>
      <box flexDirection="row" gap={1} flexShrink={0}>
        <text
          fg={theme.text}
          onMouseUp={() => {
            if (renderer.getSelection()?.getSelectedText()) return
            props.onBack()
          }}
        >
          ‹ Main
        </text>
        <box flexGrow={1} />
        <text attributes={TextAttributes.BOLD} fg={theme.accent}>
          {run()?.name ?? props.runID}
        </text>
        <Show when={run()?.status}>
          <text attributes={TextAttributes.BOLD} fg={statusColor()}>
            {run()!.status}
          </text>
        </Show>
      </box>
      <Show when={run()}>
        <box flexDirection="row" gap={1} flexShrink={0}>
          <Show when={run()?.currentPhase}>
            <text fg={theme.textMuted}>{run()!.currentPhase}</text>
          </Show>
          <text fg={theme.success}>{run()!.succeeded}✓</text>
          <text fg={run()!.failed > 0 ? theme.error : theme.textMuted}>{run()!.failed}✗</text>
          <text fg={run()!.running > 0 ? theme.warning : theme.textMuted}>{run()!.running}⟳</text>
          <Show when={resumable()}>
            <text fg={theme.markdownLink} onMouseUp={() => void resume()}>
              ↻ resume
            </text>
          </Show>
        </box>
      </Show>
      <scrollbox
        ref={(r) => (pageScroll = r)}
        flexGrow={1}
        scrollAcceleration={scrollAcceleration()}
      >
        <WorkflowTree
          nodes={structure()}
          onOpenChild={props.onOpenChild}
          onOpenAgent={props.onOpenAgent}
          liveActivity={liveActivity}
        />
        <Show when={transcript().length > 0}>
          <box paddingTop={1}>
            <text fg={theme.textMuted}>transcript</text>
            <For each={transcript()}>
              {(e) => (
                <Show when={e.kind === "phase"} fallback={<text fg={theme.text}>{e.text}</text>}>
                  <text attributes={TextAttributes.BOLD} fg={theme.accent}>
                    ▸ {e.text}
                  </text>
                </Show>
              )}
            </For>
          </box>
        </Show>
        <Show when={run()?.error}>
          <text fg={theme.error}>{run()!.error}</text>
        </Show>
      </scrollbox>
    </box>
  )
}

function BlockTool(props: {
  title: string
  children: JSX.Element
  onClick?: () => void
  part?: ToolPart
  spinner?: boolean
}) {
  const { theme } = useTheme()
  const renderer = useRenderer()
  const [hover, setHover] = createSignal(false)
  const error = createMemo(() => (props.part?.state.status === "error" ? props.part.state.error : undefined))
  const duration = createMemo(() => toolDuration(props.part))
  return (
    <box
      id={props.part ? `tool-block-${props.part.messageID}-${props.part.id}` : undefined}
      border={["left"]}
      paddingTop={1}
      paddingBottom={1}
      paddingLeft={2}
      marginTop={1}
      gap={1}
      backgroundColor={hover() ? theme.backgroundMenu : theme.backgroundPanel}
      customBorderChars={SplitBorder.customBorderChars}
      borderColor={theme.background}
      onMouseOver={() => props.onClick && setHover(true)}
      onMouseOut={() => setHover(false)}
      onMouseUp={() => {
        if (renderer.getSelection()?.getSelectedText()) return
        props.onClick?.()
      }}
    >
      <Show
        when={props.spinner}
        fallback={
          <text paddingLeft={3} fg={theme.textMuted}>
            {props.title}
            <Show when={duration()}>{" · " + duration()}</Show>
          </text>
        }
      >
        <Spinner color={theme.textMuted}>{props.title.replace(/^# /, "")}</Spinner>
      </Show>
      {props.children}
      <Show when={error()}>
        <CollapsibleError error={error()!} paddingLeft={3} />
      </Show>
    </box>
  )
}

// FORK_DELTA (SF-D9): an interrupted shell call can have no streamed command.
// Name the state so the row is not a bare "$" line.
export function shellCommandLabel(command: unknown, interrupted: boolean) {
  const value = stringValue(command)
  if (value) return value
  return interrupted ? "interrupted" : ""
}

function Shell(props: ToolProps) {
  const { theme } = useTheme()
  const pathFormatter = usePathFormatter()
  const ctx = use()
  const isRunning = createMemo(() => props.part.state.status === "running")
  const interrupted = createMemo(
    () => props.part.state.status === "error" && props.part.state.metadata?.interrupted === true,
  )
  const command = createMemo(() => shellCommandLabel(props.input.command, interrupted()))
  const output = createMemo(() => stripAnsi(stringValue(props.metadata.output)?.trim() ?? ""))
  const [expanded, setExpanded] = createSignal(false)
  const maxLines = 10
  const maxChars = createMemo(() => maxLines * Math.max(20, ctx.width - 6))
  const collapsed = createMemo(() => collapseToolOutput(output(), maxLines, maxChars()))
  const limited = createMemo(() => {
    if (expanded() || !collapsed().overflow) return output()
    return collapsed().output
  })

  const workdirDisplay = createMemo(() => {
    const workdir = stringValue(props.input.workdir)
    if (!workdir || workdir === ".") return undefined
    return pathFormatter.format(workdir)
  })

  const title = createMemo(() => {
    const desc = stringValue(props.input.description) ?? "Shell"
    const wd = workdirDisplay()
    if (!wd) return `# ${desc}`
    if (desc.includes(wd)) return `# ${desc}`
    return `# ${desc} in ${wd}`
  })

  return (
    <Switch>
      <Match when={stringValue(props.metadata.output) !== undefined}>
        <BlockTool
          title={title()}
          part={props.part}
          spinner={isRunning()}
          onClick={collapsed().overflow ? () => setExpanded((prev) => !prev) : undefined}
        >
          <box gap={1}>
            <text fg={theme.text}>$ {command()}</text>
            <Show when={output()}>
              <text fg={theme.text}>{limited()}</text>
            </Show>
            <Show when={collapsed().overflow}>
              <text fg={theme.textMuted}>{expanded() ? "Click to collapse" : "Click to expand"}</text>
            </Show>
          </box>
        </BlockTool>
      </Match>
      <Match when={true}>
        <InlineTool icon="$" pending="Writing command…" complete={command()} part={props.part}>
          {command()}
        </InlineTool>
      </Match>
    </Switch>
  )
}

function Write(props: ToolProps) {
  const { theme, syntax } = useTheme()
  const pathFormatter = usePathFormatter()
  const code = createMemo(() => {
    return stringValue(props.input.content) ?? ""
  })

  return (
    <Switch>
      <Match when={props.metadata.diagnostics !== undefined}>
        <BlockTool title={"# Wrote " + pathFormatter.format(stringValue(props.input.filePath))} part={props.part}>
          <line_number fg={theme.textMuted} minWidth={3} paddingRight={1}>
            <code
              conceal={false}
              fg={theme.text}
              filetype={filetype(stringValue(props.input.filePath))}
              syntaxStyle={syntax()}
              content={code()}
            />
          </line_number>
          <Diagnostics diagnostics={props.metadata.diagnostics} filePath={stringValue(props.input.filePath) ?? ""} />
        </BlockTool>
      </Match>
      <Match when={true}>
        <InlineTool icon="←" pending="Preparing write…" complete={stringValue(props.input.filePath)} part={props.part}>
          Write {pathFormatter.format(stringValue(props.input.filePath))}
        </InlineTool>
      </Match>
    </Switch>
  )
}

function Glob(props: ToolProps) {
  const pathFormatter = usePathFormatter()
  return (
    <InlineTool icon="✱" pending="Finding files…" complete={stringValue(props.input.pattern)} part={props.part}>
      Glob "{stringValue(props.input.pattern)}"{" "}
      <Show when={stringValue(props.input.path)}>in {pathFormatter.format(stringValue(props.input.path))} </Show>
      <Show when={numberValue(props.metadata.count)}>
        ({numberValue(props.metadata.count)} {numberValue(props.metadata.count) === 1 ? "match" : "matches"})
      </Show>
    </InlineTool>
  )
}

function Read(props: ToolProps) {
  const { theme } = useTheme()
  const pathFormatter = usePathFormatter()
  const isRunning = createMemo(() => props.part.state.status === "running")
  const loaded = createMemo(() => {
    if (props.part.state.status !== "completed") return []
    if (props.part.state.time.compacted) return []
    const value = props.metadata.loaded
    if (!value || !Array.isArray(value)) return []
    return value.filter((p): p is string => typeof p === "string")
  })
  return (
    <>
      <InlineTool
        icon="→"
        pending="Reading file…"
        complete={stringValue(props.input.filePath)}
        spinner={isRunning()}
        part={props.part}
      >
        Read {pathFormatter.format(stringValue(props.input.filePath))} {input(props.input, ["filePath"])}
      </InlineTool>
      <For each={loaded()}>
        {(filepath, index) => (
          <box id={`tool-inline-loaded-${props.part.messageID}-${props.part.id}-${index()}`} paddingLeft={3}>
            <text paddingLeft={3} fg={theme.textMuted}>
              ↳ Loaded {pathFormatter.format(filepath)}
            </text>
          </box>
        )}
      </For>
    </>
  )
}

function Grep(props: ToolProps) {
  const pathFormatter = usePathFormatter()
  return (
    <InlineTool icon="✱" pending="Searching content…" complete={stringValue(props.input.pattern)} part={props.part}>
      Grep "{stringValue(props.input.pattern)}"{" "}
      <Show when={stringValue(props.input.path)}>in {pathFormatter.format(stringValue(props.input.path))} </Show>
      <Show when={numberValue(props.metadata.matches)}>
        ({numberValue(props.metadata.matches)} {numberValue(props.metadata.matches) === 1 ? "match" : "matches"})
      </Show>
    </InlineTool>
  )
}

function WebFetch(props: ToolProps) {
  return (
    <InlineTool icon="%" pending="Fetching from the web…" complete={stringValue(props.input.url)} part={props.part}>
      WebFetch {stringValue(props.input.url)}
    </InlineTool>
  )
}

function WebSearch(props: ToolProps) {
  return (
    <InlineTool icon="◈" pending="Searching web…" complete={stringValue(props.input.query)} part={props.part}>
      {webSearchProviderLabel(props.metadata.provider)} "{stringValue(props.input.query)}"{" "}
      <Show when={numberValue(props.metadata.numResults)}>({numberValue(props.metadata.numResults)} results)</Show>
    </InlineTool>
  )
}

function ViewImage(props: ToolProps) {
  const pathFormatter = usePathFormatter()
  return (
    <InlineTool icon="◎" pending="Viewing image..." complete={stringValue(props.input.path)} part={props.part}>
      View {pathFormatter.format(stringValue(props.input.path))}
    </InlineTool>
  )
}

function Task(props: ToolProps) {
  const { theme } = useTheme()
  const route = useRoute()
  const { navigate } = route
  const sync = useSync()
  const dialog = useDialog()

  onMount(() => {
    const sessionID = stringValue(props.metadata.sessionId)
    if (sessionID && !Object.values(sync.data.message[sessionID] ?? {}).flat().length) void sync.session.sync(sessionID).catch(() => {})
  })

  const sessionID = createMemo(() => stringValue(props.metadata.sessionId))
  const messages = createMemo(() => selectMessages(sync.data.message[sessionID() ?? ""], "main", sessionID() ?? ""))

  const tools = createMemo(() => {
    return messages().flatMap((msg) =>
      (sync.data.part[msg.id] ?? [])
        .filter((part): part is ToolPart => part.type === "tool")
        .map((part) => ({ tool: part.tool, state: part.state })),
    )
  })

  const current = createMemo(() =>
    tools().findLast((x) => (x.state.status === "running" || x.state.status === "completed") && x.state.title),
  )

  const status = createMemo(() => sync.data.session_status[sessionID() ?? ""])
  const isRunning = createMemo(() => {
    const value = status()
    return (
      props.part.state.status === "running" ||
      (props.metadata.background === true && value !== undefined && value.type !== "idle")
    )
  })
  const retry = createMemo(() => {
    const value = status()
    if (value?.type !== "retry") return
    return value
  })

  const input = createMemo(() => {
    const raw = props.input as Partial<{ operation: Record<string, unknown> } & Record<string, unknown>>
    const unwrapped = (raw?.operation ?? raw) as Record<string, unknown>
    return unwrapped as Partial<{ description: string; summary: string; subagent_type: string; action: string; id: string; status: string }>
  })
  const inputAction = createMemo(() => {
    const raw = props.input as Partial<{ operation: { action: string }; action: string }>
    return (raw?.operation?.action as string | undefined) ?? (raw?.action as string | undefined)
  })
  const resolvedDescription = createMemo(() => {
    const desc = stringValue(input().description)
    if (desc) return desc
    const summary = stringValue(input().summary)
    if (summary) return summary
    const id = stringValue(input().id)
    if (id) return id
    const legacyDesc = stringValue((props.input as Record<string, unknown>).description)
    if (legacyDesc) return legacyDesc
    const agent = stringValue((props.input as Record<string, unknown>).subagent_type)
    if (agent) return Locale.titlecase(agent) + " Task"
    return "Task"
  })

  const duration = createMemo(() => {
    const first = messages().find((x) => x.role === "user")?.time.created
    const assistant = messages().findLast((x) => x.role === "assistant")?.time.completed
    if (!first || !assistant) return 0
    return assistant - first
  })

  const content = createMemo(() => {
    const description = resolvedDescription()
    const action = inputAction()
    let header: string
    if (action === "create") {
      const summary = stringValue(input().summary) ?? description
      header = `Create Task — ${summary}`
    } else if (action === "list") {
      const status = stringValue(input().status)
      header = status ? `List Tasks (${status})` : "List Tasks"
    } else if (action === "get") {
      header = `Get Task — ${stringValue(input().id) ?? description}`
    } else if (action === "start") {
      header = `Start Task — ${stringValue(input().id) ?? description}`
    } else if (action === "block") {
      header = `Block Task — ${stringValue(input().id) ?? description}`
    } else if (action === "unblock") {
      header = `Unblock Task — ${stringValue(input().id) ?? description}`
    } else if (action === "done") {
      header = `Complete Task — ${stringValue(input().id) ?? description}`
    } else if (action === "abandon") {
      header = `Abandon Task — ${stringValue(input().id) ?? description}`
    } else if (action === "rename") {
      const summary = stringValue(input().summary)
      const id = stringValue(input().id)
      if (summary && id) header = `Rename Task ${id} — ${summary}`
      else if (summary) header = `Rename Task — ${summary}`
      else header = `Rename Task — ${description}`
    } else {
      const rawAgent =
        stringValue(input().subagent_type) ??
        stringValue((props.input as Record<string, unknown>).subagent_type) ??
        "Task"
      if (rawAgent !== "Task") {
        const agent = Locale.titlecase(rawAgent)
        header = formatSubagentTitle(agent, description, props.metadata.background === true)
      } else {
        header = description
      }
    }
    let content = [header]

    const retrying = retry()
    if (isRunning() && retrying) {
      content.push(
        `↳ ${formatSubagentRetry(retrying.attempt, Locale.truncate(retrying.message, 80), retrying.max)}`,
      )
    } else if (isRunning() && tools().length > 0) {
      if (current()) {
        const state = current()!.state
        const title = state.status === "running" || state.status === "completed" ? state.title : undefined
        content.push(`↳ ${Locale.titlecase(current()!.tool)} ${title}`)
      } else content.push(`↳ ${formatSubagentToolcalls(tools().length)}`)
    }

    if (!isRunning() && props.part.state.status === "completed") {
      const actionForDuration = inputAction()
      const isOneShotTaskAction =
        actionForDuration === "create" ||
        actionForDuration === "list" ||
        actionForDuration === "get" ||
        actionForDuration === "start" ||
        actionForDuration === "block" ||
        actionForDuration === "unblock" ||
        actionForDuration === "done" ||
        actionForDuration === "abandon" ||
        actionForDuration === "rename"
      if (!isOneShotTaskAction) {
        content.push(`↳ ${formatCompletedSubagentDetail(tools().length, Locale.duration(duration()))}`)
      }
    }

    return content.join("\n")
  })

  const onClick = createMemo(() => {
    const action = inputAction()
    const taskID = stringValue(props.metadata.id) ?? stringValue(input().id)
    const target = taskRowTarget({
      action,
      childSessionID: sessionID(),
      retrying: Boolean(retry()),
      metadataID: stringValue(props.metadata.id),
      inputID: stringValue(input().id),
    })
    if (!target) return undefined
    return () => {
      if (target === "task" && taskID) return openTaskDetail(taskID)
      if (sessionID()) navigate({ type: "session", sessionID: sessionID()! })
      const status = retry()
      if (status) void DialogAlert.show(dialog, "Retry Error", status.message)
    }
  })

  const openTaskDetail = (taskID: string) => {
    // The board lives on the session that called the tool; walk up to the root when the row is in a child.
    let sid: string | undefined = props.part.sessionID
    let found: TaskDetail | undefined
    for (let hops = 0; sid && hops < 10 && !found; hops++) {
      found = (sync.data.task[sid] ?? []).find((t) => t.id === taskID) as TaskDetail | undefined
      sid = sync.session.get(sid)?.parentID ?? undefined
    }
    const task: TaskDetail = found ?? {
      id: taskID,
      status: stringValue(props.metadata.status),
      summary: stringValue(input().summary),
    }
    const record = task.owner
      ? Object.values(sync.data.supervisor).flat().find((r) => r.supervisor_id === task.owner && r.mode !== "main")
      : undefined
    const target = record ? navigateTarget(record, route.data.type === "session" ? route.data.sessionID : "", route.data) : undefined
    DialogTaskDetail.show(
      dialog,
      task,
      target ? { label: `${record!.agent} session`, open: () => navigate(target as Parameters<typeof navigate>[0]) } : undefined,
    )
  }

  return (
    <InlineTool
      icon={props.part.state.status === "completed" ? "✓" : "│"}
      subagent={true}
      color={retry() ? theme.error : undefined}
      spinner={isRunning()}
      complete={resolvedDescription()}
      pending="Delegating…"
      part={props.part}
      onClick={onClick()}
    >
      {content()}
    </InlineTool>
  )
}

const TASK_BOARD_ACTIONS = new Set(["create", "list", "get", "start", "block", "unblock", "done", "abandon", "rename"])

// Hordecode: a task-board row (no child session) opens a detail dialog for its task; a row with nothing to
// open gets no onClick, so InlineTool does not highlight it. Departs from opencode-1.19.6 packages/tui
// src/routes/session/index.tsx:2233 (Task row always navigates to its child session).
export function taskRowTarget(input: {
  action: string | undefined
  childSessionID: string | undefined
  retrying: boolean
  metadataID: string | undefined
  inputID: string | undefined
}): "child" | "retry" | "task" | undefined {
  if (input.action && TASK_BOARD_ACTIONS.has(input.action)) {
    return input.metadataID || input.inputID ? "task" : undefined
  }
  if (input.childSessionID) return "child"
  if (input.retrying) return "retry"
  return undefined
}

export function formatSubagentToolcalls(count: number) {
  return `${count} toolcall${count === 1 ? "" : "s"}`
}

export function formatSubagentTitle(agent: string, description: string, background: boolean) {
  return `${agent} Task${background ? " (background)" : ""} — ${description}`
}

export function formatSubagentRetry(attempt: number, message: string, max?: number) {
  const label = max === undefined ? `attempt ${attempt}` : `attempt ${attempt}/${max}`
  return `Retrying (${label}) · ${message}`
}

export function formatCompletedSubagentDetail(toolcalls: number, duration: string) {
  if (toolcalls === 0) return duration
  return `${formatSubagentToolcalls(toolcalls)} · ${duration}`
}

// Hordecode-own: a running wait shows how long it has waited in the tool duration format.
export function supervisorWaitHeader(label: string, description: string, elapsedMs?: number) {
  return `${label} — ${description}${elapsedMs === undefined ? "" : ` · ${Locale.duration(Math.max(0, elapsedMs))}`}`
}

type SupervisorRecord = {
  supervisor_id: string
  session_id: string
  mode: string
  status: string
  agent: string
  description: string
  parent_supervisor_id: string | null
  time_created: number
  time_updated: number
  turn_count: number
  last_turn_time: number | null
}

/**
 * Resolve a supervisor entry from the sync store with session-scoped
 * lookup order. No cross-session fallback -- stale IDs from unrelated
 * sessions must not leak.
 *
 * Lookup order:
 * 1. Child session from metadata (the session the tool part targets)
 * 2. One-level children: sessions whose parentID === partSessionID, read from
 *    the child's own bucket so a parent-bucket copy cannot shadow it
 * 3. The session this tool call part belongs to (partSessionID)
 */
export function resolveSupervisorEntry(
  supervisorId: string | undefined,
  metaSessionId: string | undefined,
  partSessionID: string,
  supervisorStore: Record<string, SupervisorRecord[]>,
  sessionStore: { id: string; parentID?: string | null }[],
): SupervisorRecord | undefined {
  if (!supervisorId) return undefined
  // 1. Child session the part targets (from metadata)
  if (metaSessionId) {
    const hit = supervisorStore[metaSessionId]?.find((a) => a.supervisor_id === supervisorId)
    if (hit) return hit
  }
  // 2. One-level children: sessions whose parentID is this part's session.
  // Read the child's own bucket first; the parent route can also hold a copy
  // of the child row under the parent key, and that copy may be staler.
  for (const sid of Object.keys(supervisorStore)) {
    const session = sessionStore.find((s) => s.id === sid)
    if (session && session.parentID === partSessionID) {
      const hit = supervisorStore[sid]?.find((a) => a.supervisor_id === supervisorId)
      if (hit) return hit
    }
  }
  // 3. The session this tool call part belongs to
  const direct = supervisorStore[partSessionID]
  const found = direct?.find((a) => a.supervisor_id === supervisorId)
  if (found) return found
  return undefined
}

function SupervisorTask(props: ToolProps) {
  const { theme } = useTheme()
  const sync = useSync()
  const { navigate } = useRoute()
  const dialog = useDialog()

  const input = createMemo(() => {
    const raw = props.input as Partial<{ operation: { description: string; subagent_type: string } } & { description: string; subagent_type: string }>
    return (raw?.operation ?? raw) as Partial<{ description: string; subagent_type: string }>
  })
  const inputSupervisorId = createMemo(() => {
    const raw = props.input as Partial<{ operation: { supervisor_id: string }; supervisor_id: string }>
    return (raw?.operation?.supervisor_id as string | undefined) ?? (raw?.supervisor_id as string | undefined)
  })
  const inputAction = createMemo(() => {
    const raw = props.input as Partial<{ operation: { action: string }; action: string }>
    return (raw?.operation?.action as string | undefined) ?? (raw?.action as string | undefined)
  })
  const supervisorEntry = createMemo(() => {
    const supervisorId = (props.metadata.supervisorId as string | undefined) ?? (props.metadata.supervisorID as string | undefined) ?? inputSupervisorId()
    const metaSession = (props.metadata.sessionId as string | undefined) ?? (props.metadata.sessionID as string | undefined)
    return resolveSupervisorEntry(supervisorId, metaSession, props.part.sessionID, sync.data.supervisor, sync.data.session)
  })
  const targetSession = createMemo(() => {
    const fromMeta = (props.metadata.sessionId as string | undefined) ?? (props.metadata.sessionID as string | undefined)
    if (fromMeta) return fromMeta
    return supervisorEntry()?.session_id
  })
  const resolvedDescription = createMemo(() => {
    if (input().description) return input().description
    return supervisorEntry()?.description
  })

  onMount(() => {
    const sid = targetSession()
    if (sid && !Object.values(sync.data.message[sid] ?? {}).flat().length) void sync.session.sync(sid).catch(() => {})
  })
  createEffect(() => {
    const sid = targetSession()
    if (sid && !Object.values(sync.data.message[sid] ?? {}).flat().length) void sync.session.sync(sid).catch(() => {})
  })

  const messages = createMemo(() => selectMessages(sync.data.message[targetSession() ?? ""], "main", targetSession() ?? ""))
  const tools = createMemo(() => {
    return messages().flatMap((msg) =>
      (sync.data.part[msg.id] ?? [])
        .filter((part): part is ToolPart => part.type === "tool")
        .map((part) => ({ tool: part.tool, state: part.state })),
    )
  })
  const current = createMemo(() => tools().findLast((x) => (x.state.status === "running" || x.state.status === "completed") && x.state.title))
  const supervisorStatus = createMemo(() => supervisorEntry()?.status)
  const isRunning = createMemo(() =>
    isSupervisorToolRunning({
      partStatus: props.part.state.status,
      action: inputAction(),
      supervisorStatus: supervisorStatus(),
    }),
  )
  // Hordecode-own: one update per second while a wait is running, matching the other live timers.
  const [waitNow, setWaitNow] = createSignal(Date.now())
  createEffect(() => {
    if (!isRunning() || inputAction() !== "wait") return
    const timer = setInterval(() => setWaitNow(Date.now()), 1000)
    onCleanup(() => clearInterval(timer))
  })
  const waitElapsed = createMemo(() => {
    if (!isRunning() || inputAction() !== "wait") return undefined
    const state = props.part.state
    const start = "time" in state ? state.time?.start : undefined
    if (typeof start !== "number") return undefined
    return Math.max(0, waitNow() - start)
  })
  const duration = createMemo(() => {
    const first = messages().find((x) => x.role === "user")?.time.created
    const assistant = messages().findLast((x) => x.role === "assistant")?.time.completed
    if (!first || !assistant) return 0
    return assistant - first
  })
  const status = createMemo(() => sync.data.session_status[targetSession() ?? ""])
  const retry = createMemo(() => {
    const v = status()
    if (v?.type !== "retry") return
    return v
  })
  const content = createMemo(() => {
    const desc = resolvedDescription()
    if (!desc) {
      if (props.part.state.status === "completed" && !isRunning()) {
        const rawAgent = input().subagent_type ?? supervisorEntry()?.agent ?? "supervisor"
        const agent = Locale.titlecase(rawAgent)
        return `${agent} Task`
      }
      return "Delegating..."
    }
    const action = inputAction()
    const st = supervisorStatus()
    const rawAgent = input().subagent_type ?? supervisorEntry()?.agent ?? "General"
    const agent = Locale.titlecase(rawAgent)
    let header: string
    if (action === "cancel") {
      const label = props.part.state.status === "running" ? "Cancelling" : "Cancelled"
      header = `${label} — ${desc}`
    } else if (action === "wait") {
      const isWaitDone = props.part.state.status === "completed" || st === "completed" || st === "failed" || st === "cancelled"
      const label = isWaitDone ? "Waited for" : "Waiting for"
      // Hordecode-own: a running wait carries its ticking elapsed time.
      header = supervisorWaitHeader(label, desc, isWaitDone ? undefined : waitElapsed())
    } else if (action === "spawn") {
      header = `Background ${agent} Task — ${desc}`
    } else if (action === "status") {
      // Hordecode: a status poll is not a new task; with the task label it read as a duplicate of the spawn row
      //.
      header = `Checked — ${desc}`
    } else {
      header = `${agent} Task — ${desc}`
    }
    if (st === "cancelled" && action !== "cancel") header += " (cancelled)"
    let lines = [header]
    const retrying = retry()
    if (isRunning() && retrying) {
      lines.push(
        `↳ ${formatSubagentRetry(retrying.attempt, Locale.truncate(retrying.message, 80), retrying.max)}`,
      )
    } else if (isRunning() && tools().length > 0 && action !== "wait" && action !== "status") {
      // The wait and status cards repeated the child's live activity line under the spawn
      // card, so 3 agents read as 6 (mimocode-0.1.12 index.tsx:3334 repeats it too). Only the spawn card shows it.
      if (current()) {
        const state = current()!.state
        const title = state.status === "running" || state.status === "completed" ? (state.title as string | undefined) : undefined
        lines.push(`↳ ${Locale.titlecase(current()!.tool)} ${title ?? ""}`.trim())
      } else lines.push(`↳ ${formatSubagentToolcalls(tools().length)}`)
    }
    if (props.part.state.status === "completed" && !isRunning() && action !== "status") {
      lines.push(`↳ ${formatCompletedSubagentDetail(tools().length, Locale.duration(duration()))}`)
    }
    return lines.join("\n")
  })

  return (
    <InlineTool
      icon={props.part.state.status === "completed" ? "✓" : "│"}
      subagent={true}
      color={retry() ? theme.error : undefined}
      spinner={isRunning()}
      complete={resolvedDescription()}
      pending="Delegating..."
      part={props.part}
      onClick={() => {
        const sid = targetSession()
        if (sid) navigate({ type: "session", sessionID: sid })
        const r = retry()
        if (r) void DialogAlert.show(dialog, "Retry Error", r.message)
      }}
    >
      {content()}
    </InlineTool>
  )
}

function Edit(props: ToolProps) {
  const ctx = use()
  const { theme, syntax } = useTheme()
  const pathFormatter = usePathFormatter()

  const view = createMemo(() => {
    const diffStyle = ctx.tui.diff_style
    if (diffStyle === "stacked") return "unified"
    // Default to "auto" behavior
    return ctx.width > 120 ? "split" : "unified"
  })

  const ft = createMemo(() => filetype(stringValue(props.input.filePath)))

  const diffContent = createMemo(() => stringValue(props.metadata.diff) ?? "")

  return (
    <Switch>
      <Match when={stringValue(props.metadata.diff) !== undefined}>
        <BlockTool title={"← Edit " + pathFormatter.format(stringValue(props.input.filePath))} part={props.part}>
          <box paddingLeft={1}>
            <diff
              diff={diffContent()}
              view={view()}
              filetype={ft()}
              syntaxStyle={syntax()}
              showLineNumbers={true}
              width="100%"
              wrapMode={ctx.diffWrapMode()}
              fg={theme.text}
              addedBg={theme.diffAddedBg}
              removedBg={theme.diffRemovedBg}
              contextBg={theme.diffContextBg}
              addedSignColor={theme.diffHighlightAdded}
              removedSignColor={theme.diffHighlightRemoved}
              lineNumberFg={theme.diffLineNumber}
              lineNumberBg={theme.diffContextBg}
              addedLineNumberBg={theme.diffAddedLineNumberBg}
              removedLineNumberBg={theme.diffRemovedLineNumberBg}
            />
          </box>
          <Diagnostics diagnostics={props.metadata.diagnostics} filePath={stringValue(props.input.filePath) ?? ""} />
        </BlockTool>
      </Match>
      <Match when={true}>
        <InlineTool icon="←" pending="Preparing edit…" complete={stringValue(props.input.filePath)} part={props.part}>
          Edit {pathFormatter.format(stringValue(props.input.filePath))} {input({ replaceAll: props.input.replaceAll })}
        </InlineTool>
      </Match>
    </Switch>
  )
}

function ApplyPatch(props: ToolProps) {
  const ctx = use()
  const { theme, syntax } = useTheme()
  const pathFormatter = usePathFormatter()

  const files = createMemo(() => parseApplyPatchFiles(props.metadata.files))

  const view = createMemo(() => {
    const diffStyle = ctx.tui.diff_style
    if (diffStyle === "stacked") return "unified"
    return ctx.width > 120 ? "split" : "unified"
  })

  function Diff(p: { diff: string; filePath: string }) {
    return (
      <box paddingLeft={1}>
        <diff
          diff={p.diff}
          view={view()}
          filetype={filetype(p.filePath)}
          syntaxStyle={syntax()}
          showLineNumbers={true}
          width="100%"
          wrapMode={ctx.diffWrapMode()}
          fg={theme.text}
          addedBg={theme.diffAddedBg}
          removedBg={theme.diffRemovedBg}
          contextBg={theme.diffContextBg}
          addedSignColor={theme.diffHighlightAdded}
          removedSignColor={theme.diffHighlightRemoved}
          lineNumberFg={theme.diffLineNumber}
          lineNumberBg={theme.diffContextBg}
          addedLineNumberBg={theme.diffAddedLineNumberBg}
          removedLineNumberBg={theme.diffRemovedLineNumberBg}
        />
      </box>
    )
  }

  function title(file: { type: string; relativePath: string; filePath: string; deletions: number }) {
    if (file.type === "delete") return "# Deleted " + file.relativePath
    if (file.type === "add") return "# Created " + file.relativePath
    if (file.type === "move") return "# Moved " + pathFormatter.format(file.filePath) + " → " + file.relativePath
    return "← Patched " + file.relativePath
  }

  return (
    <Switch>
      <Match when={files().length > 0}>
        <For each={files()}>
          {(file) => (
            <BlockTool title={title(file)} part={props.part}>
              <Show
                when={file.type !== "delete"}
                fallback={
                  <text fg={theme.diffRemoved}>
                    -{file.deletions} line{file.deletions !== 1 ? "s" : ""}
                  </text>
                }
              >
                <Diff diff={file.patch} filePath={file.filePath} />
                <Diagnostics diagnostics={props.metadata.diagnostics} filePath={file.movePath ?? file.filePath} />
              </Show>
            </BlockTool>
          )}
        </For>
      </Match>
      <Match when={true}>
        <InlineTool icon="%" pending="Preparing patch…" failure="Patch failed" complete={false} part={props.part}>
          Patch
        </InlineTool>
      </Match>
    </Switch>
  )
}

function TodoWrite(props: ToolProps) {
  const todos = createMemo(() => parseTodos(props.input.todos))
  return (
    <Switch>
      <Match when={parseTodos(props.metadata.todos).length}>
        <BlockTool title="# Todos" part={props.part}>
          <box>
            <For each={todos()}>{(todo) => <TodoItem status={todo.status} content={todo.content} />}</For>
          </box>
        </BlockTool>
      </Match>
      <Match when={true}>
        <InlineTool icon="⚙" pending="Updating todos…" failure="Todo update failed" complete={false} part={props.part}>
          Updating todos…
        </InlineTool>
      </Match>
    </Switch>
  )
}

function Question(props: ToolProps) {
  const { theme } = useTheme()
  const questions = createMemo(() => parseQuestions(props.input.questions))
  const answers = createMemo(() => parseQuestionAnswers(props.metadata.answers))
  const count = createMemo(() => questions().length)

  function format(answer?: ReadonlyArray<string>) {
    if (!answer?.length) return "(no answer)"
    return answer.join(", ")
  }

  return (
    <Switch>
      <Match when={answers()}>
        <BlockTool title="# Questions" part={props.part}>
          <box gap={1}>
            <For each={questions()}>
              {(q, i) => (
                <box flexDirection="column">
                  <text fg={theme.textMuted}>{q.question}</text>
                  <text fg={theme.text}>{format(answers()?.[i()])}</text>
                </box>
              )}
            </For>
          </box>
        </BlockTool>
      </Match>
      <Match when={true}>
        <InlineTool icon="→" pending="Asking questions…" complete={count()} part={props.part}>
          Asked {count()} question{count() !== 1 ? "s" : ""}
        </InlineTool>
      </Match>
    </Switch>
  )
}

function Skill(props: ToolProps) {
  return (
    <InlineTool icon="→" pending="Loading skill…" complete={stringValue(props.input.name)} part={props.part}>
      Skill "{stringValue(props.input.name)}"
    </InlineTool>
  )
}

function Diagnostics(props: { diagnostics: unknown; filePath: string }) {
  const { theme } = useTheme()
  const terminalEnvironment = useTuiTerminalEnvironment()
  const errors = createMemo(() => {
    const normalized = normalizePath(
      typeof props.filePath === "string" ? props.filePath : "",
      terminalEnvironment.platform,
    )
    return parseDiagnostics(props.diagnostics, normalized)
  })

  return (
    <Show when={errors().length}>
      <box>
        <For each={errors()}>
          {(diagnostic) => (
            <text fg={theme.error}>
              Error [{diagnostic.range.start.line + 1}:{diagnostic.range.start.character + 1}] {diagnostic.message}
            </text>
          )}
        </For>
      </box>
    </Show>
  )
}

function input(input: Record<string, unknown>, omit?: string[]): string {
  const primitives = Object.entries(input).filter(([key, value]) => {
    if (omit?.includes(key)) return false
    return typeof value === "string" || typeof value === "number" || typeof value === "boolean"
  })
  if (primitives.length === 0) return ""
  return `[${primitives.map(([key, value]) => `${key}=${value}`).join(", ")}]`
}

function stringValue(value: unknown) {
  return typeof value === "string" ? value : undefined
}

function numberValue(value: unknown) {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined
}

const toolDisplays = new Set([
  "bash",
  "glob",
  "read",
  "grep",
  "webfetch",
  "websearch",
  "view_image",
  "write",
  "edit",
  "supervisor",
  "task",
  "apply_patch",
  "todowrite",
  "question",
  "skill",
  "plan_exit",
  "workflow",
])

// Hordecode: the hashline tools carry the same input (filePath) and metadata (diff) as read and
// edit, so they use those views and an edit shows its diff (upstream toolDisplay, index.tsx:2578).
const toolAliases: Record<string, string> = { hashline_read: "read", hashline_edit: "edit" }

export function toolDisplay(tool: string) {
  const name = toolAliases[tool] ?? tool
  return toolDisplays.has(name) ? name : "generic"
}

function recordValue(value: unknown): Record<string, unknown> | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return
  return value as Record<string, unknown>
}

export function parseApplyPatchFiles(value: unknown) {
  if (!Array.isArray(value)) return []
  return value.flatMap((item) => {
    const file = recordValue(item)
    if (!file) return []
    const type = stringValue(file.type)
    const relativePath = stringValue(file.relativePath)
    const filePath = stringValue(file.filePath)
    const patch = stringValue(file.patch)
    const deletions = numberValue(file.deletions)
    if (!type || !relativePath || !filePath || patch === undefined || deletions === undefined) return []
    return [{ type, relativePath, filePath, patch, deletions, movePath: stringValue(file.movePath) }]
  })
}

export function parseTodos(value: unknown) {
  if (!Array.isArray(value)) return []
  return value.flatMap((item) => {
    const todo = recordValue(item)
    const status = stringValue(todo?.status)
    const content = stringValue(todo?.content)
    return status && content ? [{ status, content }] : []
  })
}

export function parseQuestions(value: unknown) {
  if (!Array.isArray(value)) return []
  return value.flatMap((item) => {
    const question = stringValue(recordValue(item)?.question)
    return question ? [{ question }] : []
  })
}

export function parseQuestionAnswers(value: unknown) {
  if (!Array.isArray(value)) return
  return value.map((answer) =>
    Array.isArray(answer) ? answer.filter((item): item is string => typeof item === "string") : [],
  )
}

export function parseDiagnostics(value: unknown, filePath: string) {
  const diagnostics = recordValue(value)?.[filePath]
  if (!Array.isArray(diagnostics)) return []
  return diagnostics
    .flatMap((item) => {
      const diagnostic = recordValue(item)
      const start = recordValue(recordValue(diagnostic?.range)?.start)
      const line = numberValue(start?.line)
      const character = numberValue(start?.character)
      const message = stringValue(diagnostic?.message)
      if (diagnostic?.severity !== 1 || line === undefined || character === undefined || !message) return []
      return [{ range: { start: { line, character } }, message }]
    })
    .slice(0, 3)
}

export const alwaysSeparate = new Set<BoxRenderable>()
