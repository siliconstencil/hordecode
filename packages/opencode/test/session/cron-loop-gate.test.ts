import { describe, expect, it } from "bun:test"
import { busySessions, isBusy } from "../../src/session/status"
import { beginLoopTurn, markLoopArmed, shouldEndLoop } from "../../src/session/cron-loop"
import type { SessionID } from "../../src/session/schema"

const id = "ses_cron_gate_test" as SessionID

describe("cron idle gate", () => {
  it("reports a session busy only while status.set marked it busy", () => {
    busySessions.add(id)
    expect(isBusy(id)).toBe(true)
    busySessions.delete(id)
    expect(isBusy(id)).toBe(false)
  })
})

describe("cron loop omission", () => {
  it("ends a loop that did not re-arm during its fire turn", () => {
    const armed = new Set<string>()
    markLoopArmed(armed, "check deploy")
    beginLoopTurn(armed, "check deploy")
    expect(shouldEndLoop(armed, { kind: "loop", prompt: "check deploy" })).toBe(true)
    expect(armed.has("check deploy")).toBe(false)
  })

  it("keeps a loop that re-armed before the turn ended", () => {
    const armed = new Set<string>()
    beginLoopTurn(armed, "check deploy")
    markLoopArmed(armed, "check deploy")
    expect(shouldEndLoop(armed, { kind: "loop", prompt: "check deploy" })).toBe(false)
  })

  it("does not end shell loops or plain cron tasks", () => {
    const armed = new Set<string>()
    expect(shouldEndLoop(armed, { kind: "loop", prompt: "x", shell: "echo hi" })).toBe(false)
    expect(shouldEndLoop(armed, { kind: "cron", prompt: "x" })).toBe(false)
  })
})
