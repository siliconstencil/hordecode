export type SupervisorResultStatus = "success" | "failure" | "timeout" | "cancelled"

// The model-visible `status` attribute of a `<supervisor_result>` element. The
// child's reported task status is optional; when it reported none, omit the
// attribute instead of printing a value nobody reported.
export function supervisorResultStatusAttr(outcome: {
  status: SupervisorResultStatus
  reportedStatus?: string
}): string {
  if (outcome.status !== "success") return ` status="${outcome.status}"`
  return outcome.reportedStatus ? ` status="${outcome.reportedStatus}"` : ""
}

// O4: the `wait` result's top-level `status` follows the same rule as the result element above. A run that ended
// without error but whose child reported failed, blocked or partial shows that reported status; the runtime
// outcome stays in `run_status`, so a caller reading only `status` no longer sees "success" for a failed task.
export function waitStatus<T extends { status: string; reportedStatus?: string }>(
  snap: T,
): T & { run_status?: string } {
  if (snap.status !== "success" || !snap.reportedStatus || snap.reportedStatus === "success") return snap
  return { ...snap, status: snap.reportedStatus, run_status: snap.status }
}
