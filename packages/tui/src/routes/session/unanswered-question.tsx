// Unanswered question reminder for reopened sessions after a question tool was rejected or aborted (no opencode 1.19.6 equivalent).
/** @jsxImportSource @opentui/solid */
import { Show, createMemo } from "solid-js"
import { useRouteData } from "../../context/route"
import { selectMessages, useSync } from "../../context/sync"
import { useTheme } from "../../context/theme"

export const UNANSWERED_QUESTION_MAX_BYTES = 400

export type ReminderMessage = {
  id: string
  role: string
}

export type ReminderPart = {
  type?: string
  tool?: string
  callID?: string
  state?: {
    status?: string
    input?: unknown
    metadata?: unknown
    error?: string
  }
}

export type ReminderQuestion = {
  tool?: {
    messageID?: string
    callID?: string
  }
}

export function unansweredQuestionReminder(input: {
  isRoot: boolean
  messages: readonly ReminderMessage[]
  parts: (messageID: string) => readonly ReminderPart[] | undefined
  pendingQuestions?: readonly ReminderQuestion[]
  busy?: boolean
}) {
  if (!input.isRoot) return undefined
  const lastAssistantIndex = input.messages.findLastIndex((message) => message.role === "assistant")
  if (lastAssistantIndex === -1) return undefined
  if (input.messages.slice(lastAssistantIndex + 1).some((message) => message.role === "user")) return undefined

  const message = input.messages[lastAssistantIndex]
  const parts = input.parts(message.id)
  if (!parts) return undefined
  const part = parts.findLast((item) => item.type === "tool" && item.tool === "question")
  if (!part) return undefined
  if (!part.state) return undefined
  if (part.state.status !== "error" && part.state.status !== "running") return undefined
  if (answered(part.state.metadata)) return undefined
  if (part.state.status === "running" && (input.busy || pendingQuestion(input.pendingQuestions, message.id, part)))
    return undefined

  const questions = recordValue(part.state.input)?.questions
  if (!Array.isArray(questions)) return undefined
  const formatted = questions.flatMap(formatQuestion)
  if (formatted.length === 0) return undefined
  const content = formatted.join("; ")
  const suffix = /[.?!]$/.test(content) ? " Reply in the prompt to answer." : ". Reply in the prompt to answer."
  return capLine(content, suffix)
}

function recordValue(value: unknown): Record<string, unknown> | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined
  return value as Record<string, unknown>
}

function pendingQuestion(
  questions: readonly ReminderQuestion[] | undefined,
  messageID: string,
  part: ReminderPart,
) {
  return (questions ?? []).some((request) => {
    if (!request.tool) return true
    return request.tool.messageID === messageID && request.tool.callID === part.callID
  })
}

function textValue(value: unknown) {
  if (typeof value !== "string") return undefined
  const normalized = value.replace(/\s+/g, " ").trim()
  return normalized || undefined
}

function answered(metadata: unknown) {
  const answers = recordValue(metadata)?.answers
  return Array.isArray(answers) && answers.length > 0
}

function formatQuestion(value: unknown) {
  const question = recordValue(value)
  if (!question) return []
  const text = textValue(question.question)
  if (!text) return []
  const options = Array.isArray(question.options) ? question.options : []
  const labels = options.flatMap((option) => {
    const label = textValue(recordValue(option)?.label)
    return label ? [label] : []
  })
  return [labels.length > 0 ? `${text} (${labels.join(" / ")})` : text]
}

function capLine(content: string, suffix: string) {
  const encoder = new TextEncoder()
  const prefix = "Unanswered question: "
  const tail = " Reply in the prompt to answer."
  const full = `${prefix}${content}${suffix}`
  if (encoder.encode(full).length <= UNANSWERED_QUESTION_MAX_BYTES) return full

  const budget = UNANSWERED_QUESTION_MAX_BYTES - encoder.encode(prefix).length - 3 - encoder.encode(tail).length
  let truncated = ""
  let used = 0
  for (const character of content) {
    const size = encoder.encode(character).length
    if (used + size > budget) break
    truncated += character
    used += size
  }
  return `${prefix}${truncated}...${tail}`
}

export function UnansweredQuestionReminder() {
  const sync = useSync()
  const route = useRouteData("session")
  const { theme } = useTheme()
  const session = createMemo(() => sync.session.get(route.sessionID))
  const messages = createMemo(() =>
    selectMessages(sync.data.message[route.sessionID], route.agentID ?? "main", route.sessionID),
  )
  const pendingQuestions = createMemo(() => {
    const current = session()
    if (!current || current.parentID) return []
    return sync.data.session
      .filter((item) => item.id === current.id || item.parentID === current.id)
      .flatMap((item) => sync.data.question[item.id] ?? [])
  })
  const busy = createMemo(() => {
    const status = sync.data.session_status[route.sessionID]?.type
    return status === "busy" || status === "retry"
  })
  const line = createMemo(() =>
    unansweredQuestionReminder({
      isRoot: session() !== undefined && !session()?.parentID && !route.agentID,
      messages: messages(),
      parts: (messageID) => sync.data.part[messageID],
      pendingQuestions: pendingQuestions(),
      busy: busy(),
    }),
  )

  return (
    <Show when={line()}>
      {(value) => (
        <box paddingLeft={3} flexShrink={0}>
          <text fg={theme.textMuted} wrapMode="word">
            {value()}
          </text>
        </box>
      )}
    </Show>
  )
}
