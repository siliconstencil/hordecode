import { createMemo, createResource, onMount } from "solid-js"
import { DialogSelect, type DialogSelectOption } from "../ui/dialog-select"
import { useProject } from "../context/project"
import { useSDK } from "../context/sdk"
import { useToast } from "../ui/toast"
import { useDialog } from "../ui/dialog"

type Target = { permission: string; pattern: string }

// Hordecode-own: what "Allow always" allowed in this folder, and the way to take it back without a restart
// (opencode 2.5.0 core/src/permission/saved.ts keeps such a list per project; ours ends with the process).
export function DialogApprovals() {
  const sdk = useSDK()
  const project = useProject()
  const toast = useToast()
  const dialog = useDialog()
  const scope = () => ({ workspace: project.workspace.current() || undefined, directory: sdk.directory })
  const [approvals, { mutate }] = createResource(async () => {
    const result = await sdk.client.permission.approvals(scope()).catch(() => undefined)
    return result?.data
  })

  const revoke = async (target?: Target) => {
    const result = await sdk.client.permission.revokeApprovals({ ...scope(), ...target }).catch(() => undefined)
    if (!result?.data) {
      toast.show({ variant: "error", message: "Could not withdraw the approval. It still applies.", duration: 5000 })
      return
    }
    mutate(result.data)
    toast.show({
      variant: "info",
      message: target
        ? `Withdrawn: ${target.permission} ${target.pattern}. Hordecode asks again.`
        : "All approvals withdrawn. Hordecode asks again.",
      duration: 4000,
    })
  }

  const earlier: DialogSelectOption<string> = {
    title: "Earlier answers",
    description: "what was asked and who answered",
    value: "history",
    onSelect: () => dialog.replace(() => <DialogApprovalHistory />),
  }

  const options = createMemo<DialogSelectOption<string>[]>(() => {
    const list = approvals()
    if (!list)
      return [
        { title: approvals.loading ? "Loading..." : "(could not read the approvals)", value: "none", onSelect: (d) => d.clear() },
      ]
    if (list.length === 0)
      return [{ title: "(nothing is allowed by \"Allow always\")", value: "none", onSelect: (d) => d.clear() }, earlier]
    return [
      ...list.map((item) => ({
        title: `${item.permission}  ${item.pattern}`,
        description: "enter withdraws it",
        value: JSON.stringify([item.permission, item.pattern]),
        onSelect: () => void revoke({ permission: item.permission, pattern: item.pattern }),
      })),
      { title: `Withdraw all (${list.length})`, value: "all", onSelect: () => void revoke() },
      earlier,
    ]
  })
  return <DialogSelect title="Allowed until restart" options={options()} />
}

const BY: Record<string, string> = {
  user: "you",
  auto_mode: "auto-approve",
  no_user: "nobody could be asked",
  same_answer: "covered by your \"always\"",
  tree_rejected: "rejected with another question",
  parent_agent: "parent agent",
  turn_stopped: "turn ended first",
  timeout: "no answer in time",
}

export type Consent = {
  time: number
  kind: string
  permission: string
  patterns: readonly string[]
  answer: string
  by: string
  note?: string
}

export function describeConsent(item: Consent) {
  const when = new Date(item.time).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })
  if (item.kind === "mode") return { title: `Auto-approve ${item.answer}`, description: when }
  if (item.permission === "session_contact" && item.kind === "answer")
    return {
      title: `${item.answer}  contact with session ${item.note || item.patterns.join(", ").split(":").at(-1)}`,
      description: `${when}, ${BY[item.by] ?? item.by}`,
    }
  if (item.permission === "session_approval" && item.kind === "answer")
    return {
      title: `${item.answer}  answer for child ${item.note || item.patterns.join(", ")}`,
      description: `${when}, ${BY[item.by] ?? item.by}`,
    }
  const what = [item.permission, item.patterns.join(", ").replace(/\s+/g, " ")].filter(Boolean).join("  ")
  if (item.kind === "withdrawn") return { title: `withdrawn  ${what}`, description: when }
  return { title: `${item.answer}  ${what}`, description: `${when}, ${BY[item.by] ?? item.by}` }
}

// The consent ledger of this folder (opencode/src/permission/ledger.ts), newest first. Read only.
export function DialogApprovalHistory() {
  const sdk = useSDK()
  const dialog = useDialog()
  onMount(() => dialog.setSize("xlarge"))
  const project = useProject()
  const [history] = createResource(async () => {
    const result = await sdk.client.permission
      .history({ workspace: project.workspace.current() || undefined, directory: sdk.directory })
      .catch(() => undefined)
    return result?.data
  })
  const options = createMemo<DialogSelectOption<string>[]>(() => {
    const list = history()
    if (!list || list.length === 0)
      return [
        {
          title: list ? "(no question was answered yet)" : history.loading ? "Loading..." : "(could not read the answers)",
          value: "none",
          onSelect: (d) => d.clear(),
        },
      ]
    return list.map((item, index) => ({ ...describeConsent(item), value: String(index), onSelect: (d) => d.clear() }))
  })
  return <DialogSelect title="Earlier answers in this folder" options={options()} />
}
