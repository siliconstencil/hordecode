import { describe, expect, test } from "bun:test"
import { formatNoticeTime, pushNotice, unseenAlerts, NOTICE_HISTORY_LIMIT, type NoticeEntry } from "../../src/util/notice-history"
import { noticeOptionTitle } from "../../src/component/dialog-notices"

const entry = (at: number, level: NoticeEntry["level"], message = `m${at}`): NoticeEntry => ({ at, level, message })

describe("notice history", () => {
  test("keeps the newest entries up to the limit", () => {
    let list: NoticeEntry[] = []
    for (let i = 0; i < NOTICE_HISTORY_LIMIT + 25; i++) list = pushNotice(list, entry(i, "info"))
    expect(list.length).toBe(NOTICE_HISTORY_LIMIT)
    expect(list[0]!.at).toBe(25)
    expect(list.at(-1)!.at).toBe(NOTICE_HISTORY_LIMIT + 24)
  })

  test("counts only warnings and errors newer than the last view", () => {
    const list = [entry(1, "warning"), entry(2, "info"), entry(3, "error"), entry(4, "success"), entry(5, "warning")]
    expect(unseenAlerts(list, 0)).toBe(3)
    expect(unseenAlerts(list, 3)).toBe(1)
    expect(unseenAlerts(list, 5)).toBe(0)
  })

  test("formats local time, with the date only for other days", () => {
    const now = new Date(2026, 11, 24, 15, 0, 0).getTime()
    expect(formatNoticeTime(new Date(2026, 11, 24, 9, 5, 7).getTime(), now)).toBe("09:05:07")
    expect(formatNoticeTime(new Date(2026, 11, 23, 23, 59, 1).getTime(), now)).toBe("2026-12-23 23:59:01")
  })

  test("dialog row shows time, level and one-line text", () => {
    const now = new Date(2026, 11, 24, 15, 0, 0).getTime()
    const at = new Date(2026, 11, 24, 14, 1, 2).getTime()
    expect(noticeOptionTitle({ at, level: "warning", title: "Cron", message: "job failed\nretry later" }, now)).toBe(
      "14:01:02  warning  [2 lines] Cron: job failed retry later",
    )
  })

  test("a one-line notice has no line count", () => {
    const now = new Date(2026, 11, 24, 15, 0, 0).getTime()
    const at = new Date(2026, 11, 24, 14, 1, 2).getTime()
    expect(noticeOptionTitle({ at, level: "info", message: "Copied to clipboard" }, now)).toBe(
      "14:01:02  info     Copied to clipboard",
    )
  })
})

describe("notice detail view", () => {
  test("keeps the wide dialog after replace so the text is not wrapped at the medium width", async () => {
    const { openNoticeDetail } = await import("../../src/component/dialog-notices")
    const calls: string[] = []
    const dialog = {
      replace: () => void calls.push("replace"),
      setSize: (size: string) => void calls.push(`size:${size}`),
    }
    openNoticeDetail(dialog as never, entry(1, "warning", "a\nb"), 2)
    expect(calls).toEqual(["replace", "size:xlarge"])
  })
})
