// Hordecode-own (opt-in, memory.rerank): local cross-encoder rerank of the top memory hits.
// MiMo 0.1.12 packages/opencode/src/memory/service.ts:52 has no rerank step.
// Model: BAAI/bge-reranker-base (MIT), int8 ONNX export by Xenova (docs/licenses/bge-reranker-base.md).
import fs from "node:fs"
import path from "node:path"
import { Global } from "@opencode-ai/core/global"
import { Log } from "@opencode-ai/core/util"
import { matchStart } from "../window"
import { ensureModel, type ModelFile, type Lock } from "./model-files"
import { modelHost } from "./model-host"

const log = Log.create({ service: "memory.rerank" })

export const RERANK_MODEL = "Xenova/bge-reranker-base"
const REVISION = "280bcc27a84e0b898c251e06fddb25171bd9b101"
const FILES: ModelFile[] = [
  {
    name: "onnx/model_quantized.onnx",
    bytes: 279_301_077,
    sha256: "dd98f3e67837d23210a6b7550c08cced4f61845b940ac45be3565840a10f3244",
  },
  {
    name: "tokenizer.json",
    bytes: 17_098_079,
    sha256: "48564c5c7d3fa64d85d95e65414a542385f88b0f128fd8d4163fd7a57f2be05c",
  },
]
// The loader needs these two; they are written here instead of downloaded, as in the measured setup.
const CONFIGS = {
  "config.json": {
    model_type: "xlm-roberta",
    architectures: ["XLMRobertaForSequenceClassification"],
    num_labels: 1,
    id2label: { "0": "LABEL_0" },
    label2id: { LABEL_0: 0 },
    max_position_embeddings: 514,
    pad_token_id: 1,
    bos_token_id: 0,
    eos_token_id: 2,
  },
  "tokenizer_config.json": {
    tokenizer_class: "XLMRobertaTokenizer",
    model_max_length: 512,
    bos_token: "<s>",
    eos_token: "</s>",
    sep_token: "</s>",
    cls_token: "<s>",
    pad_token: "<pad>",
    unk_token: "<unk>",
    mask_token: "<mask>",
  },
}

const TOP = 10
// Passage: the note's head plus the window that matches the query. Kept short because the JS tokenizer and the
// int8 model cost about linear time per character (400-character passages miss the 1 s search budget).
const HEAD = 80
const WINDOW = 150
const QUERY_CHARS = 300
// Scoring ten hits measured p50 0.35 s, p95 0.53 s, max 0.98 s on a loaded 16-thread machine, and a first search
// that loads the model 1.0-1.5 s: the cap stays clear of both and only cuts off a stalled or far slower machine.
const CAP_MS = 2_000
const IDLE_MS = 5 * 60 * 1000
// Same ceiling as the embedding model load (service.ts), so a hung download does not stay "loading" forever.

export type RerankState = "disabled" | "idle" | "loading" | "ready" | "unavailable"
export type Scorer = {
  score: (query: string, passages: string[]) => Promise<number[]>
  dispose: () => Promise<unknown>
}
type Loader = (dir: string) => Promise<Scorer>
export type { Lock }

// The full-text snippet is not used: it exists only for keyword hits, and in its place it ranked long notes worse
// than this window (which also covers hits found by the vector lane).
export function rerankPassage(body: string, query: string) {
  if (body.length <= HEAD + WINDOW) return body
  const at = matchStart(body, query, WINDOW)
  if (at < 0 || at + WINDOW <= HEAD + WINDOW) return body.slice(0, HEAD + WINDOW)
  return body.slice(0, HEAD) + "\n" + body.slice(at, at + WINDOW)
}

// Hordecode-own: load and scoring happen in the model worker (model-host.ts), so the time cap can fire while a
// pair is being scored and neither blocks the thread that serves sessions.
async function workerLoader(): Promise<Loader | undefined> {
  const runtime = await modelHost.request<{ rerank: boolean }>("probe", {}, "rerank")
  if (!runtime.rerank) return undefined
  return async (dir) => {
    await modelHost.request("rerank.load", { dir }, "rerank")
    return {
      score: (query, passages) => modelHost.request<number[]>("rerank.score", { dir, query, passages }, "rerank"),
      dispose: () => modelHost.release("rerank"),
    }
  }
}

const size = (file: string) => fs.promises.stat(file).then((s) => s.size, () => -1)

export function createReranker(
  options: {
    dir?: string
    files?: typeof FILES
    baseUrl?: string
    runtime?: () => Promise<Loader | undefined>
    capMs?: number
    idleMs?: number
    downloadMs?: number
    others?: (file: ModelFile) => string[]
  } = {},
) {
  const files = options.files ?? FILES
  const capMs = options.capMs ?? CAP_MS
  const dir = () => options.dir ?? path.join(Global.Path.models, `bge-reranker-base-${REVISION.slice(0, 8)}`)
  let state: RerankState = "idle"
  let scorer: Scorer | undefined
  let loading: Promise<Scorer | undefined> | undefined
  // Resolves when this load needs a download, so that no search waits for one.
  let downloading: Promise<undefined> | undefined
  let running = 0
  let idle: ReturnType<typeof setTimeout> | undefined

  const release = () => {
    if (running > 0 || !scorer) return
    const old = scorer
    scorer = undefined
    loading = undefined
    state = "idle"
    old.dispose().catch((error) => log.warn("rerank model release failed", { error: String(error) }))
  }
  const arm = () => {
    clearTimeout(idle)
    idle = setTimeout(release, options.idleMs ?? IDLE_MS)
    idle.unref?.()
  }

  const ensureFiles = async (onDownload: () => void) => {
    const root = dir()
    await ensureModel(
      { repo: RERANK_MODEL, revision: REVISION, files },
      {
        dir: root,
        baseUrl: options.baseUrl,
        timeoutMs: options.downloadMs,
        others: options.others,
        onDownload,
      },
    )
    for (const [name, value] of Object.entries(CONFIGS))
      await fs.promises.writeFile(path.join(root, name), JSON.stringify(value), { flag: "wx" }).catch((error) => {
        if (error.code !== "EEXIST") throw error
      })
  }

  // Starts the download and load in the background; does nothing while one is running or after a failure.
  const warm = (lock: Lock = (body) => body()) => {
    if (loading || state === "unavailable") return
    state = "loading"
    let onDownload = () => {}
    downloading = new Promise((resolve) => (onDownload = () => resolve(undefined)))
    const started = performance.now()
    loading = (async () => {
      const load = await (options.runtime ?? workerLoader)()
      if (!load) throw new Error("this build has no model runtime")
      // Told before the lock: another process may hold it for the whole of its download.
      const present = await Promise.all(files.map(async (f) => (await size(path.join(dir(), f.name))) === f.bytes))
      if (present.includes(false)) onDownload()
      await lock(() => ensureFiles(onDownload))
      scorer = await load(dir())
      state = "ready"
      log.info("rerank model ready", { ms: Math.round(performance.now() - started) })
      arm()
      return scorer
    })().catch((error) => {
      state = "unavailable"
      log.warn("rerank model unavailable, search keeps its order", { error: String(error) })
      return undefined
    })
  }

  // Reorders the first TOP items by cross-encoder score. The score column keeps its values in rank order so it
  // stays monotonic. A missing model, an error or the time cap return the input order.
  const rerank = async <T extends { body: string; score: number }>(query: string, items: T[], lock?: Lock) => {
    const head = items.slice(0, TOP)
    if (head.length < 2) return items
    warm(lock)
    const started = performance.now()
    const late = () => performance.now() - started > capMs
    let timer: ReturnType<typeof setTimeout> | undefined
    running++
    clearTimeout(idle)
    const work = (async () => {
      const current = scorer ?? (await Promise.race([loading, downloading]))
      if (!current) return undefined
      const question = query.slice(0, QUERY_CHARS)
      const scores: number[] = []
      // One pair per call: the int8 model quantizes per batch, so a pair's score would depend on its neighbours.
      // The cap is also checked between pairs, so a late search stops queueing work.
      for (const item of head) {
        if (late()) return undefined
        scores.push(...(await current.score(question, [rerankPassage(item.body, question)])))
      }
      return scores
    })()
      .catch((error) => {
        log.warn("rerank failed, keeping the ranked order", { error: String(error) })
        return undefined
      })
      .finally(() => {
        running--
        if (running === 0 && scorer) arm()
      })
    const scores = await Promise.race([
      work,
      new Promise<undefined>((resolve) => (timer = setTimeout(() => resolve(undefined), capMs))),
    ])
    clearTimeout(timer)
    log.info("rerank", { n: head.length, applied: !!scores, state, ms: Math.round(performance.now() - started) })
    if (!scores) return items
    const order = head.map((_, i) => i).sort((a, b) => scores[b]! - scores[a]!)
    return [...order.map((i, rank) => ({ ...head[i]!, score: head[rank]!.score })), ...items.slice(TOP)]
  }

  return {
    warm,
    rerank,
    state: () => state,
    settled: async () => void (await loading),
  }
}

export const reranker = createReranker()
