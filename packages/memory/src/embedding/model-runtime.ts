// Hordecode-own: the calls into the local models (embedding, rerank). Runs inside model-worker.ts; in the calling
// thread only where that worker cannot start. MiMo 0.1.12 packages/opencode/src/memory has no local model.
import { prepareOrtRuntime } from "../util/ort-runtime"
import { vendorRequire } from "../util/vendor-require"

export type ModelArgs = {
  dir?: string
  text?: string
  options?: { pooling: string; normalize: boolean }
  query?: string
  passages?: string[]
}

export function createModelRuntime() {
  let transformers: any
  const runtime = () => {
    if (transformers !== undefined) return transformers
    prepareOrtRuntime()
    return (transformers = vendorRequire() as any)
  }
  const pipelines = new Map<string, Promise<any>>()
  let reranker: Promise<{ tokenizer: any; model: any }> | undefined

  const pipeline = (args: ModelArgs) => {
    const existing = pipelines.get(args.dir!)
    if (existing) return existing
    // Loaded from the verified files only; the transformers package never fetches a model itself.
    const loading: Promise<any> = runtime().pipeline("feature-extraction", args.dir, { local_files_only: true })
    pipelines.set(args.dir!, loading)
    loading.catch(() => pipelines.delete(args.dir!))
    return loading
  }

  const rerankModel = (dir: string) => {
    if (reranker) return reranker
    const mod = runtime()
    // Per-call option: mod.env is shared with the embedding model and stays untouched.
    const options = { local_files_only: true }
    reranker = (async () => ({
      tokenizer: await mod.AutoTokenizer.from_pretrained(dir, options),
      // Capped threads: the default spins every core for one search.
      model: await mod.AutoModelForSequenceClassification.from_pretrained(dir, {
        ...options,
        dtype: "q8",
        session_options: { intraOpNumThreads: 4 },
      }),
    }))()
    reranker.catch(() => (reranker = undefined))
    return reranker
  }

  return async (op: string, args: ModelArgs): Promise<unknown> => {
    switch (op) {
      case "probe": {
        const mod = runtime()
        return { embed: !!mod?.pipeline, rerank: !!mod?.AutoModelForSequenceClassification }
      }
      case "embed.load":
        await pipeline(args)
        return true
      case "embed": {
        const run = await pipeline(args)
        const output = await run(args.text, args.options)
        return output?.data ? new Float32Array(output.data) : undefined
      }
      case "rerank.load":
        await rerankModel(args.dir!)
        return true
      case "rerank.score": {
        // Loads on demand, so a new worker after a crash or release needs no replay.
        const { tokenizer, model } = await rerankModel(args.dir!)
        const input = tokenizer(new Array(args.passages!.length).fill(args.query), {
          text_pair: args.passages,
          padding: true,
          truncation: true,
          max_length: 512,
        })
        const output = await model(input)
        return Array.from(output.logits.data as Float32Array)
      }
      case "rerank.release": {
        const old = reranker
        reranker = undefined
        await (await old)?.model.dispose()
        return true
      }
      default:
        throw new Error(`unknown model operation: ${op}`)
    }
  }
}
