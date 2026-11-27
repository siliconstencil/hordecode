/**
 * FORK_ONLY: CWS2. A fork request advertises only the tools named by
 * ForkContext.toolSchema when it is set. This mirrors the opencode request
 * filter (opencode 1.19.6 packages/opencode/src/session/llm/request.ts:229-234):
 * an unset schema advertises everything, an empty array advertises nothing.
 * Permission and user-disable filtering stay where they already are.
 */
export function advertisedTools<T extends { name: string }>(
  items: readonly T[],
  toolSchema?: readonly string[],
): T[] {
  if (!toolSchema) return [...items]
  const advertised = new Set(toolSchema)
  return items.filter((item) => advertised.has(item.name))
}
