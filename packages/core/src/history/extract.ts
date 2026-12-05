import type { MessageV2 } from "../session/message-v2"
import { MAX_BYTES, MAX_LINES } from "../tool-output-store"
import { buildSearchIndexText } from "../util/search-text"

export type Kind =
  | "user_text"
  | "assistant_text"
  | "tool_input"
  | "tool_error"
  | "reasoning"
  | "tool_output"

export const DEFAULT_KINDS: ReadonlyArray<Kind> = [
  "user_text",
  "assistant_text",
  "tool_input",
  "tool_error",
]

export type Extracted = { kind: Kind; body: string; body_idx: string; tool_name: string | null }

const TRUNCATION = "\n... [truncated]"

// Same byte/line budget as tool call results (PARITY tool-output-store.ts:13-14).
// The marker stays inside the byte budget so the stored preview never exceeds it.
function previewText(text: string): string {
  const lines = text.split("\n")
  if (lines.length <= MAX_LINES && Buffer.byteLength(text) <= MAX_BYTES) return text
  const head = lines
    .slice(0, MAX_LINES - 1)
    .join("\n")
    .split("\n")
    .slice(0, MAX_LINES - 1)
    .join("\n")
  const room = MAX_BYTES - Buffer.byteLength(TRUNCATION)
  return Buffer.from(head).subarray(0, Math.max(0, room)).toString("utf8") + TRUNCATION
}

export function extract(
  part: MessageV2.Part,
  messageRole: "user" | "assistant",
  enabledKinds: ReadonlySet<Kind>,
): Extracted | null {
  const raw = extractRaw(part, messageRole, enabledKinds)
  if (!raw) return null
  const body = previewText(raw.body)
  return { ...raw, body, body_idx: buildSearchIndexText(body) }
}

function extractRaw(
  part: MessageV2.Part,
  messageRole: "user" | "assistant",
  enabledKinds: ReadonlySet<Kind>,
): Omit<Extracted, "body_idx"> | null {
  switch (part.type) {
    case "text": {
      const kind: Kind = messageRole === "user" ? "user_text" : "assistant_text"
      if (!enabledKinds.has(kind)) return null
      if (!part.text) return null
      return { kind, body: part.text, tool_name: null }
    }
    case "reasoning": {
      if (!enabledKinds.has("reasoning")) return null
      if (!part.text) return null
      return { kind: "reasoning", body: part.text, tool_name: null }
    }
    case "tool": {
      const state = part.state
      if (state.status === "pending" || state.status === "running") return null

      if (state.status === "error" && enabledKinds.has("tool_error")) {
        return {
          kind: "tool_error",
          body: `${part.tool} ${JSON.stringify(state.input ?? {})} ${state.error ?? ""}`,
          tool_name: part.tool,
        }
      }
      if (state.status === "completed" && enabledKinds.has("tool_output")) {
        return {
          kind: "tool_output",
          body: `${part.tool} ${JSON.stringify(state.input ?? {})} ${JSON.stringify(state.output ?? "")}`,
          tool_name: part.tool,
        }
      }
      if (enabledKinds.has("tool_input")) {
        return {
          kind: "tool_input",
          body: `${part.tool} ${JSON.stringify(state.input ?? {})}`,
          tool_name: part.tool,
        }
      }
      return null
    }
    default:
      return null
  }
}
