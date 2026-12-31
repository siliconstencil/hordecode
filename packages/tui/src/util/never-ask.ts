import type { OpencodeClient } from "@opencode-ai/sdk/v2"

type Scope = { workspace?: string; directory?: string }

// The generated client resolves to { data, error } and does not throw on an HTTP error. Reading the
// result as a plain boolean left the screen on "off" after a restart while the server still answered
// questions by itself. Hordecode's own switch; neither opencode 1.19.6 nor MiMo 0.1.12 has it.
export async function readNeverAsk(client: OpencodeClient, scope: Scope): Promise<boolean | undefined> {
  const result = await client.question.neverAsk(scope)
  return typeof result.data === "boolean" ? result.data : undefined
}

export async function saveNeverAsk(client: OpencodeClient, input: Scope & { enabled: boolean }): Promise<void> {
  const result = await client.question.setNeverAsk(input)
  if (result.error) throw result.error
}
