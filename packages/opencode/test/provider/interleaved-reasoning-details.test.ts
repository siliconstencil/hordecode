import { describe, expect, test } from "bun:test"
import { ProviderTransform } from "@/provider/transform"
import { ProviderTest } from "../fake/provider"

// opencode servers refuse a plain reasoning_details string in assistant history (400 on tool continuation).
function history(providerID: string, field: string) {
  const model = ProviderTest.model()
  model.providerID = providerID as any
  model.capabilities.interleaved = { field } as any
  const msgs: any[] = [
    { role: "user", content: [{ type: "text", text: "hi" }] },
    { role: "assistant", content: [{ type: "reasoning", text: "think" }, { type: "text", text: "ok" }] },
    { role: "user", content: [{ type: "text", text: "next" }] },
  ]
  return ProviderTransform.message(msgs, model, {}).find((m: any) => m.role === "assistant") as any
}

describe("interleaved reasoning field", () => {
  test("opencode-go reasoning_details is not sent as a history field", () => {
    expect(history("opencode-go", "reasoning_details").providerOptions?.openaiCompatible?.reasoning_details).toBeUndefined()
  })
  test("opencode-go reasoning_content is still sent", () => {
    expect(history("opencode-go", "reasoning_content").providerOptions?.openaiCompatible?.reasoning_content).toBe("think")
  })
  test("other providers keep reasoning_details", () => {
    expect(history("somevendor", "reasoning_details").providerOptions?.openaiCompatible?.reasoning_details).toBe("think")
  })
})
