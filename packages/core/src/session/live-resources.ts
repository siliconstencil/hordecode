// The checkpoint writer's "### Live resources" section asks for the
import { safeGitArgs } from "../git-safe"
// branch and the uncommitted files, but the writer has no shell (tools are
// read/write/edit/apply_patch/glob/grep/task) and the memory guard refuses .git reads. In 30
// days of real use that gap cost 70 failed writer tool calls (61 bash git
// calls, 8 .git reads, 1 sed). The runtime collects the two facts once per
// writer call and hands them over. MiMo 0.1.12 checkpoint-writer.txt asks for
// the same section with the same bash-free tool list and passes nothing; this
// is the departure. Cost: two git processes per writer call, bounded by
// LIVE_RESOURCES_TIMEOUT_MS, and at most LIVE_RESOURCES_MAX_FILES status lines
// in the prompt.

export const LIVE_RESOURCES_TIMEOUT_MS = 2000
export const LIVE_RESOURCES_MAX_FILES = 30

export type LiveResources = { isRepo: boolean; branch: string; status: string }

type Child = { exited: Promise<number>; stdout: ReadableStream<Uint8Array>; kill: () => void }
type Spawn = (cmd: string[], opts: { cwd: string; stdout: "pipe"; stderr: "ignore" }) => Child

const none: LiveResources = { isRepo: false, branch: "", status: "" }

/** Branch and porcelain status of `cwd`. A missing git, an error or the time bound yields "not a repository". */
export async function collectLiveResources(input: {
  cwd: string
  timeoutMs?: number
  spawn?: Spawn
}): Promise<LiveResources> {
  const spawn = input.spawn ?? ((cmd, opts) => Bun.spawn(cmd, opts) as unknown as Child)
  const children: Child[] = []
  let timer: ReturnType<typeof setTimeout> | undefined
  const opts = { cwd: input.cwd, stdout: "pipe" as const, stderr: "ignore" as const }
  const output = async (cmd: string[]) => {
    // Hordecode R6: safe git config (no repo fsmonitor/hooks); departs from upstream plain git spawn.
    const child = spawn(["git", ...safeGitArgs(cmd.slice(1))], opts)
    children.push(child)
    const text = await new Response(child.stdout).text()
    return (await child.exited) === 0 ? text : undefined
  }
  const run = async (): Promise<LiveResources> => {
    const branch = await output(["git", "rev-parse", "--abbrev-ref", "HEAD"])
    if (branch === undefined) return none
    const status = await output(["git", "status", "--porcelain"])
    return { isRepo: true, branch: branch.trim(), status: status ?? "" }
  }
  try {
    const timeout = new Promise<LiveResources>((resolve) => {
      timer = setTimeout(() => resolve(none), input.timeoutMs ?? LIVE_RESOURCES_TIMEOUT_MS)
    })
    return await Promise.race([run().catch(() => none), timeout])
  } finally {
    if (timer !== undefined) clearTimeout(timer)
    for (const child of children) {
      try {
        child.kill()
      } catch {
        // already exited
      }
    }
  }
}

/** The LIVE_RESOURCES block of the writer prompt. */
export function formatLiveResources(live: LiveResources): string {
  const head = "LIVE_RESOURCES (collected by the runtime when this writer call started):"
  if (!live.isRepo) return `${head}\nworking directory: not a git repository`
  const lines = live.status
    .replace(/\r\n/g, "\n")
    .split("\n")
    .filter((line) => line.trim().length > 0)
  const shown = lines.slice(0, LIVE_RESOURCES_MAX_FILES)
  const files =
    lines.length === 0
      ? "uncommitted: none"
      : [
          `uncommitted (git status --porcelain${lines.length > shown.length ? `, first ${shown.length} of ${lines.length}` : ""}):`,
          ...shown,
        ].join("\n")
  return `${head}\nbranch: ${live.branch}\n${files}`
}

export * as LiveResourcesProbe from "./live-resources"
