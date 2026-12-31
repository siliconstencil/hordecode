import { hasOpenExchange } from "../../routes/session/peer-view"
import { filterSupervisorList } from "../../feature-plugins/sidebar/supervisor"
import { dedupeSupervisors } from "../../context/supervisor-rows"
import {
  BoxRenderable,
  RGBA,
  TextareaRenderable,
  MouseEvent,
  PasteEvent,
  decodePasteBytes,
  type KeyEvent,
  type Renderable,
} from "@opentui/core"
import type { CommandContext } from "@opentui/keymap"
import { createEffect, createMemo, onMount, createSignal, onCleanup, on, Show, Switch, Match } from "solid-js"
import path from "path"
import { fileURLToPath } from "url"
import { useLocal } from "../../context/local"
import { usePermission } from "../../context/permission"
import { Flag } from "@opencode-ai/core/flag/flag"
import { tint, useTheme } from "../../context/theme"
import { EmptyBorder, SplitBorder } from "../../ui/border"
import { useTuiPaths, useTuiTerminalEnvironment } from "../../context/runtime"
import { useClipboard } from "../../context/clipboard"
import { Spinner } from "../spinner"
import { useSDK } from "../../context/sdk"
import { useRoute } from "../../context/route"
import { useProject } from "../../context/project"
import { selectMessages, useSync } from "../../context/sync"
import { QUEUE_LEFT_TEXT, queuedText, takeQueued } from "./queued"
import { matchFindInput, setFindRequest } from "../../routes/session/find-request"
import { useEvent } from "../../context/event"
import { editorSelectionKey, useEditorContext, type EditorSelection } from "../../context/editor"
import { normalizePromptContent, openEditor } from "../../editor"
// Shared Ctrl+C and /exit intent (opencode 1.19.6 packages/tui/src/component/prompt/index.tsx:413-441).
import { useExitIntent } from "../../exit-intent"
import { promptOffsetWidth } from "../../prompt/display"
import { createStore, produce, unwrap } from "solid-js/store"
import { sessionPromptHistory, usePromptHistory, type PromptInfo } from "../../prompt/history"
import { computePromptTraits } from "../../prompt/traits"
import { expandPastedTextPlaceholders, expandTrackedPastedText } from "../../prompt/part"
import { usePromptStash } from "../../prompt/stash"
import { DialogStash } from "../dialog-stash"
import { type AutocompleteRef, Autocomplete } from "./autocomplete"
import { useRenderer, useTerminalDimensions, type JSX } from "@opentui/solid"
import type { AssistantMessage, FilePart, UserMessage } from "@opencode-ai/sdk/v2"
import { contextAnswer, contextUsage } from "../../util/context-usage"
import { Locale } from "../../util/locale"
import { clampStatusMessage } from "./footer"
import { errorMessage } from "../../util/error"
import { formatDuration, formatRetryAttempt } from "../../util/format"
import { formatCost } from "../../util/cost"
import { subagentSpend } from "../../util/session-spend"
import { createColors, createFrames } from "../../ui/spinner"
import { useDialog } from "../../ui/dialog"
import { DialogProvider as DialogProviderConnect } from "../dialog-provider"
import { DialogAlert } from "../../ui/dialog-alert"
import { askSideQuestion, BTW_NO_SESSION, btwHandoffText, matchBtwInput, openSideQuestion } from "../btw"
import { useToast } from "../../ui/toast"
import { useKV } from "../../context/kv"
import { createFadeIn } from "../../util/signal"
import { DialogSkill } from "../dialog-skill"
import { DialogWorkspaceUnavailable } from "../dialog-workspace-unavailable"
import { useArgs } from "../../context/args"
import { DialogAgreement, FREE_AGREEMENT_KEY, FREE_MODEL_IDS } from "../dialog-agreement"
import { OPENCODE_BASE_MODE, useBindings, useCommandShortcut, useCommandSlashes, useLeaderActive, useOpencodeKeymap } from "../../keymap"
import { useTuiConfig } from "../../config"
import { useLocation } from "../../context/location"
import { usePromptWorkspace } from "./workspace"
import { usePromptMove } from "./move"
import { readLocalAttachment } from "./local-attachment"
import { advisorActive, latestAdvisorReview } from "../advisor-state"
import { goUsage, loadGoUsage } from "../go-usage"
import { goLimitLabel } from "../../util/go-usage"

export type PromptProps = {
  /** Columns left for the prompt when the route shows a sidebar; the terminal width otherwise. */
  availableWidth?: number
  sessionID?: string
  visible?: boolean
  disabled?: boolean
  onSubmit?: () => void
  ref?: (ref: PromptRef | undefined) => void
  hint?: JSX.Element
  right?: JSX.Element
  showPlaceholder?: boolean
  placeholders?: {
    normal?: string[]
    shell?: string[]
  }
}

function pastedFilepath(value: string, platform: string) {
  const raw = value.replace(/^['"]+|['"]+$/g, "")
  if (raw.startsWith("file://")) {
    try {
      return fileURLToPath(raw)
    } catch {}
  }
  if (platform === "win32") return raw
  return raw.replace(/\\(.)/g, "$1")
}

export type PromptRef = {
  focused: boolean
  current: PromptInfo
  set(prompt: PromptInfo): void
  /** Put text and its attachments before the current draft; the draft stays. A plugin prompt may not have it. */
  prepend?(prompt: PromptInfo): void
  reset(): void
  blur(): void
  focus(): void
  submit(): void
}

const DRAFT_RETENTION_MIN_CHARS = 20

function randomIndex(count: number) {
  if (count <= 0) return 0
  return Math.floor(Math.random() * count)
}

function fadeColor(color: RGBA, alpha: number) {
  return RGBA.fromValues(color.r, color.g, color.b, color.a * alpha)
}

function hasEditorRangeSelection(selection: EditorSelection["ranges"][number]) {
  return (
    selection.selection.start.line !== selection.selection.end.line ||
    selection.selection.start.character !== selection.selection.end.character
  )
}

function getEditorRangeLabel(selection: EditorSelection["ranges"][number]) {
  if (!hasEditorRangeSelection(selection)) return
  if (selection.selection.start.line === selection.selection.end.line) return `#${selection.selection.start.line}`
  return `#${selection.selection.start.line}-${selection.selection.end.line}`
}

function formatEditorContext(selection: EditorSelection) {
  const selected = selection.ranges.filter(hasEditorRangeSelection)
  if (selected.length === 0)
    return `<system-reminder>Note: The user opened the file "${selection.filePath}". This may or may not be relevant to the current task.</system-reminder>\n`

  const ranges = selected.map((range, index) => {
    const prefix = selected.length > 1 ? `Selection ${index + 1}: ` : ""
    return `Note: The user selected ${prefix}${getEditorRangeLabel(range)} from "${selection.filePath}". \`\`\`${range.text}\`\`\`\n\n`
  })

  return `<system-reminder>${ranges.join("\n")} This may or may not be relevant to the current task.</system-reminder>\n`
}

let stashed: { prompt: PromptInfo; cursor: number } | undefined

// Reset the module-level draft stash between app mounts in tests.
export function resetPromptStash() {
  stashed = undefined
}

// Hordecode-own (dialog draft): a permission or question prompt replaces the composer (it unmounts and
// its draft waits in `stashed`). Text typed while the prompt is up used to reach nobody and was gone
// after Ctrl+C rejected the prompt (5/5). opencode 1.19.6 routes/session/index.tsx
// unmounts the composer the same way and drops those keys; here they extend the stashed draft instead.
export function appendToDraft(text: string) {
  const input = (stashed?.prompt.input ?? "") + text
  stashed = { prompt: { ...(stashed?.prompt ?? { parts: [] }), input }, cursor: input.length }
}

// Removes up to `count` characters from the end of the stashed draft (backspace over dialog-typed text).
export function trimDraft(count: number) {
  if (!stashed || count <= 0) return
  const input = stashed.prompt.input.slice(0, Math.max(0, stashed.prompt.input.length - count))
  stashed = { prompt: { ...stashed.prompt, input }, cursor: Math.min(stashed.cursor, input.length) }
}

export function stashedDraft() {
  return stashed?.prompt.input
}

// Prompt suggestion gating (MiMo 0.1.18 packages/cli/src/cli/cmd/tui/component/prompt/index.tsx:470-521).
export function promptSuggestionEnabled(config: { experimental?: { predict_next_prompt?: boolean } } | undefined) {
  return config?.experimental?.predict_next_prompt !== false
}

export function shouldAcceptPromptSuggestion(input: {
  suggestion: string
  text: string
  cursorOffset: number
  mode: string
  autocomplete: boolean
  disabled: boolean
}) {
  return (
    input.suggestion.length > 0 &&
    input.text.length === input.cursorOffset &&
    input.mode === "normal" &&
    !input.autocomplete &&
    !input.disabled
  )
}

export function canRequestPromptSuggestion(input: {
  enabled: boolean
  eligible: boolean
  previousStatus: string
  status: string
  hasText: boolean
}) {
  return (
    input.enabled &&
    input.eligible &&
    input.previousStatus !== "idle" &&
    input.status === "idle" &&
    !input.hasText
  )
}

// Reopened root sessions reuse the same cached prediction as a live turn end.
export function canRequestReopenPromptSuggestion(input: {
  enabled: boolean
  eligible: boolean
  status: string
  hasText: boolean
  finishedLastTurn: boolean
}) {
  return input.enabled && input.eligible && input.status === "idle" && !input.hasText && input.finishedLastTurn
}

const startModelUsed = new WeakSet<object>()

export function Prompt(props: PromptProps) {
  let input: TextareaRenderable
  let anchor: BoxRenderable
  const [inputTarget, setInputTarget] = createSignal<TextareaRenderable | undefined>()

  const leader = useLeaderActive()
  const local = useLocal()
  const permission = usePermission()
  const args = useArgs()
  const paths = useTuiPaths()
  const location = useLocation()
  const terminalEnvironment = useTuiTerminalEnvironment()
  const clipboard = useClipboard()
  const sdk = useSDK()
  const editor = useEditorContext()
  const route = useRoute()
  const project = useProject()
  const sync = useSync()
  const answeringPeer = createMemo(() => {
    if (!props.sessionID) return false
    const messages = Object.values(sync.data.message[props.sessionID] ?? {}).flat()
    return messages.slice(-30).some((message) => hasOpenExchange(sync.data.part[message.id] ?? []))
  })
  // A child turn no supervisor row owns (a peer `session send` turn) can run while this
  // root is idle; Esc Esc here must still reach it. The server cancel
  // stops only such unowned child turns, so background subagents keep running.
  const childBusy = createMemo(() => {
    if (!props.sessionID) return false
    return sync.data.session.some(
      (item) =>
        item.parentID === props.sessionID && (sync.data.session_status?.[item.id]?.type ?? "idle") !== "idle",
    )
  })
  const advisorOn = createMemo(() => {
    const advisor = (sync.data.config as { experimental?: { advisor?: { enabled?: boolean; model?: string } } })
      .experimental?.advisor
    return advisorActive(advisor)
  })
  // True when the most recent review of this session was served by a model after the first one in the chain.
  const advisorOnBackup = createMemo(() => {
    if (!props.sessionID) return false
    const messages = Object.values(sync.data.message[props.sessionID] ?? {}).flat() // bucketed
    return latestAdvisorReview(messages, sync.data.part as never)?.backup === true
  })
  const advisorLabel = createMemo(() => (advisorOn() ? (advisorOnBackup() ? "+ advisor (backup)" : "+ advisor") : ""))
  const goLimit = createMemo(() => {
    const selected = local.model.current()
    if (!selected) return
    return goLimitLabel(selected.providerID, goUsage().data)
  })
  createEffect(() => {
    const selected = local.model.current()
    if (!selected || selected.providerID !== "opencode-go") return
    void loadGoUsage(sdk.client)
  })
  const tuiConfig = useTuiConfig()
  const dialog = useDialog()
  const toast = useToast()
  const status = createMemo(() => sync.data.session_status?.[props.sessionID ?? ""] ?? { type: "idle" })
  const lspCount = createMemo(() => Object.keys(sync.data.lsp ?? {}).length)
  const mcpCount = createMemo(() => Object.values(sync.data.mcp ?? {}).filter((x: { status?: string }) => x.status === "connected").length)
  const mcpHasError = createMemo(() => Object.values(sync.data.mcp ?? {}).some((x: { status?: string }) => x.status === "failed"))
  const history = usePromptHistory()
  const sessionHistory = createMemo(() => {
    if (!props.sessionID) return []
    const agentID = route.data.type === "session" ? (route.data.agentID ?? "main") : "main"
    const messages = selectMessages(sync.data.message[props.sessionID], agentID, props.sessionID)
    return sessionPromptHistory(
      messages.map((message) => ({ role: message.role, parts: sync.data.part[message.id] ?? [] })),
    )
  })
  const stash = usePromptStash()
  const keymap = useOpencodeKeymap()
  const slashCommands = useCommandSlashes()
  const agentShortcut = useCommandShortcut("agent.cycle")
  const paletteShortcut = useCommandShortcut("command.palette.show")
  const renderer = useRenderer()
  const exitIntent = useExitIntent()
  const dimensions = useTerminalDimensions()
  const { theme, syntax } = useTheme()
  const kv = useKV()
  const animationsEnabled = createMemo(() => kv.get("animations_enabled", true))
  const list = createMemo(() => props.placeholders?.normal ?? [])
  const shell = createMemo(() => props.placeholders?.shell ?? [])
  const fileContextEnabled = createMemo(() => kv.get("file_context_enabled", true))
  const [dismissedEditorSelectionKey, setDismissedEditorSelectionKey] = createSignal<string>()
  const editorContext = createMemo(() => {
    const selection = fileContextEnabled() ? editor.selection() : undefined
    if (!selection) return
    return editorSelectionKey(selection) === dismissedEditorSelectionKey() ? undefined : selection
  })
  const editorPath = createMemo(() => editorContext()?.filePath)
  const editorSelectionLabel = createMemo(() => {
    const ranges = editorContext()?.ranges
    if (!ranges) return
    const first = ranges.find(hasEditorRangeSelection) ?? ranges[0]
    if (!first) return
    return [getEditorRangeLabel(first), ranges.length > 1 ? `+${ranges.length - 1}` : undefined]
      .filter(Boolean)
      .join(" ")
  })
  const editorFileLabel = createMemo(() => {
    const value = editorPath()
    if (!value) return
    const filename = path.basename(value)
    const file = /^index\.[^./]+$/.test(filename)
      ? [path.basename(path.dirname(value)), filename].filter(Boolean).join("/")
      : filename
    return `${file.split(path.sep).join("/")}${editorSelectionLabel() ?? ""}`
  })
  const editorFileLabelDisplay = createMemo(() => {
    const file = editorFileLabel()
    if (!file) return
    return Locale.truncateMiddle(file, Math.max(12, Math.min(48, Math.floor(dimensions().width / 3))))
  })
  const editorContextLabelState = createMemo(() => editor.labelState())
  const [auto, setAuto] = createSignal<AutocompleteRef>()
  const workspace = usePromptWorkspace(props.sessionID)
  const move = usePromptMove({ projectID: project.project, sessionID: () => props.sessionID })
  const [cursorVersion, setCursorVersion] = createSignal(0)
  const currentProviderLabel = createMemo(() => local.model.parsed().provider)

  const hasRightContent = createMemo(() => Boolean(props.right))

  function promptModelWarning() {
    toast.show({
      variant: "warning",
      message: "Connect a provider to send prompts",
      duration: 3000,
    })
    if (sync.data.provider.length === 0) {
      dialog.replace(() => <DialogProviderConnect />)
    }
  }

  function dismissEditorContext() {
    setDismissedEditorSelectionKey(editorSelectionKey(editorContext()))
    editor.clearSelection()
  }
  const fileStyleId = syntax().getStyleId("extmark.file")!
  const agentStyleId = syntax().getStyleId("extmark.agent")!
  const pasteStyleId = syntax().getStyleId("extmark.paste")!
  let promptPartTypeId = 0
  const event = useEvent()

  event.on("tui.prompt.append", (evt, { workspace }) => {
    if (workspace !== project.workspace.current()) return
    if (!input || input.isDestroyed) return
    input.insertText(evt.properties.text)
    setTimeout(() => {
      // setTimeout is a workaround and needs to be addressed properly
      if (!input || input.isDestroyed) return
      input.getLayoutNode().markDirty()
      input.gotoBufferEnd()
      renderer.requestRender()
    }, 0)
  })

  createEffect(() => {
    if (!input || input.isDestroyed) return
    if (props.disabled) input.cursorColor = theme.backgroundElement
    if (!props.disabled) input.cursorColor = theme.text
    if (tuiConfig.cursor) input.cursorStyle = tuiConfig.cursor
  })

  const lastUserMessage = createMemo(() => {
    if (!props.sessionID) return undefined
    const messages = Object.values(sync.data.message[props.sessionID] ?? {}).flat() // bucketed
    if (!messages) return undefined
    return messages.findLast((m): m is UserMessage => m.role === "user")
  })

  const finishedLastTurnAt = createMemo(() => {
    if (!props.sessionID) return undefined
    const messages = Object.values(sync.data.message[props.sessionID] ?? {}).flat()
    const last = messages.findLast((message) => message.role === "user" || message.role === "assistant")
    if (!last || last.role !== "assistant") return undefined
    return last.time.completed
  })

  // Prompt suggestion state machine (MiMo 0.1.18 packages/cli/src/cli/cmd/tui/component/prompt/index.tsx:470-521).
  const [suggestion, setSuggestion] = createSignal("")
  let suggestionRequest = 0
  const suggestionEnabled = createMemo(() =>
    promptSuggestionEnabled(sync.data.config as { experimental?: { predict_next_prompt?: boolean } } | undefined),
  )
  const suggestionEligible = createMemo(() => {
    if (!props.sessionID) return false
    if (route.data.type === "session" && route.data.agentID) return false
    return !sync.session.get(props.sessionID)?.parentID
  })

  function clearSuggestion() {
    suggestionRequest++
    if (suggestion()) setSuggestion("")
  }

  async function fetchSuggestion(sessionID: string) {
    if (!input || input.isDestroyed || input.plainText !== "" || store.prompt.input !== "") return
    const token = ++suggestionRequest
    const res = await sdk.client.session.predict({ sessionID }).catch(() => undefined)
    const text = res?.data?.prediction?.trim()
    if (!text) return
    if (token !== suggestionRequest) return
    if (props.sessionID !== sessionID) return
    if (status().type !== "idle") return
    if (!input || input.isDestroyed || input.plainText !== "" || store.prompt.input !== "") return
    setSuggestion(text)
  }

  let trackedStatus = { sessionID: props.sessionID, type: status().type }
  let reopenRequest: { sessionID: string; completed: number } | undefined
  createEffect(
    on(
      () => [props.sessionID, status().type, finishedLastTurnAt()] as const,
      ([sessionID, type, completed]) => {
        const previous = trackedStatus
        trackedStatus = { sessionID, type }
        if (previous.sessionID !== sessionID) clearSuggestion()
        if (type !== "idle") {
          clearSuggestion()
          return
        }
        if (!sessionID) return
        const hasText = !input || input.isDestroyed ? true : input.plainText !== "" || store.prompt.input !== ""
        if (
          previous.sessionID === sessionID &&
          canRequestPromptSuggestion({
            enabled: suggestionEnabled(),
            eligible: suggestionEligible(),
            previousStatus: previous.type,
            status: type,
            hasText,
          })
        ) {
          void fetchSuggestion(sessionID)
          return
        }
        if (completed === undefined) return
        if (reopenRequest?.sessionID === sessionID && reopenRequest.completed === completed) return
        if (
          !canRequestReopenPromptSuggestion({
            enabled: suggestionEnabled(),
            eligible: suggestionEligible(),
            status: type,
            hasText,
            finishedLastTurn: true,
          })
        )
          return
        reopenRequest = { sessionID, completed }
        void fetchSuggestion(sessionID)
      },
    ),
  )

  const usage = createMemo(() => {
    if (!props.sessionID) return
    const session = sync.session.get(props.sessionID)
    const msg = sync.data.message[props.sessionID]?.["main"] ?? []
    const answer = contextAnswer(msg)
    if (!answer) return
    const last = answer.message
    const model = sync.data.provider.find((item) => item.id === last.providerID)?.models[last.modelID]
    if (!model) return
    const ctx = contextUsage({ tokens: answer.tokens, model, config: sync.data.config })
    // Hordecode: subagents run in child sessions; the conversation's cost includes them.
    const spend = subagentSpend(props.sessionID, (id) => sync.data.session.filter((item) => item.parentID === id))
    const cost = (session?.cost ?? 0) + spend.cost
    return {
      context: ctx.percent !== null
        ? `${Locale.number(ctx.tokens)} / ${Locale.number(ctx.limit)} (${ctx.percent}%)` +
          // Hordecode G2: the configured compaction limit; opencode 1.19.6 prompt/index.tsx shows used/window only.
          (ctx.cap !== null ? ` · limit ${Locale.number(ctx.cap)}` : "")
        : ctx.tokens > 0
          ? Locale.number(ctx.tokens)
          : undefined,
      // Hordecode: sub-cent and plan markers, upstream prompt/index.tsx:280.
      cost: formatCost(cost, model, last.providerID),
      percent: ctx.percent,
      pressure: ctx.pressure,
    }
  })

  const contextPercent = createMemo(() => usage()?.percent ?? null)

  // Context-usage color for the invader spinner's trailing dust: warm (danger,
  // uncompressed) as usage climbs, cool (safe) while it stays low. Driven by the
  // same 4-level compaction pressure (50/70/85%) as the sidebar — one source of truth.
  const [store, setStore] = createStore<{
    prompt: PromptInfo
    mode: "normal" | "shell"
    extmarkToPartIndex: Map<number, number>
    interrupt: number
    placeholder: number
  }>({
    placeholder: randomIndex(list().length),
    prompt: {
      input: "",
      parts: [],
    },
    mode: "normal",
    extmarkToPartIndex: new Map(),
    interrupt: 0,
  })

  createEffect(
    on(
      () => props.sessionID,
      () => {
        setStore("placeholder", randomIndex(list().length))
      },
      { defer: true },
    ),
  )

  // Initialize agent/model/variant from last user message when session changes
  let syncedSessionID: string | undefined
  createEffect(() => {
    const sessionID = props.sessionID
    const msg = lastUserMessage()

    if (sessionID !== syncedSessionID) {
      if (!sessionID || !msg) return

      syncedSessionID = sessionID

      // Only set agent if it's a primary agent (not a subagent)
      const isPrimaryAgent = local.agent.list().some((x) => x.name === msg.agent)
      if (msg.agent && isPrimaryAgent) {
        // Hordecode-own: --model also wins over the stored model, for the session opened at start only.
        const atStart = (args.sessionID || args.continue) && !startModelUsed.has(args)
        const start = args.model && atStart ? local.model.current() : undefined
        startModelUsed.add(args)
        // Keep command line --agent if specified.
        if (!args.agent) local.agent.set(msg.agent)
        if (start) local.model.set(start)
        else if (msg.model) {
          local.model.set(msg.model)
          local.model.variant.set(msg.model.variant)
        }
      }
    }
  })

  const promptCommands = createMemo(() =>
    [
      {
        title: "Clear prompt",
        name: "prompt.clear",
        category: "Prompt",
        hidden: true,
        run: () => {
          // Busy Ctrl+C cancels the turn and keeps the draft; armed Ctrl+C exits.
          if (status().type !== "idle" || exitIntent.armed()) {
            exitIntent.ctrlC()
            return
          }
          exitIntent.disarm()
          clearPrompt()
          dialog.clear()
        },
      },
      {
        title: "Submit prompt",
        name: "prompt.submit",
        category: "Prompt",
        hidden: true,
        run: async () => {
          if (!input.focused) return
          const handled = await submit()
          if (!handled) return

          dialog.clear()
        },
      },
      {
        title: "Remove editor context",
        name: "prompt.editor_context.clear",
        category: "Prompt",
        enabled: Boolean(editorContext()),
        run: () => {
          dismissEditorContext()
          dialog.clear()
        },
      },
      {
        title: "Paste",
        name: "prompt.paste",
        category: "Prompt",
        hidden: true,
        run: async (ctx: CommandContext<Renderable, KeyEvent>) => {
          ctx.event.preventDefault()
          ctx.event.stopPropagation()
          const content = await clipboard.read?.()
          if (content?.mime.startsWith("image/")) {
            await pasteAttachment({
              filename: "clipboard",
              mime: content.mime,
              content: content.data,
            })
            return
          }
          if (content?.mime === "text/plain") {
            await pasteInputText(content.data)
          }
        },
      },
      {
        title: "Interrupt session",
        name: "session.interrupt",
        category: "Session",
        hidden: true,
        // Hordecode-own (peer visibility): an idle session being asked about can be interrupted too.
        enabled: status().type !== "idle" || answeringPeer() || childBusy(),
        run: () => {
          if (auto()?.visible) return
          if (!input.focused) return
          // Hordecode ESC-DIALOG-FIRST: Esc with a dialog open closes the dialog only; it must not
          // count toward the double-Esc interrupt of the running turn.
          if (dialog.stack.length > 0) return
          // TODO: this should be its own command
          if (store.mode === "shell") {
            setStore("mode", "normal")
            return
          }
          if (!props.sessionID) return

          setStore("interrupt", store.interrupt + 1)

          setTimeout(() => {
            setStore("interrupt", 0)
          }, 5000)

          if (store.interrupt >= 2) {
            const sessionID = props.sessionID
            setStore("interrupt", 0)
            // Hordecode (queued.ts): a queued prompt is handed back to the prompt box instead of being left unanswered.
            void takeQueued({
              client: sdk.client,
              sessionID,
              messages: () => selectMessages(sync.data.message[sessionID], "main", sessionID),
              parts: (id) => (sync.data.part[id] ?? []) as Parameters<typeof queuedText>[1] extends (id: string) => infer R ? R : never,
              idle: () => (sync.data.session_status?.[sessionID]?.type ?? "idle") === "idle",
            }).then((taken) => {
              if (!taken) return void sdk.client.session.abort({ sessionID })
              if (taken.left > 0) toast.show({ message: QUEUE_LEFT_TEXT, variant: "warning" })
              if (!taken.text) return
              prepend({ input: taken.text, parts: taken.parts as PromptInfo["parts"] })
              if (taken.left === 0) toast.show({ message: "Turn stopped. Your queued message is back in the prompt.", variant: "info" })
            })
          }
          dialog.clear()
        },
      },
      {
        title: "Open editor",
        category: "Session",
        name: "prompt.editor",
        slashName: "editor",
        run: async () => {
          dialog.clear()

          // replace summarized text parts with the actual text
          const text = store.prompt.parts
            .filter((p) => p.type === "text")
            .reduce((acc, p) => {
              if (!p.source) return acc
              return acc.replace(p.source.text.value, p.text)
            }, store.prompt.input)

          const nonTextParts = store.prompt.parts.filter((p) => p.type !== "text")

          const value = text
          const content = await openEditor({
            renderer,
            value,
            cwd:
              (project.instance.path().worktree === "/" ? undefined : project.instance.path().worktree) ||
              project.instance.directory() ||
              paths.cwd,
          })
          if (!content) return
          const normalized = normalizePromptContent(content)

          input.setText(normalized)

          // Update positions for nonTextParts based on their location in new content
          // Filter out parts whose virtual text was deleted
          // this handles a case where the user edits the text in the editor
          // such that the virtual text moves around or is deleted
          const updatedNonTextParts = nonTextParts
            .map((part) => {
              let virtualText = ""
              if (part.type === "file" && part.source?.text) {
                virtualText = part.source.text.value
              } else if (part.type === "agent" && part.source) {
                virtualText = part.source.value
              }

              if (!virtualText) return part

              const newStart = normalized.indexOf(virtualText)
              // if the virtual text is deleted, remove the part
              if (newStart === -1) return null

              const newEnd = newStart + virtualText.length

              if (part.type === "file" && part.source?.text) {
                return {
                  ...part,
                  source: {
                    ...part.source,
                    text: {
                      ...part.source.text,
                      start: newStart,
                      end: newEnd,
                    },
                  },
                }
              }

              if (part.type === "agent" && part.source) {
                return {
                  ...part,
                  source: {
                    ...part.source,
                    start: newStart,
                    end: newEnd,
                  },
                }
              }

              return part
            })
            .filter((part) => part !== null)

          setStore("prompt", {
            input: normalized,
            // keep only the non-text parts because the text parts were
            // already expanded inline
            parts: updatedNonTextParts,
          })
          restoreExtmarksFromParts(updatedNonTextParts)
          input.cursorOffset = Bun.stringWidth(normalized)
        },
      },
      {
        title: "Skills",
        name: "prompt.skills",
        category: "Prompt",
        slashName: "skills",
        run: () => {
          dialog.replace(() => (
            <DialogSkill
              onSelect={(skill) => {
                input.setText(`/${skill} `)
                setStore("prompt", {
                  input: `/${skill} `,
                  parts: [],
                })
                input.gotoBufferEnd()
              }}
            />
          ))
        },
      },
      {
        title: "Warp",
        desc: "Change the workspace for the session",
        name: "workspace.set",
        category: "Session",
        enabled: Flag.HORDECODE_EXPERIMENTAL_WORKSPACES,
        slashName: "warp",
        run: () => {
          workspace.open()
        },
      },
      {
        title: "Move session",
        desc: "Move to another project dir",
        name: "session.move",
        category: "Session",
        slashName: "move",
        run: () => {
          move.open()
        },
      },
    ].map((entry) => ({
      namespace: "palette",
      ...entry,
    })),
  )

  useBindings(() => ({
    commands: promptCommands(),
  }))

  useBindings(() => ({
    mode: OPENCODE_BASE_MODE,
    bindings: tuiConfig.keybinds.gather("prompt.palette", [
      "prompt.submit",
      "prompt.editor",
      "prompt.editor_context.clear",
      "prompt.stash",
      "prompt.stash.pop",
      "prompt.stash.list",
      "session.interrupt",
      "workspace.set",
      "session.move",
    ]),
  }))

  const ref: PromptRef = {
    get focused() {
      return input.focused
    },
    get current() {
      return store.prompt
    },
    focus() {
      input.focus()
    },
    blur() {
      input.blur()
    },
    set(prompt) {
      input.setText(prompt.input)
      setStore("prompt", prompt)
      restoreExtmarksFromParts(prompt.parts)
      input.gotoBufferEnd()
    },
    prepend(prompt) {
      prepend(prompt)
    },
    reset() {
      input.clear()
      input.extmarks.clear()
      setStore("prompt", {
        input: "",
        parts: [],
      })
      setStore("extmarkToPartIndex", new Map())
    },
    submit() {
      void submit()
    },
  }

  onMount(() => {
    const saved = stashed
    stashed = undefined
    if (store.prompt.input) return
    if (saved && saved.prompt.input) {
      input.setText(saved.prompt.input)
      setStore("prompt", saved.prompt)
      restoreExtmarksFromParts(saved.prompt.parts)
      input.cursorOffset = saved.cursor
    }
  })

  onCleanup(() => {
    if (store.prompt.input) {
      stashed = { prompt: unwrap(store.prompt), cursor: input.cursorOffset }
    }
    setInputTarget(undefined)
    props.ref?.(undefined)
  })

  createEffect(() => {
    if (!input || input.isDestroyed) return
    if (props.visible === false || dialog.stack.length > 0) {
      if (input.focused) input.blur()
      return
    }

    // Slot/plugin updates can remount the background prompt while a dialog is open.
    // Keep focus with the dialog and let the prompt reclaim it after the dialog closes.
    if (!input.focused) input.focus()
  })

  createEffect(() => {
    if (!input || input.isDestroyed) return
    input.traits = {
      ...input.traits,
      ...computePromptTraits({
        mode: store.mode,
        autocompleteVisible: !!auto()?.visible,
      }),
    }
  })

  // insertText moves the draft's own marks along, so its pasted text and attachments stay.
  function prepend(prompt: PromptInfo) {
    input.cursorOffset = 0
    input.insertText(input.plainText.trim() ? `${prompt.input}\n\n` : prompt.input)
    // The editor counts display columns, with one for each line break.
    const column = (index: number) => {
      const lines = prompt.input.slice(0, index).split("\n")
      return lines.reduce((sum, line) => sum + Bun.stringWidth(line), lines.length - 1)
    }
    for (const part of prompt.parts) {
      const range = part.type === "agent" ? part.source : part.source?.text
      if (!range) continue
      const extmarkId = input.extmarks.create({
        start: column(range.start),
        end: column(range.end),
        virtual: true,
        styleId: part.type === "agent" ? agentStyleId : fileStyleId,
        typeId: promptPartTypeId,
      })
      setStore(
        produce((draft) => {
          draft.extmarkToPartIndex.set(extmarkId, draft.prompt.parts.length)
          draft.prompt.parts.push(part)
        }),
      )
    }
    input.gotoBufferEnd()
  }

  function restoreExtmarksFromParts(parts: PromptInfo["parts"]) {
    input.extmarks.clear()
    setStore("extmarkToPartIndex", new Map())

    parts.forEach((part, partIndex) => {
      let start = 0
      let end = 0
      let virtualText = ""
      let styleId: number | undefined

      if (part.type === "file" && part.source?.text) {
        start = part.source.text.start
        end = part.source.text.end
        virtualText = part.source.text.value
        styleId = fileStyleId
      } else if (part.type === "agent" && part.source) {
        start = part.source.start
        end = part.source.end
        virtualText = part.source.value
        styleId = agentStyleId
      } else if (part.type === "text" && part.source?.text) {
        start = part.source.text.start
        end = part.source.text.end
        virtualText = part.source.text.value
        styleId = pasteStyleId
      }

      if (virtualText) {
        const extmarkId = input.extmarks.create({
          start,
          end,
          virtual: true,
          styleId,
          typeId: promptPartTypeId,
        })
        setStore("extmarkToPartIndex", (map: Map<number, number>) => {
          const newMap = new Map(map)
          newMap.set(extmarkId, partIndex)
          return newMap
        })
      }
    })
  }

  function syncExtmarksWithPromptParts() {
    const allExtmarks = input.extmarks.getAllForTypeId(promptPartTypeId)
    setStore(
      produce((draft) => {
        const newMap = new Map<number, number>()
        const newParts: typeof draft.prompt.parts = []

        for (const extmark of allExtmarks) {
          const partIndex = draft.extmarkToPartIndex.get(extmark.id)
          if (partIndex !== undefined) {
            const part = draft.prompt.parts[partIndex]
            if (part) {
              if (part.type === "agent" && part.source) {
                part.source.start = extmark.start
                part.source.end = extmark.end
              } else if (part.type === "file" && part.source?.text) {
                part.source.text.start = extmark.start
                part.source.text.end = extmark.end
              } else if (part.type === "text" && part.source?.text) {
                part.source.text.start = extmark.start
                part.source.text.end = extmark.end
              }
              newMap.set(extmark.id, newParts.length)
              newParts.push(part)
            }
          }
        }

        draft.extmarkToPartIndex = newMap
        draft.prompt.parts = newParts
      }),
    )
  }

  const stashCommands = createMemo(() =>
    [
      {
        title: "Stash prompt",
        name: "prompt.stash",
        category: "Prompt",
        enabled: !!store.prompt.input,
        run: () => {
          if (!store.prompt.input) return
          stash.push({
            input: store.prompt.input,
            parts: store.prompt.parts,
          })
          input.extmarks.clear()
          input.clear()
          setStore("prompt", { input: "", parts: [] })
          setStore("extmarkToPartIndex", new Map())
          dialog.clear()
        },
      },
      {
        title: "Stash pop",
        name: "prompt.stash.pop",
        category: "Prompt",
        enabled: stash.list().length > 0,
        run: () => {
          const entry = stash.pop()
          if (entry) {
            input.setText(entry.input)
            setStore("prompt", { input: entry.input, parts: entry.parts })
            restoreExtmarksFromParts(entry.parts)
            input.gotoBufferEnd()
          }
          dialog.clear()
        },
      },
      {
        title: "Stash list",
        name: "prompt.stash.list",
        category: "Prompt",
        enabled: stash.list().length > 0,
        run: () => {
          dialog.replace(() => (
            <DialogStash
              onSelect={(entry) => {
                input.setText(entry.input)
                setStore("prompt", { input: entry.input, parts: entry.parts })
                restoreExtmarksFromParts(entry.parts)
                input.gotoBufferEnd()
              }}
            />
          ))
        },
      },
    ].map((entry) => ({
      namespace: "palette",
      ...entry,
    })),
  )

  useBindings(() => ({
    commands: stashCommands(),
  }))

  useBindings(() => {
    return {
      target: inputTarget,
      enabled: inputTarget() !== undefined && !props.disabled,
      bindings: tuiConfig.keybinds.get("prompt.paste"),
    }
  })

  useBindings(() => {
    return {
      target: inputTarget,
      enabled: inputTarget() !== undefined && !props.disabled && store.prompt.input !== "",
      bindings: tuiConfig.keybinds.get("prompt.clear"),
    }
  })

  useBindings(() => {
    return {
      target: inputTarget,
      enabled: (() => {
        cursorVersion()
        return (
          inputTarget() !== undefined &&
          !props.disabled &&
          store.mode === "normal" &&
          !auto()?.visible &&
          input?.visualCursor.offset === 0
        )
      })(),
      bindings: [
        {
          key: "!",
          desc: "Shell mode",
          group: "Prompt",
          cmd: () => {
            setStore("placeholder", randomIndex(shell().length))
            setStore("mode", "shell")
          },
        },
      ],
    }
  })

  useBindings(() => {
    return {
      target: inputTarget,
      enabled: inputTarget() !== undefined && store.mode === "shell",
      bindings: [{ key: "escape", desc: "Exit shell mode", group: "Prompt", cmd: () => setStore("mode", "normal") }],
    }
  })

  useBindings(() => {
    return {
      target: inputTarget,
      enabled: (() => {
        cursorVersion()
        return inputTarget() !== undefined && store.mode === "shell" && input?.visualCursor.offset === 0
      })(),
      bindings: [{ key: "backspace", desc: "Exit shell mode", group: "Prompt", cmd: () => setStore("mode", "normal") }],
    }
  })

  useBindings(() => {
    return {
      target: inputTarget,
      enabled: (() => {
        cursorVersion()
        return inputTarget() !== undefined && !props.disabled && !auto()?.visible && input !== undefined
      })(),
      commands: [
        {
          name: "prompt.history.previous",
          title: "Previous prompt history",
          category: "Prompt",
          run() {
            if (input.cursorOffset !== 0) {
              if (input.scrollY + input.visualCursor.visualRow === 0) input.cursorOffset = 0
              return false
            }

            const item = history.move(-1, input.plainText, sessionHistory())
            if (!item) return false
            input.setText(item.input)
            setStore("prompt", item)
            setStore("mode", item.mode ?? "normal")
            restoreExtmarksFromParts(item.parts)
            input.cursorOffset = 0
            // Select a recalled home draft so typing replaces it instead of editing across history (opencode 1.19.6 packages/tui/src/component/prompt/index.tsx:880-887).
            if (!props.sessionID && item.input) input.selectAll()
          },
        },
      ],
      bindings: tuiConfig.keybinds.get("prompt.history.previous"),
    }
  })

  useBindings(() => {
    return {
      target: inputTarget,
      enabled: (() => {
        cursorVersion()
        return inputTarget() !== undefined && !props.disabled && !auto()?.visible && input !== undefined
      })(),
      commands: [
        {
          name: "prompt.history.next",
          title: "Next prompt history",
          category: "Prompt",
          run() {
            if (input.cursorOffset !== input.plainText.length) {
              if (
                input.scrollY + input.visualCursor.visualRow ===
                Math.max(0, input.editorView.getTotalVirtualLineCount() - 1)
              )
                input.cursorOffset = input.plainText.length
              return false
            }

            const item = history.move(1, input.plainText, sessionHistory())
            if (!item) return false
            input.setText(item.input)
            setStore("prompt", item)
            setStore("mode", item.mode ?? "normal")
            restoreExtmarksFromParts(item.parts)
            input.cursorOffset = input.plainText.length
          },
        },
      ],
      bindings: tuiConfig.keybinds.get("prompt.history.next"),
    }
  })

  function acceptSuggestion() {
    const value = suggestion()
    if (!value) return
    clearSuggestion()
    if (input && !input.isDestroyed) {
      input.setText(value)
      input.gotoBufferEnd()
      input.extmarks.clear()
    }
    setStore("prompt", { input: value, parts: [] })
    setCursorVersion((value) => value + 1)
  }

  // Right-arrow accept layer; active only while a suggestion is shown
  // and the cursor is at the end of the input (MiMo 0.1.18 prompt/index.tsx:470-521 ghost state).
  useBindings(() => ({
    target: inputTarget,
    mode: OPENCODE_BASE_MODE,
    priority: 1,
    enabled: (() => {
      cursorVersion()
      return shouldAcceptPromptSuggestion({
        suggestion: suggestion(),
        text: input?.plainText ?? "",
        cursorOffset: input?.cursorOffset ?? -1,
        mode: store.mode,
        autocomplete: !!auto()?.visible,
        disabled: !!props.disabled,
      })
    })(),
    commands: [
      {
        name: "prompt.suggestion.accept",
        title: "Accept suggested prompt",
        category: "Prompt",
        hidden: true,
        run() {
          acceptSuggestion()
        },
      },
    ],
    bindings: tuiConfig.keybinds.get("prompt.suggestion.accept"),
  }))

  let submitting = false
  let submitLock = false
  async function submit() {
    if (submitLock) return false
    // Prevent overlapping invocations (e.g. a double-pressed Enter, or the
    // input's native onSubmit racing another dispatch). Without this guard,
    // a second call slips past the empty-input check before the first call
    // clears `store.prompt.input`, then awaits its own `session.create` and
    // ultimately reads the now-empty store — sending a phantom empty prompt
    // to a freshly created session.
    if (submitting) return false
    submitting = true
    try {
      return await submitInner()
    } finally {
      submitting = false
    }
  }

  async function submitInner() {
    workspace.clearNotice()

    // IME: double-defer may fire before onContentChange flushes the last
    // composed character (e.g. Korean hangul) to the store, so read
    // plainText directly and sync before any downstream reads.
    if (input && !input.isDestroyed && input.plainText !== store.prompt.input) {
      setStore("prompt", "input", input.plainText)
      syncExtmarksWithPromptParts()
    }
    if (props.disabled) return false
    if (workspace.creating() || move.creating()) return false
    if (auto()?.visible) return false
    if (!store.prompt.input) return false
    const trimmed = store.prompt.input.trim()
    // Run an exact local palette slash command even when autocomplete timing hid it (opencode 1.19.6 packages/tui/src/component/prompt/index.tsx:1072-1078).
    const localCommand = slashCommands().find((item) => item.display === trimmed || item.aliases?.includes(trimmed))
    if (localCommand) {
      clearSuggestion()
      input.extmarks.clear()
      setStore("prompt", { input: "", parts: [] })
      setStore("extmarkToPartIndex", new Map())
      input.clear()
      localCommand.onSelect?.()
      return true
    }
    const agent = local.agent.current()
    if (!agent) return false
    if (trimmed === "exit" || trimmed === "quit" || trimmed === ":q") {
      exitIntent.exitCommand()
      return true
    }
    const selectedModel = local.model.current()
    if (!selectedModel) {
      void promptModelWarning()
      return false
    }

    // Free models require a one-time acknowledgment of the terms and privacy
    // policy. Gate submission until the user accepts; the flag is stored in KV.
    const isFreeModel = FREE_MODEL_IDS.has(selectedModel.modelID)
    if (isFreeModel && !kv.get(FREE_AGREEMENT_KEY)) {
      submitLock = true
      DialogAgreement.show(dialog, {
        onConfirm: () => {
          kv.set(FREE_AGREEMENT_KEY, true)
          void submit()
        },
        onClose: () => {
          submitLock = false
        },
      })
      return false
    }

    const workspaceSession = props.sessionID ? sync.session.get(props.sessionID) : undefined
    const workspaceID = workspaceSession?.workspaceID
    const workspaceStatus = workspaceID ? (project.workspace.status(workspaceID) ?? "error") : undefined
    if (props.sessionID && workspaceID && workspaceStatus !== "connected") {
      dialog.replace(() => (
        <DialogWorkspaceUnavailable
          onRestore={() => {
            workspace.open()
            return false
          }}
        />
      ))
      return false
    }

    // BTW: `/btw` before the first prompt. Do not create an empty session for a
    // side question; explain that the side question needs a conversation.
    if (props.sessionID == null && matchBtwInput(store.prompt.input)) {
      void DialogAlert.show(dialog, "/btw", BTW_NO_SESSION)
      return true
    }

    // Hordecode: /recover and /find act on an open session; on the home screen they used to reach the
    // server as unknown commands. Say what they need instead.
    if (props.sessionID == null && /^\/(recover|find)(\s|$)/.test(store.prompt.input.trim())) {
      const name = store.prompt.input.trim().split(/\s/)[0]
      void DialogAlert.show(dialog, name, `${name} works inside a session. Open one with ctrl+x l (or /sessions), then run it there.`)
      return true
    }

    const variant = local.model.variant.current()
    let sessionID = props.sessionID
    let finishMoveProgress = false
    if (sessionID == null) {
      const selectedWorkspace = workspace.selection()
      const workspaceID = selectedWorkspace?.type === "existing" ? selectedWorkspace.workspaceID : undefined

      const directory = await move.getDirectory(store.prompt.input)
      if (move.pending() && !directory) return false
      finishMoveProgress = Boolean(move.progress())

      const res = await sdk.client.session.create({
        directory,
        workspace: workspaceID,
        agent: agent.name,
        model: {
          providerID: selectedModel.providerID,
          id: selectedModel.modelID,
          variant,
        },
      })

      if (res.error) {
        if (finishMoveProgress) move.finishSubmit()
        console.log("Creating a session failed:", res.error)

        toast.show({
          message: `Creating a session failed: ${errorMessage(res.error)}`,
          variant: "error",
        })

        return true
      }

      sessionID = res.data.id
    }

    const inputText = expandTrackedPastedText(
      store.prompt.input,
      input.extmarks.getAllForTypeId(promptPartTypeId).flatMap((extmark) => {
        const partIndex = store.extmarkToPartIndex.get(extmark.id)
        const part = partIndex === undefined ? undefined : store.prompt.parts[partIndex]
        if (part?.type !== "text") return []
        return [{ start: extmark.start, end: extmark.end, text: part.text }]
      }),
    )

    // Filter out text parts (pasted content) since they're now expanded inline
    const nonTextParts = store.prompt.parts.filter((part) => part.type !== "text")

    // Capture mode before it gets reset
    const currentMode = store.mode
    const editorSelection = editorContext()
    const editorParts =
      editorSelection && editor.labelState() === "pending"
        ? [
            {
              type: "text" as const,
              text: formatEditorContext(editorSelection),
              synthetic: true,
              metadata: {
                kind: "editor_context",
                source: editorSelection.source ?? "editor",
                filePath: editorSelection.filePath,
                ranges: editorSelection.ranges,
              },
            },
          ]
        : []

    if (store.mode === "shell") {
      move.startSubmit()
      void sdk.client.session.shell({
        sessionID,
        agent: agent.name,
        model: {
          providerID: selectedModel.providerID,
          modelID: selectedModel.modelID,
        },
        command: inputText,
      })
      setStore("mode", "normal")
    } else if (matchFindInput(inputText) !== undefined) {
      // Hordecode find-request.ts: `/find <query>` opens the find bar with the query instead of reaching the server.
      setFindRequest(matchFindInput(inputText))
      input.clear()
      setStore("prompt", { input: "", parts: [] })
      return
    } else if (matchBtwInput(inputText)) {
      // Inline side question. Client slashes match the exact `/btw` token and
      // drop arguments, so the arg-bearing form runs before the client-slash
      // path. Never forwarded to the server command registry.
      // Reference: MiMo 0.1.16 packages/cli/src/cli/cmd/tui/component/prompt/index.tsx:1182-1216.
      move.startSubmit()
      const btw = matchBtwInput(inputText)!
      const side = {
        dialog,
        client: sdk.client,
        sessionID,
        model: { providerID: selectedModel.providerID, modelID: selectedModel.modelID },
        busyText: "Thinking...",
        placeholder: "Ask a side question...",
        onError: (message: string) => toast.show({ message, variant: "error" }),
        onStart: () => toast.show({ message: "/btw: answering in the background; keep working", variant: "info" }),
        onHandoff: (question: string, answer: string) => {
          // Keep a draft the user already typed; the side answer goes after it.
          // insertText (not setText) so pasted text and attachments of that draft survive.
          input.gotoBufferEnd()
          input.insertText((input.plainText.trim() ? "\n\n" : "") + btwHandoffText(question, answer))
          input.gotoBufferEnd()
          input.focus()
        },
      }
      if (btw.question) void askSideQuestion({ ...side, question: btw.question })
      else void openSideQuestion(side)
    } else if (
      inputText.startsWith("/") &&
      inputText.split("\n")[0].split(" ")[0].slice(1).length > 0
    ) {
      move.startSubmit()
      // Parse command from first line, preserve multi-line content in arguments
      const firstLineEnd = inputText.indexOf("\n")
      const firstLine = firstLineEnd === -1 ? inputText : inputText.slice(0, firstLineEnd)
      const [command, ...firstLineArgs] = firstLine.split(" ")
      const restOfInput = firstLineEnd === -1 ? "" : inputText.slice(firstLineEnd + 1)
      const args = firstLineArgs.join(" ") + (restOfInput ? "\n" + restOfInput : "")

      void sdk.client.session.command({
        sessionID,
        command: command.slice(1),
        arguments: args,
        agent: agent.name,
        model: `${selectedModel.providerID}/${selectedModel.modelID}`,
        variant,
        parts: nonTextParts.filter((x) => x.type === "file"),
      })
    } else {
      move.startSubmit()
      sdk.client.session
        .prompt(
          {
            sessionID,
            ...selectedModel,
            agent: agent.name,
            model: selectedModel,
            variant,
            parts: [
              ...editorParts,
              {
                type: "text",
                text: inputText,
              },
              ...nonTextParts,
            ],
          },
          { throwOnError: true },
        )
        .catch((error) => {
          toast.show({
            title: "Failed to send prompt",
            message: errorMessage(error),
            variant: "error",
          })
        })
      if (editorParts.length > 0) editor.markSelectionSent()
    }
    history.append({
      ...store.prompt,
      mode: currentMode,
    })
    clearSuggestion()
    input.extmarks.clear()
    setStore("prompt", {
      input: "",
      parts: [],
    })
    setStore("extmarkToPartIndex", new Map())
    props.onSubmit?.()

    // temporary hack to make sure the message is sent
    if (!props.sessionID) {
      if (editorParts.length > 0) editor.preserveSelectionFromNewSession()
      setTimeout(() => {
        route.navigate({
          type: "session",
          sessionID,
        })
      }, 50)
    }
    input.clear()
    if (finishMoveProgress) move.finishSubmit()
    return true
  }

  function pasteText(text: string, virtualText: string) {
    const currentOffset = input.cursorOffset
    const extmarkStart = currentOffset
    const extmarkEnd = extmarkStart + promptOffsetWidth(virtualText)

    input.insertText(virtualText + " ")

    const extmarkId = input.extmarks.create({
      start: extmarkStart,
      end: extmarkEnd,
      virtual: true,
      styleId: pasteStyleId,
      typeId: promptPartTypeId,
    })

    setStore(
      produce((draft) => {
        const partIndex = draft.prompt.parts.length
        draft.prompt.parts.push({
          type: "text" as const,
          text,
          source: {
            text: {
              start: extmarkStart,
              end: extmarkEnd,
              value: virtualText,
            },
          },
        })
        draft.extmarkToPartIndex.set(extmarkId, partIndex)
      }),
    )
  }

  async function pasteInputText(text: string) {
    const normalizedText = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n")
    const pastedContent = normalizedText.trim()
    const filepath = pastedFilepath(pastedContent, terminalEnvironment.platform)
    const isUrl = /^(https?):\/\//.test(filepath)
    if (!isUrl) {
      const attachment = await readLocalAttachment(filepath)
      const filename = path.basename(filepath)
      if (attachment?.type === "text") {
        pasteText(attachment.content, `[SVG: ${filename ?? "image"}]`)
        return
      }
      if (attachment?.type === "binary") {
        await pasteAttachment({
          filename,
          filepath,
          mime: attachment.mime,
          content: Buffer.from(attachment.content).toString("base64"),
        })
        return
      }
    }

    const lineCount = (pastedContent.match(/\n/g)?.length ?? 0) + 1
    if (
      (lineCount >= 3 || pastedContent.length > 150) &&
      kv.get("paste_summary_enabled", !sync.data.config.experimental?.disable_paste_summary)
    ) {
      pasteText(pastedContent, `[Pasted ~${lineCount} lines]`)
      return
    }

    input.insertText(normalizedText)

    setTimeout(() => {
      if (!input || input.isDestroyed) return
      input.getLayoutNode().markDirty()
      renderer.requestRender()
    }, 0)
  }

  async function pasteAttachment(file: { filename?: string; filepath?: string; content: string; mime: string }) {
    const currentOffset = input.cursorOffset
    const extmarkStart = currentOffset
    const pdf = file.mime === "application/pdf"
    const count = store.prompt.parts.filter((x) => {
      if (x.type !== "file") return false
      if (pdf) return x.mime === "application/pdf"
      return x.mime.startsWith("image/")
    }).length
    const virtualText = pdf ? `[PDF ${count + 1}]` : `[Image ${count + 1}]`
    const extmarkEnd = extmarkStart + virtualText.length
    const textToInsert = virtualText + " "

    input.insertText(textToInsert)

    const extmarkId = input.extmarks.create({
      start: extmarkStart,
      end: extmarkEnd,
      virtual: true,
      styleId: pasteStyleId,
      typeId: promptPartTypeId,
    })

    const part: Omit<FilePart, "id" | "messageID" | "sessionID"> = {
      type: "file" as const,
      mime: file.mime,
      filename: file.filename,
      url: `data:${file.mime};base64,${file.content}`,
      source: {
        type: "file",
        path: file.filepath ?? file.filename ?? "",
        text: {
          start: extmarkStart,
          end: extmarkEnd,
          value: virtualText,
        },
      },
    }
    setStore(
      produce((draft) => {
        const partIndex = draft.prompt.parts.length
        draft.prompt.parts.push(part)
        draft.extmarkToPartIndex.set(extmarkId, partIndex)
      }),
    )
    return
  }

  function clearPrompt() {
    if (store.prompt.input.trim().length >= DRAFT_RETENTION_MIN_CHARS || store.prompt.parts.length > 0) {
      history.append({
        ...store.prompt,
        mode: store.mode,
      })
    }
    input.clear()
    input.extmarks.clear()
    setStore("prompt", {
      input: "",
      parts: [],
    })
    setStore("extmarkToPartIndex", new Map())
  }

  const highlight = createMemo(() => {
    if (leader()) return theme.border
    if (store.mode === "shell") return theme.primary
    const agent = local.agent.current()
    if (!agent) return theme.border
    return local.agent.color(agent.name)
  })

  // Text twin of highlight(): border and spinner keep the agent colour, the name text uses its text-safe form.
  const highlightText = createMemo(() => {
    if (leader()) return theme.border
    if (store.mode === "shell") return theme.primaryText
    const agent = local.agent.current()
    if (!agent) return theme.border
    return local.agent.textColor(agent.name)
  })

  const showVariant = createMemo(() => {
    const variants = local.model.variant.list()
    if (variants.length === 0) return false
    const current = local.model.variant.current()
    return !!current
  })

  const agentMetaAlpha = createFadeIn(() => !!local.agent.current(), animationsEnabled)
  const modelMetaAlpha = createFadeIn(() => !!local.agent.current() && store.mode === "normal", animationsEnabled)
  const variantMetaAlpha = createFadeIn(
    () => !!local.agent.current() && store.mode === "normal" && showVariant(),
    animationsEnabled,
  )
  const borderHighlight = createMemo(() => tint(theme.border, highlight(), agentMetaAlpha()))

  const placeholderText = createMemo(() => {
    if (props.showPlaceholder === false) return undefined
    if (store.mode === "normal" && suggestion()) return suggestion()
    if (store.mode === "shell") {
      if (!shell().length) return undefined
      const example = shell()[store.placeholder % shell().length]
      return `Run a command… "${example}"`
    }
    if (!list().length) return undefined
    return `Ask anything… "${list()[store.placeholder % list().length]}"`
  })

  // Reverted to upstream opencode 1.19.6 prompt/index.tsx:1322-1345:
  // the working spinner is the "blocks" scanner in the running agent's colour, not MiMo's
  // "plane" (a sliding saucer emoji) coloured by context pressure.
  const spinnerDef = createMemo(() => {
    const agent =
      status().type !== "idle"
        ? (local.agent.list().find((a) => a.name === lastUserMessage()?.agent) ?? local.agent.current())
        : local.agent.current()
    const color = agent ? local.agent.color(agent.name) : theme.border
    return {
      frames: createFrames({
        color,
        style: "blocks",
        inactiveFactor: 0.6,
        minAlpha: 0.3,
      }),
      color: createColors({
        color,
        style: "blocks",
        inactiveFactor: 0.6,
        minAlpha: 0.3,
      }),
    }
  })
  const maxHeight = createMemo(() => tuiConfig.prompt?.max_height ?? Math.max(6, Math.floor(dimensions().height / 3)))
  const moveLabelWidth = createMemo(() => Math.max(12, Math.min(44, dimensions().width - 48)))
  // Hints that do not fit beside the working line, the usage and the LSP/MCP counters are left out
  // whole instead of being clipped (hintsShown).
  const hintWidth = () => props.availableWidth ?? dimensions().width
  const keyHintsVisible = createMemo(() => hintsShown(hintWidth(), props.availableWidth !== undefined).keys)
  const hintsVisible = createMemo(() => hintsShown(hintWidth(), props.availableWidth !== undefined).input)
  // Hordecode: while the session tree has subagent children, name the session-list keybind so the
  // finished and running children stay discoverable. Departs
  // from opencode-1.19.6 component/prompt/index.tsx (no such hint).
  const sessionListShortcut = useCommandShortcut("session.list")
  const hasSubagentChildren = createMemo(() => {
    const sid = props.sessionID
    if (!sid) return false
    return filterSupervisorList(dedupeSupervisors(Object.values(sync.data.supervisor).flat()), sid, {
      get: (id) => sync.session.get(id),
    }).some((row) => row.mode === "subagent")
  })
  const sessionListHintVisible = createMemo(() =>
    sessionListHintShown(hintWidth(), hasSubagentChildren(), Boolean(sessionListShortcut())),
  )

  return (
    <>
      <box ref={(r: BoxRenderable) => (anchor = r)} visible={props.visible !== false} width="100%">
        <box
          width="100%"
          border={["left"]}
          borderColor={borderHighlight()}
          customBorderChars={{
            ...SplitBorder.customBorderChars,
            bottomLeft: "╹",
          }}
        >
          <box
            paddingLeft={2}
            paddingRight={2}
            paddingTop={1}
            flexShrink={0}
            backgroundColor={theme.backgroundElement}
            flexGrow={1}
            width="100%"
          >
            <textarea
              width="100%"
              placeholder={placeholderText()}
              placeholderColor={theme.textMuted}
              textColor={leader() ? theme.textMuted : theme.text}
              focusedTextColor={leader() ? theme.textMuted : theme.text}
              minHeight={1}
              maxHeight={maxHeight()}
              onContentChange={() => {
                const value = input.plainText
                setStore("prompt", "input", value)
                if (value !== "") clearSuggestion()
                auto()?.onInput(value)
                syncExtmarksWithPromptParts()
                setCursorVersion((value) => value + 1)
              }}
              onCursorChange={() => setCursorVersion((value) => value + 1)}
              onKeyDown={(e) => {
                if (props.disabled) {
                  e.preventDefault()
                  return
                }
                auto()?.onKeyDown(e)
              }}
              onSubmit={() => {
                // IME: double-defer so the last composed character (e.g. Korean
                // hangul) is flushed to plainText before we read it for submission.
                setTimeout(() => setTimeout(() => submit(), 0), 0)
              }}
              onPaste={async (event: PasteEvent) => {
                if (props.disabled) {
                  event.preventDefault()
                  return
                }

                // Normalize line endings at the boundary
                // Windows ConPTY/Terminal often sends CR-only newlines in bracketed paste
                // Replace CRLF first, then any remaining CR
                const normalizedText = decodePasteBytes(event.bytes).replace(/\r\n/g, "\n").replace(/\r/g, "\n")
                const pastedContent = normalizedText.trim()

                // Windows Terminal <1.25 can surface image-only clipboard as an
                // empty bracketed paste. Windows Terminal 1.25+ does not.
                if (!pastedContent) {
                  keymap.dispatchCommand("prompt.paste")
                  return
                }

                // Once we cross an async boundary below, the terminal may perform its
                // default paste unless we suppress it first and handle insertion ourselves.
                event.preventDefault()

                await pasteInputText(normalizedText)
              }}
              ref={(r: TextareaRenderable) => {
                input = r
                Object.assign(r, {
                  getClipboardText: (text: string) => expandPastedTextPlaceholders(text, store.prompt.parts),
                })
                setInputTarget(r)
                if (promptPartTypeId === 0) {
                  promptPartTypeId = input.extmarks.registerType("prompt-part")
                }
                props.ref?.(ref)
                setTimeout(() => {
                  // setTimeout is a workaround and needs to be addressed properly
                  if (!input || input.isDestroyed) return
                  input.cursorColor = theme.text
                  if (tuiConfig.cursor) input.cursorStyle = tuiConfig.cursor
                }, 0)
              }}
              onMouseDown={(r: MouseEvent) => r.target?.focus()}
              focusedBackgroundColor={theme.backgroundElement}
              cursorColor={props.disabled ? theme.backgroundElement : theme.text}
              cursorStyle={tuiConfig.cursor}
              syntaxStyle={syntax()}
            />
            <box flexDirection="row" flexShrink={0} paddingTop={1} gap={1} justifyContent="space-between">
              <box flexDirection="row" gap={1}>
                <Show when={local.agent.current()} fallback={<box height={1} />}>
                  {(agent) => (
                    <>
                      {/* Hordecode: labels never wrap mid-word in the narrow home prompt; the provider label gives way
                          first (wrapMode="none" as upstream prompt/index.tsx:1667). */}
                      <text fg={fadeColor(highlightText(), agentMetaAlpha())} wrapMode="none" flexShrink={0}>
                        {store.mode === "shell" ? "Shell" : Locale.titlecase(agent().name)}
                      </text>
                      <Show when={store.mode === "normal" && permission.mode === "auto"}>
                        <text fg={fadeColor(theme.textMuted, agentMetaAlpha())} wrapMode="none" flexShrink={0}>auto</text>
                      </Show>
                      <Show when={store.mode === "normal" && permission.mode === "careful"}>
                        <text fg={fadeColor(theme.warning, agentMetaAlpha())} wrapMode="none" flexShrink={0}>careful</text>
                      </Show>
                      <Show when={store.mode === "normal"}>
                        <box flexDirection="row" gap={1}>
                          <text fg={fadeColor(theme.textMuted, modelMetaAlpha())}>·</text>
                          <text
                            flexShrink={0}
                            fg={fadeColor(leader() ? theme.textMuted : theme.text, modelMetaAlpha())}
                          >
                            {local.model.parsed().model}
                          </text>
                          <text fg={fadeColor(theme.textMuted, modelMetaAlpha())} wrapMode="none" flexShrink={1}>
                            {currentProviderLabel()}
                          </text>
                          <Show when={showVariant()}>
                            <text fg={fadeColor(theme.textMuted, variantMetaAlpha())}>·</text>
                            <text>
                              <span style={{ fg: fadeColor(theme.warning, variantMetaAlpha()), bold: true }}>
                                {local.model.variant.current()}
                              </span>
                            </text>
                          </Show>
                          <Show when={local.neverAsk.current()}>
                            <text>
                              <span style={{ fg: fadeColor(theme.error, modelMetaAlpha()), bold: true }}>
                                {" "}
                                «never-ask»
                              </span>
                            </text>
                          </Show>
                          {/* Hordecode: the advisor is on (experimental.advisor with a model); last in the model
                              group so it reads as part of the model line, not of the permission badge. It gives way
                              before the model name on narrow terminals (flexShrink 1 vs 0). */}
                          <Show when={advisorLabel()}>
                            <text fg={fadeColor(theme.advisor, modelMetaAlpha())} wrapMode="none" flexShrink={1}>
                              {advisorLabel()}
                            </text>
                          </Show>
                          <Show when={goLimit()}>
                            <text fg={fadeColor(theme.error, modelMetaAlpha())} wrapMode="none" flexShrink={1}>
                              {goLimit()}
                            </text>
                          </Show>
                        </box>
                      </Show>
                    </>
                  )}
                </Show>
              </box>
              <Show when={hasRightContent()}>
                <box flexDirection="row" gap={1} alignItems="center">
                  {props.right}
                </box>
              </Show>
            </box>
          </box>
        </box>
        <box
          height={1}
          border={["left"]}
          borderColor={borderHighlight()}
          customBorderChars={{
            ...EmptyBorder,
            vertical: theme.backgroundElement.a !== 0 ? "╹" : " ",
          }}
        >
          <box
            height={1}
            border={["bottom"]}
            borderColor={theme.backgroundElement}
            customBorderChars={
              theme.backgroundElement.a !== 0
                ? {
                    ...EmptyBorder,
                    horizontal: "▀",
                  }
                : {
                    ...EmptyBorder,
                    horizontal: " ",
                  }
            }
          />
        </box>
        {/* keep one blank column between the notice row and the hint row. */}
        <box width="100%" flexDirection="row" justifyContent="space-between" gap={1}>
          <Switch>
            <Match when={exitIntent.notice()}>
              {(notice) => (
                <box paddingLeft={3} flexShrink={0}>
                  {/* status line for Ctrl+C and /exit while a turn runs. */}
                  <text fg={theme.accent}>{notice()}</text>
                </box>
              )}
            </Match>
            <Match when={status().type !== "idle"}>
              <box
                flexDirection="row"
                gap={1}
                flexGrow={1}
                justifyContent={status().type === "retry" ? "space-between" : "flex-start"}
              >
                <box flexShrink={0} flexDirection="row" gap={1}>
                  <box marginLeft={1}>
                    <Show when={kv.get("animations_enabled", true)} fallback={<text fg={theme.textMuted}>[⋯]</text>}>
                      <spinner color={spinnerDef().color} frames={spinnerDef().frames} interval={40} />
                    </Show>
                  </box>
                  {(() => {
                    const busyMessage = createMemo(() => {
                      const s = status()
                      return s.type === "busy" ? clampStatusMessage((s as { message?: string }).message) : undefined
                    })
                    return (
                      <Show when={busyMessage()}>
                        <text fg={theme.textMuted} wrapMode="none" flexShrink={1}>
                          {busyMessage()}
                        </text>
                      </Show>
                    )
                  })()}
                  <box flexDirection="row" gap={1} flexShrink={0}>
                    {(() => {
                      const retry = createMemo(() => {
                        const s = status()
                        if (s.type !== "retry") return
                        return s
                      })
                      const message = createMemo(() => {
                        const r = retry()
                        if (!r) return
                        if (r.message.includes("exceeded your current quota") && r.message.includes("gemini"))
                          return "gemini is way too hot right now"
                        if (r.message.length > 80) return r.message.slice(0, 80) + "…"
                        return r.message
                      })
                      const isTruncated = createMemo(() => {
                        const r = retry()
                        if (!r) return false
                        return r.message.length > 120
                      })
                      const [seconds, setSeconds] = createSignal(0)
                      createEffect(() => {
                        const next = retry()?.next
                        if (!next) {
                          setSeconds(0)
                          return
                        }
                        setSeconds(Math.round((next - Date.now()) / 1000))
                        const timer = setInterval(() => {
                          const current = retry()?.next
                          if (current) setSeconds(Math.round((current - Date.now()) / 1000))
                        }, 1000)
                        onCleanup(() => clearInterval(timer))
                      })
                      const handleMessageClick = () => {
                        const r = retry()
                        if (!r) return
                        if (isTruncated()) {
                          void DialogAlert.show(dialog, "Retry Error", r.message)
                        }
                      }

                      const retryText = () => {
                        const r = retry()
                        if (!r) return ""
                        const baseMessage = message()
                        const truncatedHint = isTruncated() ? " (click to expand)" : ""
                        const duration = formatDuration(seconds())
                        const retryInfo = ` [retrying ${duration ? `in ${duration} ` : ""}${formatRetryAttempt(r.attempt, r.max)}]`
                        return baseMessage + truncatedHint + retryInfo
                      }

                      return (
                        <Show when={retry()}>
                          <box onMouseUp={handleMessageClick}>
                            <text fg={theme.error}>{retryText()}</text>
                          </box>
                        </Show>
                      )
                    })()}
                  </box>
                </box>
                <text fg={store.interrupt > 0 ? theme.primaryText : theme.text} wrapMode="none" flexShrink={0}>
                  esc{" "}
                  <span style={{ fg: store.interrupt > 0 ? theme.primaryText : theme.textMuted }}>
                    {store.interrupt > 0 ? "again to interrupt" : "interrupt"}
                  </span>
                </text>
              </box>
            </Match>
            <Match when={workspace.notice()}>
              {(notice) => (
                <box paddingLeft={3}>
                  <text fg={theme.accent}>{notice()}</text>
                </box>
              )}
            </Match>
            <Match when={workspace.label()}>
              {(label) => (
                <box paddingLeft={3} flexDirection="row" gap={1}>
                  <Show when={workspace.creating()}>
                    <Spinner color={theme.accent} />
                  </Show>
                  <text fg={workspace.creating() ? theme.accent : theme.text}>
                    {(() => {
                      const item = label()
                      if (item.type === "new") {
                        if (workspace.creating())
                          return `Creating ${item.workspaceType}${".".repeat(workspace.creatingDots())}`
                        return (
                          <>
                            Workspace <span style={{ fg: theme.textMuted }}>(new {item.workspaceType})</span>
                          </>
                        )
                      }
                      return (
                        <>
                          Workspace <span style={{ fg: theme.textMuted }}>{item.workspaceName}</span>
                        </>
                      )
                    })()}
                  </text>
                </box>
              )}
            </Match>
            <Match when={move.progress()}>
              {(progress) => (
                <box paddingLeft={3}>
                  <Spinner color={theme.accent}>
                    {progress()}
                    <span style={{ fg: theme.textMuted }}>{".".repeat(move.creatingDots())}</span>
                  </Spinner>
                </box>
              )}
            </Match>
            <Match when={move.pendingNew()}>
              <box paddingLeft={3}>
                <text fg={theme.accent}>(new working copy)</text>
              </box>
            </Match>
            <Match when={props.hint !== undefined}>
              {props.hint}
            </Match>
          </Switch>
          <Show when={status().type !== "retry"}>
            <box gap={2} flexDirection="row" justifyContent="flex-start" flexGrow={1} flexShrink={1} minWidth={0}>
              <Show when={editorContextLabelState() !== "none" ? editorFileLabelDisplay() : undefined}>
                {(file) => (
                  <text fg={editorContextLabelState() === "pending" ? theme.secondary : theme.textMuted} wrapMode="none" flexShrink={0}>
                    {file()}
                  </text>
                )}
              </Show>
              <Switch>
                <Match when={store.mode === "normal"}>
                  <box gap={2} flexDirection="row" justifyContent="space-between" flexGrow={1}>
                    <box gap={2} flexDirection="row">
                      <Show when={usage()}>
                        {(item) => (
                          <text fg={theme.textMuted} flexShrink={0}>
                            {[item().context, item().cost].filter(Boolean).join(" · ")}
                          </text>
                        )}
                      </Show>
                      <Show when={store.prompt.input === "" && keyHintsVisible()}>
                        <box gap={2} flexDirection="row">
                          <text fg={theme.text} wrapMode="none">
                            {agentShortcut()} <span style={{ fg: theme.textMuted }}>switch mode</span>
                          </text>
                          <text fg={theme.text} wrapMode="none">
                            {paletteShortcut()} <span style={{ fg: theme.textMuted }}>settings</span>
                          </text>
                          <Show when={sessionListHintVisible()}>
                            <text fg={theme.text} wrapMode="none">
                              {sessionListShortcut()} <span style={{ fg: theme.textMuted }}>sessions</span>
                            </text>
                          </Show>
                        </box>
                      </Show>
                    </box>
                    <box gap={2} flexDirection="row">
                      <Show
                        when={status().type === "idle" && store.prompt.input === "" && hintsVisible()}
                        fallback={
                          <Show when={status().type !== "idle" && hintsVisible()}>
                            <box gap={2} flexDirection="row">
                              <text fg={fadeColor(theme.text, 0)} wrapMode="none">
                                @ <span style={{ fg: fadeColor(theme.textMuted, 0) }}>attach file</span>
                              </text>
                              <text fg={fadeColor(theme.text, 0)} wrapMode="none">
                                $ <span style={{ fg: fadeColor(theme.textMuted, 0) }}>subagent</span>
                              </text>
                              <text fg={fadeColor(theme.text, 0)} wrapMode="none">
                                / <span style={{ fg: fadeColor(theme.textMuted, 0) }}>commands</span>
                              </text>
                            </box>
                          </Show>
                        }
                      >
                        <box gap={2} flexDirection="row">
                          <text fg={theme.text} wrapMode="none">
                            @ <span style={{ fg: theme.textMuted }}>attach file</span>
                          </text>
                          <text fg={theme.text} wrapMode="none">
                            $ <span style={{ fg: theme.textMuted }}>subagent</span>
                          </text>
                          <text fg={theme.text} wrapMode="none">
                            / <span style={{ fg: theme.textMuted }}>commands</span>
                          </text>
                        </box>
                      </Show>
                      {/* LSP/MCP counter pair: session view only. The welcome
                          route has no session, so the pair is suppressed
                          there to keep the hint row unclipped on the
                          narrow welcome box (maxWidth=75 from
                          routes/home.tsx:34-38). props.sessionID is
                          undefined on home, defined on session view. */}
                      <Show when={props.sessionID !== undefined}>
                        <text fg={theme.text} wrapMode="none" flexShrink={0}>
                          {lspCount()} LSP
                        </text>
                        <text fg={theme.text} wrapMode="none" flexShrink={0}>
                          {mcpCount()} MCP
                        </text>
                      </Show>
                    </box>
                  </box>
                </Match>
                <Match when={store.mode === "shell"}>
                  <text fg={theme.text}>
                    esc <span style={{ fg: theme.textMuted }}>exit shell mode</span>
                  </text>
                </Match>
              </Switch>
            </box>
          </Show>
        </box>
      </box>
      <Autocomplete
        sessionID={props.sessionID}
        ref={(r) => {
          setAuto(() => r)
        }}
        anchor={() => anchor}
        input={() => input}
        setPrompt={(cb) => {
          setStore("prompt", produce(cb))
        }}
        setExtmark={(partIndex, extmarkId) => {
          setStore("extmarkToPartIndex", (map: Map<number, number>) => {
            const newMap = new Map(map)
            newMap.set(extmarkId, partIndex)
            return newMap
          })
        }}
        value={store.prompt.input}
        fileStyleId={fileStyleId}
        agentStyleId={agentStyleId}
        promptPartTypeId={() => promptPartTypeId}
      />
    </>
  )
}

// Columns for the hint groups. In a session the working line, the usage and the counters take about 70 columns; the key
// hints (switch mode, settings) need 34 more and the input hints (@ $ /) another 37. Home has no such line: its
// box is at most 75 columns beside 4 of padding, and both groups fill 72 of them, so 80 columns show all.
export function hintsShown(width: number, session: boolean) {
  return session ? { keys: width >= 104, input: width >= 141 } : { keys: width >= 40, input: width >= 79 }
}

// The session-list hint needs room beyond the base hint row (shown from 120 columns), so it appears
// from 140 columns, only with subagent children and a bound key.
export const SESSION_LIST_HINT_MIN_WIDTH = 140
export function sessionListHintShown(width: number, hasSubagentChildren: boolean, hasShortcut: boolean) {
  return hasSubagentChildren && hasShortcut && width >= SESSION_LIST_HINT_MIN_WIDTH
}
