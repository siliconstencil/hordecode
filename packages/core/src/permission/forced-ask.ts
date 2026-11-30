export const FORCED_ASK = new Set(["bash_delete", "memory_forget"])

export function isForcedAsk(permission: string) {
  return FORCED_ASK.has(permission)
}
