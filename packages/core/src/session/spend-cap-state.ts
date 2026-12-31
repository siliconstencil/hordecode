// Hordecode-own (writer after exhaustion): late-bound spend-cap check for checkpoint writers.
//
// The spend caps (limits.max_cost_usd per session tree, limits.daily_max_cost_usd per install) are
// computed in the opencode prompt layer (session/budget.ts, which reads the session tree and the
// message cost rows). SessionCheckpoint cannot depend on that layer (same cycle as spawn-ref.ts and
// prefix-capture-ref.ts), so SessionPrompt.layer fills this ref and tryStartCheckpointWriter asks
// it live before creating a writer session: idle, threshold and manual triggers alike, also right
// after a restart or when the turn's last call crossed the cap.
//
// Missing ref or a failing check -> no gate (the writer starts as before; its own loop still stops
// at the cap before any model call).
import type { Effect } from "effect"

export const spendCapRef: { current?: (sessionID: string) => Effect.Effect<boolean> } = {}
