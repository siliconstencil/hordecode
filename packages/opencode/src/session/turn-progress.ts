// Hordecode-own: one limit over every way a turn asks the model again.
//
// Each retry path in session/prompt.ts has its own counter, but some of them restart after any finished step
// (compaction, overflow, the task gate) and steps have no limit by default, so two of them could alternate without end.
// This guard asks one question about the whole turn: did the step bring anything new? A step is new when it holds a tool
// call whose tool, input and result were not seen before in this turn. In real use 1 of 3799 turns had five
// or more steps in a row without anything new.
import type { SessionV1 } from "@opencode-ai/core/v1/session"

export const NO_PROGRESS_LIMIT = 8

export function createTurnProgress(limit = NO_PROGRESS_LIMIT) {
  const seen = new Set<number | bigint>()
  const counted = new Set<string>()
  let turn: string | undefined
  let idle = 0
  return {
    // True when the turn must stop. Every assistant message counts once; `turnID` is the last message a person wrote.
    exhausted(input: { turnID: string | undefined; message: SessionV1.WithParts | undefined }) {
      if (input.turnID !== turn) {
        turn = input.turnID
        idle = 0
        seen.clear()
      }
      const message = input.message
      if (!message || message.info.role !== "assistant" || message.info.summary || counted.has(message.info.id))
        return idle >= limit
      counted.add(message.info.id)
      let fresh = false
      for (const part of message.parts) {
        if (part.type !== "tool") continue
        const state = part.state
        const result = state.status === "completed" ? state.output : state.status === "error" ? state.error : ""
        const key = Bun.hash(`${part.tool}\0${JSON.stringify(state.input)}\0${result}`)
        if (seen.has(key)) continue
        seen.add(key)
        fresh = true
      }
      idle = fresh ? 0 : idle + 1
      return idle >= limit
    },
  }
}
