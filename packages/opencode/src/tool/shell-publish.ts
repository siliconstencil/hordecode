// Hordecode-own (consent boundary): commands whose effect leaves this machine under the user's name, or reaches another
// conversation, and cannot be taken back by the project's own means. Asked as `bash_publish`, an explicit ask
// (core/src/permission/forced-ask.ts): `"*": "allow"` and auto-approve do not answer it. opencode 1.19.6 and MiMo 0.1.12
// have no such class. This list names known tools; an upload through curl or an MCP server is not recognized here.
export const PERMISSION = "bash_publish"

const PACKAGE = new Set(["npm", "pnpm", "yarn", "bun"])
const PACKAGE_WRITES = new Set(["publish", "unpublish", "deprecate", "dist-tag"])
const GH_WRITES: Record<string, ReadonlySet<string>> = {
  pr: new Set(["create", "merge", "comment", "review", "close", "reopen", "edit", "ready"]),
  issue: new Set(["create", "comment", "close", "reopen", "edit", "delete", "transfer"]),
  release: new Set(["create", "upload", "edit", "delete"]),
  repo: new Set(["create", "delete", "edit", "rename", "archive", "sync"]),
  gist: new Set(["create", "edit", "delete"]),
  workflow: new Set(["run", "enable", "disable"]),
  secret: new Set(["set", "delete"]),
}
const OTHER: Record<string, ReadonlySet<string>> = {
  cargo: new Set(["publish", "yank"]),
  twine: new Set(["upload"]),
  gem: new Set(["push", "yank"]),
  docker: new Set(["push"]),
  podman: new Set(["push"]),
}
// Options in front of the subcommand that take the next word.
const VALUE_OPTS = new Set([
  ...["-C", "-c", "--git-dir", "--work-tree", "--namespace", "--exec-path", "--config-env"],
  ...["-R", "--repo", "--prefix", "--cwd", "--registry", "--filter", "-F", "-w", "--workspace", "--config", "--context"],
])
const DRY = new Set(["--dry-run", "-n"])

const unquote = (word: string) => word.replace(/^(["'])(.*)\1$/, "$2")

export function isPublish(input: string[]): boolean {
  let words = input.map(unquote)
  while (words.length && (/^(sudo|doas|command)$/.test(words[0]) || /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[0])))
    words = words.slice(1)
  const head = (words[0]?.split(/[\\/]/).pop() ?? "").toLowerCase().replace(/\.(exe|cmd)$/, "")
  let at = 1
  while (at < words.length && words[at].startsWith("-")) at += VALUE_OPTS.has(words[at]) ? 2 : 1
  const sub = words[at] ?? ""
  const args = words.slice(at + 1)
  if (args.includes("--help") || args.includes("-h")) return false
  if (head === "git") return sub === "push" && !args.some((arg) => DRY.has(arg))
  if (PACKAGE.has(head)) {
    if (head === "yarn" && sub === "npm") return PACKAGE_WRITES.has(args[0] ?? "") && !args.includes("--dry-run")
    if (sub === "dist-tag") return args[0] !== "ls" && args.length > 0
    return PACKAGE_WRITES.has(sub) && !args.includes("--dry-run")
  }
  if (head === "gh") {
    if (sub !== "api") return GH_WRITES[sub]?.has(args.find((arg) => !arg.startsWith("-")) ?? "") ?? false
    const method = args.flatMap((arg, i) =>
      arg === "-X" || arg === "--method" ? [args[i + 1] ?? ""] : /^(-X|--method=)./.test(arg) ? [arg.replace(/^(-X|--method=)/, "")] : [],
    )[0]
    if (method) return method.toUpperCase() !== "GET"
    return args.some((arg) => /^(-f|-F|--field|--raw-field|--input)($|=|[^-])/.test(arg)) && !args.includes("graphql")
  }
  if (head === "horde" || head === "hordecode") {
    if (sub === "peer") return args[0] === "send"
    return sub === "run" && args.some((arg) => /^(-s|-c|--session|--continue)($|=)/.test(arg))
  }
  return OTHER[head]?.has(sub) ?? false
}

export * as ShellPublish from "./shell-publish"
