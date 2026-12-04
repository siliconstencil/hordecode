export type StructuredOutputAction = "continue" | "fail" | "ignore"

// FORK_DELTA: MiMo v0.1.16 session/prompt.ts:4670-4718 (autoRetryStructuredOutput)
export function structuredOutputAction(input: {
  formatType?: string
  structured: unknown
  error?: unknown
  summary?: boolean
  retries: number
  retryCount: number
}): StructuredOutputAction {
  if (input.formatType !== "json_schema" || input.error || input.summary || input.structured !== undefined) {
    return "ignore"
  }
  return input.retries >= input.retryCount ? "fail" : "continue"
}

export * as StructuredOutputRepair from "./structured-output-repair"
