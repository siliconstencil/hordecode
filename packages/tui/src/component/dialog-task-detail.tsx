import { TextAttributes } from "@opentui/core"
import { For, Show } from "solid-js"
import { useTheme } from "../context/theme"
import { useDialog, type DialogContext } from "../ui/dialog"
import { useBindings } from "../keymap"
import { Locale } from "../util/locale"

// Hordecode: detail view for a task-board row (task tool create/get/start/block/unblock/done/abandon/rename).
// Upstream's Task row is always a subagent with a child session (opencode-1.19.6 packages/tui
// src/routes/session/index.tsx:2233); task-board actions have none, so the row opens this dialog instead.

export type TaskDetail = {
  id: string
  status?: string
  summary?: string
  owner?: string | null
  created_at?: number
  last_event_at?: number
  ended_at?: number | null
}

export type TaskDetailOwnerTarget = { label: string; open: () => void }

function time(value: number | null | undefined) {
  if (typeof value !== "number") return undefined
  return Locale.datetime(value)
}

// Pure: the label/value lines the dialog shows, in order, skipping fields the data lacks.
export function taskDetailLines(task: TaskDetail): Array<[string, string]> {
  const lines: Array<[string, string | undefined]> = [
    ["ID", task.id],
    ["Summary", task.summary || undefined],
    ["Status", task.status],
    ["Owner", task.owner ?? undefined],
    ["Created", time(task.created_at)],
    ["Last event", time(task.last_event_at)],
    ["Ended", time(task.ended_at)],
  ]
  return lines.filter((line): line is [string, string] => line[1] !== undefined)
}

export function DialogTaskDetail(props: { task: TaskDetail; owner?: TaskDetailOwnerTarget }) {
  const dialog = useDialog()
  const { theme } = useTheme()

  useBindings(() => ({
    bindings: [
      {
        key: "return",
        desc: props.owner ? "Open task owner session" : "Close task detail",
        group: "Dialog",
        cmd: () => {
          dialog.clear()
          props.owner?.open()
        },
      },
    ],
  }))

  return (
    <box paddingLeft={2} paddingRight={2} gap={1}>
      <box flexDirection="row" justifyContent="space-between">
        <text attributes={TextAttributes.BOLD} fg={theme.text}>
          Task {props.task.id}
        </text>
        <text fg={theme.textMuted} onMouseUp={() => dialog.clear()}>
          esc
        </text>
      </box>
      <box>
        <For each={taskDetailLines(props.task)}>
          {([label, value]) => (
            <box flexDirection="row" gap={1}>
              <text fg={theme.textMuted}>{label.padEnd(10)}</text>
              <text fg={theme.text}>{value}</text>
            </box>
          )}
        </For>
      </box>
      <Show when={props.owner}>
        {(owner) => (
          <box paddingBottom={1} onMouseUp={() => {
            dialog.clear()
            owner().open()
          }}>
            <text fg={theme.markdownLink}>enter open {owner().label}</text>
          </box>
        )}
      </Show>
    </box>
  )
}

DialogTaskDetail.show = (dialog: DialogContext, task: TaskDetail, owner?: TaskDetailOwnerTarget) => {
  dialog.replace(() => <DialogTaskDetail task={task} owner={owner} />)
}
