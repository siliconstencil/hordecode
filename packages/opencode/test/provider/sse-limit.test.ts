import { expect, test } from "bun:test"
import { timeoutFetch } from "@/provider/provider"
import { limitSSEEvents, MAX_SSE_EVENT_BYTES } from "../../src/provider/sse-limit"

const sse = (chunks: (string | Uint8Array)[]) =>
  new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks)
          controller.enqueue(typeof chunk === "string" ? new TextEncoder().encode(chunk) : chunk)
        controller.close()
      },
    }),
    { headers: { "content-type": "text/event-stream" } },
  )

test("the cap is per event: many small events pass, one oversized event fails", async () => {
  const events = "data: 0123456789\n\ndata: 0123456789\r\n\r\ndata: 0123456789\r\r".repeat(10)
  expect(await limitSSEEvents(sse([events]), 40).text()).toBe(events)
  await expect(limitSSEEvents(sse(["data: ", "x".repeat(30), "y".repeat(30)]), 40).text()).rejects.toThrow(
    "SSE event exceeds 40 bytes",
  )
})

test("a provider fetch rejects an endless SSE event", async () => {
  const block = new Uint8Array(8 * 1024 * 1024).fill(120)
  const wrapped = timeoutFetch({
    fetch: async () => sse(Array.from({ length: MAX_SSE_EVENT_BYTES / block.length + 1 }, () => block)),
  })
  const response = await wrapped("http://provider.invalid/v1")
  await expect(response.arrayBuffer()).rejects.toThrow("SSE event exceeds")
})
