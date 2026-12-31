// Hordecode: `run` reads piped stdin until end-of-file, as upstream does. A parent that keeps stdin open
// without writing (a job runner, an agent shell, `sleep 100 | horde run ...`) therefore looked like a silent
// hang: no output, no session row. When a message argument is present and no stdin byte arrived within 3 s,
// print one stderr notice and keep waiting; the input of a slow producer is never dropped.
// (opencode 1.19.6 run.ts:417 and MiMo 0.1.12 run.ts:356 read stdin unbounded and silent)

export const PIPED_STDIN_IDLE_MS = 3000

export async function readPipedStdin(
  stream: NodeJS.ReadableStream,
  opts: { idleMs?: number; bounded: boolean; warn?: (message: string) => void },
): Promise<string> {
  const idleMs = opts.idleMs ?? PIPED_STDIN_IDLE_MS
  const warn = opts.warn ?? ((m: string) => process.stderr.write(m + "\n"))
  const chunks: Buffer[] = []
  let timer: ReturnType<typeof setTimeout> | undefined
  let settle!: (text: string) => void
  const done = new Promise<string>((resolve) => (settle = resolve))

  const cleanup = () => {
    if (timer) clearTimeout(timer)
    stream.off("data", onData)
    stream.off("end", onEnd)
    stream.off("error", onEnd)
  }
  const onData = (chunk: Buffer | string) => {
    if (timer) {
      clearTimeout(timer)
      timer = undefined
    }
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk)
  }
  const onEnd = () => {
    cleanup()
    settle(Buffer.concat(chunks).toString("utf8"))
  }
  stream.on("data", onData)
  stream.on("end", onEnd)
  stream.on("error", onEnd)
  if (opts.bounded) {
    timer = setTimeout(() => {
      timer = undefined
      warn("Waiting for input on stdin; pass </dev/null if there is none.")
    }, idleMs)
  }
  return done
}
