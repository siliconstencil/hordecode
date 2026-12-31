// Hordecode-own: finds a model's pinned files on this machine and downloads only what is missing or does not match.
// Follows the huggingface_hub cache rule that a file is identified by its hash (sha256 for LFS files, the git blob
// sha1 for the others), which transformers.js 4.2 does not check.
import { createHash } from "node:crypto"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { Global } from "@opencode-ai/core/global"
import { Log } from "@opencode-ai/core/util"

const log = Log.create({ service: "memory.model" })

export type ModelFile = { name: string; bytes: number; sha256?: string; gitSha1?: string }
export type ModelSpec = { repo: string; revision: string; files: ModelFile[] }
// Runs a download while no other process runs the same one.
export type Lock = <T>(body: () => Promise<T>) => Promise<T>

export const ATTEMPTS = 2
const DOWNLOAD_MS = 10 * 60 * 1000

let notice: ((message: string) => void) | undefined
// The app shows these to the user; the log carries them either way.
export function setModelNotice(next?: (message: string) => void) {
  notice = next
}
const note = (message: string) => {
  log.info(message)
  notice?.(message)
}

const size = (bytes: number) => (bytes < 1e6 ? `${Math.ceil(bytes / 1e3)} KB` : `${Math.round(bytes / 1e6)} MB`)

const digestOf = async (file: string, expected: ModelFile) => {
  const hash = createHash(expected.sha256 ? "sha256" : "sha1")
  if (!expected.sha256) hash.update(`blob ${expected.bytes}\0`)
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk as Buffer)
  return hash.digest("hex")
}

const stat = (file: string) => fs.promises.stat(file).catch(() => undefined)

const matches = async (file: string, expected: ModelFile) => {
  if ((await stat(file))?.size !== expected.bytes) return false
  return (await digestOf(file, expected)) === (expected.sha256 ?? expected.gitSha1)
}

// A hash of hundreds of megabytes is taken once: the marker holds while size and modification time stay the same.
const verified = async (file: string, expected: ModelFile) => {
  const info = await stat(file)
  if (info?.size !== expected.bytes) return false
  const stamp = `${expected.sha256 ?? expected.gitSha1} ${info.size} ${info.mtimeMs}`
  if ((await fs.promises.readFile(`${file}.ok`, "utf8").catch(() => "")) === stamp) return true
  if (!(await matches(file, expected))) return false
  await fs.promises.writeFile(`${file}.ok`, stamp).catch(() => {})
  return true
}

// Where the loader or another tool may already keep the same file.
export async function otherCopies(spec: ModelSpec, file: ModelFile) {
  const hub =
    process.env.HF_HUB_CACHE ??
    path.join(process.env.HF_HOME ?? path.join(os.homedir(), ".cache", "huggingface"), "hub")
  const snapshots = path.join(hub, `models--${spec.repo.replaceAll("/", "--")}`, "snapshots")
  const revisions = await fs.promises.readdir(snapshots).catch(() => [] as string[])
  return [
    path.join(Global.Path.models, spec.repo, file.name),
    // The default cache of the transformers package beside the binary.
    path.join(path.dirname(process.execPath), "vendor/node_modules/@huggingface/transformers/.cache", spec.repo, file.name),
    ...revisions.map((revision) => path.join(snapshots, revision, file.name)),
  ]
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM"
  }
}

const removeStale = async (target: string) => {
  const prefix = `${path.basename(target)}.partial-`
  for (const name of await fs.promises.readdir(path.dirname(target)).catch(() => [] as string[]))
    if (name.startsWith(prefix) && !alive(Number(name.slice(prefix.length))))
      await fs.promises.rm(path.join(path.dirname(target), name), { force: true })
}

const link = async (from: string, target: string) => {
  const partial = `${target}.partial-${process.pid}`
  await fs.promises.rm(partial, { force: true })
  // Windows needs a privilege for symlinks; a copy does the same job there.
  await fs.promises.symlink(from, partial).catch(() => fs.promises.copyFile(from, partial))
  await fs.promises.rename(partial, target)
}

const download = async (url: string, target: string, file: ModelFile, timeoutMs: number) => {
  const partial = `${target}.partial-${process.pid}`
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) })
    if (!response.ok || !response.body) throw new Error(`download failed with status ${response.status}: ${url}`)
    const out = await fs.promises.open(partial, "w")
    try {
      for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) await out.write(chunk)
    } finally {
      await out.close()
    }
    if (!(await matches(partial, file))) throw new Error(`checksum mismatch: ${url}`)
    await fs.promises.rename(partial, target)
  } finally {
    await fs.promises.rm(partial, { force: true })
  }
}

export async function ensureModel(
  spec: ModelSpec,
  options: {
    dir: string
    baseUrl?: string
    timeoutMs?: number
    others?: (file: ModelFile) => string[] | Promise<string[]>
    // Called before the first request, so a caller can stop waiting.
    onDownload?: () => void
  },
) {
  for (const file of spec.files) {
    const target = path.join(options.dir, file.name)
    if (await verified(target, file)) continue
    await fs.promises.mkdir(path.dirname(target), { recursive: true })
    await removeStale(target)
    const copies = await (options.others ?? ((f: ModelFile) => otherCopies(spec, f)))(file)
    let found: string | undefined
    for (const copy of copies) {
      if (path.resolve(copy) === path.resolve(target) || !(await matches(copy, file))) continue
      found = copy
      break
    }
    if (found) {
      log.info("memory model file found on this system", { file: file.name, path: found })
      await link(found, target)
      continue
    }
    options.onDownload?.()
    const url = `${options.baseUrl ?? `https://huggingface.co/${spec.repo}`}/resolve/${spec.revision}/${file.name}`
    note(`Downloading memory model ${spec.repo}: ${file.name} (${size(file.bytes)})`)
    for (let attempt = 1; ; attempt++) {
      try {
        await download(url, target, file, options.timeoutMs ?? DOWNLOAD_MS)
        break
      } catch (error) {
        log.warn("memory model download attempt failed", { file: file.name, attempt, of: ATTEMPTS, error: String(error) })
        if (attempt < ATTEMPTS) continue
        note(`Memory model download failed after ${ATTEMPTS} attempts: ${spec.repo} ${file.name}. ${String(error)}`)
        throw error
      }
    }
  }
}
