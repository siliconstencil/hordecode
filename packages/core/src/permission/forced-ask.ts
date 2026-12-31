// bash_host_state: a shell command that installs host state outside the project which outlives the
// session (user units, timers, linger, crontab, at jobs, launchd agents, scheduled tasks).
export const FORCED_ASK = new Set(["bash_delete", "memory_forget", "bash_host_state"])

export function isForcedAsk(permission: string) {
  return FORCED_ASK.has(permission)
}

// Asks that a wildcard rule cannot answer: only a rule or approval naming the permission allows it, so the
// default `"*": "allow"` does not. A deny rule of any shape still applies. Unlike FORCED_ASK, a config
// allow works, and an "always" reply too except for the EACH_TIME ones below. webfetch_local: a fetch of a loopback or private address.
// protected_path_unresolved: a shell word that may name a credential file but could not be resolved.
// session_contact: the first contact of an agent with a conversation it did not start (session/contact.ts).
// bash_publish: a shell command that pushes, publishes or reaches another conversation (tool/shell-publish.ts).
// session_approval: an agent answering a child's permission question or pre-approving its future asks (tool/session.ts).
export const EXPLICIT_ASK = new Set([
  "webfetch_local",
  "protected_path_unresolved",
  "session_contact",
  "bash_publish",
  "session_approval",
])

// Hordecode-own (consent boundary): the explicit asks where a yes covers the one action shown and nothing later. "Allow
// always" is not offered and counts as once: a push agreed to in the morning is not consent to the next push. Only a rule
// the user wrote that names the permission is a standing yes. opencode 1.19.6 and MiMo 0.1.12 keep "always" for every ask.
const EACH_TIME = new Set(["bash_publish", "session_approval"])

/** Whether every single action needs its own answer: an "always" reply to it is never kept. */
export function isEachTimeAsk(permission: string) {
  return FORCED_ASK.has(permission) || EACH_TIME.has(permission)
}

export function isExplicitAsk(permission: string) {
  return EXPLICIT_ASK.has(permission)
}
