import { isEachTimeAsk, isExplicitAsk } from "@opencode-ai/core/permission/forced-ask"

export function isForcedRequest(request: object) {
  return (request as { forced?: boolean }).forced === true
}

// A forced ask offers no standing approval, except an explicit ask (webfetch_local): auto mode does not answer it,
// but the person may allow it always for the one address (opencode permission/index.ts keeps that reply). A push
// or publish and an agent answering for its child are asked each time (forced-ask.ts EACH_TIME).
export function offersAlways(request: object) {
  const { forced, permission } = request as { forced?: boolean; permission?: string }
  return forced !== true || (permission !== undefined && isExplicitAsk(permission) && !isEachTimeAsk(permission))
}

export function autoReplyPermission(input: {
  mode: string
  permission: object
  reply: (reply: "once") => void
}) {
  if (input.mode !== "auto") return
  if (isForcedRequest(input.permission)) return
  input.reply("once")
}
