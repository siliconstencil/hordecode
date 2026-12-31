import { Agent } from "@/agent/agent"
import { SessionV1 } from "@opencode-ai/core/v1/session"
import { Provider } from "@/provider/provider"
import { ProviderTransform } from "@/provider/transform"
import { MCP } from "@/mcp"
import { McpCatalog } from "@/mcp/catalog"
import { Permission } from "@/permission"
import { Tool } from "@/tool/tool"
import { ToolJsonSchema } from "@/tool/json-schema"
import { ToolRegistry } from "@/tool/registry"
import { Truncate } from "@/tool/truncate"
import { checkpointWriterToolRefusal } from "@opencode-ai/core/tool/memory-path-guard"

import { Plugin } from "@/plugin"
import type { TaskPromptOps } from "@/tool/task"
import { type Tool as AITool, tool, jsonSchema, type ToolExecutionOptions, asSchema } from "ai"
import { Effect, Option } from "effect"
import { MessageV2 } from "./message-v2"
import { Session } from "./session"
import { SessionProcessor } from "./processor"
import { PartID, SessionID } from "./schema"
import { EffectBridge } from "@/effect/bridge"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { ModelV2 } from "@opencode-ai/core/model"
import { isRecord } from "@/util/record"
import { RuntimeFlags } from "@/effect/runtime-flags"
import { Flag } from "@opencode-ai/core/flag/flag"
import { decideAskRouting } from "@/agent/config"
import { isPeerOrigin } from "@/peer/origin"
import {
  createMcpToolSearchCatalog,
  mcpToolSearchDescription,
  isGptModel,
  MCP_TOOL_SEARCH_ID,
  parseMcpToolSearchMode,
  shouldDeferMcpTools,
  type McpToolSearchCatalog,
  type McpToolSearchEntry,
} from "@/tool/mcp-tool-search"
import { ReadLedger } from "@/tool/read-ledger"
// Tool progress/completion refreshes this session's own supervisor row (MiMo v0.1.12 session/projectors.ts:134-168).
import { SupervisorRegistryService } from "@opencode-ai/supervisor/registry"

const ASK_ACTIVITY_INTERVAL = "60 seconds"

const MCP_RESOURCE_TOOLS = {
  list: "list_mcp_resources",
  listTemplates: "list_mcp_resource_templates",
  read: "read_mcp_resource",
} as const
const MAX_MCP_RESOURCE_BLOB_BYTES = 10 * 1024 * 1024
const SUPPORTED_MCP_RESOURCE_ATTACHMENT_MIMES = new Set([
  "application/pdf",
  "image/gif",
  "image/jpeg",
  "image/png",
  "image/webp",
])

// process-local sticky deferral keyed by session-tree root. A fork
// child resolves tools from its own history, which does not contain the
// parent's search part, so it must read the decision and loaded set captured at
// the root. MiMo v0.1.12 session/prompt.ts:1729-1801 runs subagents in the
// parent session (actor model), so the history that drives deferral is shared
// by construction; Hordecode gives each child its own session, so the state is
// shared explicitly. Not shared across processes.
const mcpDeferralByRoot = new Map<string, { deferred: boolean; loaded: Set<string> }>()

export const PEER_BLOCKED_TOOLS: ReadonlySet<string> = new Set(["supervisor", "workflow", "cron"])

// Hordecode-own: a turn answering another session starts no agent and schedules nothing, so its
// restrictions cannot be shed into a fresh session. `peerOrigin` is called only for a blocked tool,
// so other tools do not pay the origin lookup.
export function peerToolRefusal(toolID: string, peerOrigin: () => boolean): Error | undefined {
  if (!PEER_BLOCKED_TOOLS.has(toolID) || !peerOrigin()) return undefined
  return new Error(`${toolID} is not available while answering a message from another session; ask the user`)
}

export const resolve = Effect.fn("SessionTools.resolve")(function* (input: {
  agent: Agent.Info
  model: Provider.Model
  session: Session.Info
  processor: Pick<SessionProcessor.Handle, "message" | "updateToolCall" | "completeToolCall">
  bypassAgentCheck: boolean
  messages: SessionV1.WithParts[]
  promptOps: TaskPromptOps
  /** Pre-resolved askSupervisor from SupervisorRegistryService — used by decideAskRouting for
   *  orchestrator peer detection and system-agent classification. Resolved at
   *  the call site (prompt.ts) where agentID and SupervisorRegistryService are available. */
  askSupervisor?: { agent: string; background: boolean; mode: string; parentSupervisorID?: string }
  /** Task row this turn is bound to (supervisor task_id). Carried to Tool.Context.taskId. Ported from MiMo prompt.ts:1298. */
  taskId?: string
  /** Supervisor id of this turn's registry row ("main" for a top-level session). Carried to Tool.Context.supervisorID. */
  supervisorID?: string
  /** Per-supervisor tool allowlist from the supervisor row (undefined = full access). Ported from MiMo prompt.ts:1234-1244. */
  toolWhitelist?: readonly string[]
}) {
  const tools: Record<string, AITool> = {}
  // request-local MCP search catalog holder. Ported from MiMo v0.1.12
  // session/prompt.ts:1253-1265. The context() closure below reads it at execute
  // time; the holder is filled at the end of this pass.
  const mcpCatalog: { current: McpToolSearchCatalog } = { current: createMcpToolSearchCatalog([]) }
  const run = yield* EffectBridge.make()
  const plugin = yield* Plugin.Service
  const permission = yield* Permission.Service
  const registry = yield* ToolRegistry.Service
  const mcp = yield* MCP.Service
  const truncate = yield* Truncate.Service
  const flags = yield* RuntimeFlags.Service
  // Optional supervisor registry so tool progress/completion refreshes this turn's own row (MiMo v0.1.12 session/projectors.ts:134-168).
  const supervisorRegistry = Option.getOrUndefined(yield* Effect.serviceOption(SupervisorRegistryService.Service))
  const touchActivity = (force = false) =>
    supervisorRegistry
      ? supervisorRegistry
          .touchActivity(input.session.id, input.supervisorID ?? "main", force ? { force: true } : undefined)
          // ignoreCause: a busy registry write dies inside Effect.sync/promise, which Effect.ignore lets through.
          .pipe(Effect.ignoreCause)
      : Effect.void

  // A call that waits for a person is not stuck: without this a child whose permission ask stayed open past the stall
  // window was reported to its parent as stalled.
  const whileWaiting = <A, E, R>(ask: Effect.Effect<A, E, R>) =>
    Effect.raceFirst(ask, touchActivity().pipe(Effect.delay(ASK_ACTIVITY_INTERVAL), Effect.forever))

  const context = (args: Record<string, unknown>, options: ToolExecutionOptions): Tool.Context => {
    // Hordecode-own (TOCTOU guard): listeners that run only when a permission question is really shown.
    const questionListeners: Array<() => void> = []
    const routing = decideAskRouting({
      agentName: input.agent.name,
      sessionParentID: input.session.parentID,
      askSupervisor: input.askSupervisor,
      orchestratorEnabled: Flag.HORDECODE_EXPERIMENTAL_ORCHESTRATOR,
    })
    return {
      sessionID: input.session.id,
      abort: options.abortSignal!,
      messageID: input.processor.message.id,
      callID: options.toolCallId,
      extra: {
        model: input.model,
        variant: input.processor.message.variant,
        bypassAgentCheck: input.bypassAgentCheck,
        promptOps: input.promptOps,
        // FORK_DELTA: MiMo session/prompt.ts:1874 passes the search catalog here.
        mcpToolSearch: mcpCatalog.current,
      },
      agent: input.agent.name,
      // Ported from MiMo prompt.ts:1298 (taskId: input.task_id).
      taskId: input.taskId,
      // Ported from MiMo prompt.ts:1297 (actorID: input.agentID).
      supervisorID: input.supervisorID,
      messages: input.messages,
      interactive: routing.interactive,
      // Tool metadata progress touches this turn's own supervisor row (MiMo v0.1.12 session/projectors.ts:134-168).
      metadata: (val) =>
        input.processor.updateToolCall(options.toolCallId, (match) => {
          if (!["running", "pending"].includes(match.state.status)) return match
          return {
            ...match,
            state: {
              title: val.title,
              metadata: val.metadata,
              status: "running",
              input: args,
              time: match.state.status === "running" ? match.state.time : { start: Date.now() },
            },
          }
        }).pipe(Effect.andThen(touchActivity())),
      // Hordecode-own (TOCTOU guard): a tool learns whether a permission question was really shown.
      onQuestionShown: (listener) => {
        questionListeners.push(listener)
      },
      // Forward the tool abort signal so a pending prompt closes when the turn is aborted.
      ask: (req) =>
        permission
          .ask(
            {
              ...req,
              ...routing,
              sessionID: input.session.id,
              tool: { messageID: input.processor.message.id, callID: options.toolCallId },
              ruleset: Agent.runtimePermission(input.agent, input.session.permission),
            },
            options.abortSignal,
            () => {
              for (const listener of questionListeners) listener()
            },
          )
          .pipe(Effect.orDie, whileWaiting),
      denied: (req) =>
        permission
          .ask({
            permission: req.permission,
            patterns: req.patterns,
            always: [],
            metadata: {},
            denyOnly: true,
            ...routing,
            sessionID: input.session.id,
            tool: { messageID: input.processor.message.id, callID: options.toolCallId },
            ruleset: Agent.runtimePermission(input.agent, input.session.permission),
          })
          .pipe(Effect.orDie),
    }
  }

  const registryTools = yield* registry.tools({
    modelID: ModelV2.ID.make(input.model.api.id),
    providerID: input.model.providerID,
    agent: input.agent,
    permission: input.session.permission,
  })
  for (const item of registryTools) {
    const schema = ProviderTransform.schema(input.model, ToolJsonSchema.fromTool(item))
    tools[item.id] = tool({
      description: item.description,
      inputSchema: jsonSchema(schema),
      execute(args, options) {
        return run.promise(
          Effect.gen(function* () {
            const ctx = context(args, options)
            const refusal = peerToolRefusal(item.id, () => isPeerOrigin(ctx.sessionID, ctx.messageID))
            if (refusal) return yield* Effect.die(refusal)
            yield* plugin.trigger(
              "tool.execute.before",
              { tool: item.id, sessionID: ctx.sessionID, callID: ctx.callID },
              { args },
            )
            const result = yield* item.execute(args, ctx)
            // Hordecode-own: apply_patch reports its touched paths (including move targets) in result.metadata.files;
            // opencode 1.19.6 tool/apply_patch.ts and MiMo 0.1.11 have no read ledger to record them in.
            ReadLedger.note({
              sessionID: ctx.sessionID,
              tool: item.id,
              args,
              cwd: input.session.directory,
              result: result.metadata,
            })
            const output = {
              ...result,
              attachments: result.attachments?.map((attachment) => ({
                ...attachment,
                id: PartID.ascending(),
                sessionID: ctx.sessionID,
                messageID: input.processor.message.id,
              })),
            }
            yield* plugin.trigger(
              "tool.execute.after",
              { tool: item.id, sessionID: ctx.sessionID, callID: ctx.callID, args },
              output,
            )
            if (options.abortSignal?.aborted) {
              yield* input.processor.completeToolCall(options.toolCallId, output)
            }
            return output
          }).pipe(
            // Tool completion touches this turn's own supervisor row (MiMo v0.1.12 session/projectors.ts:134-168).
            Effect.ensuring(touchActivity(true)),
          ),
        )
      },
    })
  }

  const hasMcpResourceServer = Object.values(yield* mcp.clients()).some(
    (client) => !!client.getServerCapabilities()?.resources,
  )
  if (hasMcpResourceServer) {
    tools[MCP_RESOURCE_TOOLS.list] = tool({
      description:
        "Lists resources provided by connected MCP servers. Resources provide context such as files, database schemas, or application-specific information.",
      inputSchema: jsonSchema(
        ProviderTransform.schema(input.model, {
          type: "object",
          properties: {
            server: {
              type: "string",
              description: "Optional MCP server name. When omitted, lists resources from every connected server.",
            },
          },
          additionalProperties: false,
        }),
      ),
      execute(args, opts) {
        return run.promise(
          Effect.gen(function* () {
            const parsed = parseListMcpResourcesArgs(args)
            const ctx = context(toRecord(args), opts)
            const clients = yield* mcp.clients()
            const resourceServers = Object.entries(clients)
              .filter((entry) => !!entry[1].getServerCapabilities()?.resources)
              .map((entry) => entry[0])
              .sort((a, b) => a.localeCompare(b))
            if (parsed.server && !resourceServers.includes(parsed.server)) {
              throw new Error(
                resourceServers.length === 0
                  ? `MCP server "${parsed.server}" does not support resources`
                  : `MCP server "${parsed.server}" does not support resources. Available resource servers: ${resourceServers.join(", ")}`,
              )
            }
            const permissionPatterns = parsed.server
              ? [`mcp:${parsed.server}:*`]
              : resourceServers.map((server) => `mcp:${server}:*`)
            yield* plugin.trigger(
              "tool.execute.before",
              { tool: MCP_RESOURCE_TOOLS.list, sessionID: ctx.sessionID, callID: opts.toolCallId },
              { args },
            )
            yield* ctx.ask({
              permission: "read",
              metadata: parsed.server ? { server: parsed.server } : {},
              patterns: permissionPatterns,
              always: permissionPatterns,
            })

            const resources = Object.values(yield* mcp.resources(parsed.server))
            const filtered = resources
              .filter((resource) => !parsed.server || resource.client === parsed.server)
              .toSorted((a, b) =>
                (a.client + "\u0000" + a.name + "\u0000" + a.uri).localeCompare(
                  b.client + "\u0000" + b.name + "\u0000" + b.uri,
                ),
              )
            const content = JSON.stringify({ resources: filtered.map(formatMcpResource) }, null, 2)
            const truncated = yield* truncate.output(content, {}, input.agent)
            const output = {
              title: parsed.server ? `MCP resources: ${parsed.server}` : "MCP resources",
              metadata: {
                count: filtered.length,
                servers: resourceServers,
                ...(parsed.server ? { server: parsed.server } : {}),
                truncated: truncated.truncated,
                ...(truncated.truncated && { outputPath: truncated.outputPath }),
              },
              output: truncated.content,
            }
            yield* plugin.trigger(
              "tool.execute.after",
              { tool: MCP_RESOURCE_TOOLS.list, sessionID: ctx.sessionID, callID: opts.toolCallId, args },
              output,
            )
            if (opts.abortSignal?.aborted) {
              yield* input.processor.completeToolCall(opts.toolCallId, output)
            }
            return output
          }).pipe(
            // Tool completion touches this turn's own supervisor row (MiMo v0.1.12 session/projectors.ts:134-168).
            Effect.ensuring(touchActivity(true)),
          ),
        )
      },
    })

    tools[MCP_RESOURCE_TOOLS.listTemplates] = tool({
      description:
        "Lists resource templates provided by connected MCP servers. Resource templates are parameterized resources that can be read after filling in their URI template.",
      inputSchema: jsonSchema(
        ProviderTransform.schema(input.model, {
          type: "object",
          properties: {
            server: {
              type: "string",
              description:
                "Optional MCP server name. When omitted, lists resource templates from every connected server.",
            },
          },
          additionalProperties: false,
        }),
      ),
      execute(args, opts) {
        return run.promise(
          Effect.gen(function* () {
            const parsed = parseListMcpResourcesArgs(args)
            const ctx = context(toRecord(args), opts)
            const clients = yield* mcp.clients()
            const resourceServers = Object.entries(clients)
              .filter((entry) => !!entry[1].getServerCapabilities()?.resources)
              .map((entry) => entry[0])
              .sort((a, b) => a.localeCompare(b))
            if (parsed.server && !resourceServers.includes(parsed.server)) {
              throw new Error(
                resourceServers.length === 0
                  ? `MCP server "${parsed.server}" does not support resources`
                  : `MCP server "${parsed.server}" does not support resources. Available resource servers: ${resourceServers.join(", ")}`,
              )
            }
            const permissionPatterns = parsed.server
              ? [`mcp:${parsed.server}:*`]
              : resourceServers.map((server) => `mcp:${server}:*`)
            yield* plugin.trigger(
              "tool.execute.before",
              { tool: MCP_RESOURCE_TOOLS.listTemplates, sessionID: ctx.sessionID, callID: opts.toolCallId },
              { args },
            )
            yield* ctx.ask({
              permission: "read",
              metadata: parsed.server ? { server: parsed.server } : {},
              patterns: permissionPatterns,
              always: permissionPatterns,
            })

            const templates = Object.values(yield* mcp.resourceTemplates(parsed.server))
            const filtered = templates
              .filter((template) => !parsed.server || template.client === parsed.server)
              .toSorted((a, b) =>
                (a.client + "\u0000" + a.name + "\u0000" + a.uriTemplate).localeCompare(
                  b.client + "\u0000" + b.name + "\u0000" + b.uriTemplate,
                ),
              )
            const content = JSON.stringify({ resourceTemplates: filtered.map(formatMcpResourceTemplate) }, null, 2)
            const truncated = yield* truncate.output(content, {}, input.agent)
            const output = {
              title: parsed.server ? `MCP resource templates: ${parsed.server}` : "MCP resource templates",
              metadata: {
                count: filtered.length,
                servers: resourceServers,
                ...(parsed.server ? { server: parsed.server } : {}),
                truncated: truncated.truncated,
                ...(truncated.truncated && { outputPath: truncated.outputPath }),
              },
              output: truncated.content,
            }
            yield* plugin.trigger(
              "tool.execute.after",
              { tool: MCP_RESOURCE_TOOLS.listTemplates, sessionID: ctx.sessionID, callID: opts.toolCallId, args },
              output,
            )
            if (opts.abortSignal?.aborted) {
              yield* input.processor.completeToolCall(opts.toolCallId, output)
            }
            return output
          }).pipe(
            // Tool completion touches this turn's own supervisor row (MiMo v0.1.12 session/projectors.ts:134-168).
            Effect.ensuring(touchActivity(true)),
          ),
        )
      },
    })

    tools[MCP_RESOURCE_TOOLS.read] = tool({
      description:
        "Read a specific resource from an MCP server using the server name and resource URI. The URI is an MCP identifier and does not need to be a file URL.",
      inputSchema: jsonSchema(
        ProviderTransform.schema(input.model, {
          type: "object",
          properties: {
            server: {
              type: "string",
              description: "MCP server name exactly as returned by list_mcp_resources.",
            },
            uri: {
              type: "string",
              description: "Resource URI to read. Use the exact URI string returned by list_mcp_resources.",
            },
          },
          required: ["server", "uri"],
          additionalProperties: false,
        }),
      ),
      execute(args, opts) {
        return run.promise(
          Effect.gen(function* () {
            const parsed = parseReadMcpResourceArgs(args)
            const ctx = context(toRecord(args), opts)
            const clients = yield* mcp.clients()
            const client = clients[parsed.server]
            if (!client) {
              throw new Error(`MCP server "${parsed.server}" is not connected`)
            }
            if (!client.getServerCapabilities()?.resources) {
              throw new Error(`MCP server "${parsed.server}" does not support resources`)
            }
            yield* plugin.trigger(
              "tool.execute.before",
              { tool: MCP_RESOURCE_TOOLS.read, sessionID: ctx.sessionID, callID: opts.toolCallId },
              { args },
            )
            yield* ctx.ask({
              permission: "read",
              metadata: { server: parsed.server, uri: parsed.uri },
              patterns: [`mcp:${parsed.server}:${parsed.uri}`],
              always: [`mcp:${parsed.server}:*`],
            })

            const content = yield* mcp.readResource(parsed.server, parsed.uri).pipe(
              Effect.mapError(
                (error) => new Error(`Failed to read MCP resource ${parsed.server}/${parsed.uri}: ${error.message}`),
              ),
            )

            const formatted = formatMcpResourceContent(parsed.server, parsed.uri, content)
            const truncated = yield* truncate.output(formatted.text, {}, input.agent)
            const output = {
              title: `MCP resource: ${parsed.uri}`,
              metadata: {
                server: parsed.server,
                uri: parsed.uri,
                contents: formatted.contents,
                attachments: formatted.attachments.length,
                truncated: truncated.truncated,
                ...(truncated.truncated && { outputPath: truncated.outputPath }),
              },
              output: truncated.content,
              attachments: formatted.attachments.map((attachment) => ({
                ...attachment,
                id: PartID.ascending(),
                sessionID: ctx.sessionID,
                messageID: input.processor.message.id,
              })),
            }
            yield* plugin.trigger(
              "tool.execute.after",
              { tool: MCP_RESOURCE_TOOLS.read, sessionID: ctx.sessionID, callID: opts.toolCallId, args },
              output,
            )
            if (opts.abortSignal?.aborted) {
              yield* input.processor.completeToolCall(opts.toolCallId, output)
            }
            return output
          }).pipe(
            // Tool completion touches this turn's own supervisor row (MiMo v0.1.12 session/projectors.ts:134-168).
            Effect.ensuring(touchActivity(true)),
          ),
        )
      },
    })
  }

  // The tool only refuses on a model that takes no images, so such a model is not offered it.
  if (!input.model.capabilities?.input?.image) delete tools.view_image

  if (flags.experimentalCodeMode)
    return applyCheckpointWriterContract(applyToolWhitelist(tools, input.toolWhitelist), input.agent.name)

  // FORK_DELTA: defer every MCP tool by default and expose only the names a
  // completed mcp_tool_search loaded in this session's history. Ported from
  // MiMo v0.1.12 session/prompt.ts:1253-1711 (defer/search exposure); MiMo
  // dispatches through mcp_tool_use, Hordecode loads the matched schemas into
  // the next resolve instead (see mcp-tool-search.ts:50-52).
  const mcpSearchEntries: McpToolSearchEntry[] = []
  const deferredMcpTools: { key: string; item: AITool }[] = []
  const mcpWhitelist = input.toolWhitelist ? new Set(input.toolWhitelist) : undefined
  // MiMo 0.1.12 session/prompt.ts:1483,1503 applies the agent allowlist to MCP tools.
  const agentToolAllowlist = input.agent.toolAllowlist ? new Set(input.agent.toolAllowlist) : undefined
  for (const [key, entry] of Object.entries(yield* mcp.tools())) {
    // Passes the resolved server and timeouts so the bridge bounds idle and execution
    // (upstream opencode 2.2.5 packages/core/src/mcp/client.ts:369-436).
    const item = McpCatalog.convertTool(entry.def, entry.client, entry.server, entry.timeouts, entry.live)
    const execute = item.execute
    if (!execute) continue
    if (agentToolAllowlist && !agentToolAllowlist.has(key)) continue

    const schema = yield* Effect.promise(() => Promise.resolve(asSchema(item.inputSchema).jsonSchema))
    const transformed = ProviderTransform.schema(input.model, { ...schema, properties: schema.properties ?? {} })
    item.inputSchema = jsonSchema(transformed)
    if (!mcpWhitelist || mcpWhitelist.has(key)) {
      mcpSearchEntries.push({
        name: key,
        description: item.description ?? "",
        parameters: transformed as unknown as McpToolSearchEntry["parameters"],
        server: McpCatalog.serverPrefix(entry.server),
      })
    }
    item.execute = (args, opts) =>
      run.promise(
        Effect.gen(function* () {
          const ctx = context(args, opts)
          yield* plugin.trigger(
            "tool.execute.before",
            { tool: key, sessionID: ctx.sessionID, callID: opts.toolCallId },
            { args },
          )
          const result: Awaited<ReturnType<NonNullable<typeof execute>>> = yield* Effect.gen(function* () {
            yield* ctx.ask({ permission: key, metadata: {}, patterns: ["*"], always: ["*"] })
            return yield* Effect.promise(() => execute(args, opts))
          }).pipe(
            Effect.withSpan("Tool.execute", {
              attributes: {
                "tool.name": key,
                "tool.call_id": opts.toolCallId,
                "session.id": ctx.sessionID,
                "message.id": input.processor.message.id,
              },
            }),
          )
          yield* plugin.trigger(
            "tool.execute.after",
            { tool: key, sessionID: ctx.sessionID, callID: opts.toolCallId, args },
            result,
          )

          const textParts: string[] = []
          const attachments: Omit<SessionV1.FilePart, "id" | "sessionID" | "messageID">[] = []
          for (const contentItem of result.content) {
            if (contentItem.type === "text") textParts.push(contentItem.text)
            else if (contentItem.type === "image") {
              attachments.push({
                type: "file",
                mime: contentItem.mimeType,
                url: `data:${contentItem.mimeType};base64,${contentItem.data}`,
              })
            } else if (contentItem.type === "resource") {
              const { resource } = contentItem
              if (resource.text) textParts.push(resource.text)
              if (resource.blob) {
                const mime = resource.mimeType ?? "application/octet-stream"
                const size = base64Size(resource.blob)
                if (!SUPPORTED_MCP_RESOURCE_ATTACHMENT_MIMES.has(mime)) {
                  textParts.push(
                    `[Binary MCP resource omitted: ${resource.uri} (${mime}, ${formatBytes(size)}) is not a supported attachment type]`,
                  )
                  continue
                }
                if (size > MAX_MCP_RESOURCE_BLOB_BYTES) {
                  textParts.push(
                    `[Binary MCP resource omitted: ${resource.uri} (${mime}, ${formatBytes(size)}) exceeds ${formatBytes(MAX_MCP_RESOURCE_BLOB_BYTES)}]`,
                  )
                  continue
                }
                attachments.push({
                  type: "file",
                  mime,
                  url: `data:${mime};base64,${resource.blob}`,
                  filename: resource.uri,
                })
              }
            }
          }

          const truncated = yield* truncate.output(textParts.join("\n\n"), {}, input.agent)
          const metadata = {
            ...result.metadata,
            truncated: truncated.truncated,
            ...(truncated.truncated && { outputPath: truncated.outputPath }),
          }

          const output = {
            title: "",
            metadata,
            output: truncated.content,
            attachments: attachments.map((attachment) => ({
              ...attachment,
              id: PartID.ascending(),
              sessionID: ctx.sessionID,
              messageID: input.processor.message.id,
            })),
            content: result.content,
          }
          if (opts.abortSignal?.aborted) {
            yield* input.processor.completeToolCall(opts.toolCallId, output)
          }
          return output
        }).pipe(
          // Tool completion touches this turn's own supervisor row (MiMo v0.1.12 session/projectors.ts:134-168).
          Effect.ensuring(touchActivity(true)),
        ),
      )
    deferredMcpTools.push({ key, item })
  }

  mcpCatalog.current = createMcpToolSearchCatalog(
    mcpSearchEntries.toSorted((a, b) => a.name.localeCompare(b.name)),
  )
  // Mode/env handling is Hordecode own design; MiMo v0.1.12
  // tool/gpt.ts:1-9 gates GPT models into search mode. Read at resolve time so tests and env
  // changes between turns take effect.
  const configuredMode = parseMcpToolSearchMode(
    process.env["HORDECODE_MCP_TOOL_SEARCH"] ?? process.env["OPENCODE_MCP_TOOL_SEARCH"],
  )
  // MiMo v0.1.12 tool/gpt.ts:1-9; GPT models always use the
  // search tool, gpt-oss and non-GPT models keep the configured mode.
  const mode = isGptModel(input.model.api.id) ? ({ type: "always" } as const) : configuredMode
  const rootID = yield* sessionTreeRoot({ id: input.session.id, parentID: input.session.parentID })
  const treeState = mcpDeferralByRoot.get(rootID)
  const deferredEarlier = hasMcpToolSearchPart(input.messages) || treeState?.deferred === true
  const deferMcpTools = shouldDeferMcpTools(
    mode,
    mcpCatalog.current.entries,
    input.model.limit?.context ?? 0,
    deferredEarlier,
  )
  const ownLoadedMcpTools = matchedMcpToolNames(input.messages)
  // A root keeps the original history-scoped exposure: its model prefix is the
  // one children mirror, so it must not gain tools a child loaded. A child adds
  // the root's accumulated set to its own, which is what the parent prefix had.
  const isTreeRoot = rootID === input.session.id
  const loadedMcpTools = isTreeRoot
    ? ownLoadedMcpTools
    : new Set([...(treeState?.loaded ?? []), ...ownLoadedMcpTools])
  if (deferMcpTools) {
    mcpDeferralByRoot.set(rootID, {
      deferred: true,
      loaded: new Set([...(treeState?.loaded ?? []), ...ownLoadedMcpTools]),
    })
  }
  // Search exposure follows the defer decision: MiMo gates the search tool on
  // searchExposed = deferMcpTools, so an exposed tool that would flip the list
  // must not survive a non-deferred resolve.
  if (!deferMcpTools) delete tools[MCP_TOOL_SEARCH_ID]
  const searchTool = tools[MCP_TOOL_SEARCH_ID]
  if (searchTool)
    tools[MCP_TOOL_SEARCH_ID] = {
      ...searchTool,
      description: mcpToolSearchDescription(mcpCatalog.current.entries, input.model.limit?.context ?? 0),
    }
  for (const { key, item } of deferredMcpTools) {
    if (!deferMcpTools || loadedMcpTools.has(key)) tools[key] = item
  }

  return applyCheckpointWriterContract(applyToolWhitelist(tools, input.toolWhitelist), input.agent.name)
})

// MiMo v0.1.12 session/prompt.ts:1685-1709 treats any search/use
// part as evidence that deferral already happened; the decision is sticky.
function hasMcpToolSearchPart(messages: SessionV1.WithParts[]) {
  return messages.some((message) =>
    message.parts.some((part) => part.type === "tool" && part.tool === MCP_TOOL_SEARCH_ID),
  )
}

// Walk parentID to the top of the session tree. The store is looked
// up optionally so unit callers without Session.Service keep their own id as
// the root; production call sites always provide it.
function sessionTreeRoot(input: { id: SessionID; parentID?: SessionID }) {
  return Effect.gen(function* () {
    if (!input.parentID) return input.id
    const sessions = Option.getOrUndefined(yield* Effect.serviceOption(Session.Service))
    if (!sessions) return input.id
    const seen = new Set<string>()
    let root = input.id
    let parent: SessionID | undefined = input.parentID
    while (parent && !seen.has(parent)) {
      seen.add(parent)
      root = parent
      parent = (yield* sessions.get(parent).pipe(Effect.orElseSucceed(() => undefined)))?.parentID
    }
    return root
  })
}

export function resetMcpToolSearchDeferral() {
  mcpDeferralByRoot.clear()
}

/** Test seam: number of session-tree roots holding deferral state. */
export function mcpToolSearchDeferralSize() {
  return mcpDeferralByRoot.size
}

// MiMo v0.1.12 tool/mcp-tool-search.ts:236-255 stores matched names in
// the completed part metadata; this reads them back for the next resolve.
function matchedMcpToolNames(messages: SessionV1.WithParts[]) {
  const names = new Set<string>()
  for (const message of messages) {
    for (const part of message.parts) {
      if (part.type !== "tool" || part.tool !== MCP_TOOL_SEARCH_ID) continue
      if (part.state.status !== "completed") continue
      const matched = part.state.metadata.matchedTools
      if (!Array.isArray(matched)) continue
      for (const name of matched) {
        if (typeof name === "string") names.add(name)
      }
    }
  }
  return names
}

// Per-supervisor tool allowlist. Ported from MiMo prompt.ts:1234-1281 (whitelist and
// rejectionFor) with the execute-time rejection of :1354 and :1493. A tool outside the
// list stays in the map, so the schema list does not change (see supervisor/src/spawn.ts:74-83
// on fork-agent schema parity); its execute returns a rejection and never runs. The MCP
// tool-search tool is exempt, as in MiMo. Unlike MiMo, the MCP resource tools are gated
// too, because they are tools a supervisor must not reach outside its list.
function applyToolWhitelist(tools: Record<string, AITool>, whitelist: readonly string[] | undefined) {
  if (!whitelist) return tools
  const allowed = new Set(whitelist)
  for (const [key, item] of Object.entries(tools)) {
    if (allowed.has(key) || key === MCP_TOOL_SEARCH_ID) continue
    tools[key] = {
      ...item,
      execute: async () => ({
        title: "Tool not permitted",
        metadata: { rejected: true, reason: "tool-whitelist" },
        output: `The "${key}" tool is not in this supervisor's whitelist. Allowed tools: ${[...allowed].join(", ") || "(none)"}.`,
        attachments: [],
      }),
    }
  }
  return tools
}

// CW1: mirrors the execute-time rejection in core prompt.ts (opencode
// prompt.ts:1234-1281 / fork prompt.ts); the tool stays in the dispatch map.
// Checkpoint-writer execution contract. A fork:false writer request advertises
// only the contract (ForkContext.toolSchema); a call that still arrives is
// refused here with a model-visible error.
function applyCheckpointWriterContract(tools: Record<string, AITool>, agentName: string) {
  if (agentName !== "checkpoint-writer") return tools
  for (const [key, item] of Object.entries(tools)) {
    const refusal = checkpointWriterToolRefusal(agentName, key)
    if (!refusal) continue
    tools[key] = {
      ...item,
      execute: async () => ({
        title: "Tool not permitted",
        metadata: { rejected: true, reason: "checkpoint-writer-tool" },
        output: refusal,
        attachments: [],
      }),
    }
  }
  return tools
}

function toRecord(value: unknown) {
  if (isRecord(value)) return value
  return {}
}

function parseListMcpResourcesArgs(value: unknown) {
  const args = toRecord(value)
  return { server: optionalString(args, "server") }
}

function parseReadMcpResourceArgs(value: unknown) {
  const args = toRecord(value)
  return { server: requiredString(args, "server"), uri: requiredString(args, "uri") }
}

function optionalString(args: Record<string, unknown>, key: string) {
  const value = args[key]
  if (value === undefined || value === null || value === "") return undefined
  if (typeof value !== "string") throw new Error(`${key} must be a string`)
  return value
}

function requiredString(args: Record<string, unknown>, key: string) {
  const value = optionalString(args, key)
  if (value) return value
  throw new Error(`${key} is required`)
}

function formatMcpResource(resource: MCP.Resource) {
  const result = Object.fromEntries(Object.entries(resource).filter((entry) => entry[0] !== "client"))
  return { ...result, server: resource.client }
}

function formatMcpResourceTemplate(template: Record<string, unknown> & { client: string }) {
  const result = Object.fromEntries(Object.entries(template).filter((entry) => entry[0] !== "client"))
  return { ...result, server: template.client }
}

function formatMcpResourceContent(server: string, uri: string, content: { contents: unknown }) {
  const items = (Array.isArray(content.contents) ? content.contents : [content.contents]).filter(isRecord)
  const text: string[] = []
  const attachments: Omit<SessionV1.FilePart, "id" | "sessionID" | "messageID">[] = []

  for (const item of items) {
    const itemUri = typeof item.uri === "string" ? item.uri : uri
    const mime = typeof item.mimeType === "string" ? item.mimeType : "application/octet-stream"
    if (typeof item.text === "string") {
      text.push(`Resource: ${itemUri}\nMIME: ${mime}\n${item.text}`)
      continue
    }
    if (typeof item.blob === "string") {
      const size = base64Size(item.blob)
      if (!SUPPORTED_MCP_RESOURCE_ATTACHMENT_MIMES.has(mime)) {
        text.push(
          `[Binary MCP resource omitted: ${itemUri} (${mime}, ${formatBytes(size)}) is not a supported attachment type]`,
        )
        continue
      }
      if (size > MAX_MCP_RESOURCE_BLOB_BYTES) {
        text.push(
          `[Binary MCP resource omitted: ${itemUri} (${mime}, ${formatBytes(size)}) exceeds ${formatBytes(MAX_MCP_RESOURCE_BLOB_BYTES)}]`,
        )
        continue
      }
      text.push(`[Binary MCP resource attached: ${itemUri} (${mime})]`)
      attachments.push({
        type: "file",
        mime,
        url: `data:${mime};base64,${item.blob}`,
        filename: itemUri,
      })
      continue
    }
    text.push(`[MCP resource content without text or blob: ${itemUri}]`)
  }

  return {
    contents: items.length,
    attachments,
    text: text.join("\n\n") || `MCP resource ${uri} from ${server} returned no contents.`,
  }
}

function base64Size(value: string) {
  const trimmed = value.replace(/\s/g, "")
  const padding = trimmed.endsWith("==") ? 2 : trimmed.endsWith("=") ? 1 : 0
  return Math.max(0, Math.floor((trimmed.length * 3) / 4) - padding)
}

function formatBytes(value: number) {
  if (value < 1024) return `${value} B`
  if (value < 1024 * 1024) return `${Math.ceil(value / 1024)} KB`
  return `${Math.ceil(value / (1024 * 1024))} MB`
}

export * as SessionTools from "./tools"
