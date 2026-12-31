// vercel/ai aa7cb79b (#25463) packages/provider-utils/src/parse-json-event-stream.ts caps one SSE event at
// 64 * 1024 * 1024 characters. The bundled 4.0.x releases predate it, so the cap is applied to the response
// bytes here (never looser than a character cap).
export const MAX_SSE_EVENT_BYTES = 64 * 1024 * 1024

const LF = 10
const CR = 13

export function limitSSEEvents(res: Response, max = MAX_SSE_EVENT_BYTES) {
  if (!res.body) return res
  if (!res.headers.get("content-type")?.includes("text/event-stream")) return res

  let pending = 0
  let lineEmpty = true
  let afterCR = false
  const body = res.body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        for (const byte of chunk) {
          pending++
          const crlf = afterCR && byte === LF
          afterCR = byte === CR
          if (crlf) continue
          if (byte !== LF && byte !== CR) {
            lineEmpty = false
            continue
          }
          // A blank line ends the event.
          if (lineEmpty) pending = 0
          lineEmpty = true
        }
        if (pending > max) return controller.error(new Error(`SSE event exceeds ${max} bytes`))
        controller.enqueue(chunk)
      },
    }),
  )
  return new Response(body, { headers: new Headers(res.headers), status: res.status, statusText: res.statusText })
}
