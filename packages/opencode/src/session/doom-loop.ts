// Hordecode-own (doom_loop unit): the doom_loop ask counts consecutive assistant STEPS that repeat
// the same tool call, never the parallel calls of one step. Departs from opencode 1.19.6
// session/processor.ts:356-369 and MiMo 0.1.12 session/processor.ts:506-519, which take the last
// three parts of the current assistant message, so three identical parallel calls in one reply
// (a batch the model meant as one action) raised the ask, while a call repeated over three replies
// (each its own assistant message) never did.
//
// Step: one assistant message, or one step-start segment inside it. A step repeats the call when it
// has at least one tool part and every tool part has the same tool name and input. A step with no
// tool call, a step with a different call, or a non-assistant message ends the streak.

export const DOOM_LOOP_THRESHOLD = 3

type Part = { type: string; tool?: string; state?: { status?: string; input?: unknown } }
type Message = { info: { id: string; role: string }; parts: readonly Part[] }

function steps(parts: readonly Part[]): Part[][] {
  const out: Part[][] = [[]]
  for (const part of parts) {
    if (part.type === "step-start") {
      if (out[out.length - 1]!.length > 0) out.push([])
      continue
    }
    out[out.length - 1]!.push(part)
  }
  return out
}

function repeats(step: readonly Part[], tool: string, input: string, current: boolean): boolean {
  const tools = step.filter((part) => part.type === "tool")
  if (tools.length === 0) return false
  return tools.every(
    (part) =>
      part.tool === tool &&
      (current || part.state?.status !== "pending") &&
      JSON.stringify(part.state?.input) === input,
  )
}

// messages: the latest messages of the session in ascending order, ending with (or containing) the
// current assistant message. Returns true when the current step and the THRESHOLD - 1 steps before it
// all repeat the call.
export function isDoomLoop(
  messages: readonly Message[],
  currentMessageID: string,
  tool: string,
  input: unknown,
  threshold = DOOM_LOOP_THRESHOLD,
): boolean {
  const at = messages.findIndex((message) => message.info.id === currentMessageID)
  if (at < 0) return false
  const signature = JSON.stringify(input)
  const ordered: Part[][] = []
  for (let i = at; i >= 0 && ordered.length < threshold; i--) {
    const message = messages[i]!
    if (message.info.role !== "assistant") break
    const own = steps(message.parts)
    for (let j = own.length - 1; j >= 0 && ordered.length < threshold; j--) ordered.push(own[j]!)
  }
  if (ordered.length < threshold) return false
  return ordered.every((step, index) => repeats(step, tool, signature, index === 0))
}
