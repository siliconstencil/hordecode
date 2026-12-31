export const MAX_RETRY_ATTEMPTS = 10
export const MAX_RESEARCH_ITERATIONS = 100

export function clampRetryAttempts(requested: number | undefined): {
  attempts: number
  clamped: boolean
  requested: number | undefined
} {
  if (requested === undefined) return { attempts: 1, clamped: false, requested }
  const normalized = Number.isFinite(requested) ? Math.max(1, Math.floor(requested)) : 1
  const attempts = Math.min(MAX_RETRY_ATTEMPTS, normalized)
  return { attempts, clamped: attempts < requested, requested }
}

export function resolveWaitTimeoutMs(requested: number | undefined, deadlineAt: number, now = Date.now()): number {
  if (requested !== undefined) return requested
  return Math.max(0, deadlineAt - now)
}
