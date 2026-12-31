import { describe, expect, test } from "bun:test"
import { ShellSelfKill, type ProcessInfo } from "../../src/tool/shell-selfkill"

// Token lists only: nothing here runs a signal.
const procs: ProcessInfo[] = [
  { pid: 4000, ppid: 3000, pgrp: 4000, sid: 4000, comm: "horde", cmdline: "/usr/bin/horde run" },
  { pid: 3000, ppid: 2000, pgrp: 3000, sid: 2000, comm: "bash", cmdline: "bash -l" },
  { pid: 2000, ppid: 1, pgrp: 2000, sid: 2000, comm: "tmux", cmdline: "tmux new-session -s lab" },
]

describe("isSelfKill", () => {
  test.each([
    [["kill", "4000"], "horde pid"],
    [["kill", "-9", "4000"], "signal option"],
    [["kill", "-s", "TERM", "4000"], "signal by name"],
    [["kill", "-n", "15", "4000"], "signal by number"],
    [["kill", "-TERM", "3000"], "parent pid"],
    [["kill", "2000"], "grandparent pid"],
    [["/bin/kill", "4000"], "path to kill"],
    [["sudo", "kill", "4000"], "sudo wrapper"],
    [["env", "kill", "4000"], "env wrapper"],
    [["command", "kill", "4000"], "command wrapper"],
    [["kill", "--", "-4000"], "process group of horde"],
    [["kill", "0"], "current process group"],
    [["kill", "$PPID"], "shell PPID"],
    [["kill", "$(pgrep -f horde)"], "pgrep full cmdline substitution"],
    [["kill", "$(pgrep", "-f", "horde)"], "split substitution tokens"],
    [["kill", "$(pgrep horde)"], "pgrep comm"],
    [["kill", "`pgrep -x horde`"], "backtick pgrep"],
    [["kill", "$(pidof horde)"], "pidof substitution"],
    [["pkill", "horde"], "pkill comm"],
    [["pkill", "-f", "horde"], "pkill full cmdline"],
    [["pkill", "-9", "-f", "horde run"], "pkill signal and pattern"],
    [["killall", "horde"], "killall name"],
    [["killall", "-9", "horde"], "killall signal"],
    [["killall", "-r", "hor.*"], "killall regex"],
    [["bash", "-c", "kill 4000"], "bash -c spelling"],
    [["eval", "kill", "4000"], "eval spelling"],
  ])("refuses %p (%s)", (tokens) => {
    expect(ShellSelfKill.isSelfKill(tokens, procs)).toBe(true)
  })

  test.each([
    [["kill", "9999"], "unrelated pid"],
    [["kill", "-9", "9999"], "unrelated pid with signal"],
    [["kill", "-0", "9999"], "signal 0 unrelated pid"],
    [["kill"], "no target"],
    [["kill", "-l"], "list signals"],
    [["kill", "-l", "9"], "list one signal"],
    [["pkill", "other"], "other process name"],
    [["pkill", "-f", "other"], "other cmdline"],
    [["pkill"], "no pattern"],
    [["killall", "other"], "other killall name"],
    [["killall"], "no killall name"],
    [["echo", "kill", "4000"], "argument only"],
    [["pgrep", "horde"], "pgrep alone is not a kill"],
    [["bash", "-c", "echo kill 4000"], "echo inside bash -c"],
    [["kill", "$OTHER"], "unknown variable"],
    [["kill", "-9", "$UNSET"], "unset variable"],
    [["cat", "kill"], "path word only"],
  ])("does not refuse %p (%s)", (tokens) => {
    expect(ShellSelfKill.isSelfKill(tokens, procs)).toBe(false)
  })
})

test("without /proc this process and its parent stay protected", () => {
  const known = ShellSelfKill.withFallback([], 4000, 3000)
  expect(ShellSelfKill.isSelfKill(["kill", "4000"], known)).toBe(true)
  expect(ShellSelfKill.isSelfKill(["kill", "3000"], known)).toBe(true)
  expect(ShellSelfKill.isSelfKill(["kill", "5000"], known)).toBe(false)
  expect(ShellSelfKill.isSelfKill(["pkill", "-f", "vite.*"], known)).toBe(false)
})
