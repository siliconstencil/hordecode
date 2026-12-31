// Hordecode-own (TOCTOU guard): a script file shown to the user in a shell permission question
// must still be the same file when the command spawns. Records realpath and sha256 at question time
// (size and mtime above 1 MB) and compares them right before the spawn. A file that was missing at
// question time must still be missing. Only the script itself counts, not the arguments it gets.
import { fileURLToPath } from "node:url"
import { createHash } from "node:crypto"
import { lstatSync, readFileSync, realpathSync, statSync } from "node:fs"
import path from "node:path"

export const MAX_BYTES = 1024 * 1024

export type FileSnapshot = {
  path: string
  realpath: string
  size: number
  mtimeNs: bigint
  /** Empty above MAX_BYTES: size and mtime are compared instead. */
  sha256: string
}
type Missing = { path: string; missing: true }

const WRAPPERS = new Set(["sudo", "doas", "env", "command", "builtin", "exec", "nohup", "time", "nice", "stdbuf", "setsid"])
const WRAPPER_VALUES: Record<string, ReadonlySet<string>> = {
  sudo: new Set(["-u", "-g", "-h", "-p", "-C", "-D", "-R", "-r", "-t", "-U", "-T", "--user", "--group", "--host", "--prompt", "--close-from", "--chdir", "--chroot", "--role", "--type", "--other-user", "--command-timeout"]),
  doas: new Set(["-u", "-C"]),
  env: new Set(["-u", "--unset", "-C", "--chdir", "-S", "--split-string"]),
  nice: new Set(["-n", "--adjustment"]),
  timeout: new Set(["-k", "--kill-after", "-s", "--signal"]),
}
const SHELLS = new Set(["sh", "bash", "dash", "zsh", "ksh", "fish", "csh", "tcsh"])
const INTERPRETERS = new Set([
  ...SHELLS,
  "python", "python2", "python3", "node", "deno", "bun", "perl", "ruby", "php", "lua", "luajit", "pwsh", "powershell",
  "tsx", "ts-node",
  "source", ".",
])
const SCRIPT_EXT = /\.(sh|bash|zsh|ksh|py|js|mjs|cjs|ts|rb|pl|php|lua|ps1)$/i
// Generic interpreter options whose value is not a file to guard.
const VALUE_OPTS = new Set(["-o", "+o", "-O", "-W", "--input-type", "-u", "--user"])
// Node/bun/tsx/ts-node preload-style options: their value is a local module/file when path-like.
const PRELOAD_OPTS = new Set(["-r", "--require", "--import", "--loader", "--experimental-loader", "--preload"])
const NODE_LIKE = new Set(["node", "bun", "deno", "tsx", "ts-node"])

const stripQuotes = (word: string) => word.replace(/^(["'])(.*)\1$/, "$2")
const base = (word: string) => (word.split(/[\\/]/).pop() ?? "").toLowerCase().replace(/\.(exe|cmd)$/, "")
const localPath = (word: string) => {
  if (!word.startsWith("file://")) return word
  try {
    return fileURLToPath(word)
  } catch {
    return word
  }
}
const isPathLike = (word: string) => word.startsWith("./") || word.startsWith("../") || word.startsWith("/") || word.startsWith("file://")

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

/** Absolute candidate script paths named by a command token list, resolved against cwd. Existing files are filtered at snapshot time. */
export function scriptOperands(tokens: readonly string[], cwd: string): string[] {
  const words = unwrap([...tokens])
  if (!words.length) return []
  const headWord = words[0]!
  const head = base(headWord)
  const out: string[] = []
  const add = (word: string) => {
    if (!word || word === "-" || word.startsWith("-") || word.startsWith("~") || /[$`]/.test(word)) return
    const resolved = path.resolve(cwd, word)
    if (!out.includes(resolved)) out.push(resolved)
  }
  if ((headWord.includes("/") || SCRIPT_EXT.test(headWord)) && !INTERPRETERS.has(head)) add(headWord)
  if (!INTERPRETERS.has(head)) return out
  const args = words.slice(1)
  if (head === "source" || head === ".") {
    if (args[0]) add(args[0])
    return out
  }
  // `bun run x.ts` and `deno run x.ts` name the script after a subcommand.
  const subcommand = head === "bun" || head === "deno"
  const shell = SHELLS.has(head)
  const preload = NODE_LIKE.has(head)
  for (let i = 0; i < args.length; i++) {
    const word = args[i]!
    if (word === "--") {
      if (args[i + 1]) add(args[i + 1]!)
      break
    }
    if (word.startsWith("-") && word !== "-") {
      const flags = word.replace(/^--?/, "")
      if (shell && /^[a-zA-Z]*c[a-zA-Z]*$/.test(flags)) return out
      if (!shell && (word === "-c" || word === "-e" || word === "--eval" || word === "-p" || word === "--print" || word === "-m")) return out
      // php -r is code; ruby -r is a library require; python/perl -r is not a guarded script file.
      // For node-like runtimes -r is a preload module and is handled below.
      // deno -r reloads its cache and takes no value.
      if (head === "deno" && word === "-r") continue
      if (!shell && word === "-r" && !preload) return out

      const eq = word.indexOf("=")
      const name = eq > 0 ? word.slice(0, eq) : word
      const inline = eq > 0 ? word.slice(eq + 1) : undefined
      if (preload && PRELOAD_OPTS.has(name)) {
        const val = inline ?? args[++i]
        if (val && isPathLike(val)) add(localPath(val))
        continue
      }
      if (VALUE_OPTS.has(word) || VALUE_OPTS.has(name)) {
        if (inline === undefined) i++
        continue
      }
      continue
    }
    if (subcommand && ["run", "test"].includes(word)) continue
    add(word)
    break
  }
  return out
}

function read(file: string): FileSnapshot | undefined {
  const realpath = realpathSync(file)
  const stat = statSync(realpath, { bigint: true })
  if (!stat.isFile()) return undefined
  const sha256 =
    stat.size > BigInt(MAX_BYTES) ? "" : createHash("sha256").update(readFileSync(realpath)).digest("hex")
  return { path: file, realpath, size: Number(stat.size), mtimeNs: stat.mtimeNs, sha256 }
}

const missing = (file: string) => lstatSync(file, { throwIfNoEntry: false }) === undefined

export function snapshot(paths: Iterable<string>): Array<FileSnapshot | Missing> {
  const out: Array<FileSnapshot | Missing> = []
  for (const item of new Set(paths)) {
    try {
      if (missing(item)) {
        out.push({ path: item, missing: true })
        continue
      }
      const file = read(item)
      if (file) out.push(file)
    } catch {
      // Unreadable at question time: nothing to compare later.
    }
  }
  return out
}

/** The first recorded path that changed, or undefined when every recorded file is unchanged. */
export function verify(snap: ReadonlyArray<FileSnapshot | Missing>): string | undefined {
  for (const item of snap) {
    try {
      if ("missing" in item) {
        if (!missing(item.path)) return item.path
        continue
      }
      const now = read(item.path)
      if (!now || now.realpath !== item.realpath || now.sha256 !== item.sha256) return item.path
      if (!item.sha256 && (now.size !== item.size || now.mtimeNs !== item.mtimeNs)) return item.path
    } catch {
      return item.path
    }
  }
  return undefined
}

export const message = (file: string) =>
  `command not run: the script file changed after the permission question: ${file}. Ask again to approve the current file.`

export * as ShellScriptGuard from "./shell-script-guard"
