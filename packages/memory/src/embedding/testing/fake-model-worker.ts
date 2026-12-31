// Test double for model-worker.ts: same protocol, no model.
declare var self: Worker

self.onmessage = (event: MessageEvent) => {
  const { id, op, args } = event.data as { id: number; op: string; args: { ms?: number; value?: string } }
  if (op === "crash")
    setTimeout(() => {
      throw new Error("boom")
    })
  if (op === "crash") return
  if (op === "busy") {
    const until = performance.now() + args.ms!
    while (performance.now() < until);
  }
  self.postMessage({ id, value: args.value ?? op })
}
self.postMessage({ ready: true })
