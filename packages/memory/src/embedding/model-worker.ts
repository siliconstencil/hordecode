// Hordecode-own: worker entry that keeps model load and inference off the thread that serves sessions.
import { createModelRuntime, type ModelArgs } from "./model-runtime"

declare var self: Worker

const run = createModelRuntime()
self.onmessage = async (event: MessageEvent) => {
  const { id, op, args } = event.data as { id: number; op: string; args: ModelArgs }
  try {
    self.postMessage({ id, value: await run(op, args) })
  } catch (error) {
    self.postMessage({ id, error: String(error) })
  }
}
self.postMessage({ ready: true })
