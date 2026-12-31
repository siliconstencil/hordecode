import type { InboxRow } from "./inbox.sql"

const ERROR_PREFIX = /^Error:\s*/i
const FAILURE_PREFIX = /^Supervisor assistant failed: [A-Za-z0-9_.]+:\s*/i

// Notifications and registry lastError carry one clean message, never a
// Cause.pretty stack or the internal "Supervisor assistant failed" wrapper.
export function cleanFailureText(value: string): string {
  let text = value.split("\n")[0]!.trim()
  while (ERROR_PREFIX.test(text)) text = text.replace(ERROR_PREFIX, "")
  text = text.replace(FAILURE_PREFIX, "")
  return text.trim()
}

export function renderInboxRow(row: InboxRow): string {
  if (row.type === "supervisor_notification") {
    const content = row.content as { text?: string }
    return content.text ?? "(no notification body)"
  }
  const content = row.content as { text?: string }
  const senderSupervisorID = row.sender_supervisor_id
  const sender = row.sender_session_id ? `${row.sender_session_id}:${senderSupervisorID ?? "?"}` : "system"
  const sentAt = new Date(row.created_at).toISOString()
  return `<inbox from="${sender}" sent_at="${sentAt}">\n${content.text ?? "(empty)"}\n</inbox>`
}

export function renderSupervisorNotification(event: {
  supervisorID: string
  description: string
  status: "completed" | "failed" | "cancelled" | "stalled"
  result?: string
  error?: string
  reportedStatus?: string
  reportedSummary?: string
  stalledForMs?: number
  cost?: number
}): string {
  const header = `Background supervisor "${event.description}" (supervisor_id: ${event.supervisorID})`
  const costLine = event.cost !== undefined ? `\nCost: $${event.cost.toFixed(4)}` : ""
  if (event.status === "completed") {
    // MiMo v0.1.12 packages/opencode/src/inbox/render.ts:52-68 words the top line by the reported task outcome and omits the Status line when none was reported.
    const reported = event.reportedStatus?.toLowerCase()
    const summaryLine = event.reportedSummary ? `\nSummary: ${event.reportedSummary}` : ""
    const resultLine = `\nResult: ${event.result ?? "(no output)"}`
    // success/partial (or absent -> a plain completion) keep the affirmative verb.
    if (!reported || reported === "success" || reported === "partial") {
      const statusLine = reported ? `\nStatus: ${reported}` : ""
      return `<supervisor-notification>\n${header} completed.${statusLine}${summaryLine}${resultLine}${costLine}\n</supervisor-notification>`
    }
    // failed/blocked: the process ended but the task did not succeed.
    if (reported === "failed" || reported === "blocked") {
      return `<supervisor-notification>\n${header} finished (status: ${reported}).${summaryLine}${resultLine}${costLine}\n</supervisor-notification>`
    }
    // Any other reported value is unrecognized: neutral verb, no fabricated status.
    return `<supervisor-notification>\n${header} ended (status not reported).${summaryLine}${resultLine}${costLine}\n</supervisor-notification>`
  }
  if (event.status === "failed") {
    return `<supervisor-notification>\n${header} failed.\nError: ${cleanFailureText(event.error ?? "unknown")}${costLine}\n</supervisor-notification>`
  }
  if (event.status === "stalled") {
    const seconds = event.stalledForMs !== undefined ? Math.floor(event.stalledForMs / 1000) : 0
    return `<supervisor-notification>\n${header} appears stalled (no activity for ${seconds}s).\n</supervisor-notification>`
  }
  return `<supervisor-notification>\n${header} was cancelled.\n</supervisor-notification>`
}


