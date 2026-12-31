import type { LanguageModelV3StreamPart } from "@ai-sdk/provider"
import { ProviderError } from "@/provider/error"

type Part = LanguageModelV3StreamPart
type FinishReason = Extract<Part, { type: "finish" }>["finishReason"]

// Only a normal stop confirms the calls: opencode 132d6f2c8 (#75446) protocols/shared.ts canFinalizeTools.
// The AI SDK reports both an unrecognized reason and a missing one as "other" (stored as "unknown");
// "end" is a normal stop (opencode openai-chat.ts mapFinishReason).
export function confirmsToolCalls(reason: string | undefined, raw: string | undefined, requireFinishReason: boolean) {
  if (reason === "stop" || reason === "tool-calls") return true
  if (reason !== "other" && reason !== "unknown") return false
  return raw === "end" || (raw === undefined && !requireFinishReason)
}

// Parts that prove the provider moved past the previous tool call.
const BLOCK_START: ReadonlySet<Part["type"]> = new Set(["text-start", "reasoning-start", "tool-input-start"])

/**
 * Holds each client tool call back until the next block starts or the reply finishes safely. The AI SDK
 * runs a tool as soon as its tool-call part arrives, so the check has to sit on the model stream.
 * A call that is never released is never run. A reply that is cut off or refused drops it; an unknown or
 * missing finish reason is a broken stream, which the retry policy handles. `requireFinishReason: false`
 * is for providers that send no finish reason (opencode openai-chat.ts compatibility.requireFinishReason).
 */
// opencode 82ee0a4ed (#75447), 43a3de8ca (#74845), 132d6f2c8 (#75446), packages/ai protocols:
// the same release rule, applied to the AI SDK model stream.
export function holdToolCalls(
  stream: ReadableStream<Part>,
  options: { requireFinishReason?: boolean } = {},
): ReadableStream<Part> {
  let held: Part[] = []
  let ran = false
  const release = (controller: TransformStreamDefaultController<Part>) => {
    for (const call of held) controller.enqueue(call)
    if (held.length > 0) ran = true
    held = []
  }
  return stream.pipeThrough(
    new TransformStream<Part, Part>({
      transform(part, controller) {
        if (part.type === "tool-call" && !part.providerExecuted) {
          held.push(part)
          return
        }
        if (BLOCK_START.has(part.type)) release(controller)
        if (part.type === "finish" && held.length > 0) {
          const { unified, raw } = part.finishReason as FinishReason
          if (confirmsToolCalls(unified, raw, options.requireFinishReason !== false)) release(controller)
          // Retrying would run an already released call again, so then the held one is only dropped.
          else if (unified === "other" && !ran)
            controller.enqueue({
              type: "error",
              error: new ProviderError.ResponseStreamError(
                `Provider stream ended without a usable finish_reason (${raw ?? "none"}); tool calls were not run. ` +
                  `For a provider that never sends one, set options.requireFinishReason to false.`,
              ),
            })
          held = []
        }
        controller.enqueue(part)
      },
    }),
  )
}
