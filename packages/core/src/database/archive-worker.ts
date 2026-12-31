// Fork addition: upstream opencode v1.19.6 and MiMo v0.1.11 have no archive worker.
// Runs one long archive file job (seal a month, verified backup) off the JS thread
// that serves the product. Messages: { op, args } in, { ok, value | error } out.
import { ArchiveSeal } from "./seal"

declare const self: Worker

export async function run(op: string, args: Record<string, unknown>): Promise<unknown> {
  if (op === "seal") return ArchiveSeal.sealFile(String(args.raw), Number(args.now ?? Date.now()))
  if (op === "verify-sealed") return ArchiveSeal.verifySealed(String(args.zst))
  if (op === "backup")
    return ArchiveSeal.backup(String(args.filename), {
      now: args.now as number | undefined,
      keep: args.keep as number | undefined,
      target: args.target as string | undefined,
    })
  if (op === "decompress") return ArchiveSeal.decompressFile(String(args.source), String(args.target))
  throw new Error(`unknown archive op ${op}`)
}

if (typeof self !== "undefined" && typeof (self as { postMessage?: unknown }).postMessage === "function" && !(globalThis as { Bun?: { isMainThread?: boolean } }).Bun?.isMainThread) {
  self.onmessage = (event: MessageEvent<{ op: string; args: Record<string, unknown> }>) => {
    run(event.data.op, event.data.args).then(
      (value) => self.postMessage({ ok: true, value }),
      (error) => self.postMessage({ ok: false, error: String(error instanceof Error ? error.message : error) }),
    )
  }
}
