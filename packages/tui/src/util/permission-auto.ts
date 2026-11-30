export function isForcedRequest(request: object) {
  return (request as { forced?: boolean }).forced === true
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
