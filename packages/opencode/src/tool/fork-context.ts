import type { ModelMessage } from "ai"

type ForkMessage = {
  info: {
    id: string
    role: string
    agentID?: string
    agent?: string
    providerID?: string
    modelID?: string
  }
}

export type ForkSlice<T extends ForkMessage> = {
  mainMsgs: T[]
  watermark: string
  agentName: string
  model?: { providerID: string; modelID: string }
}

// Mirrors the ask-path selection: prefer the main agent transcript, fall back to
// the target agent's own slice when the main slice has no user turn.
export function selectForkSlice<T extends ForkMessage>(
  messages: readonly T[],
  targetSessionID: string,
): ForkSlice<T> | undefined {
  if (messages.length === 0) return undefined
  const sliceOf = (agentID: string) => messages.filter((message) => (message.info.agentID ?? "main") === agentID)
  const mainSlice = sliceOf("main")
  const mainMsgs = mainSlice.some((message) => message.info.role === "user") ? mainSlice : sliceOf(targetSessionID)
  if (mainMsgs.length === 0 || !mainMsgs.some((message) => message.info.role === "user")) return undefined
  const last = mainMsgs[mainMsgs.length - 1]
  const lastAssistant = mainMsgs.findLast((message) => message.info.role === "assistant")
  const agentName = lastAssistant?.info.agent ?? "build"
  const model =
    lastAssistant?.info.providerID && lastAssistant.info.modelID
      ? { providerID: lastAssistant.info.providerID, modelID: lastAssistant.info.modelID }
      : undefined
  return { mainMsgs: [...mainMsgs], watermark: last.info.id, agentName, model }
}

// A fork is captured while a tool call is in flight: the transcript tail can be
// an assistant tool call plus a synthetic interruption result. Drop that trailing
// batch so the first fork request never carries an incomplete tool turn.
export function trimTrailingToolCall<T extends ModelMessage>(messages: readonly T[]): T[] {
  const trimmed = [...messages]
  while (trimmed.length > 0) {
    const last = trimmed[trimmed.length - 1]
    if (last.role === "tool") {
      trimmed.pop()
      continue
    }
    if (last.role !== "assistant") break
    const content = Array.isArray(last.content) ? last.content : []
    if (!content.some((part) => part.type === "tool-call")) break
    trimmed.pop()
  }
  return trimmed
}

// Conservative pre-spawn bound for the fork-context size gate. Four bytes per token is the
// measured average for this workload; the gate only needs a safe upper bound.
export function estimateForkTokens(input: {
  system: readonly string[]
  tools: Record<string, unknown>
  messages: readonly ModelMessage[]
}): number {
  const raw = JSON.stringify(input.system) + JSON.stringify(input.tools) + JSON.stringify(input.messages)
  return Math.ceil(raw.length / 4)
}

// The inherited history ends with the parent's own request to start this child,
// so a bare task reads as a continuation and the child re-runs the parent's request (live
// the fork child spawned a fresh grandchild instead of answering). Frame the task
// the way the ask path frames its fork (tool/session.ts SIDE_QUESTION_PROMPT).
export function forkTaskPrompt(task: string): string {
  return [
    "<system-reminder>",
    "You are a FORKED SUBAGENT. The conversation above is the parent session's history, inherited",
    "as read-only context. You are not the parent agent: its last request (to start you) is already",
    "handled. Do NOT continue, repeat or re-run the parent's requests, and do NOT start another",
    "subagent to do this task. Do the task below yourself, using the inherited context, then stop.",
    "</system-reminder>",
    "",
    task,
  ].join("\n")
}
