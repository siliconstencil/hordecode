import { describe, expect, test } from "bun:test"
import {
  createExitIntent,
  decideCtrlC,
  decideDialogCtrlC,
  CTRL_C_EXIT_WINDOW_MS,
  TURN_STOP_WAIT_MS,
  NOTICE_INTERRUPTED,
  NOTICE_PRESS_AGAIN,
  NOTICE_STOPPING,
} from "../src/exit-intent"

describe("decideCtrlC", () => {
  test("arms the exit window on an idle first press", () => {
    expect(decideCtrlC({ busy: false, armedUntil: undefined, now: 1000 })).toBe("arm")
  })

  test("exits on an idle second press inside the window", () => {
    expect(decideCtrlC({ busy: false, armedUntil: 3000, now: 2999 })).toBe("exit")
  })

  test("treats the exact window edge as expired", () => {
    expect(decideCtrlC({ busy: false, armedUntil: 3000, now: 3000 })).toBe("arm")
    expect(decideCtrlC({ busy: true, armedUntil: 3000, now: 3000 })).toBe("interrupt")
  })

  test("interrupts a busy turn on the first press", () => {
    expect(decideCtrlC({ busy: true, armedUntil: undefined, now: 1000 })).toBe("interrupt")
  })

  test("exits on a busy second press inside the window", () => {
    expect(decideCtrlC({ busy: true, armedUntil: 3000, now: 2000 })).toBe("exit")
  })
})

describe("createExitIntent", () => {
  test("uses the 2 s window and 2 s stop cap", () => {
    expect(CTRL_C_EXIT_WINDOW_MS).toBe(2000)
    expect(TURN_STOP_WAIT_MS).toBe(2000)
  })

  test("busy first press aborts, keeps notice after idle, second press exits", async () => {
    const status = { type: "busy" }
    let aborts = 0
    let exits = 0
    let resolveAbort!: () => void
    const intent = createExitIntent({
      exit: () => exits++,
      status: () => status,
      abort: () => {
        aborts++
        return new Promise<void>((resolve) => {
          resolveAbort = resolve
        })
      },
      windowMs: 60,
      stopTimeoutMs: 60,
      now: () => 1000,
    })
    try {
      intent.ctrlC()
      expect(aborts).toBe(1)
      expect(exits).toBe(0)
      expect(intent.notice()).toBe(NOTICE_INTERRUPTED)
      status.type = "idle"
      expect(intent.notice()).toBe(NOTICE_INTERRUPTED)
      intent.ctrlC()
      expect(exits).toBe(0)
      resolveAbort()
      await Bun.sleep(0)
      expect(exits).toBe(1)
    } finally {
      intent.dispose()
    }
  })

  test("second busy press exits after the 2 s cap when abort never settles", async () => {
    let aborts = 0
    let exits = 0
    const intent = createExitIntent({
      exit: () => exits++,
      status: () => ({ type: "busy" }),
      abort: () => {
        aborts++
        return new Promise<void>(() => {})
      },
      windowMs: 100,
      stopTimeoutMs: 30,
      now: () => 1000,
    })
    try {
      intent.ctrlC()
      intent.ctrlC()
      expect(aborts).toBe(1)
      expect(exits).toBe(0)
      await Bun.sleep(60)
      expect(exits).toBe(1)
    } finally {
      intent.dispose()
    }
  })

  test("a later busy turn in the same TUI sends its own abort", async () => {
    const status = { type: "busy" }
    let aborts = 0
    let clock = 1000
    const intent = createExitIntent({
      exit: () => {},
      status: () => status,
      abort: () => {
        aborts++
        return Promise.resolve()
      },
      windowMs: 60,
      stopTimeoutMs: 60,
      now: () => clock,
    })
    try {
      intent.ctrlC()
      await Bun.sleep(0)
      await Bun.sleep(0)
      expect(aborts).toBe(1)
      status.type = "idle"
      clock += 1000
      status.type = "busy"
      intent.ctrlC()
      expect(aborts).toBe(2)
      expect(intent.notice()).toBe(NOTICE_INTERRUPTED)
    } finally {
      intent.dispose()
    }
  })

  test("idle first press arms, expiry clears the notice", async () => {
    let now = 1000
    const intent = createExitIntent({
      exit: () => {},
      status: () => ({ type: "idle" }),
      abort: () => {},
      windowMs: 20,
      now: () => now,
    })
    try {
      intent.ctrlC()
      expect(intent.notice()).toBe(NOTICE_PRESS_AGAIN)
      expect(intent.armed()).toBe(true)
      now = 1020
      await Bun.sleep(30)
      expect(intent.notice()).toBeUndefined()
      expect(intent.armed()).toBe(false)
    } finally {
      intent.dispose()
    }
  })

  test("exit command stops a busy turn before exiting", async () => {
    const status = { type: "busy" }
    let aborts = 0
    let exits = 0
    let resolveAbort!: () => void
    const intent = createExitIntent({
      exit: () => exits++,
      status: () => status,
      abort: () => {
        aborts++
        return new Promise<void>((resolve) => {
          resolveAbort = resolve
        })
      },
      stopTimeoutMs: 60,
    })
    try {
      intent.exitCommand()
      expect(aborts).toBe(1)
      expect(exits).toBe(0)
      expect(intent.notice()).toBe(NOTICE_STOPPING)
      resolveAbort()
      await Bun.sleep(0)
      expect(exits).toBe(1)
    } finally {
      intent.dispose()
    }
  })

  test("exit command exits at once when idle", () => {
    let aborts = 0
    let exits = 0
    const intent = createExitIntent({
      exit: () => exits++,
      status: () => ({ type: "idle" }),
      abort: () => {
        aborts++
      },
    })
    try {
      intent.exitCommand()
      expect(aborts).toBe(0)
      expect(exits).toBe(1)
    } finally {
      intent.dispose()
    }
  })
})

describe("Ctrl+C on the permission prompt during a busy turn", () => {
  test("busy Ctrl+C stops (reject + interrupt); idle Ctrl+C and other keys keep the dialog meaning", () => {
    expect(decideDialogCtrlC({ ctrlC: true, busy: true })).toBe("stop")
    expect(decideDialogCtrlC({ ctrlC: true, busy: false })).toBe("dialog")
    expect(decideDialogCtrlC({ ctrlC: false, busy: true })).toBe("dialog")
  })

  test("permission.tsx routes every app.exit command of the prompt through the busy Ctrl+C stop", () => {
    const src = require("fs").readFileSync(require("path").resolve(import.meta.dir, "../src/routes/session/permission.tsx"), "utf-8") as string
    // three stages: permission (reject), always (cancel), reject message
    expect(src.match(/onCtrlC=\{stopOnCtrlC\}/g)?.length).toBe(3)
    expect(src.match(/if \(props\.onCtrlC\?\.\(ctx\)\) return/g)?.length).toBe(2)
    expect(src).toContain("exitIntent.ctrlC()")
  })

  test("a stop press interrupts, the next press inside the window exits", async () => {
    let aborted = 0
    let exited = 0
    let now = 1000
    const intent = createExitIntent({
      exit: () => exited++,
      status: () => ({ type: "busy" }),
      abort: () => {
        aborted++
      },
      now: () => now,
    })
    if (decideDialogCtrlC({ ctrlC: true, busy: true }) === "stop") intent.ctrlC()
    expect(aborted).toBe(1)
    expect(exited).toBe(0)
    await new Promise((r) => setTimeout(r, 10))
    now += 500
    intent.ctrlC()
    await new Promise((r) => setTimeout(r, 10))
    expect(exited).toBe(1)
    intent.dispose()
  })
})
