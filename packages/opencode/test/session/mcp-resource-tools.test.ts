import { expect, test } from "bun:test"
import { Effect, Layer } from "effect"
import { Agent } from "@/agent/agent"
import { MCP } from "@/mcp"
import { Permission } from "@/permission"
import { Plugin } from "@/plugin"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { ModelV2 } from "@opencode-ai/core/model"
import { SessionTools } from "@/session/tools"
import { ToolRegistry } from "@/tool/registry"
import { Truncate } from "@/tool/truncate"
import { RuntimeFlags } from "@/effect/runtime-flags"
import { SessionID, MessageID } from "@/session/schema"

const sessionID = SessionID.make("ses_test")
const messageID = MessageID.ascending()

const agent: any = {
  name: "build",
  mode: "primary",
  options: {},
  permission: [{ permission: "*", pattern: "*", action: "allow" }],
}

const model: any = {
  providerID: ProviderV2.ID.make("test"),
  api: { id: "test-model" },
}

type AskCall = { permission: string; patterns: string[]; always: string[]; metadata: any }

function makeLayer(opts: {
  asks: AskCall[]
  readImpl: (name: string, uri: string) => any
  resourcesImpl?: (name?: string) => any
  templatesImpl?: (name?: string) => any
}) {
  const asks = opts.asks
  const clients = {
    alpha: { getServerCapabilities: () => ({ resources: {} }) },
    beta: { getServerCapabilities: () => ({ resources: {} }) },
  } as any

  const fakeMcp = MCP.Service.of({
    tools: () => Effect.succeed({}),
    clients: () => Effect.succeed(clients),
    resources: (name?: string) =>
      Effect.succeed(
        opts.resourcesImpl
          ? opts.resourcesImpl(name)
          : {
              "alpha:test://text": { name: "text-doc", uri: "test://text", mimeType: "text/plain", client: "alpha" },
              "beta:other://secret": { name: "secret", uri: "other://secret", mimeType: "text/plain", client: "beta" },
            },
      ),
    resourceTemplates: (name?: string) =>
      Effect.succeed(
        opts.templatesImpl
          ? opts.templatesImpl(name)
          : {
              "alpha:test://items/{id}": { name: "item-template", uriTemplate: "test://items/{id}", client: "alpha" },
            },
      ),
    readResource: (name: string, uri: string) => {
      const value = opts.readImpl(name, uri)
      return value instanceof MCP.RequestError ? Effect.fail(value) : Effect.succeed(value)
    },
  } as any)

  const fakePlugin = Plugin.Service.of({
    init: () => Effect.void,
    list: () => Effect.succeed([]),
    trigger: (_name: string, _input: any, output: any) => Effect.succeed(output),
    reloadFileHooks: () => Effect.void,
  } as any)

  const fakePermission = Permission.Service.of({
    ask: (req: any) =>
      Effect.sync(() => {
        asks.push({ permission: req.permission, patterns: req.patterns, always: req.always, metadata: req.metadata })
      }),
    reply: () => Effect.void,
    list: () => Effect.succeed([]),
    skipAll: () => Effect.succeed(false),
    setSkipAll: () => Effect.void,
    careful: () => Effect.succeed(false),
    setCareful: () => Effect.void,
  } as any)

  const fakeTruncate = Truncate.Service.of({
    cleanup: () => Effect.void,
    write: () => Effect.succeed("output.txt"),
    output: (text: string) => Effect.succeed({ content: text, truncated: false }),
    limits: () => Effect.succeed({ maxLines: 2000, maxBytes: 50 * 1024 }),
  } as any)

  return Layer.mergeAll(
    Layer.succeed(Plugin.Service, fakePlugin),
    Layer.succeed(Permission.Service, fakePermission),
    Layer.succeed(MCP.Service, fakeMcp),
    Layer.succeed(Truncate.Service, fakeTruncate),
    RuntimeFlags.layer(),
    Layer.succeed(
      ToolRegistry.Service,
      ToolRegistry.Service.of({
        ids: () => Effect.succeed([]),
        all: () => Effect.succeed([]),
        named: () => Effect.die("unused"),
        reload: () => Effect.void,
        tools: () => Effect.succeed([]),
      } as any),
    ),
  )
}

function processor(completed: any[]) {
  return {
    message: {
      id: messageID,
      sessionID,
      role: "assistant",
      parentID: MessageID.ascending(),
      agent: "build",
      mode: "build",
      path: { cwd: "/tmp", root: "/tmp" },
      cost: 0,
      tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
      modelID: ModelV2.ID.make("test-model"),
      providerID: ProviderV2.ID.make("test"),
      time: { created: 1 },
    } as any,
    updateToolCall: () => Effect.void,
    completeToolCall: (_id: string, output: any) =>
      Effect.sync(() => {
        completed.push(output)
      }),
  } as any
}

async function resolveTools(layer: Layer.Layer<any>, completed: any[]) {
  return Effect.runPromise(
    SessionTools.resolve({
      agent,
      model,
      session: { id: sessionID, permission: [] } as any,
      processor: processor(completed),
      bypassAgentCheck: false,
      messages: [],
      promptOps: {} as any,
    } as any).pipe(Effect.provide(layer)) as any,
  ) as any
}

test("list_mcp_resources asks permission and returns resources", async () => {
  const asks: AskCall[] = []
  const layer = makeLayer({ asks, readImpl: () => undefined })
  const tools = await resolveTools(layer, [])
  const out = await tools.list_mcp_resources.execute(
    { server: "alpha" },
    { toolCallId: "c1", abortSignal: new AbortController().signal, messages: [] },
  )
  expect(asks.length).toBe(1)
  expect(asks[0].permission).toBe("read")
  expect(asks[0].patterns).toEqual(["mcp:alpha:*"])
  expect(out.output).toContain("test://text")
  expect(out.output).not.toContain("other://secret")
})

test("list_mcp_resource_templates asks permission and returns templates", async () => {
  const asks: AskCall[] = []
  const layer = makeLayer({ asks, readImpl: () => undefined })
  const tools = await resolveTools(layer, [])
  const out = await tools.list_mcp_resource_templates.execute(
    {},
    { toolCallId: "c2", abortSignal: new AbortController().signal, messages: [] },
  )
  expect(asks[0].patterns).toEqual(["mcp:alpha:*", "mcp:beta:*"])
  expect(out.output).toContain("test://items/{id}")
})

test("read_mcp_resource asks permission and returns text to model", async () => {
  const asks: AskCall[] = []
  const layer = makeLayer({
    asks,
    readImpl: (_name, uri) => ({ contents: [{ uri, mimeType: "text/plain", text: "hello resource" }] }),
  })
  const tools = await resolveTools(layer, [])
  const out = await tools.read_mcp_resource.execute(
    { server: "alpha", uri: "test://text" },
    { toolCallId: "c3", abortSignal: new AbortController().signal, messages: [] },
  )
  expect(asks[0]).toEqual({
    permission: "read",
    patterns: ["mcp:alpha:test://text"],
    always: ["mcp:alpha:*"],
    metadata: { server: "alpha", uri: "test://text" },
  })
  expect(out.output).toContain("hello resource")
  expect(out.output).toContain("MIME: text/plain")
})

test("read_mcp_resource shows the server's own error text", async () => {
  const layer = makeLayer({
    asks: [],
    readImpl: (server) => new MCP.RequestError({ server, message: "boom read failed" }),
  })
  const tools = await resolveTools(layer, [])
  const run = tools.read_mcp_resource.execute(
    { server: "alpha", uri: "test://fail" },
    { toolCallId: "c4", abortSignal: new AbortController().signal, messages: [] },
  )
  await expect(run).rejects.toThrow("Failed to read MCP resource alpha/test://fail: boom read failed")
})

test("read_mcp_resource names a server that is not connected", async () => {
  const tools = await resolveTools(makeLayer({ asks: [], readImpl: () => undefined }), [])
  const run = tools.read_mcp_resource.execute(
    { server: "gone", uri: "test://x" },
    { toolCallId: "c8", abortSignal: new AbortController().signal, messages: [] },
  )
  await expect(run).rejects.toThrow('MCP server "gone" is not connected')
})

test("read_mcp_resource omits unsupported MIME blob with model-visible message", async () => {
  const layer = makeLayer({
    asks: [],
    readImpl: (_name, uri) => ({
      contents: [{ uri, mimeType: "application/octet-stream", blob: Buffer.from([1, 2, 3]).toString("base64") }],
    }),
  })
  const tools = await resolveTools(layer, [])
  const out = await tools.read_mcp_resource.execute(
    { server: "alpha", uri: "test://bin" },
    { toolCallId: "c5", abortSignal: new AbortController().signal, messages: [] },
  )
  expect(out.output).toContain("Binary MCP resource omitted")
  expect(out.output).toContain("not a supported attachment type")
  expect(out.attachments?.length ?? 0).toBe(0)
})

test("read_mcp_resource omits >10MB blob with model-visible message", async () => {
  const big = Buffer.alloc(10 * 1024 * 1024 + 10, 1).toString("base64")
  const layer = makeLayer({
    asks: [],
    readImpl: (_name, uri) => ({ contents: [{ uri, mimeType: "image/png", blob: big }] }),
  })
  const tools = await resolveTools(layer, [])
  const out = await tools.read_mcp_resource.execute(
    { server: "alpha", uri: "test://huge.png" },
    { toolCallId: "c6", abortSignal: new AbortController().signal, messages: [] },
  )
  expect(out.output).toContain("Binary MCP resource omitted")
  expect(out.output).toContain("exceeds")
  expect(out.attachments?.length ?? 0).toBe(0)
})

test("read_mcp_resource completes the tool call when the turn was aborted", async () => {
  const completed: any[] = []
  const layer = makeLayer({
    asks: [],
    readImpl: (_name, uri) => ({ contents: [{ uri, mimeType: "text/plain", text: "hello" }] }),
  })
  const tools = await resolveTools(layer, completed)
  const ac = new AbortController()
  ac.abort()
  const out = await tools.read_mcp_resource.execute(
    { server: "alpha", uri: "test://text" },
    { toolCallId: "c7", abortSignal: ac.signal, messages: [] },
  )
  expect(out.output).toContain("hello")
  expect(completed.length).toBe(1)
  expect(completed[0].output).toContain("hello")
})
