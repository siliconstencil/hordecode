import { ShellPublish } from "./shell-publish"
// Hordecode-own (TOCTOU guard): script files are compared between the permission question and the spawn.
import { ShellScriptGuard } from "./shell-script-guard"
// Hordecode-own: refuses signals aimed at the running Hordecode process or one of its parents.
import { downloadTargets } from "./shell-download"
import { ShellSelfKill } from "./shell-selfkill"
import { Deferred, Effect, Stream } from "effect"
import { NON_INTERACTIVE_ENV } from "./shell/noninteractive"
import os from "os"
import { createWriteStream } from "node:fs"
import * as Tool from "./tool"
import path from "path"
import { containsPath, containsRealPath, realpathBestEffort, type InstanceContext } from "../project/instance-context"
import { InstanceState } from "@/effect/instance-state"
import { SessionCwd } from "@opencode-ai/core/tool/session-cwd"
import { HarnessEnv } from "@opencode-ai/core/session/harness-env"
import { lazy } from "@/util/lazy"
import { Language, type Node } from "web-tree-sitter"
import { withoutCredentials } from "@opencode-ai/core/util/credential-env"
import { Git } from "@/git"

import { FSUtil } from "@opencode-ai/core/fs-util"
import { fileURLToPath } from "url"
import { Config } from "@/config/config"
import { TrustGate } from "@/project/trust-gate"
import * as SandboxShell from "@/sandbox/shell"
import { RuntimeFlags } from "@/effect/runtime-flags"
import { Shell } from "@opencode-ai/core/shell"
import { ShellID } from "./shell/id"

import * as Truncate from "./truncate"
import { Plugin } from "@/plugin"
import { ChildProcess } from "effect/unstable/process"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { ChildProcessSpawner } from "effect/unstable/process/ChildProcessSpawner"
import { ShellPrompt, type Parameters } from "./shell/prompt"
import { BashArity } from "@/permission/arity"
import { ProtectedPath } from "@/permission/protected-path"
import { PeerSecrets } from "@/peer/secrets"
import { isPeerOrigin } from "@/peer/origin"
// Follows MiMo 0.1.12 tool/bash.ts:30
import { Flag } from "@opencode-ai/core/flag/flag"
import { clean } from "@opencode-ai/core/tool/bash_token_efficient_pipeline"
import { cleanHeuristic } from "@opencode-ai/core/tool/bash_token_efficient_heuristic"
import { Log } from "@opencode-ai/core/util"
import { Global } from "@opencode-ai/core/global"
import { EffectFlock } from "@opencode-ai/core/util/effect-flock"
import { MEMORY_LOCK_TIMEOUT_MS, commandTouchesMemory, memoryLockMessage, memoryRootLockKey } from "@opencode-ai/core/tool/memory-path-guard"
import { RecoverableError } from "@opencode-ai/core/tool/recoverable"
// F7: shell redirects into an installed bundle root ask installed_skill_write.
import { InstalledSkill } from "@/permission/installed-skill"
import * as BashInteractive from "./bash-interactive"
import { looksLikeEnvFile, readPattern } from "@/permission/env-file"
import { joinLines, respell } from "./shell-respell"
import { dequote, shellVars } from "./shell-vars"

export { Parameters } from "./shell/prompt"

const log = Log.create({ service: "tool.shell" })
const MAX_METADATA_LENGTH = 30_000
const BACKGROUND_QUIET_MS = 2_000

const groupAlive = (pid: number) => {
  if (process.platform === "win32") return false
  try {
    process.kill(-pid, 0)
    return true
  } catch {
    return false
  }
}
const CWD = new Set(["cd", "chdir", "popd", "pushd", "push-location", "set-location"])
// Hordecode-own: commands that cannot remove or rename a directory a later `cd` names.
const FS_STABLE = new Set([
  "cd", "chdir", "pushd", "popd", "true", "false", ":", "echo", "printf", "pwd", "test", "[", "cat", "ls",
  "head", "tail", "grep", "rg", "wc", "stat", "readlink", "realpath", "basename", "dirname", "which", "sleep",
  "wait", "type", "hash", "set", "unset", "export", "declare", "local", "readonly", "shift", "return", "exit",
])
const FILES = new Set([
  ...CWD,
  "rm",
  "cp",
  "mv",
  "mkdir",
  "touch",
  "chmod",
  "chown",
  "cat",
  // Hordecode-own: a link that leads out of the project is asked when it is made; `ln -s ../x a && cat a` read x unasked.
  "ln",
  // Leave PowerShell aliases out for now. Common ones like cat/cp/mv/rm/mkdir
  // already hit the entries above, and alias normalization should happen in one
  // place later so we do not risk double-prompting.
  "get-content",
  "set-content",
  "add-content",
  "copy-item",
  "move-item",
  "remove-item",
  "new-item",
  "rename-item",
])
const CMD_FILES = new Set([
  "copy",
  "del",
  "dir",
  "erase",
  "md",
  "mkdir",
  "move",
  "rd",
  "ren",
  "rename",
  "rmdir",
  "type",
])
const FLAGS = new Set(["-destination", "-literalpath", "-path"])
const SWITCHES = new Set(["-confirm", "-debug", "-force", "-nonewline", "-recurse", "-verbose", "-whatif"])

// Irreversible file/directory removal commands. Names are matched
// case-insensitively for PowerShell; bash is case-sensitive.
const DELETE_COMMANDS = new Set([
  "rm",
  "rmdir",
  "unlink",
  "shred",
  // Windows / PowerShell removal verbs and their common aliases. `remove-item`
  // is the canonical verb; `ri`, `rd`, `del`, `erase` are aliases.
  "del",
  "erase",
  "rd",
  "remove-item",
  "ri",
])

// git subcommands that destroy history, working tree state, or remote branches.
// Value is the set of tokens (flag or subcommand keyword) that must appear
// anywhere in the argv for the invocation to count as destructive. An empty
// set means the subcommand is destructive on its own.
const GIT_DESTRUCTIVE = new Map<string, Set<string>>([
  ["reset", new Set(["--hard"])],
  ["clean", new Set(["-f", "-ff", "-fd", "-fdx", "-df", "-dfx", "-fx", "--force"])],
  ["branch", new Set(["-D", "--delete"])],
  ["tag", new Set(["-d", "--delete"])],
  ["worktree", new Set(["remove"])],
  ["push", new Set(["--force", "-f"])],
  ["stash", new Set(["drop", "clear"])],
])

// macOS reports /tmp and /var as symlinks into /private, so containment must be
// checked on REALPATHS: a lexical check would reject the literal "/tmp/x" even
// though it lives inside the canonical os.tmpdir() jail. "/tmp" is listed
// alongside os.tmpdir() because on macOS they are DIFFERENT directories
// (/private/tmp vs /private/var/folders/...). Mirrors tool-script.ts's jail.
function tmpRoots() {
  return [os.tmpdir(), ...(process.platform === "win32" ? [] : ["/tmp"])]
}

// Hordecode R7: realpathBestEffort/insideProject moved to project/instance-context.ts (shared with the file-tool gate).
const insideProject = containsRealPath

function insideTmp(resolved: string) {
  const abs = realpathBestEffort(resolved)
  return tmpRoots()
    .map(realpathBestEffort)
    .some((root) => abs !== root && abs.startsWith(root + path.sep))
}

// Hordecode R8: permission rules match the source text, so a deny for "rm *" missed "/bin/rm x",
// "env rm x" or "bash -c 'rm x'". These are the extra spellings a statement is also evaluated as.
// Fork-only: upstream issues #49948/#52180/#32628/#58775; opencode 2.5.0 and MiMo 0.1.12 have no such step.
const WRAPPERS = new Set([
  "env",
  "command",
  "builtin",
  "exec",
  "nohup",
  "time",
  "nice",
  "stdbuf",
  "timeout",
  "xargs",
  "setsid",
  "ionice",
  "chrt",
  "busybox",
  "toybox",
])
// Device targets every shell idiom writes to (`2>/dev/null`); never an external write.
const SAFE_REDIRECTS = /^\/dev\/(null|stdout|stderr|tty|fd\/\d+)$/
// PowerShell and cmd null devices.
const SAFE_PS_REDIRECTS = /^(\$null|nul|\/dev\/null)$/i
// PowerShell parses a statement that starts with a redirect (`> f`, `2>> f`) as a command named after it.
const PS_REDIRECT_NAME = /^(\d|\*)?(>>?|<)$/

/**
 * Redirect destinations of a parsed command line. bash: `file_redirect` nodes with a `destination`
 * field. PowerShell: `redirection` nodes, whose `redirected_file_name` child is the target (`2>&1`
 * has none), and a statement that starts with the redirect.
 */
export function redirectTargets(
  root: Node,
  ps: boolean,
): Array<{ text: string; stmt: Node | null; node?: Node }> {
  if (!ps) {
    return root
      .descendantsOfType("file_redirect")
      .flatMap((node) => {
        const target = node?.childForFieldName("destination")
        return node && target ? [{ text: target.text, stmt: node.parent, node }] : []
      })
  }
  const out: Array<{ text: string; stmt: Node | null; node?: Node }> = []
  for (const node of root.descendantsOfType("redirection")) {
    const name = node?.children.find((child) => child?.type === "redirected_file_name")
    const text = name?.text.trim()
    if (node && text) out.push({ text, stmt: node.parent?.parent ?? null, node })
  }
  for (const node of root.descendantsOfType("command")) {
    const head = node?.childForFieldName("command_name") ?? node?.children.find((c) => c?.type === "command_name")
    if (!node || !head || !PS_REDIRECT_NAME.test(head.text)) continue
    const first = parts(node)[1]
    if (first) out.push({ text: first.text, stmt: node, node })
  }
  return out
}
const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh", "fish"])

function stripQuotes(text: string) {
  if (text.length >= 2 && (text[0] === "'" || text[0] === '"') && text.at(-1) === text[0]) return text.slice(1, -1)
  return text
}

// Wrapper options that take their value as the next word; without them `timeout -s KILL 5 cat f` read `KILL` as the
// command. The other options are one word.
const WRAPPER_VALUE_OPTS: Record<string, ReadonlySet<string>> = {
  env: new Set(["-u", "-C", "-S", "--unset", "--chdir", "--split-string"]),
  exec: new Set(["-a"]),
  nice: new Set(["-n", "--adjustment"]),
  time: new Set(["-f", "-o", "--format", "--output"]),
  stdbuf: new Set(["-i", "-o", "-e", "--input", "--output", "--error"]),
  timeout: new Set(["-s", "-k", "--signal", "--kill-after"]),
  ionice: new Set(["-c", "-n", "-p", "-P", "-u", "--class", "--classdata"]),
  xargs: new Set([
    ...["-a", "-d", "-E", "-I", "-L", "-n", "-P", "-s"],
    ...["--arg-file", "--delimiter", "--max-args", "--max-chars", "--max-procs", "--process-slot-var"],
  ]),
}

// `cat`, `/bin/cat`, `"cat"` and `\\cat` run the same command.
function commandName(word: string) {
  return path.basename(stripQuotes(word).replace(/^\\/, ""))
}

// `{rm,-rf,src}` in command position is the command `rm -rf src`. Undefined for any other word.
const BRACE_COMMAND = /^\{([^{}\s]*,[^{}\s]*)\}$/
function braceWords(word: string): string[] | undefined {
  const list = BRACE_COMMAND.exec(word)?.[1]
  return list?.split(",").filter((item) => item.length > 0)
}

// Index of the command that a wrapper or sudo runs (the length when there is none), undefined for any other command.
function wrappedAt(words: readonly string[]): number | undefined {
  const head = commandName(words[0] ?? "")
  const privileged = PRIV_WRAPPERS.has(head)
  if (!privileged && !WRAPPERS.has(head)) return undefined
  const values = privileged ? PRIV_VALUE_OPTS : WRAPPER_VALUE_OPTS[head]
  let i = 1
  while (i < words.length) {
    if (words[i] === "--") return i + 1
    const skip =
      words[i].startsWith("-") ||
      /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[i]) ||
      (!privileged && /^[0-9.]+[smhd]?$/.test(words[i]))
    if (!skip) return i
    i += values?.has(words[i]) ? 2 : 1
  }
  return words.length
}

export function spellings(tokens: string[]): string[][] {
  const out: string[][] = []
  let rest = tokens.map(stripQuotes)
  for (let guard = 0; guard < 8 && rest.length; guard++) {
    const head = path.basename(rest[0])
    if (head !== rest[0]) {
      rest = [head, ...rest.slice(1)]
      out.push(rest)
    }
    if (WRAPPERS.has(head)) {
      const at = wrappedAt(rest) ?? rest.length
      if (at >= rest.length) break
      rest = rest.slice(at)
      out.push(rest)
      continue
    }
    if (SHELLS.has(head)) {
      const at = rest.indexOf("-c")
      if (at < 0 || at + 1 >= rest.length) break
      rest = rest[at + 1].trim().split(/\s+/).filter(Boolean)
      out.push(rest)
      continue
    }
    break
  }
  return out
}

// Hordecode-own: the command text a statement hands to another shell: `bash -c TEXT`, `eval TEXT`, `bash <<< TEXT`, a heredoc
// or `echo TEXT | sh`, `find -exec CMD`, and a command word that is a variable this line sets (`X=rm; $X -rf d`). Without
// it these ran a delete with no question and passed a deny rule for the inner command. `text` resolves a word to the values
// it can hold. Text that is only known at run time (`$(cmd)`, a script file, an unset variable) stays out.
// opencode 1.19.6/2.5.0 and MiMo 0.1.12 have no such step.
export function handedScripts(node: Node, text: (word: string) => string[]): string[] {
  const out: string[] = []
  const joined = (words: string[]) => words.map(text).reduce((all, next) => all.flatMap((a) => next.map((b) => [...a, b])), [[]] as string[][]).slice(0, 16).map((item) => item.join(" "))
  let words = parts(node, true).map((item) => item.text)
  if (!words.length) return out
  if (words[0].includes("$")) out.push(...joined(words))
  for (let guard = 0; guard < 8; guard++) {
    const at = wrappedAt(words)
    if (at === undefined || at >= words.length) break
    words = words.slice(at)
  }
  const head = commandName(words[0] ?? "")
  if (head === "eval") out.push(...joined(words.slice(1)))
  if (head === "find" || head === "fd") {
    const at = words.findIndex((word) => /^(-exec|-execdir|-ok|-okdir|-x|-X|--exec|--exec-batch)$/.test(word))
    if (at >= 0) out.push(...joined(words.slice(at + 1).filter((word) => !/^(\\?;|';'|\+)$/.test(word))))
  }
  if (!SHELLS.has(head)) return out
  // `-c`, also in a group such as `-lc`.
  const flag = words.findIndex((word, index) => index > 0 && /^-[a-zA-Z]*c$/.test(word))
  if (flag > 0) return words[flag + 1] === undefined ? out : [...out, ...text(words[flag + 1])]
  const outer = node.parent?.type === "redirected_statement" ? node.parent : node
  for (const item of [...outer.children, ...node.children]) {
    if (item?.type === "herestring_redirect") out.push(...text(item.text.replace(/^\d*<<<\s*/, "")))
    if (item?.type === "heredoc_redirect") out.push(...item.descendantsOfType("heredoc_body").flatMap((body) => (body ? [body.text] : [])))
  }
  const before = outer.parent?.type === "pipeline" ? outer.previousNamedSibling : undefined
  if (before?.type === "command") {
    const feed = parts(before, true).map((item) => item.text)
    if (["echo", "printf"].includes(commandName(feed[0] ?? ""))) out.push(...joined(feed.slice(1)))
  }
  return out
}

// Hordecode PREFIXASSIGN: the argv of the command a wrapper runs. `env [-i] [NAME=VAL...] cmd`,
// `sudo [-u user] cmd`, `nohup cmd` and the other WRAPPERS put the real command after their own
// options and assignments, so a file check keyed on tokens[0] never saw `cat` in
// `env X=1 cat /etc/shadow`. A bare `NAME=VAL cmd` needs no unwrap: tree-sitter gives the
// assignment its own `variable_assignment` node, which parts() skips (as upstream opencode 1.19.6
// bash.ts parts() does). Returns the input when it is not wrapped.
function unwrapNode(node: Node, command: Part[]): Part[] {
  const full = parts(node, true)
  const inner = unwrapCommand(full)
  return inner === full ? command : inner.filter((item) => item.type !== "number")
}

function unwrapCommand(command: Part[]): Part[] {
  let rest = command
  for (let guard = 0; guard < 8 && rest.length; guard++) {
    const at = wrappedAt(rest.map((item) => item.text))
    if (at === undefined) break
    if (at >= rest.length) return command
    rest = rest.slice(at)
  }
  return rest
}

// The directory a wrapper starts the command in (`env -C DIR cmd`, `sudo -D DIR cmd`): a `cd DIR` for that command.
function wrapperDirectory(command: Part[]): string | undefined {
  const head = commandName(command[0]?.text ?? "")
  const short = head === "env" ? "-C" : PRIV_WRAPPERS.has(head) ? "-D" : undefined
  const end = short ? (wrappedAt(command.map((item) => item.text)) ?? 0) : 0
  for (let i = 1; i < end; i++) {
    const text = command[i].text
    if (text === short || text === "--chdir") return command[i + 1]?.text
    if (text.startsWith("--chdir=")) return text.slice("--chdir=".length)
    if (short && text.startsWith(short)) return text.slice(short.length)
  }
  return undefined
}

// Returns true when `tokens` (the flat argv of a single command node) invokes
// an irreversible deletion -- either a direct removal command (rm, remove-item,
// ...) or a destructive git subcommand (git reset --hard, git clean -f, ...).
// `ps` toggles PowerShell case-insensitive matching.
function isDelete(tokens: string[], ps: boolean) {
  if (tokens.length === 0) return false
  const head = ps ? tokens[0].toLowerCase() : tokens[0]
  if (DELETE_COMMANDS.has(head)) return true
  if (head === "git") return isGitDestructive(tokens)
  // Hordecode-own: `find ... -delete` removes what it matches; `find -exec rm` is judged by handedScripts.
  if (!ps && head === "find") return tokens.includes("-delete")
  return false
}

// git options that come before the subcommand and take the next word (`git -C dir reset --hard`).
const GIT_VALUE_OPTS = new Set(["-C", "-c", "--git-dir", "--work-tree", "--namespace", "--exec-path", "--config-env"])

// Hordecode-own: the subcommand is looked up behind git's own options, and `-f` counts inside any group of short options
// (`clean -xdf`). opencode 1.19.6 and MiMo 0.1.12 read only the second word and a fixed list of groups.
function isGitDestructive(tokens: string[]) {
  let at = 1
  while (at < tokens.length && tokens[at].startsWith("-")) at += GIT_VALUE_OPTS.has(tokens[at]) ? 2 : 1
  const sub = tokens[at]
  const flags = sub === undefined ? undefined : GIT_DESTRUCTIVE.get(sub)
  if (!flags) return false
  const args = tokens.slice(at + 1)
  if (sub === "clean" && args.some((arg) => arg === "--dry-run" || /^-[a-zA-Z]*n/.test(arg))) return false
  if ((sub === "clean" || sub === "push") && args.some((arg) => /^-[a-zA-Z]*f/.test(arg))) return true
  if (sub === "push" && args.some((arg) => /^\+./.test(arg) || arg.startsWith("--force-with-lease") || arg === "--delete" || arg === "-d"))
    return true
  return flags.size === 0 || args.some((arg) => flags.has(arg))
}

// Hordecode-own: commands that install host state outside the project which outlives the session.
// Asked under the forced-ask permission bash_host_state (no wildcard allow, no always); read-only
// forms (systemctl status/list-*, crontab -l, at -l, launchctl list, schtasks /query) do not ask.
// Upstream opencode 1.19.6 and MiMo v0.1.11 have no such class.
const SYSTEMCTL_WRITES = new Set([
  ...["enable", "reenable", "start", "link", "edit", "set-property", "restart", "try-restart", "reload"],
  ...["reload-or-restart", "try-reload-or-restart", "reload-or-try-restart"],
  // Stopping or masking a unit outlives the session as well (I-23b: `sudo systemctl restart` ran unasked).
  ...["stop", "disable", "mask", "unmask", "preset", "revert", "isolate", "kill"],
  ...["reboot", "poweroff", "halt", "suspend", "hibernate"],
])
// Privilege wrappers in front of a host-state command (`sudo systemctl enable x`); their options that
// take a value are skipped with it. Kept out of WRAPPERS so permission patterns are unchanged.
const PRIV_WRAPPERS = new Set(["sudo", "doas"])
const PRIV_VALUE_OPTS = new Set([
  ...["-u", "-g", "-h", "-p", "-C", "-D", "-R", "-r", "-t", "-U", "-T"],
  ...["--user", "--group", "--host", "--prompt", "--close-from", "--chdir", "--chroot", "--role", "--type"],
  ...["--other-user", "--command-timeout"],
])
function stripPrivilege(tokens: string[]) {
  let rest = tokens
  while (rest.length && PRIV_WRAPPERS.has((rest[0].split(/[\\/]/).pop() ?? "").toLowerCase())) {
    let i = 1
    // `sudo NAME=VAL cmd` sets the variable for cmd; skipped like an option (PREFIXASSIGN).
    while (i < rest.length && (rest[i].startsWith("-") || /^[A-Za-z_][A-Za-z0-9_]*=/.test(rest[i]))) {
      if (rest[i] === "--") {
        i++
        break
      }
      i += PRIV_VALUE_OPTS.has(rest[i]) ? 2 : 1
    }
    rest = rest.slice(i)
  }
  return rest
}

export function isHostState(input: string[]) {
  const tokens = stripPrivilege(input)
  if (tokens.length === 0) return false
  const head =(tokens[0].split(/[\\/]/).pop() ?? "").toLowerCase().replace(/\.exe$/, "")
  const args = tokens.slice(1).map((t) => unquote(t))
  const sub = args.find((t) => !t.startsWith("-"))
  if (head === "systemctl") return !!sub && SYSTEMCTL_WRITES.has(sub)
  if (head === "systemd-run") return true
  if (head === "loginctl") return sub === "enable-linger"
  if (head === "crontab") return !(args.length > 0 && args.every((t) => t === "-l" || t.startsWith("-u")))
  if (head === "at" || head === "batch") return !args.some((t) => t === "-l" || t === "-c")
  if (head === "launchctl") return sub === "load" || sub === "bootstrap"
  if (head === "schtasks") return args.some((t) => t.toLowerCase() === "/create")
  return false
}

type Part = {
  type: string
  text: string
}

type Scan = {
  dirs: Set<string>
  protected: Set<string>
  // Words that may name a protected file but could not be resolved; asked, never allowed silently.
  unresolved: Set<string>
  // F7: redirect destinations resolved into an installed bundle root.
  installed: Set<string>
  patterns: Set<string>
  always: Set<string>
  deletes: Set<string>
  // A delete inside text handed to another shell (handedScripts); its targets are not resolved, so it is never "temp only".
  handedDelete: boolean
  denied: Set<string>
  // R11: env files the command names; asked under the `read` rule.
  reads: Set<string>
  // Commands that install host state outside the project (isHostState); forced ask.
  host: Set<string>
  // Commands that publish or reach another conversation (shell-publish.ts); explicit ask.
  publish: Set<string>
  // Commands that would signal the running Hordecode process or one of its parents (shell-selfkill.ts); refused.
  selfKill: Set<string>
  // Hordecode-own (TOCTOU guard): script file operands checked if a permission question is really shown.
  scripts: Set<string>
  // Write targets whose path cannot be resolved statically ($UNSET/x, $(cmd)/x); asked under
  // external_directory with the word itself as the pattern, never allowed silently.
  unknown: Set<string>
}

function mergeScan(into: Scan, from: Scan) {
  into.handedDelete ||= from.handedDelete
  for (const key of Object.keys(into) as (keyof Scan)[]) {
    const target = into[key]
    const source = from[key]
    if (target instanceof Set && source instanceof Set) for (const item of source) target.add(item)
  }
}

type Chunk = {
  text: string
  size: number
}

const resolveWasm = (asset: string) => {
  if (asset.startsWith("file://")) return fileURLToPath(asset)
  if (asset.startsWith("/") || /^[a-z]:/i.test(asset)) return asset
  const url = new URL(asset, import.meta.url)
  return fileURLToPath(url)
}

// tree-sitter types a bare number as `number`, which upstream leaves out. `numbers` keeps it: an option value such as the 5
// in `timeout -k 5 10 cat f` has to be counted when a wrapper is unwrapped.
function parts(node: Node, numbers = false) {
  const out: Part[] = []
  for (let i = 0; i < node.childCount; i++) {
    const child = node.child(i)
    if (!child) continue
    if (child.type === "command_elements") {
      for (let j = 0; j < child.childCount; j++) {
        const item = child.child(j)
        if (!item || item.type === "command_argument_sep" || item.type === "redirection") continue
        out.push({ type: item.type, text: item.text })
      }
      continue
    }
    if (
      !(numbers && child.type === "number") &&
      child.type !== "command_name" &&
      child.type !== "command_name_expr" &&
      child.type !== "word" &&
      child.type !== "string" &&
      child.type !== "raw_string" &&
      child.type !== "concatenation" &&
      // Hordecode-own: an unquoted `$x`, `${x}` or `$'..'` is a word like any other; upstream opencode 1.19.6
      // shell.ts drops it, so `cat $x` reached no path check while `cat "$x"` did.
      child.type !== "simple_expansion" &&
      child.type !== "expansion" &&
      child.type !== "ansi_c_string" &&
      child.type !== "translated_string" &&
      // `cat $(cmd)` asks like `cat "$(cmd)"`; 6 of 25,034 field calls in 14 days have this form on a file command.
      child.type !== "command_substitution"
    ) {
      continue
    }
    out.push({ type: child.type, text: child.text })
  }
  return out
}

function source(node: Node) {
  return (node.parent?.type === "redirected_statement" ? node.parent.text : node.text).trim()
}

function commands(node: Node) {
  return node.descendantsOfType("command").filter((child): child is Node => Boolean(child))
}

// Only a command in the top-level sequential chain (`;`, `&&`, `||`) moves the
// shell's cwd for the segment after it. A command inside a subshell, a command
// substitution, a pipeline or a function body does not change the parent shell's
// cwd (or runs in a branch we cannot decide statically), so its `cd` must not
// leak into later segments.
const SEQUENTIAL = new Set(["program", "list", "redirected_statement"])

function sequential(node: Node) {
  for (let parent = node.parent; parent; parent = parent.parent) {
    if (!SEQUENTIAL.has(parent.type)) return false
  }
  return true
}

const CHILD_SHELLS = new Set(["subshell", "command_substitution", "process_substitution", "pipeline"])
const LOOPS = new Set(["for_statement", "c_style_for_statement", "while_statement"])

// Where a `cd` that the top-level walk does not follow (in a subshell, a group, a branch, a loop, a function) may have
// taken effect: up to the end of its child shell, and from the start of the loop it is in.
function reachOf(node: Node) {
  let from = node.endIndex
  let looped = false
  let top = node
  for (let cur = node.parent; cur; cur = cur.parent) {
    top = cur
    if (CHILD_SHELLS.has(cur.type)) break
    if (LOOPS.has(cur.type)) {
      from = cur.startIndex
      looped = true
    }
  }
  return { from, to: top.endIndex, looped }
}

// Runs in the shell itself and not behind a `&`, which would put it, or the list it is in, in a child shell.
function inShell(node: Node) {
  for (let cur: Node | null = node; cur; cur = cur.parent) if (cur.nextSibling?.type === "&") return false
  return sequential(node)
}

// The separator before a top-level command, climbing out of the nested `list`
// and `redirected_statement` wrappers tree-sitter builds for `a && b; c`.
function separator(node: Node) {
  let cur: Node | null = node
  while (cur) {
    const prev = cur.previousSibling
    if (prev) return prev.type
    const parent: Node | null = cur.parent
    if (!parent || !SEQUENTIAL.has(parent.type)) return
    cur = parent
  }
}

// Resolve a cwd command's target against the cwd tracked so far. A target that
// cannot be pinned down statically (`-`, `~`, `$VAR`, a substitution, a glob)
// leaves the tracked cwd unchanged: the scan may then ask for a directory it did
// not need to, but it never silently skips one.
function staticPath(target: string | undefined, cwd: string) {
  if (!target) return
  const text = unquote(target)
  if (!text || text === "-" || text.startsWith("~")) return
  if (text.includes("$") || text.includes("`") || /[?*[]/.test(text)) return
  return path.resolve(cwd, text)
}

// A bash redirect destination after $VAR, ${VAR} and ~ expansion; undefined when it holds an
// unresolved part or a glob. Hordecode R8: upstream opencode 1.19.6 shell.ts does not check redirects.
function redirectPath(target: string, cwd: string) {
  const text = ProtectedPath.expandWord(target)
  if (!text || ProtectedPath.unresolvable(target) || /[?*[]/.test(text)) return
  return path.resolve(cwd, text)
}

// Hordecode G3: an unresolved bash word that stays below the cwd whatever its variables hold: it
// starts with a literal name (not `/`, `~`, `$`, a substitution or `-`), has no `..` segment, and
// every variable sits inside a name segment after a literal character (`part$i.txt`, `out/${n}.log`),
// so a value cannot become a leading `/`. A value holding `/../` could still walk up from a segment
// that exists as a directory; that residual is accepted for a relative write in the cwd.
function confinedRelative(word: string) {
  const text = unquote(word)
  if (!text || /^[/~$`\-]/.test(text)) return false
  if (text.split("/").some((seg) => seg === ".." || /^[$`]/.test(seg))) return false
  return !/[?*[]/.test(text)
}

function unquote(text: string) {
  if (text.length < 2) return text
  const first = text[0]
  const last = text[text.length - 1]
  if ((first === '"' || first === "'") && first === last) return text.slice(1, -1)
  return text
}

function home(text: string) {
  if (text === "~") return os.homedir()
  if (text.startsWith("~/") || text.startsWith("~\\")) return path.join(os.homedir(), text.slice(2))
  return text
}

function envValue(key: string) {
  if (process.platform !== "win32") return process.env[key]
  const name = Object.keys(process.env).find((item) => item.toLowerCase() === key.toLowerCase())
  return name ? process.env[name] : undefined
}

function auto(key: string, cwd: string, shell: string) {
  const name = key.toUpperCase()
  if (name === "HOME") return os.homedir()
  if (name === "PWD") return cwd
  if (name === "PSHOME") return path.dirname(shell)
}

function expand(text: string, cwd: string, shell: string) {
  const out = unquote(text)
    .replace(/\$\{env:([^}]+)\}/gi, (_, key: string) => envValue(key) || "")
    .replace(/\$env:([A-Za-z_][A-Za-z0-9_]*)/gi, (_, key: string) => envValue(key) || "")
    .replace(/\$(HOME|PWD|PSHOME)(?=$|[\\/])/gi, (_, key: string) => auto(key, cwd, shell) || "")
  return home(out)
}

function provider(text: string) {
  const match = text.match(/^([A-Za-z]+)::(.*)$/)
  if (match) {
    if (match[1].toLowerCase() !== "filesystem") return
    return match[2]
  }
  const prefix = text.match(/^([A-Za-z]+):(.*)$/)
  if (!prefix) return text
  if (prefix[1].length === 1) return text
  return
}

function dynamic(text: string, ps: boolean) {
  if (text.startsWith("(") || text.startsWith("@(")) return true
  if (text.includes("$(") || text.includes("${") || text.includes("`")) return true
  if (ps) return /\$(?!env:)/i.test(text)
  return text.includes("$")
}

function prefix(text: string) {
  const match = /[?*[]/.exec(text)
  if (!match) return text
  if (match.index === 0) return
  return text.slice(0, match.index)
}

function pathArgs(list: Part[], ps: boolean, cmd = false) {
  if (!ps) {
    return list
      .slice(1)
      .filter(
        (item) =>
          !item.text.startsWith("-") &&
          !(cmd && item.text.startsWith("/")) &&
          !(list[0]?.text === "chmod" && item.text.startsWith("+")),
      )
      .map((item) => item.text)
  }

  const out: string[] = []
  let want = false
  for (const item of list.slice(1)) {
    if (want) {
      out.push(item.text)
      want = false
      continue
    }
    if (item.type === "command_parameter") {
      const flag = item.text.toLowerCase()
      if (SWITCHES.has(flag)) continue
      want = FLAGS.has(flag)
      continue
    }
    out.push(item.text)
  }
  return out
}

function preview(text: string) {
  if (text.length <= MAX_METADATA_LENGTH) return text
  return "...\n\n" + text.slice(-MAX_METADATA_LENGTH)
}

// opencode 2.5.0 packages/core/src/shell.ts:1220 keepEnds
function headTail(text: string, maxLines: number, maxBytes: number) {
  const lines = text.split("\n")
  if (lines.length <= maxLines && Buffer.byteLength(text, "utf-8") <= maxBytes) {
    return {
      head: text,
      tail: "",
      cut: false,
    }
  }

  const headLimit = Math.ceil(maxBytes / 2)
  const tailLimit = Math.floor(maxBytes / 2)
  const head: string[] = []
  let headBytes = 0
  for (let i = 0; i < lines.length && head.length < Math.ceil(maxLines / 2); i++) {
    const size = Buffer.byteLength(lines[i], "utf-8") + (head.length > 0 ? 1 : 0)
    if (headBytes + size > headLimit) {
      if (head.length === 0) head.push(utf8Prefix(lines[i], headLimit))
      break
    }
    head.push(lines[i])
    headBytes += size
  }

  const tail: string[] = []
  let tailBytes = 0
  for (let i = lines.length - 1; i >= 0 && tail.length < Math.floor(maxLines / 2); i--) {
    const size = Buffer.byteLength(lines[i], "utf-8") + (tail.length > 0 ? 1 : 0)
    if (tailBytes + size > tailLimit) {
      if (tail.length === 0) tail.unshift(utf8Suffix(lines[i], tailLimit))
      break
    }
    tail.unshift(lines[i])
    tailBytes += size
  }

  return {
    head: head.join("\n"),
    tail: tail.join("\n"),
    cut: true,
  }
}

function utf8Prefix(line: string, limit: number) {
  const buf = Buffer.from(line, "utf-8")
  if (buf.length <= limit) return line
  let end = limit
  while (end > 0 && (buf[end] & 0xc0) === 0x80) end--
  return buf.subarray(0, end).toString("utf-8")
}

function utf8Suffix(line: string, limit: number) {
  const buf = Buffer.from(line, "utf-8")
  if (buf.length <= limit) return line
  let start = buf.length - limit
  while (start < buf.length && (buf[start] & 0xc0) === 0x80) start++
  return buf.subarray(start).toString("utf-8")
}

const parse = Effect.fn("ShellTool.parse")(function* (command: string, ps: boolean) {
  const tree = yield* Effect.promise(() => parser().then((p) => (ps ? p.ps : p.bash).parse(command)))
  if (!tree) throw new Error("Failed to parse command")
  return tree
})

const dirGlobs = (directories: string[]) =>
  directories.map((dir) => {
    if (process.platform === "win32") return FSUtil.normalizePathPattern(path.join(dir, "*"))
    return path.join(dir, "*")
  })

const ask = Effect.fn("ShellTool.ask")(function* (
  ctx: Tool.Context,
  scan: Scan,
  input: { command: string },
  worktree?: string,
) {
  // Hordecode R11: env files go through the agent's `read` rule, as with the read tool.
  if (scan.reads.size > 0) {
    const files = Array.from(scan.reads)
    const patterns = files.map((file) => readPattern(file, worktree ?? path.dirname(file)))
    yield* ctx.ask({ permission: "read", patterns, always: patterns, metadata: { command: input.command, files } })
  }
  if (scan.dirs.size > 0 || scan.unknown.size > 0) {
    const directories = Array.from(scan.dirs)
    const globs = dirGlobs(directories)
    yield* ctx.ask({
      permission: "external_directory",
      patterns: [...globs, ...scan.unknown],
      // An unresolved word is never persisted as an always rule.
      always: globs,
      metadata: {
        command: input.command,
        directories,
        patterns: globs,
      },
    })
  }

  if (scan.patterns.size === 0) return
  yield* ctx.ask({
    permission: ShellID.ToolID,
    patterns: Array.from(scan.patterns),
    always: Array.from(scan.always),
    metadata: {
      command: input.command,
    },
  })
})

// Secondary confirmation for irreversible deletion commands. Uses its own
// permission type ("bash_delete"), which the Permission layer flags as
// forced-ask: no `allow` rule (not even a broad `"*": allow`) can silently
// pre-approve it -- only an explicit `deny` blocks. `always` is empty because
// a persisted "allow all deletes" rule is exactly what forced-ask exists to
// prevent. The delete UI shows the full command, so this ask FULLY replaces
// the regular bash/external_directory prompts when it fires (see the caller
// below) -- deletion is authorized in a single, unambiguous confirmation.
const askDelete = Effect.fn("ShellTool.askDelete")(function* (
  ctx: Tool.Context,
  scan: Scan,
  command: string,
) {
  const patterns = Array.from(scan.deletes)
  yield* ctx.ask({
    permission: "bash_delete",
    patterns,
    always: [],
    metadata: { command, deletes: patterns },
  })
})

function cmd(shell: string, command: string, cwd: string, env: NodeJS.ProcessEnv) {
  if (process.platform === "win32" && Shell.ps(shell)) {
    return ChildProcess.make(shell, ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", command], {
      cwd,
      env,
      stdin: "ignore",
      detached: false,
    })
  }

  return ChildProcess.make(command, [], {
    shell,
    cwd,
    env,
    stdin: "ignore",
    detached: process.platform !== "win32",
  })
}
const parser = lazy(async () => {
  const { Parser } = await import("web-tree-sitter")
  const { default: treeWasm } = await import("web-tree-sitter/tree-sitter.wasm" as string, {
    with: { type: "wasm" },
  })
  const treePath = resolveWasm(treeWasm)
  await Parser.init({
    locateFile() {
      return treePath
    },
  })
  const { default: bashWasm } = await import("tree-sitter-bash/tree-sitter-bash.wasm" as string, {
    with: { type: "wasm" },
  })
  const { default: psWasm } = await import("tree-sitter-powershell/tree-sitter-powershell.wasm" as string, {
    with: { type: "wasm" },
  })
  const bashPath = resolveWasm(bashWasm)
  const psPath = resolveWasm(psWasm)
  const [bashLanguage, psLanguage] = await Promise.all([Language.load(bashPath), Language.load(psPath)])
  const bash = new Parser()
  bash.setLanguage(bashLanguage)
  const ps = new Parser()
  ps.setLanguage(psLanguage)
  return { bash, ps }
})

export const ShellTool = Tool.define(
  ShellID.ToolID,
  Effect.gen(function* () {
    const config = yield* Config.Service
    const spawner = yield* ChildProcessSpawner
    const fs = yield* FSUtil.Service
    const trunc = yield* Truncate.Service
    const plugin = yield* Plugin.Service
    const flags = yield* RuntimeFlags.Service
    const gitSvc = yield* Git.Service
    const flock = yield* EffectFlock.Service
    const defaultTimeoutMs = flags.bashDefaultTimeoutMs ?? 2 * 60 * 1000

    // Layer-2 floor for git authorship: an agent may create a worktree/clone or
    // commit in an ad-hoc dir via this shell tool, bypassing Worktree.setup()'s
    // per-worktree local-config fix. Propagate the project repo's own identity so
    // those commits are attributed the same way a commit in the project repo is.
    //
    // Behavioral contract of this floor and its cache:
    //   - It only ever PROPAGATES an identity the repo itself already resolves.
    //     It never invents one: when the repo has no identity -- or there is no
    //     repo at all -- nothing is injected and git resolves authorship itself
    //     (config, then `EMAIL`, then its own `user@hostname` autodetect, then
    //     its own error). A hardcoded substitute would misattribute the commit
    //     AND pre-empt resolution paths `git config` cannot see.
    //   - It is delivered as GIT_AUTHOR_*/GIT_COMMITTER_* ENV, and git gives env
    //     vars precedence OVER `user.name`/`user.email` config -- including the
    //     config of some OTHER repo the command happens to run in. That is
    //     exactly why an unresolved field must inject nothing rather than a
    //     placeholder: a placeholder would outrank that repo's correct config.
    //   - Because the resolved value is memoized per worktree path for the
    //     lifetime of the process, a `git config user.name ...` performed
    //     mid-session is NOT picked up until the process restarts.
    //   - Operator-set GIT_AUTHOR_*/GIT_COMMITTER_* still win: shellEnv only
    //     fills the vars that are absent from process.env (see below).
    //
    // resolveGitIdentity and gitIdentityCache live in this outer setup block,
    // not inside shellEnv, precisely so the cache persists across every call.
    const gitIdentityCache = new Map<string, { name?: string; email?: string }>()
    const resolveGitIdentity = Effect.fn("ShellTool.resolveGitIdentity")(function* (worktree: string) {
      const cached = gitIdentityCache.get(worktree)
      if (cached) return cached
      // Non-git projects set worktree to "/". There is no project repo whose
      // identity we could propagate, and whatever repo a git command does run in
      // has its own config -- which injected env would override. Inject nothing.
      if (worktree === "/") {
        const none: { name?: string; email?: string } = {}
        gitIdentityCache.set(worktree, none)
        return none
      }
      const name = (yield* gitSvc.run(["config", "user.name"], { cwd: worktree })).text().trim()
      const email = (yield* gitSvc.run(["config", "user.email"], { cwd: worktree })).text().trim()
      const identity = { ...(name ? { name } : {}), ...(email ? { email } : {}) }
      gitIdentityCache.set(worktree, identity)
      return identity
    })

    const cygpath = Effect.fn("ShellTool.cygpath")(function* (shell: string, text: string) {
      const lines = yield* spawner
        .lines(ChildProcess.make(shell, ["-lc", 'cygpath -w -- "$1"', "_", text]))
        .pipe(Effect.catch(() => Effect.succeed([] as string[])))
      const file = lines[0]?.trim()
      if (!file) return
      return FSUtil.normalizePath(file)
    })

    const resolvePath = Effect.fn("ShellTool.resolvePath")(function* (text: string, root: string, shell: string) {
      if (process.platform === "win32") {
        if (Shell.posix(shell) && text.startsWith("/") && FSUtil.windowsPath(text) === text) {
          const file = yield* cygpath(shell, text)
          if (file) return file
        }
        return FSUtil.normalizePath(path.resolve(root, FSUtil.windowsPath(text)))
      }
      return path.resolve(root, text)
    })

    const argPath = Effect.fn("ShellTool.argPath")(function* (arg: string, cwd: string, ps: boolean, shell: string) {
      // Hordecode: bash words expand $VAR, ${VAR} and ~ as the shell does (ProtectedPath.expandWord);
      // departs from upstream opencode 1.19.6 packages/opencode/src/tool/shell.ts:369-372, which expands
      // only `~` and skips every `$` word, so `touch $HOME/x` reached no external_directory check.
      // A word that still holds an unresolved part returns undefined; collect() asks for it.
      const text = ps ? expand(arg, cwd, shell) : ProtectedPath.expandWord(arg)
      const file = text && prefix(text)
      if (!file || (ps ? dynamic(file, ps) : ProtectedPath.unresolvable(arg))) return
      const next = ps ? provider(file) : file
      if (!next) return
      return yield* resolvePath(next, cwd, shell)
    })

    // Whether EVERY delete in this command line is a plain removal confined to a
    // temp root -- the one case where the forced-ask confirmation is skipped.
    //
    // Fails closed on purpose, in four ways. Any single miss means "ask":
    //   1. Only DELETE_COMMANDS qualify. Destructive git subcommands
    //      (reset --hard, push --force, stash drop, ...) act on repository state,
    //      not on a path in tmp, so they can never earn the exemption.
    //   2. A delete with no path arguments cannot be shown to be tmp-scoped.
    //   3. An argument `argPath` declines to resolve -- a glob, a `$VAR`, a `$(...)`
    //      substitution (see `dynamic`) -- is UNKNOWN, and unknown is not tmp.
    //      This is the load-bearing case: `rm -rf $BUILD_DIR/*` must still ask.
    //   4. A resolved path outside a temp root, including a root itself
    //      (`insideTmp` requires a strict descendant, so `rm -rf /tmp` asks).
    //   5. A path inside the PROJECT, even when the project itself lives under a
    //      temp root (a real configuration -- the test fixtures do exactly this).
    //      Scratch space earns the exemption because it holds no durable work;
    //      a checkout's own files are durable wherever they happen to sit.
    const tmpOnlyDelete = Effect.fn("ShellTool.tmpOnlyDelete")(function* (
      root: Node,
      cwd: string,
      ps: boolean,
      shell: string,
      instance: InstanceContext,
    ) {
      const vars = ps ? undefined : shellVars(root)
      // Text the parser could not read has no command node to judge, which is not proof that every target is in tmp.
      if (!ps && root.hasError) return false
      for (const node of commands(root)) {
        const raw = parts(node)
        // PREFIXASSIGN: judge the wrapped command (`env X=1 rm f`); a delete seen only in another
        // spelling (`bash -c "rm f"`) cannot be resolved here, so it is not trusted as tmp-only.
        const command = ps ? raw : unwrapNode(node, raw)
        const tokens = command.map((item) => item.text)
        if (!ps && braceWords(tokens[0] ?? "")) return false
        if (!ps && !isDelete(tokens, ps) && spellings(parts(node, true).map((item) => item.text)).some((v) => isDelete(v, ps)))
          return false
        if (!isDelete(tokens, ps)) continue
        const head = ps ? tokens[0]?.toLowerCase() : tokens[0]
        if (!head || !DELETE_COMMANDS.has(head)) return false
        const args = pathArgs(command, ps)
        if (args.length === 0) return false
        for (const arg of args) {
          // argPath reads names from this process; a name the command itself sets holds something else.
          if (vars?.resolve(arg, node)) return false
          const resolved = yield* argPath(arg, cwd, ps, shell)
          if (!resolved || !insideTmp(resolved) || containsPath(resolved, instance)) return false
        }
      }
      return true
    })

    // Judges the commands inside text that another shell runs: deny rules, deletes, host state, protected and env files.
    const collectHanded: (scripts: string[], scan: Scan, cwd: string, depth?: number) => Effect.Effect<void> = Effect.fn(
      "ShellTool.collectHanded",
    )(function* (scripts: string[], scan: Scan, cwd: string, depth = 0) {
      if (depth >= 4) return
      for (const script of scripts) {
        if (!script.trim()) continue
        const tree = yield* parse(script, false)
        const vars = shellVars(tree.rootNode)
        for (const node of commands(tree.rootNode)) {
          const words = parts(node, true).map((item) => item.text)
          if (!words.length) continue
          // Hordecode-own (TOCTOU guard): script operands inside handed shell text are snapshotted too.
          for (const file of ShellScriptGuard.scriptOperands(words, cwd)) scan.scripts.add(file)
          scan.patterns.add(source(node))
          // "Allow always" covers the inner command too, as it does for each part of `a && b`.
          scan.always.add(BashArity.prefix(words.map(stripQuotes)).join(" ") + " *")
          for (const variant of [words.map(stripQuotes), ...spellings(words)]) {
            scan.patterns.add(variant.join(" "))
            if (isDelete(variant, false)) {
              scan.deletes.add(variant.join(" "))
              scan.handedDelete = true
            }
            if (isHostState(variant)) scan.host.add(variant.join(" "))
            if (ShellPublish.isPublish(variant)) scan.publish.add(variant.join(" "))
            // Hordecode-own: a kill inside text handed to another shell is refused too.
            if (ShellSelfKill.isSelfKill(variant)) scan.selfKill.add(variant.join(" "))
          }
          for (const word of words.slice(1)) {
            const hit = ProtectedPath.classifyWord(word, cwd, { ps: false, command: node.text })
            if (hit.file) scan.protected.add(hit.file)
            if (hit.unresolved) scan.unresolved.add(hit.unresolved)
            const plain = unquote(word)
            if (!plain.startsWith("-") && looksLikeEnvFile(plain)) scan.reads.add(path.resolve(cwd, plain))
          }
          const value = (word: string) => {
            const found = vars.resolve(/^["']/.test(word) ? word : `"${word}"`, node)
            return found && "words" in found ? found.words : found ? [] : [stripQuotes(word)]
          }
          yield* collectHanded(handedScripts(node, value).filter((item) => item !== script), scan, cwd, depth + 1)
        }
      }
    })

    const collect = Effect.fn("ShellTool.collect")(function* (
      root: Node,
      cwd: string,
      ps: boolean,
      shell: string,
      instance: InstanceContext,
    ) {
      const scan: Scan = {
        dirs: new Set<string>(),
        protected: new Set<string>(),
        unresolved: new Set<string>(),
        // F7: one scan-owned set for redirect destinations under a bundle root.
        installed: new Set<string>(),
        patterns: new Set<string>(),
        always: new Set<string>(),
        deletes: new Set<string>(),
        handedDelete: false,
        denied: new Set<string>(),
        reads: new Set<string>(),
        unknown: new Set<string>(),
        host: new Set<string>(),
        publish: new Set<string>(),
        // Hordecode-own: self-kill refusals found by the scan.
        selfKill: new Set<string>(),
        // Hordecode-own (TOCTOU guard): script operands for the permission-time snapshot.
        scripts: new Set<string>(),
      }
      const shellKind = ShellID.toKind(Shell.name(shell))
      // Values of the variables this command line sets (loops, assignments); bash only.
      // A command line mostly starts with `cd <existing folder>`. That cd surely works, so what follows does not also run
      // in the folder before it, and a variable set behind its `&&` is set.
      const lead = commands(root)[0]
      const leadParts = lead && !ps && shellKind !== "cmd" && inShell(lead) ? parts(lead) : []
      const leadDir =
        leadParts[0]?.text === "cd" && leadParts.length === 2 ? staticPath(dequote(leadParts[1]!.text), cwd) : undefined
      const sure = lead && leadDir && (yield* fs.isDir(leadDir)) ? lead : undefined
      const vars = ps || shellKind === "cmd" ? undefined : shellVars(root, sure)
      // Where a redirect that starts after `at` is opened.
      const moves: { at: number; bases: string[] }[] = []
      const nested: { from: number; to: number; bases: string[] }[] = []
      const nestedAt = (at: number) => nested.filter((item) => item.from <= at && at < item.to).flatMap((item) => item.bases)
      if (!ps && shellKind !== "cmd")
        for (const node of commands(root)) {
          const words = parts(node)
          if (!CWD.has(words[0]?.text ?? "") || inShell(node)) continue
          const target = pathArgs(words, false, false)[0]
          const found = target ? vars?.resolve(target, node) : undefined
          const texts = found ? ("words" in found ? found.words : []) : target ? [unquote(target)] : []
          const reach = reachOf(node)
          const before = [cwd, ...(leadDir ? [leadDir] : []), ...nestedAt(node.startIndex)]
          const bases = texts.flatMap((text) => before.flatMap((base) => staticPath(text, base) ?? []))
          // Each round of a loop goes further up.
          if (reach.looped) for (const text of texts) if (/(^|\/)\.\.(\/|$)/.test(text)) scan.unknown.add(text)
          nested.push({ from: reach.from, to: reach.to, bases: [...new Set(bases)].slice(0, 64) })
        }
      // Effective cwd as the shell walks the command left to right. A chained
      // `cd a && cd ../b` resolves each target against the previous cd, not the
      // session cwd.
      let current = cwd
      // The tracked cwd is certain only while every separator so far is `&&`
      // and every cd target was statically resolvable.
      let certain = true
      // Hordecode-own: an earlier command that may rename or remove a folder makes an existing cd target untrusted.
      let filesystemMaybeChanged = false
      const candidates = new Set<string>([cwd])
      const visited = new Set<string>([cwd])
      const stack: string[] = []
      const braceCommand = (word: string, text: string, from: string) => {
        const words = braceWords(word)
        if (!words) return
        if (isHostState(words)) scan.host.add(text)
        if (ShellPublish.isPublish(words)) scan.publish.add(text)
        // Hordecode-own: brace-expanded commands run the same self-kill check.
        if (ShellSelfKill.isSelfKill(words)) scan.selfKill.add(text)
        // A delete is always asked with the whole text; the other file commands ask for the word.
        if (isDelete(words, ps)) scan.deletes.add(text)
        else if (FILES.has(commandName(words[0] ?? ""))) scan.unknown.add(word)
        for (const item of words.slice(1)) {
          const hit = ProtectedPath.classifyWord(item, from, { ps, command: text })
          if (hit.file) scan.protected.add(hit.file)
          if (hit.unresolved) scan.unresolved.add(hit.unresolved)
        }
      }

      for (const node of commands(root)) {
        const command = parts(node)
        const tokens = command.map((item) => item.text)
        // Hordecode-own: keep numeric arguments too; a pid operand is a number node that tokens omits.
        const rawTokens = parts(node, true).map((item) => item.text)
        const cmd = ps || shellKind === "cmd" ? tokens[0]?.toLowerCase() : tokens[0]
        // PREFIXASSIGN: the wrapped command (`env X=1 cat f`, `sudo cat f`) for the file checks.
        const inner = ps || shellKind === "cmd" ? command : unwrapNode(node, command)
        const innerCmd = ps || shellKind === "cmd" ? cmd : commandName(inner[0]?.text ?? "")
        // Hordecode-own: track whether an earlier command could have changed which directories exist.
        if (innerCmd && !FS_STABLE.has(innerCmd.toLowerCase())) filesystemMaybeChanged = true
        const startIn = ps || shellKind === "cmd" ? undefined : wrapperDirectory(parts(node, true))
        // Hordecode-own (TOCTOU guard): script file operands resolved against the effective cwd.
        const scriptCwd = startIn ? (staticPath(startIn, current) ?? current) : current
        for (const file of ShellScriptGuard.scriptOperands(inner.map((item) => item.text), scriptCwd))
          scan.scripts.add(file)

        // K6: a path-like relative command resolves against the cwd it runs in; that
        // resolved path is the origin, not the shell's own path.
        // TG1: an absolute command inside the project is the same origin; a system
        // path outside the project keeps its existing authority.
        const first = tokens[0] && unquote(tokens[0])
        const projectRoot = instance.worktree !== "/" ? instance.worktree : instance.directory
        if (first && !TrustGate.mayRunCommand(current, first, projectRoot)) scan.denied.add(path.resolve(current, first))

        if (sequential(node)) {
          const sep = separator(node)
          if (sep && sep !== "&&") certain = false
        }

        const touchesFiles = !!innerCmd && (FILES.has(innerCmd) || (shellKind === "cmd" && CMD_FILES.has(innerCmd)))
        // Hordecode-own: `curl -o x` and `wget -O x` write x (opencode 1.19.6 tool/shell.ts FILES has neither).
        const downloads = ps || shellKind === "cmd" ? [] : downloadTargets(innerCmd, inner.map((item) => item.text))
        if (touchesFiles || startIn || downloads.length > 0) {
          for (const arg of [
            ...(startIn ? [startIn] : []),
            ...(touchesFiles ? pathArgs(inner, ps, shellKind === "cmd") : []),
            ...downloads,
          ]) {
            const found = vars?.resolve(arg, node)
            if (found && "unknown" in found) {
              scan.unknown.add(unquote(arg))
              continue
            }
            const looped = found?.words
            for (const item of looped ?? []) {
              const hit = ProtectedPath.classifyWord(item, current, { ps, command: node.text })
              if (hit.file) scan.protected.add(hit.file)
              if (hit.unresolved) scan.unresolved.add(hit.unresolved)
              if (looksLikeEnvFile(item)) scan.reads.add(path.resolve(current, item))
            }
            const from = arg === startIn ? undefined : startIn && staticPath(startIn, current)
            for (const word of looped ?? [arg]) for (const base of from
              ? [from]
              : new Set([...(certain ? [current] : candidates), ...nestedAt(node.startIndex)])) {
              const resolved = yield* argPath(word, base, ps, shell)
              yield* Effect.logInfo("resolved path", { arg, resolved })
              if (!resolved && !ps && shellKind !== "cmd" && ProtectedPath.unresolvable(word)) scan.unknown.add(unquote(word))
              if (!resolved || insideProject(resolved, instance)) continue
              // A link inside the project that leads out is asked by its real target, as in external-directory.ts.
              const real = containsPath(resolved, instance) ? realpathBestEffort(resolved) : resolved
              const dir = (yield* fs.isDir(real)) ? real : path.dirname(real)
              scan.dirs.add(dir)
            }
          }
        }

        if (tokens.length && (!cmd || !CWD.has(cmd))) {
          scan.patterns.add(source(node))
          scan.always.add(BashArity.prefix(tokens).join(" ") + " *")
        }

        if (!ps && shellKind !== "cmd") braceCommand(inner[0]?.text ?? "", source(node), current)

        // A command whose name only the run can tell (`$(cmd) x`, `$UNSET x`) matches no rule, so it is asked by that word.
        const name = ps || shellKind === "cmd" ? "" : (inner[0]?.text ?? "")
        if (/[$`]/.test(name)) {
          const found = vars?.resolve(/^["']/.test(name) ? name : `"${name}"`, node)
          if (found ? "unknown" in found : ProtectedPath.unresolvable(name)) scan.unknown.add(unquote(name))
        }

        if (isDelete(tokens, ps)) scan.deletes.add(source(node))
        if (isHostState(tokens)) scan.host.add(source(node))
        if (ShellPublish.isPublish(tokens)) scan.publish.add(source(node))
        // Hordecode-own: refuse a signal aimed at the running Hordecode process or one of its parents.
        if (ShellSelfKill.isSelfKill(rawTokens)) scan.selfKill.add(source(node))
        if (inner !== command && isDelete(inner.map((item) => item.text), ps)) scan.deletes.add(source(node))
        if (inner !== command && isHostState(inner.map((item) => item.text))) scan.host.add(source(node))
        if (inner !== command && ShellPublish.isPublish(inner.map((item) => item.text))) scan.publish.add(source(node))

        // Hordecode R8: also evaluate the unwrapped spellings (see spellings()).
        if (!ps && shellKind !== "cmd") {
          for (const variant of spellings(parts(node, true).map((item) => item.text))) {
            scan.patterns.add(variant.join(" "))
            if (isDelete(variant, ps)) scan.deletes.add(variant.join(" "))
            if (isHostState(variant)) scan.host.add(variant.join(" "))
            if (ShellPublish.isPublish(variant)) scan.publish.add(variant.join(" "))
            // Hordecode-own: wrapper and shell -c spellings pass the same self-kill check.
            if (ShellSelfKill.isSelfKill(variant)) scan.selfKill.add(variant.join(" "))
          }
          const value = (word: string) => {
            const found = vars?.resolve(/^["']/.test(word) ? word : `"${word}"`, node)
            return found && "words" in found ? found.words : found ? [] : [stripQuotes(word)]
          }
          yield* collectHanded(handedScripts(node, value), scan, current)
        }

        for (const word of tokens.slice(1)) {
          const hit = ProtectedPath.classifyWord(word, current, { ps, command: node.text })
          if (hit.file) scan.protected.add(hit.file)
          if (hit.unresolved) scan.unresolved.add(hit.unresolved)
          // Hordecode R11: an env file named as an argument is read under the `read` rule.
          // A variable this command sets is resolved first, so the question names the file and not `$S/x.env` beside it.
          const found = word.includes("$") ? vars?.resolve(word, node) : undefined
          for (const text of found && "words" in found ? found.words : [unquote(word)])
            if (!text.startsWith("-") && looksLikeEnvFile(text)) scan.reads.add(path.resolve(current, text))
        }

        if (!cmd || !CWD.has(cmd) || !sequential(node)) continue
        const target = pathArgs(command, ps, shellKind === "cmd")[0]
        // `pushd +1` and `cd -` go back to a folder this command line has been in, a bare `cd` goes home; none of them
        // names the folder. What follows is checked against all of these. opencode 2.x #76890 fixes `+1` only.
        const word = tokens[1] === undefined ? undefined : unquote(tokens[1])
        const turn = !ps && shellKind !== "cmd" && (word === undefined ? cmd === "cd" || cmd === "pushd" : /^([+-]\d+|-)$/.test(word))
        if (turn) {
          certain = false
          if (cmd === "cd" && word === undefined) candidates.add(os.homedir())
          else for (const item of visited) candidates.add(item)
          const outer = node.parent?.type === "redirected_statement" ? node.parent : node
          moves.push({ at: outer.endIndex, bases: [...candidates] })
          continue
        }
        if (cmd === "popd") {
          const prev = stack.pop()
          if (prev) current = prev
          if (!certain) candidates.add(current)
          continue
        }
        // Hordecode-own: with CDPATH set, `cd name` and `pushd name` can lead to a folder below one of its entries.
        if (!ps && shellKind !== "cmd" && (cmd === "cd" || cmd === "pushd") && target && !/^["']?(\/|\.\.?(\/|["']?$)|~)/.test(target)) {
          if (/\bCDPATH\b/.test(root.text)) scan.unknown.add(`$CDPATH/${unquote(target)}`)
          for (const entry of (process.env.CDPATH ?? "").split(":").filter(Boolean)) {
            const found = staticPath(target, path.resolve(cwd, entry))
            if (found && !insideProject(found, instance) && (yield* fs.isDir(found))) scan.dirs.add(found)
          }
        }
        const dir = target ? vars?.resolve(target, node) : undefined
        const known = dir && "words" in dir && dir.words.length === 1 ? dir.words[0] : target
        const next = staticPath(known, current)
        const moved = (bases: Iterable<string>) => {
          const outer = node.parent?.type === "redirected_statement" ? node.parent : node
          moves.push({ at: outer.endIndex, bases: [...bases] })
        }
        if (next && node.id === sure?.id) {
          candidates.clear()
          candidates.add(next)
          current = next
          visited.add(next)
          moved(candidates)
          continue
        }
        if (!next) {
          certain = false
          continue
        }
        const text = unquote(known ?? "")
        if (cmd === "pushd") stack.push(current)
        // Hordecode-own: a cd whose target exists succeeds, so `cd dir; cmd` and `cd dir && cmd` resolve paths alike.
        const sep = separator(node)
        // Behind `&&` or `||` the cd may not run at all (`false && cd a; cat ../x`), and from an uncertain folder a
        // relative target is uncertain too: both keep every candidate.
        const runs = !sep || !["&&", "||", "comment"].includes(sep)
        const located = candidates.size === 1 && candidates.has(current)
        if (runs && located && inShell(node) && !filesystemMaybeChanged && (yield* fs.isDir(next))) {
          certain = true
          candidates.clear()
          candidates.add(next)
          current = next
          visited.add(next)
          moved(candidates)
          continue
        }
        if (certain) {
          current = next
          visited.add(next)
          candidates.add(current)
          // Behind a later `;` it may also have failed; the redirect is then opened in the folder before it.
          moved(candidates)
          continue
        }
        for (const base of [...candidates]) candidates.add(path.resolve(base, text))
        current = next
        visited.add(next)
        candidates.add(current)
        moved(candidates)
      }

      // The grammar has no node for a brace word in command position, so `{rm,-rf,src}` gave no command and ran without
      // any question (upstream opencode 1.19.6 shell.ts asks per command node only). Text the parser could not read is
      // asked as a whole; an allow rule for a part of it does not cover the rest.
      if (!ps && shellKind !== "cmd" && root.hasError) {
        const text = root.text.trim()
        scan.patterns.add(text)
        scan.always.add(text)
        for (const word of text.split(/[\s;&|()]+/)) braceCommand(word, text, current)
      }

      for (const { text: raw, stmt: redirectStmt, node: redirectNode } of redirectTargets(root, ps)) {
        // Hordecode G3: a bash redirect word that names a for-loop variable or an assigned variable
        // (`f=/abs; wc -c < "$f"`, `for i in 1 2; do seq 3 > part$i.txt; done`) is checked once per
        // possible value, as file arguments are (shell-vars.ts). Upstream opencode 1.19.6 shell.ts
        // does not check redirects at all.
        const found = redirectNode ? vars?.resolve(raw, redirectNode) : undefined
        const at = redirectNode?.startIndex ?? 0
        const bases = moves.findLast((item) => item.at <= at)?.bases ?? [cwd]
        for (const cwd of new Set([...bases, ...nestedAt(at)])) {
        if (found && "unknown" in found) {
          const hit = ProtectedPath.classifyWord(raw, cwd, { ps, command: redirectStmt?.text })
          if (hit.file) scan.protected.add(hit.file)
          if (hit.unresolved) scan.unresolved.add(hit.unresolved)
          if (!confinedRelative(raw) || !insideProject(cwd, instance)) scan.unknown.add(unquote(raw))
          continue
        }
        const looped = found?.words
        for (const target of looped ?? [raw]) {
          const hit = ProtectedPath.classifyWord(target, cwd, { ps, command: redirectStmt?.text })
          if (hit.file) scan.protected.add(hit.file)
          if (hit.unresolved) scan.unresolved.add(hit.unresolved)
          // F7: a redirect destination is reliably a write. bash targets expand $VAR, ${VAR} and ~
          // (redirectPath); a target with an unresolved part asks external_directory (scan.unknown).
          // PowerShell targets resolve as its file arguments do ($env:, $HOME, ~\).
          const resolved = ps
            ? SAFE_PS_REDIRECTS.test(unquote(target))
              ? undefined
              : yield* argPath(target, cwd, true, shell)
            : redirectPath(target, cwd)
          // Hordecode G3: an unresolved relative word that cannot leave the cwd (see
          // confinedRelative) stays in the cwd; it asks external_directory only when the cwd itself is
          // outside the project. Anything else that stays unresolved still asks, with the word.
          if (!ps && !resolved && ProtectedPath.unresolvable(target)) {
            const confined = confinedRelative(target)
            if (!confined || !insideProject(cwd, instance)) scan.unknown.add(unquote(target))
          }
          for (const hit of resolved ? InstalledSkill.match(resolved) : []) scan.installed.add(hit)
          // Hordecode R11: `< .env` reads the file.
          if (resolved && looksLikeEnvFile(resolved)) scan.reads.add(resolved)
          // Hordecode R8: a redirect writes its destination, so an outside target goes through
          // external_directory like a file argument; departs from upstream shell.ts (redirects unchecked).
          if (resolved && !SAFE_REDIRECTS.test(resolved) && !insideProject(resolved, instance))
            scan.dirs.add(path.dirname(resolved))
        }
        }
        // A statement that is only a redirect (`> file`) has no command node and would ask nothing.
        const stmt = ps ? undefined : redirectStmt
        if (stmt && stmt.descendantsOfType("command").length === 0) {
          scan.patterns.add(stmt.text.trim())
          scan.always.add(stmt.text.trim())
        }
      }

      return scan
    })

    const shellEnv = Effect.fn("ShellTool.shellEnv")(function* (ctx: Tool.Context, cwd: string, interactive = false) {
      const extra = yield* plugin.trigger(
        "shell.env",
        { cwd, sessionID: ctx.sessionID, callID: ctx.callID },
        { env: {} },
      )
      const instanceCtx = yield* InstanceState.context
      const identity = yield* resolveGitIdentity(instanceCtx.worktree)
      // Only fill vars the operator hasn't already set, so an explicit
      // GIT_AUTHOR_* in the environment still wins over our floor -- and only
      // fields the repo itself resolved, so an unresolved field is left for git.
      const gitFloor: Record<string, string> = {}
      if (identity.name && !process.env["GIT_AUTHOR_NAME"]) gitFloor["GIT_AUTHOR_NAME"] = identity.name
      if (identity.email && !process.env["GIT_AUTHOR_EMAIL"]) gitFloor["GIT_AUTHOR_EMAIL"] = identity.email
      if (identity.name && !process.env["GIT_COMMITTER_NAME"]) gitFloor["GIT_COMMITTER_NAME"] = identity.name
      if (identity.email && !process.env["GIT_COMMITTER_EMAIL"]) gitFloor["GIT_COMMITTER_EMAIL"] = identity.email
      // withoutCredentials: this env goes to agent-authored commands.
      return {
        ...withoutCredentials(process.env),
        // opencode 96f17ba0f (#72433): over the parent environment, under harness and plugin values.
        ...(interactive ? {} : NON_INTERACTIVE_ENV),
        // Python ignores the console code page when stdout is a pipe and falls
        // back to the ANSI code page (GBK on zh-CN), producing mojibake. Force
        // UTF-8 for child Python processes on Windows.
        ...(process.platform === "win32" ? { PYTHONIOENCODING: "utf-8" } : {}),
        // Git authorship floor. Placed after process.env so the spread order
        // reads naturally, but it can never clobber an operator value: gitFloor
        // only ever holds keys that were absent from process.env. A plugin's
        // extra.env comes last and so can still override the floor.
        ...gitFloor,
        // Harness sessions (and the sessions they spawn) get the resolved harness paths, so the gate
        // scripts need no env prefix from the model. Fork-only: upstream v1.19.5 packages/opencode/src/tool/shell.ts
        // builds this env at :418 and :575 (plugin shell.env, process env) with no per-session additions.
        ...HarnessEnv.get(ctx.sessionID),
        // Hordecode-own: the calling session, so `horde peer send` run from this shell
        // carries a sender session and the receiver gets a reply address (peer/message.ts renderPeerEnvelope).
        HORDECODE_SESSION_ID: ctx.sessionID,
        ...extra.env,
      }
    })

    // Sandbox mode comes from the process environment and defaults to "off", which spawns exactly as before.
    const launch = Effect.fn("ShellTool.launch")(function* (input: {
      shell: string
      command: string
      cwd: string
      env: NodeJS.ProcessEnv
    }) {
      const instanceCtx = yield* InstanceState.context
      const prepared = yield* Effect.promise(async () => {
        try {
          return {
            value: await SandboxShell.shared.prepare({
              settings: SandboxShell.settings(),
              shell: input.shell,
              command: input.command,
              cwd: input.cwd,
              worktree: instanceCtx.worktree === "/" ? instanceCtx.directory : instanceCtx.worktree,
            }),
          }
        } catch (error) {
          return { error }
        }
      })
      if ("error" in prepared) throw prepared.error
      if (prepared.value.warning) yield* Effect.logWarning(prepared.value.warning)
      const wrapped = prepared.value.command
      const note = prepared.value.note
      if (!wrapped) return { note, process: cmd(input.shell, input.command, input.cwd, input.env) }
      const process_ = ChildProcess.make(wrapped.file, wrapped.args, {
        cwd: input.cwd,
        env: input.env,
        stdin: "ignore",
        detached: process.platform !== "win32",
      })
      return { note, process: process_ }
    })

    const run = Effect.fn("ShellTool.run")(function* (
      input: {
        shell: string
        command: string
        cwd: string
        env: NodeJS.ProcessEnv
        timeout: number
      },
      ctx: Tool.Context,
    ) {
      const limits = yield* trunc.limits()
      const keep = limits.maxBytes * 2
      let full = ""
      let last = ""
      const list: Chunk[] = []
      let used = 0
      let file = ""
      let sink: ReturnType<typeof createWriteStream> | undefined
      let unsaved = false
      let cut = false
      let expired = false
      let aborted = false
      let lastOutput = 0
      let background: { group?: number } | undefined
      let sandboxNote: string | undefined

      const closeSink = Effect.fnUntraced(function* () {
        const stream = sink
        if (!stream) return
        sink = undefined
        if (stream.destroyed || stream.closed) return
        yield* Effect.promise(
          () =>
            new Promise<void>((resolve) => {
              let settled = false
              const done = () => {
                if (settled) return
                settled = true
                stream.off("close", done)
                stream.off("error", done)
                stream.off("finish", done)
                resolve()
              }
              stream.once("close", done)
              stream.once("error", done)
              stream.once("finish", done)
              stream.end(done)
            }),
        ).pipe(Effect.catch(() => Effect.void))
      })

      yield* ctx.metadata({
        metadata: {
          output: "",
        },
      })

      const code: number | null = yield* Effect.scoped(
        Effect.gen(function* () {
          yield* Effect.addFinalizer(closeSink)
          const launched = yield* launch(input)
          sandboxNote = launched.note
          const handle = yield* spawner.spawn(launched.process)

          yield* Effect.forkScoped(
            Stream.runForEach(Stream.decodeText(handle.all), (chunk) => {
              const size = Buffer.byteLength(chunk, "utf-8")
              lastOutput = Date.now()
              list.push({ text: chunk, size })
              used += size
              while (used > keep && list.length > 1) {
                const item = list.shift()
                if (!item) break
                used -= item.size
                cut = true
              }

              last = preview(last + chunk)

              if (file) {
                sink?.write(chunk)
              } else {
                full += chunk
                if (Buffer.byteLength(full, "utf-8") > limits.maxBytes) {
                  return trunc.write(full).pipe(
                    Effect.andThen((next) =>
                      Effect.sync(() => {
                        file = next
                        cut = true
                        // Without a listener a full disk ends the process (opencode 1.19.6 tool/shell.ts has none).
                        sink = createWriteStream(next, { flags: "a" }).on("error", () => {
                          unsaved = true
                        })
                        full = ""
                      }),
                    ),
                    Effect.andThen(
                      ctx.metadata({
                        metadata: {
                          output: last,
                        },
                      }),
                    ),
                  )
                }
              }

              return ctx.metadata({
                metadata: {
                  output: last,
                },
              })
            }),
          )

          const abort = Effect.callback<void>((resume) => {
            if (ctx.abort.aborted) return resume(Effect.void)
            const handler = () => resume(Effect.void)
            ctx.abort.addEventListener("abort", handler, { once: true })
            return Effect.sync(() => ctx.abort.removeEventListener("abort", handler))
          })

          const timeout = Effect.sleep(`${input.timeout + 100} millis`)

          // The shell itself ended, but something it started in the background still holds the output. While that prints,
          // it is waited for as before; once it is quiet the call ends and it runs on.
          const left = CrossSpawnSpawner.leftover(handle)
          const quiet = !left
            ? Effect.never
            : Effect.gen(function* () {
                const code = yield* Deferred.await(left.exited)
                if (code === null) return yield* Effect.never
                const ended = Date.now()
                while (true) {
                  const rest = Math.max(ended, lastOutput) + BACKGROUND_QUIET_MS - Date.now()
                  if (rest <= 0) return { kind: "left" as const, code }
                  yield* Effect.sleep(`${rest} millis`)
                }
              })

          const exit = yield* Effect.raceAll([
            quiet,
            handle.exitCode.pipe(Effect.map((code) => ({ kind: "exit" as const, code }))),
            abort.pipe(Effect.map(() => ({ kind: "abort" as const, code: null }))),
            timeout.pipe(Effect.map(() => ({ kind: "timeout" as const, code: null }))),
          ])

          if (exit.kind === "abort") {
            aborted = true
            yield* handle.kill({ forceKillAfter: "3 seconds" }).pipe(Effect.orDie)
          }
          if (exit.kind === "timeout") {
            expired = true
            yield* handle.kill({ forceKillAfter: "3 seconds" }).pipe(Effect.orDie)
          }

          if (exit.kind === "left") {
            background = { group: groupAlive(handle.pid) ? handle.pid : undefined }
            left?.release()
          }

          return exit.kind === "exit" || exit.kind === "left" ? exit.code : null
        }),
      ).pipe(Effect.orDie)

      const meta: string[] = []
      if (sandboxNote) meta.push(sandboxNote)
      if (expired) {
        meta.push(
          `shell tool terminated command after exceeding timeout ${input.timeout} ms. If this command is expected to take longer and is not waiting for interactive input, retry with a larger timeout value in milliseconds.`,
        )
      }
      if (aborted) meta.push("User aborted the command")
      if (background)
        meta.push(
          `The shell ended, but a process it started in the background still runs; output it prints from now on is lost. Redirect its output to a file to read it later, or use \`wait\` to wait for it.${
            background.group ? ` To stop it: kill -- -${background.group}` : ""
          }`,
        )
      // opencode 2.5.0 packages/core/src/shell/result.ts:59 notice
      if (!aborted && !expired && typeof code === "number" && code !== 0) {
        meta.push(`Exit code: ${code}`)
      }
      if (aborted || expired) meta.push(`Exit code: ${typeof code === "number" ? code : "unknown"}`)
      const raw = list.map((item) => item.text).join("")
      const end = headTail(raw, limits.maxLines, limits.maxBytes)
      if (end.cut) cut = true
      if (!file && end.cut) {
        file = yield* trunc.write(raw)
      }

      // Follows MiMo 0.1.12 tool/bash.ts:808-844
      // Skipped once output spills to the truncation file, so the archive stays raw.
      const cleaned =
        !file && Flag.HORDECODE_EXPERIMENTAL_TOKEN_EFFICIENCY
          ? clean(end.head, { command: input.command })
          : null
      if (cleaned && cleaned.bytesOut < cleaned.bytesIn) {
        log.info("shell output cleaned", {
          bytesIn: cleaned.bytesIn,
          bytesOut: cleaned.bytesOut,
          saved: cleaned.bytesIn - cleaned.bytesOut,
        })
      }

      const heuristic =
        !file &&
        Flag.HORDECODE_EXPERIMENTAL_TOKEN_EFFICIENCY &&
        Flag.HORDECODE_EXPERIMENTAL_TOKEN_EFFICIENCY_HEURISTIC
          ? cleanHeuristic(cleaned?.text ?? end.head, { command: input.command })
          : null
      if (heuristic && heuristic.bytesOut < heuristic.bytesIn) {
        log.info("shell output heuristic cleaned", {
          shape: heuristic.shape,
          bytesIn: heuristic.bytesIn,
          bytesOut: heuristic.bytesOut,
          saved: heuristic.bytesIn - heuristic.bytesOut,
        })
      }

      let output = end.cut
        ? `${end.head}\n\n...output truncated...${file ? `\n\n${unsaved ? "Only a part of the output could be saved (write error) to" : "Full output saved to"}: ${file}` : ""}\n\n${end.tail}`
        : heuristic?.text ?? cleaned?.text ?? end.head
      if (!output) output = "(no output)"

      if (meta.length > 0) {
        output += "\n\n<shell_metadata>\n" + meta.join("\n") + "\n</shell_metadata>"
      }
      return {
        title: input.command,
        metadata: {
          output: last || preview(output),
          exit: code,
          truncated: cut,
          ...(cut && file ? { outputPath: file } : {}),
        },
        output,
      }
    })

    return () =>
      Effect.gen(function* () {
        const cfg = yield* config.get()
        // K5: `shell` is an executable path. Ask mayRunFrom about the source that set
        // it; a denied source falls back to the product default shell.
        const shellSource = cfg.code_origins?.shellSource
        if (!Config.sourceMayRun(shellSource) && shellSource !== undefined) TrustGate.warnDenied(shellSource)
        const configured = Config.sourceMayRun(shellSource) ? cfg.shell : undefined
        const shell = Shell.acceptable(configured)
        const name = Shell.name(shell)
        const limits = yield* trunc.limits()
        const prompt = ShellPrompt.render(name, process.platform, limits, defaultTimeoutMs)
        yield* Effect.logInfo("shell tool using shell", { shell })

        return {
          description: prompt.description,
          parameters: prompt.parameters,
          execute: (params: Parameters, ctx: Tool.Context) =>
            Effect.gen(function* () {
              const instanceCtx = yield* InstanceState.context
              // Session cwd (change_directory) is the base directory; MiMo Code 0.1.11 tool/bash.ts:841.
              const base = SessionCwd.get(ctx.sessionID, instanceCtx.directory)
              const cwd = params.workdir ? yield* resolvePath(params.workdir, base, shell) : base
              if (params.timeout !== undefined && params.timeout < 0) {
                throw new Error(`Invalid timeout value: ${params.timeout}. Timeout must be a positive number.`)
              }
              const timeout = params.timeout ?? defaultTimeoutMs
              const ps = Shell.ps(shell)
              let denied: string[] = []
              // Hordecode-own (TOCTOU guard): filled only when a permission question is really shown.
              let scriptSnapshot: ReturnType<typeof ShellScriptGuard.snapshot> | undefined
              yield* Effect.scoped(
                Effect.gen(function* () {
                  const tree = yield* Effect.acquireRelease(parse(params.command, ps), (tree) =>
                    Effect.sync(() => tree.delete()),
                  )
                  const scan = yield* collect(tree.rootNode, cwd, ps, shell, instanceCtx)
                  // The same command in plain spelling has to pass the same checks (shell-respell.ts).
                  const bash = !ps && ShellID.toKind(Shell.name(shell)) !== "cmd"
                  const parsed = (text: string) =>
                    Effect.acquireRelease(parse(text, ps), (item) => Effect.sync(() => item.delete()))
                  const joined = bash ? joinLines(tree.rootNode) : undefined
                  const whole = joined === undefined ? tree : yield* parsed(joined)
                  const plain = bash ? (respell(whole.rootNode) ?? joined) : undefined
                  let plainRoot: Node | undefined
                  if (plain !== undefined) {
                    plainRoot = (yield* parsed(plain)).rootNode
                    const other = yield* collect(plainRoot, cwd, ps, shell, instanceCtx)
                    // The trust gate judges the command that runs: it took the backslash in `r\m` for a path separator.
                    scan.denied.clear()
                    // A word the plain spelling resolves is no longer unknown; the rest is in both.
                    scan.unknown.clear()
                    mergeScan(scan, other)
                  }
                  // Hordecode-own: never signal the running Hordecode process or one of its parents.
                  if (scan.selfKill.size > 0) throw new Error(ShellSelfKill.message(Array.from(scan.selfKill)))
                  // Hordecode-own (TOCTOU guard): record script files only if a question is really shown; no question, no hashing.
                  ctx.onQuestionShown?.(() => {
                    scriptSnapshot ??= ShellScriptGuard.snapshot(scan.scripts)
                  })
                  denied = Array.from(scan.denied)
                  if (denied.length > 0) return
                  if (!containsRealPath(cwd, instanceCtx)) scan.dirs.add(realpathBestEffort(cwd)) // Hordecode R7: real workdir
                  yield* ProtectedPath.assert(ctx, scan.protected, scan.unresolved, params.command)
                  // Hordecode-own: a peer-triggered command may not name a credential, key or env file.
                  if (PeerSecrets.commandNamesSecret(params.command) && isPeerOrigin(ctx.sessionID, ctx.messageID))
                    throw new Error(PeerSecrets.REFUSAL)
                  // F7: hard deny before the bash/askDelete prompt can offer an allow.
                  yield* InstalledSkill.assert(ctx, scan.installed)
                  // Hordecode-own: host-state commands always reach a human (forced ask, once or reject).
                  if (scan.host.size > 0) {
                    // An explicit bash deny (`*systemctl*: deny`) still blocks before a human is asked.
                    if (ctx.denied) yield* ctx.denied({ permission: ShellID.ToolID, patterns: Array.from(scan.patterns) })
                    const patterns = Array.from(scan.host)
                    yield* ctx.ask({
                      permission: "bash_host_state",
                      patterns,
                      always: [],
                      metadata: { command: params.command, host: patterns },
                    })
                  }
                  // Delete-containing commands are authorized by askDelete alone --
                  // the delete UI shows the full command (including any external
                  // paths it touches), so a separate bash/external_directory
                  // prompt would just be a second confirmation of the same thing.
                  // Two bypasses fall back to the regular ask (where a `bash: deny`
                  // rule still blocks): the instance's auto-approve-delete state
                  // trusts every delete (defaults to false when absent), and
                  // `tmpOnlyDelete` trusts one whose every target is provably inside
                  // a temp root -- scratch space holds no durable user work, and that
                  // check fails closed on anything it cannot resolve.
                  const skipDeleteAsk =
                    scan.deletes.size === 0 ||
                    (ctx.autoApproveDelete ? yield* ctx.autoApproveDelete() : false) ||
                    (!scan.handedDelete &&
                      (yield* tmpOnlyDelete(tree.rootNode, cwd, ps, shell, instanceCtx)) &&
                      (!plainRoot || (yield* tmpOnlyDelete(plainRoot, cwd, ps, shell, instanceCtx))))
                  if (!skipDeleteAsk) {
                    // askDelete replaces the regular bash and external_directory asks, so explicit deny rules are evaluated here first.
                    // MiMo Code 0.1.11 tool/bash.ts:871-878 goes straight to askDelete; upstream v1.19.3 shell.ts:284 has no delete ask.
                    if (ctx.denied) {
                      yield* ctx.denied({ permission: ShellID.ToolID, patterns: Array.from(scan.patterns) })
                      // The same holds for an explicit external_directory deny on the outside directories the scan found.
                      if (scan.dirs.size > 0)
                        yield* ctx.denied({ permission: "external_directory", patterns: dirGlobs(Array.from(scan.dirs)) })
                    }
                    yield* askDelete(ctx, scan, params.command)
                  } else {
                    // The delete question above shows the whole command, so a force push is asked once.
                    if (scan.publish.size > 0) {
                      if (ctx.denied)
                        yield* ctx.denied({ permission: ShellID.ToolID, patterns: Array.from(scan.patterns) })
                      const patterns = Array.from(scan.publish)
                      yield* ctx.ask({
                        permission: ShellPublish.PERMISSION,
                        patterns,
                        always: patterns.map((text) => BashArity.prefix(text.split(/\s+/)).join(" ") + " *"),
                        metadata: { command: params.command, publish: patterns },
                      })
                    }
                    yield* ask(ctx, scan, params, instanceCtx.worktree)
                  }
                }),
              )

              if (denied.length > 0) {
                for (const origin of denied) TrustGate.warnDenied(origin)
                const message = `command not run: ${denied.join(", ")} is outside every trusted root. Run with --trust in that project to allow it.`
                yield* Effect.logWarning("shell command denied by trust gate", { commands: denied })
                return {
                  title: params.description ?? params.command,
                  metadata: { output: message, exit: 1, truncated: false },
                  output: message,
                }
              }

              // FORK_DELTA: opencode v1.19.5 packages/opencode/src/tool/shell.ts:631 (before `return yield* run(`)
              if (ctx.extra?.["authorizeOnly"] === true)
                return { title: params.description ?? params.command, metadata: { output: "", exit: 0, truncated: false }, output: "" }

              // Hordecode-own (TOCTOU guard): a script file changed after the permission question is not run.
              if (scriptSnapshot !== undefined) {
                const changed = ShellScriptGuard.verify(scriptSnapshot)
                if (changed) throw new Error(ShellScriptGuard.message(changed))
              }

              // Interactive mode: hand the terminal to the user for direct
              // interaction (password input, y/N confirmation, SSH passphrase).
              // The request is parked in BashInteractive until a client replies.
              if (params.interactive) {
                const env = yield* shellEnv(ctx, cwd, true)
                const description = params.description ?? params.command
                yield* ctx.metadata({
                  metadata: {
                    output: "(waiting for user interaction...)",
                    description,
                  },
                })
                const interactiveResult = yield* Effect.tryPromise(() =>
                  BashInteractive.request({
                    command: params.command,
                    cwd,
                    env: env as Record<string, string>,
                    description,
                  }),
                ).pipe(Effect.orDie)
                return {
                  title: description,
                  metadata: {
                    output: interactiveResult.output || "(interactive command completed)",
                    exit: interactiveResult.exitCode,
                    truncated: false,
                  },
                  output:
                    interactiveResult.output ||
                    `(interactive command completed with exit code ${interactiveResult.exitCode})`,
                }
              }

              const execution = run(
                {
                  shell,
                  command: params.command,
                  cwd,
                  env: yield* shellEnv(ctx, cwd),
                  timeout,
                },
                ctx,
              )
              // Hordecode-own; extends the file-tool memory lock to shell.
              // A command that names the memory root, or runs inside it, excludes every memory file write
              // (file tools hold the root lock shared); other commands take no lock.
              if (!commandTouchesMemory(params.command, cwd)) return yield* execution
              return yield* flock.withExclusiveLock(execution, memoryRootLockKey(), undefined, MEMORY_LOCK_TIMEOUT_MS).pipe(
                Effect.catchTag("LockTimeoutError", (e) =>
                  Effect.die(new RecoverableError(memoryLockMessage("shell", Global.Path.memory, e))),
                ),
                Effect.catchTag("LockCompromisedError", (e) =>
                  Effect.die(new RecoverableError(memoryLockMessage("shell", Global.Path.memory, e))),
                ),
              )
            }),
        }
      })
  }),
)
