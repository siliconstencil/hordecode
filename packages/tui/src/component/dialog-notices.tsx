import { createMemo, onMount } from "solid-js"
import { useTerminalDimensions } from "@opentui/solid"
import { useDialog } from "../ui/dialog"
import { DialogSelect, type DialogSelectOption } from "../ui/dialog-select"
import { DialogAlert } from "../ui/dialog-alert"
import { useToast } from "../ui/toast"
import { formatNoticeTime, type NoticeEntry } from "../util/notice-history"

// Hordecode: the notices (toasts) this TUI process showed, newest first, so a user who was away can read them.
export function noticeOptionTitle(entry: NoticeEntry, now = Date.now()) {
  const text = entry.title ? `${entry.title}: ${entry.message}` : entry.message
  // A coalesced burst is one row; its line count is shown before the text so it survives truncation.
  const lines = entry.message.split("\n").filter((line) => line.trim() !== "").length
  const count = lines > 1 ? `[${lines} lines] ` : ""
  return `${formatNoticeTime(entry.at, now)}  ${entry.level.padEnd(7)}  ${count}${text.replace(/\s+/g, " ")}`
}

// The detail view keeps the wide dialog: replace() resets the size to medium, which wrapped the text at ~55 columns.
export function openNoticeDetail(
  dialog: Pick<ReturnType<typeof useDialog>, "replace" | "setSize">,
  entry: NoticeEntry,
  now = Date.now(),
) {
  dialog.replace(() => (
    <DialogAlert
      title={`${entry.level} at ${formatNoticeTime(entry.at, now)}`}
      message={entry.title ? `${entry.title}\n\n${entry.message}` : entry.message}
      onConfirm={() => setTimeout(() => dialog.replace(() => <DialogNotices />), 0)}
    />
  ))
  dialog.setSize("xlarge")
}

export function DialogNotices() {
  const dialog = useDialog()
  const toast = useToast()
  const dimensions = useTerminalDimensions()
  // Title room in the xlarge dialog (116 columns, capped by the terminal) less padding and scrollbar.
  const titleWidth = createMemo(() => Math.max(20, Math.min(116, dimensions().width - 2) - 8))
  // The widest dialog, so rows are not cut at the medium width (DialogSelect titles default to 61 columns).
  onMount(() => {
    toast.markSeen()
    dialog.setSize("xlarge")
  })

  const options = createMemo<DialogSelectOption<number>[]>(() => {
    const list = toast.history.toReversed()
    if (list.length === 0) return [{ title: "(no notices yet in this session)", value: -1, onSelect: (d) => d.clear() }]
    const now = Date.now()
    return list.map((entry, i) => ({
      title: noticeOptionTitle(entry, now),
      titleWidth: titleWidth(),
      value: i,
      onSelect: () => openNoticeDetail(dialog, entry, now),
    }))
  })

  return <DialogSelect title="Notices" options={options()} />
}
