import path from "node:path"
import { Context, Duration, Effect, Layer } from "effect"
import { Global } from "@opencode-ai/core/global"
import { makeGlobalNode } from "@opencode-ai/core/effect/app-node"
import { Log } from "@opencode-ai/core/util"
import { EffectFlock } from "@opencode-ai/core/util/effect-flock"
import { ensureModel, type Lock, type ModelSpec } from "./model-files"
import { modelHost } from "./model-host"

const log = Log.create({ service: "memory.embedding" })

// Hordecode-own: pinned revisions and hashes; MiniLM is the fallback when bge-small cannot be used.
export const EMBEDDING_DIM = 384
// Hordecode-own: the model that produced the vectors this process writes; stored per row so vectors of
// another model (bge-small vs the MiniLM fallback, same 384 length, different space) are re-embedded, not mixed.
export let activeEmbeddingModel: string | null = null
const EMBEDDING_MODELS: Record<string, ModelSpec> = {
  "Xenova/bge-small-en-v1.5": {
    repo: "Xenova/bge-small-en-v1.5",
    revision: "ea104dacec62c0de699686887e3f920caeb4f3e3",
    files: [
      { name: "config.json", bytes: 683, gitSha1: "0c4d86248983ce46dfc09a9091b6f56bb0224550" },
      { name: "tokenizer.json", bytes: 711_396, gitSha1: "688882a79f44442ddc1f60d70334a7ff5df0fb47" },
      { name: "tokenizer_config.json", bytes: 366, gitSha1: "37fca74771bc76a8e01178ce3a6055a0995f8093" },
      {
        name: "onnx/model.onnx",
        bytes: 133_093_490,
        sha256: "828e1496d7fabb79cfa4dcd84fa38625c0d3d21da474a00f08db0f559940cf35",
      },
    ],
  },
  "Xenova/all-MiniLM-L6-v2": {
    repo: "Xenova/all-MiniLM-L6-v2",
    revision: "751bff37182d3f1213fa05d7196b954e230abad9",
    files: [
      { name: "config.json", bytes: 650, gitSha1: "72147e4ff4426ebedbfa2146c4a0999def51a313" },
      { name: "tokenizer.json", bytes: 711_661, gitSha1: "c17ed520ed8438736732a54957a69306b8822215" },
      { name: "tokenizer_config.json", bytes: 366, gitSha1: "37fca74771bc76a8e01178ce3a6055a0995f8093" },
      {
        name: "onnx/model.onnx",
        bytes: 90_387_606,
        sha256: "759c3cd2b7fe7e93933ad23c4c9181b7396442a2ed746ec7c1d46192c469c46e",
      },
    ],
  },
}

export type EmbeddingState = "disabled" | "idle" | "loading" | "ready" | "unavailable"

export interface Interface {
  readonly available: Effect.Effect<boolean>
  readonly state: Effect.Effect<EmbeddingState>
  readonly model: Effect.Effect<string | null>
  readonly embed: (text: string) => Effect.Effect<Float32Array>
  readonly embedBatch: (texts: string[]) => Effect.Effect<Float32Array[]>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/MemoryEmbedding") {}

// Hordecode-own, as the rerank download (../service.ts): one download across processes. A lock that cannot be taken
// still downloads, which is safe (temp name, verify, rename), so it never moves the load to the fallback model.
export const underLock = async (lock: Lock, run: () => Promise<void>) => {
  let ran: Promise<void> | undefined
  const once = () => (ran = run())
  await lock(once).catch((error) => {
    // A download that ran and failed is reported by the await below, not as a lock failure.
    if (!ran) log.warn("embedding model download lock failed", { error: String(error) })
  })
  await (ran ?? once())
}

export const layer: Layer.Layer<Service, never, EffectFlock.Service> = Layer.effect(
  Service,
  Effect.gen(function* () {
    let pipelineFn: ((text: string, opts: { pooling: string; normalize: boolean }) => Promise<{ data: Float32Array | number[] }>) | null = null
    let state: EmbeddingState = "idle"
    let initStarted = false
    let initAttempted = false
    let loggedFailure = false
    let modelName: string | null = null
    const flock = yield* EffectFlock.Service

    const tryInit = Effect.gen(function* () {
      if (initAttempted) return
      initAttempted = true
      state = "loading"
      log.debug("tryInit start")
      // Hordecode-own: the model loads and runs in the model worker (model-host.ts), off this thread.
      // The ~133 MB model lands in Global.Path.models = <cache>/models on first use, not beside the binary.
      const cacheDir = Global.Path.models
      const runtime = yield* Effect.tryPromise(() => modelHost.request<{ embed: boolean }>("probe", {}, "embed")).pipe(
        Effect.orElseSucceed(() => ({ embed: false })),
      )
      log.debug("model runtime", { pipeline: runtime.embed })
      if (!runtime.embed) {
        if (!loggedFailure) {
          log.warn("vendor transformers module missing pipeline; memory stays BM25-only")
          loggedFailure = true
        }
        state = "unavailable"
        return
      }
      const pipeline = async (_task: string, model: string) => {
        const dir = path.join(cacheDir, model)
        await underLock(
          (body) =>
            Effect.runPromise(flock.withLock(Effect.promise(body), `memory-embedding-model:${model}`, undefined, overallCapMs)),
          async () => {
            // Past the cap this load is already given up, so it must not start a download it would discard.
            if (overallTimedOut()) throw new Error("embedding model load cap exceeded")
            await ensureModel(EMBEDDING_MODELS[model]!, { dir })
          },
        )
        await modelHost.request("embed.load", { dir }, "embed")
        return async (text: string, options: { pooling: string; normalize: boolean }) => ({
          data: await modelHost.request<Float32Array>("embed", { dir, text, options }, "embed"),
        })
      }
      const models = ["Xenova/bge-small-en-v1.5", "Xenova/all-MiniLM-L6-v2"]
      // Overall safety cap (10 minutes) so a hung download cannot keep
      // state="loading" forever. Init is already on a background fiber
      // (embedding issue), so search is never blocked; this cap only flips state to
      // "unavailable" if no candidate has resolved by then. The cap is a
      // Promise.race ONLY against the overall loop -- never against an
      // individual candidate, which would let a slow download be
      // abandoned and silently swapped for the fallback (model loading issue: two model
      // dirs on disk, active embedding space chosen by network speed).
      const overallCapMs = 10 * 60 * 1000
      const startedAt = Date.now()
      const overallTimedOut = () => Date.now() - startedAt >= overallCapMs
      const tryLoadOne = (
        model: string,
      ): Effect.Effect<
        ((text: string, opts: { pooling: string; normalize: boolean }) => Promise<{ data: Float32Array | number[] }>) | "fallback" | null
      > =>
        Effect.gen(function* () {
          // Awaits the pipeline promise itself; no per-candidate timer.
          // If it resolves we have the loader; if it rejects we surface
          // the rejection so the loop can fall back to the next model
          // (real error path), or surface the safety cap if we hit it.
          // Hordecode: tryPromise, so a failed download or load falls back instead of dying with state "loading".
          const loader = (yield* Effect.tryPromise(() => pipeline("feature-extraction", model))) as typeof pipelineFn
          if (overallTimedOut()) {
            log.warn("embedding model cap exceeded after a successful load; discarding in-flight result", {
              model,
              elapsedMs: Date.now() - startedAt,
            })
            return null
          }
          return loader
        }).pipe(
          // Reject (e.g. fetch failure on this specific model) -> "fallback".
          // Anything else (defect, interruption) propagates so we know about it.
          Effect.catch((e) => {
            log.warn("embedding model failed, falling back to next candidate", { model, error: String(e) })
            return Effect.succeed("fallback" as const)
          }),
        )
      let loaded = false
      let lastError: unknown = null
      for (const model of models) {
        if (overallTimedOut()) break
        // Race the per-candidate load against the overall cap. The cap
        // is the only thing that can abandon a candidate mid-flight;
        // a slow download gets the full time it needs.
        const result = yield* Effect.race(
          tryLoadOne(model),
          Effect.gen(function* () {
            yield* Effect.sleep(Duration.millis(Math.max(0, overallCapMs - (Date.now() - startedAt))))
            log.warn("embedding model load cap exceeded", {
              elapsedMs: Date.now() - startedAt,
            })
            return null
          }),
        )
        if (result === "fallback") {
          lastError = new Error(`candidate ${model} rejected`)
          continue
        }
        if (result === null) {
          // cap fired -- treat as unavailable below
          break
        }
        if (typeof result === "function") {
          pipelineFn = result as typeof pipelineFn
          modelName = model
          activeEmbeddingModel = model
          loaded = true
          break
        }
      }
      if (loaded) {
        state = "ready"
      } else {
        if (!loggedFailure) {
          log.warn(
            overallTimedOut()
              ? `embedding model load cap (${overallCapMs}ms) exceeded without any candidate resolving; memory stays BM25-only`
              : `embedding model failed to load (both candidates rejected); memory stays BM25-only`,
            lastError ? { lastError: String(lastError) } : {},
          )
          loggedFailure = true
        }
        state = "unavailable"
      }
    })

    // Non-blocking kick: starts tryInit on a background fiber so the FIRST
    // available() call returns immediately with the current state (idle or
    // whatever tryInit has progressed to). embed() also kicks once but
    // returns an empty Float32Array until state == "ready" (BM25-only path
    // already works on top of FTS, so search degrades gracefully).
    const kickoff = () => {
      if (initStarted || initAttempted) return
      initStarted = true
      state = "loading"
      // Effect.runFork is the v4 process-global runner (see
      // packages/opencode/src/effect/bridge.ts:67). It starts the effect on
      // a fiber we don't need to await. Effect.ignore silences any
      // unexpected failure -- tryInit already logged a single warn above
      // if anything went wrong, so swallowing here is intentional.
      // The fiber starts running on the calling stack, and tryInit begins with a synchronous require of the vendored
      // transformers module (2.7 s cold), which made the first available() block for that long. Sleeping first hands
      // control back to the caller before the heavy work starts.
      Effect.runFork(Effect.sleep(Duration.millis(0)).pipe(Effect.andThen(tryInit), Effect.ignore))
    }

    const available = Effect.gen(function* () {
      kickoff()
      const avail = pipelineFn !== null
      log.debug("available", { available: avail, state })
      return avail
    })

    const state$ = Effect.gen(function* () {
      return state
    })

    const model$ = Effect.gen(function* () {
      return modelName
    })

    const embed = (text: string) =>
      Effect.gen(function* () {
        log.debug("embed called", { len: text.length, state, model: modelName })
        kickoff()
        if (!pipelineFn || state !== "ready" || !text) return new Float32Array(0)
        const result = yield* Effect.tryPromise({
          try: () => pipelineFn!(text, { pooling: "mean", normalize: true }).catch(() => null),
          catch: () => null,
        }).pipe(Effect.orDie)
        if (!result) return new Float32Array(0)
        const data = (result as { data?: Float32Array | number[] }).data
        if (!data) return new Float32Array(0)
        const arr = Array.isArray(data) ? data : Array.from(data as Float32Array)
        // Hordecode-own: both pinned models emit 384 values; any other length is a model or runtime
        // fault, so it is refused (left for backfill) instead of being silently cut to 384.
        if (arr.length !== EMBEDDING_DIM) {
          log.warn("embedding length mismatch; vector refused", { got: arr.length, want: EMBEDDING_DIM, model: modelName })
          return new Float32Array(0)
        }
        return new Float32Array(arr)
      })

    const embedBatch = (texts: string[]) =>
      Effect.gen(function* () {
        if (texts.length === 0) return [] as Float32Array[]
        return yield* Effect.all(
          texts.map((t) => embed(t)),
          // Hordecode-own: reconcile hands every new file at once (an import can be hundreds); the model
          // worker runs one inference at a time anyway, so unbounded fan-out only queued promises and memory.
          { concurrency: 4 },
        )
      })

    return Service.of({ available, state: state$, model: model$, embed, embedBatch })
  }),
)

export const node = makeGlobalNode({ service: Service, layer, deps: [EffectFlock.node] })
