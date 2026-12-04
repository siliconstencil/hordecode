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

export * as OutputLength from "./output-length"
