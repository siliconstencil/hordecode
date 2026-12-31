import { EscapeTags } from "@opencode-ai/core/session/escape-tags"
import type { SessionV1 } from "@opencode-ai/core/v1/session"
import { OUTPUT_LENGTH_REMINDER } from "@opencode-ai/core/session/prompt/reminder-texts"

export type OutputLengthAction = "continue" | "fail" | "ignore"

// FORK_DELTA: MiMo v0.1.16 session/prompt.ts:4418-4465 (autoContinueOutputLength)
export function outputLengthAction(input: {
  finish?: string
  error?: unknown
  summary?: boolean
  hasClientTool: boolean
  continuations: number
  limit: number
}): OutputLengthAction {
  if (input.finish !== "length" || input.error || input.summary || input.hasClientTool) return "ignore"
  return input.continuations >= input.limit ? "fail" : "continue"
}

// Long enough for a real request, short enough not to weigh on the context.
const REQUEST_CHARS = 2_000
const CUT_WHILE_THINKING = "The previous response used the whole output limit for thinking and wrote nothing"

/**
 * The text that lets a cut-off answer go on. Own departure from MiMo 0.1.11 session/prompt.ts:2866 and 0.1.18
 * session/prompt.ts:4648, which always say "continue from the exact point where it stopped": a model that spent the
 * whole limit on thinking wrote nothing, its thinking is not sent back, so there is no such point. Measured:
 * twice out of two such cuts the model then invented a task and ran tools for it. Here it gets the request again.
 */
export function outputLengthReminder(messages: readonly SessionV1.WithParts[]): string {
  const last = messages.findLast((message) => message.info.role === "assistant")
  const wrote = last?.parts.some(
    (part) => part.type === "tool" || (part.type === "text" && !part.synthetic && part.text.trim() !== ""),
  )
  if (wrote) return OUTPUT_LENGTH_REMINDER
  const typed = messages.findLastIndex(
    (message) =>
      message.info.role === "user" && message.parts.some((part) => part.type === "text" && !part.synthetic && !part.ignored),
  )
  // A goal, another agent's message or a returned job also arrives as a user message and may be the current task.
  const newer = messages.slice(typed + 1).some(
    (message) =>
      message.info.role === "user" &&
      message.parts.some((part) => part.type === "text" && part.text !== OUTPUT_LENGTH_REMINDER && !part.text.includes(CUT_WHILE_THINKING)),
  )
  const request = messages[typed]
    ?.parts.flatMap((part) => (part.type === "text" && !part.synthetic && !part.ignored ? [part.text] : []))
    .join("\n")
    .trim()
  return [
    "<system-reminder>",
    `${CUT_WHILE_THINKING}: no text and no tool call. There is no half-finished answer to continue.`,
    ...(request
      ? [
          newer
            ? "Newer messages above came after the user's last typed request; if one of them sets a task (a goal, another agent's message), that task comes first. The last typed request:"
            : "This is still the user's request:",
          "<request>",
          EscapeTags.closing(request.length > REQUEST_CHARS ? `${request.slice(0, REQUEST_CHARS)} [cut, see the message above]` : request),
          "</request>",
        ]
      : ["The user's request is in the conversation above."]),
    "Go on with that and nothing else, from the state the conversation above shows. Think briefly, then make the next tool call or write the answer.",
    "</system-reminder>",
  ].join("\n")
}

export * as OutputLength from "./output-length"
