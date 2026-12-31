// HORDECODE: app deep-link gate; the same prohibition TUI's openSession enforces
// (writerhide report; opencode 1.19.6 app has no deep-link guard).
import { verifySessionRenderable, type SessionSupervisorInput } from "@opencode-ai/core/session/visibility-rules"

export type SessionRouteTarget = { readonly id: string; readonly parentID?: string | null }

export async function guardTargetSession(
  session: SessionRouteTarget,
  fetchSupervisors: (sessionID: string) => Promise<readonly SessionSupervisorInput[] | undefined>,
) {
  const verdict = await verifySessionRenderable(session, fetchSupervisors)
  if (!verdict.renderable) throw new Error(`Cannot open session: ${verdict.reason}`)
}
