import { expect, test } from "bun:test"
import type { Hooks } from "@opencode-ai/plugin"
import { CopilotAuthPlugin } from "@/plugin/github-copilot/copilot"

type ChatHeaders = NonNullable<Hooks["chat.headers"]>

function pluginInput() {
  return {
    directory: "",
    project: {} as never,
    worktree: "",
    experimental_workspace: { register() {} },
    serverUrl: new URL("http://localhost"),
    $: {} as never,
    client: {
      session: {
        message: async () => ({ data: { parts: [] } }),
        get: async () => ({ data: {} }),
      },
    } as never,
  }
}

async function hook() {
  const hooks = await CopilotAuthPlugin(pluginInput())
  return hooks["chat.headers"]!
}

function input(sessionID: string, providerID: string, npm: string) {
  return {
    sessionID,
    agent: "build",
    model: { providerID, api: { npm } },
    message: { id: "msg_test", sessionID },
  } as Parameters<ChatHeaders>[0]
}

test.each([
  ["github-copilot", "@ai-sdk/github-copilot"],
  ["github-copilot", "@ai-sdk/anthropic"],
  ["github-copilot-enterprise", "@ai-sdk/github-copilot"],
  ["github-copilot-enterprise", "@ai-sdk/anthropic"],
])("uses the session ID for %s interaction headers with %s", async (providerID, npm) => {
  const headers = await hook()
  for (const sessionID of ["ses_one", "ses_one", "ses_two"]) {
    const output = { headers: { "x-existing": "preserved" } }
    await headers(input(sessionID, providerID, npm), output)
    expect(output.headers).toMatchObject({
      "X-Interaction-Id": sessionID,
      "x-existing": "preserved",
    })
  }
})

test("does not add interaction headers to other providers", async () => {
  const headers = await hook()
  const output = { headers: { "x-existing": "preserved" } }
  await headers(input("ses_one", "openai", "@ai-sdk/openai"), output)
  expect(output.headers).toEqual({ "x-existing": "preserved" })
})

test("stops device polling at expires_in with a clear expired message", async () => {
  const originalFetch = globalThis.fetch
  let tokenPolls = 0
  globalThis.fetch = (async (input) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
    if (url.endsWith("/login/device/code")) {
      return Response.json({
        device_code: "dev",
        user_code: "CODE",
        verification_uri: "https://github.com/login/device",
        interval: "1",
        expires_in: 0.05,
      })
    }
    tokenPolls += 1
    return Response.json({ error: "authorization_pending" })
  }) as typeof fetch
  try {
    const hooks = await CopilotAuthPlugin(pluginInput())
    const method = hooks.auth!.methods.find(
      (item): item is Extract<typeof item, { type: "oauth" }> => item.type === "oauth",
    )!
    const authorization = await method.authorize!({ deploymentType: "github.com" })
    if (authorization.method !== "auto") throw new Error("Unexpected authorization method")
    const started = Date.now()
    expect(await authorization.callback()).toEqual({
      type: "failed",
      message: "GitHub Copilot device authorization expired. Run /connect github-copilot again.",
    })
    expect(Date.now() - started).toBeLessThan(2000)
    expect(tokenPolls).toBe(1)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test("defaults Copilot device authorization expiry to 5 minutes when expires_in is omitted", async () => {
  const originalFetch = globalThis.fetch
  const originalNow = Date.now
  let now = 1_700_000_000_000
  Date.now = () => now
  let tokenPolls = 0
  globalThis.fetch = (async (input) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url
    if (url.endsWith("/login/device/code")) {
      return Response.json({
        device_code: "dev",
        user_code: "CODE",
        verification_uri: "https://github.com/login/device",
        interval: "1",
      })
    }
    tokenPolls += 1
    return Response.json({ access_token: "AT" })
  }) as typeof fetch
  try {
    const hooks = await CopilotAuthPlugin(pluginInput())
    const method = hooks.auth!.methods.find(
      (item): item is Extract<typeof item, { type: "oauth" }> => item.type === "oauth",
    )!
    const authorization = await method.authorize!({ deploymentType: "github.com" })
    if (authorization.method !== "auto") throw new Error("Unexpected authorization method")
    now += 5 * 60 * 1000 + 1
    expect(await authorization.callback()).toEqual({
      type: "failed",
      message: "GitHub Copilot device authorization expired. Run /connect github-copilot again.",
    })
    expect(tokenPolls).toBe(0)
  } finally {
    globalThis.fetch = originalFetch
    Date.now = originalNow
  }
})

test("bounds a hung Copilot device code request", async () => {
  const originalFetch = globalThis.fetch
  globalThis.fetch = ((_input, init) => {
    return new Promise<Response>((_, reject) => {
      init?.signal?.addEventListener("abort", () => reject(init.signal!.reason))
    })
  }) as typeof fetch
  try {
    const hooks = await CopilotAuthPlugin(pluginInput(), { timeoutMs: 50 })
    const method = hooks.auth!.methods.find(
      (item): item is Extract<typeof item, { type: "oauth" }> => item.type === "oauth",
    )!
    const started = Date.now()
    await expect(method.authorize!({ deploymentType: "github.com" })).rejects.toThrow(
      /GitHub Copilot device authorization request timed out\. Run \/connect github-copilot/,
    )
    expect(Date.now() - started).toBeLessThan(2000)
  } finally {
    globalThis.fetch = originalFetch
  }
})
