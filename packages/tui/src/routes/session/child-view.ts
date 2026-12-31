// Hordecode: a child session opened from the sidebar carries agentID = its own supervisor row
// (sidebar/supervisor.tsx openRow), while a session-tool row opens it without agentID. Both are the same
// view of a child session, so both use the sibling counter and sibling cycling (opencode 1.19.6
// routes/session/subagent-footer.tsx:24-30, routes/session/index.tsx:448-456). Without this the agentID
// path counted only the child's own row: "(1 of 1)" while the parent had 6 children.
export function isChildSessionView(
  session: { id: string; parentID?: string | null } | undefined,
  agentID: string | undefined,
  rows: readonly { supervisor_id: string; session_id: string }[],
): boolean {
  if (!session?.parentID) return false
  if (!agentID) return true
  const own = rows.find((row) => row.supervisor_id === agentID)
  return own !== undefined && own.session_id === session.id
}
