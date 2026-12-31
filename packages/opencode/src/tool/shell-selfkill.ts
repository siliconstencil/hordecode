// Hordecode-own: a shell command must not signal the running Hordecode process or one of its parents.
// A process chain check keeps an agent from ending its own host through `kill`, `pkill`, `killall`,
// shell pid variables or a `pgrep`/`pidof` substitution. opencode 1.19.6 and MiMo 0.1.12 have no such guard.
import { readFileSync } from "fs"

export type ProcessInfo = {
  pid: number
  ppid: number
  pgrp: number
  sid: number
  comm: string
  cmdline: string
}

function readProcess(pid: number): ProcessInfo | undefined {
  if (!Number.isInteger(pid) || pid <= 1) return undefined
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8")
    const open = stat.indexOf("(")
    const close = stat.lastIndexOf(")")
    if (open < 0 || close < open) return undefined
    const comm = stat.slice(open + 1, close)
    const fields = stat.slice(close + 2).trim().split(/\s+/)
    const ppid = Number(fields[1])
    const pgrp = Number(fields[2])
    const sid = Number(fields[3])
    let cmdline = ""
    try {
      cmdline = readFileSync(`/proc/${pid}/cmdline`, "utf8").replace(/\0/g, " ").trim()
    } catch {
      cmdline = ""
    }
    return { pid, ppid, pgrp, sid, comm, cmdline }
  } catch {
    return undefined
  }
}

function chainFrom(root: number): ProcessInfo[] {
  const out: ProcessInfo[] = []
  const seen = new Set<number>()
  let pid = root
  for (let hop = 0; hop < 64 && pid > 1 && !seen.has(pid); hop++) {
    seen.add(pid)
    const info = readProcess(pid)
    if (!info) break
    out.push(info)
    pid = info.ppid
  }
  return out
}

// Without /proc (macOS, Windows) this process and its direct parent are still known.
export function withFallback(chain: ProcessInfo[], pid = process.pid, ppid = process.ppid): ProcessInfo[] {
  if (chain.length) return chain
  const name = base(process.execPath).replace(/\.exe$/, "")
  const own = { pid, ppid, pgrp: pid, sid: pid, comm: name, cmdline: name }
  return ppid > 1 ? [own, { ...own, pid: ppid, ppid: 1, pgrp: ppid, sid: ppid, comm: "", cmdline: "" }] : [own]
}

export const current = (() => {
  let cached: ProcessInfo[] | undefined
  return (): ProcessInfo[] => (cached ??= withFallback(chainFrom(process.pid)))
})()

const SIGNALS = new Set([
  "HUP", "INT", "QUIT", "ILL", "TRAP", "ABRT", "BUS", "FPE", "KILL", "USR1", "SEGV", "USR2",
  "PIPE", "ALRM", "TERM", "STKFLT", "CHLD", "CONT", "STOP", "TSTP", "TTIN", "TTOU", "URG",
  "XCPU", "XFSZ", "VTALRM", "PROF", "WINCH", "IO", "PWR", "SYS",
])

const isSignal = (value: string) => /^\d+$/.test(value) || SIGNALS.has(value.toUpperCase().replace(/^SIG/, ""))

const stripQuotes = (word: string) => word.replace(/^(["'])(.*)\1$/, "$2")
const base = (word: string) => (word.split(/[\\/]/).pop() ?? "").toLowerCase()

const WRAPPERS = new Set(["sudo", "doas", "env", "command", "builtin", "exec", "nohup", "time", "nice", "stdbuf", "setsid"])
// Wrapper options that take the next word.
const WRAPPER_VALUES: Record<string, ReadonlySet<string>> = {
  sudo: new Set(["-u", "-g", "-h", "-p", "-C", "-D", "-R", "-r", "-t", "-U", "-T", "--user", "--group", "--host", "--prompt", "--close-from", "--chdir", "--chroot", "--role", "--type", "--other-user", "--command-timeout"]),
  doas: new Set(["-u", "-C"]),
  env: new Set(["-u", "--unset", "-C", "--chdir", "-S", "--split-string"]),
  nice: new Set(["-n", "--adjustment"]),
  timeout: new Set(["-k", "--kill-after", "-s", "--signal"]),
  xargs: new Set(["-a", "-d", "-E", "-I", "-L", "-n", "-P", "-s"]),
}

function unwrap(tokens: string[]): string[] {
  let rest = tokens.map(stripQuotes)
  for (let guard = 0; guard < 8 && rest.length; guard++) {
    const head = base(rest[0] ?? "")
    if (!WRAPPERS.has(head)) break
    let i = 1
    while (i < rest.length) {
      const word = rest[i]!
      if (word === "--") {
        i++
        break
      }
      if (word.startsWith("-") || /^[A-Za-z_][A-Za-z0-9_]*=/.test(word)) {
        i += WRAPPER_VALUES[head]?.has(word) ? 2 : 1
        continue
      }
      break
    }
    if (i >= rest.length) break
    rest = rest.slice(i)
  }
  return rest
}

function processMatches(pattern: string, full: boolean, exact: boolean, info: ProcessInfo): boolean {
  const regex = (() => {
    try {
      return new RegExp(exact ? `^(?:${pattern})$` : pattern)
    } catch {
      return undefined
    }
  })()
  if (!regex) return false
  const values = full
    ? [info.cmdline, info.comm]
    : [info.comm, base(info.cmdline.split(/\s+/)[0] ?? "")]
  return values.some((value) => value !== "" && regex.test(value))
}

function pgrepMatches(inner: string[], procs: readonly ProcessInfo[]): boolean {
  const head = base(stripQuotes(inner[0] ?? ""))
  if (head !== "pgrep" && head !== "pidof") return false
  const args = inner.slice(1).map(stripQuotes)
  if (head === "pidof") {
    const names = args.filter((arg) => !arg.startsWith("-"))
    if (!names.length) return false
    return names.some((name) =>
      procs.some((info) => {
        const argv0 = base(info.cmdline.split(/\s+/)[0] ?? "")
        return info.comm === name || argv0 === name || base(name) === info.comm
      }),
    )
  }
  let full = false
  let exact = false
  let inverse = false
  let parentFilter: number | undefined
  let groupFilter: number | undefined
  const valueOpts = new Set(["-u", "-U", "-g", "-G", "-P", "-s", "-t", "-d", "--delimiter", "--euid", "--uid", "--group", "--pgroup", "--parent", "--session", "--terminal"])
  const patterns: string[] = []
  for (let i = 0; i < args.length; i++) {
    const word = args[i]!
    if (word === "--") {
      patterns.push(...args.slice(i + 1))
      break
    }
    if (word.startsWith("-") && word !== "-") {
      if (word === "-f" || /^-[a-zA-Z]*f[a-zA-Z]*$/.test(word)) full = true
      if (word === "-x" || /^-[a-zA-Z]*x[a-zA-Z]*$/.test(word)) exact = true
      if (word === "-v" || /^-[a-zA-Z]*v[a-zA-Z]*$/.test(word)) inverse = true
      const eq = /^(--?(?:P|g|s|u|U|G|t|d)=)(.*)$/.exec(word)
      const at = eq ? eq[1]!.replace(/=.*/, "") : valueOpts.has(word) ? word : undefined
      const value = eq ? eq[2] : valueOpts.has(word) ? args[++i] : undefined
      if (at === "-P" && value && /^\d+$/.test(value)) parentFilter = Number(value)
      if (at === "-g" && value && /^\d+$/.test(value)) groupFilter = Number(value)
      continue
    }
    patterns.push(word)
  }
  const pattern = patterns[0]
  if (!pattern) return false
  const candidates = procs.filter((info) => {
    if (parentFilter !== undefined && info.ppid !== parentFilter) return false
    if (groupFilter !== undefined && info.pgrp !== groupFilter) return false
    return true
  })
  if (!candidates.length) return false
  if (inverse) return true
  return candidates.some((info) => processMatches(pattern, full, exact, info))
}

function parseSubstitution(token: string, procs: readonly ProcessInfo[]): boolean {
  const text = stripQuotes(token).trim()
  const inner = /^\$\((.*)\)$/.exec(text)?.[1] ?? /^`(.*)`$/.exec(text)?.[1]
  if (!inner) return false
  const words = inner.trim().split(/\s+/).filter(Boolean)
  return pgrepMatches(words, procs)
}

function resolveTarget(word: string, procs: readonly ProcessInfo[]): boolean {
  const text = stripQuotes(word).trim()
  if (!text) return false
  const pids = new Set(procs.map((info) => info.pid))
  const groups = new Set(procs.map((info) => info.pgrp))
  if (/^\$(\{)?PPID(\})?$/.test(text)) return true
  if (/^\$(\{)?(HORDECODE_PID|OPENCODE_PID)(\})?$/.test(text)) return true
  if (/^[+-]?\d+$/.test(text)) {
    const value = Number(text)
    if (value === 0) return groups.size > 0
    if (value === -1 || value === 1) return true
    if (value < 0) return groups.has(-value) || pids.has(-value)
    return pids.has(value)
  }
  if (parseSubstitution(text, procs)) return true
  return false
}

function isKill(tokens: string[], procs: readonly ProcessInfo[]): boolean {
  const words = unwrap(tokens)
  if (!words.length) return false
  const head = base(words[0] ?? "").replace(/\.exe$/, "")
  if (head === "pkill") {
    const args = words.slice(1).map(stripQuotes)
    let full = false
    let exact = false
    let inverse = false
    let groupFilter: number | undefined
    const valueOpts = new Set(["-u", "-U", "-g", "-G", "-P", "-s", "-t", "--euid", "--uid", "--group", "--pgroup", "--parent", "--session", "--terminal"])
    const patterns: string[] = []
    for (let i = 0; i < args.length; i++) {
      const word = args[i]!
      if (word === "--") {
        patterns.push(...args.slice(i + 1))
        break
      }
      if (word.startsWith("-") && word !== "-") {
        if (word === "-f" || /^-[a-zA-Z]*f[a-zA-Z]*$/.test(word)) full = true
        if (word === "-x" || /^-[a-zA-Z]*x[a-zA-Z]*$/.test(word)) exact = true
        if (word === "-v" || /^-[a-zA-Z]*v[a-zA-Z]*$/.test(word)) inverse = true
        const eq = /^(--?(?:g|P)=)(.*)$/.exec(word)
        if (eq?.[1] === "-g" && /^\d+$/.test(eq[2]!)) groupFilter = Number(eq[2]!)
        else if (word === "-g" && args[i + 1] && /^\d+$/.test(args[i + 1]!)) groupFilter = Number(args[++i])
        else if (valueOpts.has(word)) i++
        continue
      }
      patterns.push(word)
    }
    const pattern = patterns[0]
    if (!pattern) return false
    if (groupFilter !== undefined && procs.some((info) => info.pgrp === groupFilter)) return true
    if (inverse) return procs.length > 0
    return procs.some((info) => processMatches(pattern, full, exact, info))
  }
  if (head === "killall") {
    const args = words.slice(1).map(stripQuotes)
    let regex = false
    const valueOpts = new Set(["-u", "--user", "-s", "--signal", "-o", "--older-than", "-y", "--younger-than", "-Z", "--context"])
    const names: string[] = []
    for (let i = 0; i < args.length; i++) {
      const word = args[i]!
      if (word === "--") {
        names.push(...args.slice(i + 1))
        break
      }
      if (word.startsWith("-") && word !== "-") {
        if (word === "-r" || word === "--regexp") regex = true
        else if (valueOpts.has(word)) i++
        continue
      }
      names.push(word)
    }
    if (!names.length) return false
    return names.some((name) =>
      procs.some((info) => {
        const argv0 = base(info.cmdline.split(/\s+/)[0] ?? "")
        if (regex) {
          const matched = (() => {
            try {
              return new RegExp(name).test(info.comm) || new RegExp(name).test(argv0)
            } catch {
              return false
            }
          })()
          return matched
        }
        return info.comm === name || argv0 === name || info.pid === Number(name)
      }),
    )
  }
  if (head !== "kill") return false
  const args = words.slice(1).map(stripQuotes)
  const targets: string[] = []
  for (let i = 0; i < args.length; i++) {
    const word = args[i]!
    if (word === "--") {
      targets.push(...args.slice(i + 1))
      break
    }
    if (word === "-l" || word === "-L" || word === "--list" || word === "--table") return false
    if (word === "-s" || word === "--signal" || word === "-n") {
      i++
      continue
    }
    if (word.startsWith("--signal=") || word.startsWith("-n")) continue
    if (word.startsWith("-") && word !== "-" && word.length > 1) {
      const body = word.slice(1)
      if (isSignal(body) || isSignal(word.slice(1))) continue
      if (/^[A-Za-z]+$/.test(body)) continue
      continue
    }
    if (word.startsWith("-") && word !== "-") continue
    targets.push(word)
  }
  for (let i = 0; i < targets.length; i++) {
    const text = targets[i]!
    if (text.includes("$(") && !text.includes(")")) {
      let joined = text
      let j = i + 1
      while (j < targets.length && !joined.includes(")")) joined += " " + targets[j++]
      if (resolveTarget(joined, procs)) return true
      i = j - 1
      continue
    }
    if (resolveTarget(text, procs)) return true
  }
  return false
}

export function isSelfKill(tokens: string[], procs: readonly ProcessInfo[] = current()): boolean {
  if (!procs.length) return false
  if (isKill(tokens, procs)) return true
  // `bash -c 'kill ...'` / `eval ...` and the other spellings of the same command.
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i] === "-c" && tokens[i + 1]) {
      const inner = tokens[i + 1]!.trim().split(/\s+/).filter(Boolean)
      if (isKill(inner, procs)) return true
    }
    if (tokens[i] === "eval" && tokens[i + 1]) {
      const rest = tokens.slice(i + 1).join(" ").trim().split(/\s+/).filter(Boolean)
      if (isKill(rest, procs)) return true
    }
  }
  return false
}

export const message = (commands: readonly string[]) =>
  `command not run: it would signal the running Hordecode process or one of its parents (pid ${process.pid}); refusing: ${commands.join("; ")}. Target a process you started by its own pid instead.`

export * as ShellSelfKill from "./shell-selfkill"
