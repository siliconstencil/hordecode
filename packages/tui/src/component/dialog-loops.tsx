import { createMemo } from "solid-js"
import { DialogSelect, type DialogSelectOption } from "../ui/dialog-select"
import { useSync } from "../context/sync"
import { cronLabel, cronStatus } from "../feature-plugins/sidebar/cron-status"

// Hordecode: a local list of scheduled jobs and loops (no model turn), from the scheduler's last
// cron.updated event. The /loops command still asks the agent, which can also change jobs.
export function DialogLoops() {
  const sync = useSync()
  const options = createMemo<DialogSelectOption<string>[]>(() => {
    const list = sync.data.cron
    if (list.length === 0)
      return [{ title: "(no scheduled jobs or loops known to this session)", value: "empty", onSelect: (d) => d.clear() }]
    return list.map((item) => {
      const status = cronStatus(item).text
      return {
        title: `${item.name ?? item.id}  ${cronLabel(item)}${status ? `  (${status})` : ""}`,
        description: item.prompt.replace(/\s+/g, " ").slice(0, 80),
        value: item.id,
        onSelect: (d) => d.clear(),
      }
    })
  })
  return <DialogSelect title="Scheduled jobs and loops" options={options()} />
}
