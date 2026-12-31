import { Log } from "@opencode-ai/core/util"

// Upstream opencode v1.19.6 packages/core/src/database/database.ts:27-33 and sqlite.bun.ts:56-97 have no busy retry or backoff.
// The 100 ms native wait yields quickly, so cap the backoff at 2 s and keep using it until the budget expires.
export const RETRY_DELAYS_MS = [250, 500, 1000, 2000] as const
export const RETRY_BUDGET_MS = 120_000
export const retryLog = Log.create({ service: "dbx.busy-retry" })
