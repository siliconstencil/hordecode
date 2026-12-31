// HORDECODE: node-side visibility API. Rules live in ./visibility-rules (browser-safe);
// this wrapper adds the error log for unreadable supervisor rows.
import { Log } from "@opencode-ai/core/util"
import {
  classifyUnreadableActors as classifyUnreadableActorsRule,
  verifySessionRenderable as verifySessionRenderableRule,
  type RenderVerdict,
  type SessionSupervisorInput,
  type SessionVisibilityInput,
} from "./visibility-rules"

export * from "./visibility-rules"

const log = Log.create({ service: "session.visibility" })
const report = (data: { sessionID: string; cause: unknown }) =>
  log.error("supervisor rows unreadable, refusing to render", data)

export function classifyUnreadableActors(info: SessionVisibilityInput, cause: unknown): RenderVerdict {
  return classifyUnreadableActorsRule(info, cause, report)
}

export function verifySessionRenderable(
  info: SessionVisibilityInput,
  fetchSupervisors: (sessionID: string) => Promise<readonly SessionSupervisorInput[] | undefined>,
): Promise<RenderVerdict> {
  return verifySessionRenderableRule(info, fetchSupervisors, report)
}
