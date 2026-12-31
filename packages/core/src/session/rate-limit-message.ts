// Does this error text say "rate limit" or "queue is full" (HTTP 429)? Used by the TUI for its hint.
export function isRateLimitMessage(message: string): boolean {
  const lower = message.toLowerCase()
  return (
    lower.includes("too many requests") ||
    lower.includes("rate limit") ||
    lower.includes("rate increased too quickly")
  )
}
