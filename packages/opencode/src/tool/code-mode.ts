import * as Tool from "./tool"
import { CallToolResultSchema, type CallToolResult } from "@modelcontextprotocol/sdk/types.js"
import { Cause, Effect, Schema } from "effect"
import { CodeMode, Tool as SandboxTool, toolError } from "@opencode-ai/codemode"
import { MCP } from "@/mcp"
import { McpCatalog } from "@/mcp/catalog"
import { Agent } from "@/agent/agent"
import { Session } from "@/session/session"
import { Permission } from "@/permission"
import { Plugin } from "@/plugin"
import { fromSchema } from "./json-schema"

export const CODE_MODE_TOOL = "execute"

// FORK_DELTA: TL2 port of MiMo v0.1.16 packages/cli/src/tool/tool-script.txt:1,
// narrowed to the MCP-only tool tree this execute tool exposes.
const DESCRIPTION = [
  "Execute JavaScript to orchestrate the MCP tools available to this execution.",
  "Write a script body that returns a small JSON-serializable aggregate. The global `tools` object exposes each available MCP tool; each call returns a promise.",
  "Use this to batch independent calls with `Promise.all`, transform results programmatically, or keep large intermediate outputs out of the conversation. The runtime is a confined JavaScript subset and surrounding agent tools are not exposed.",
].join(" ")

// FORK_DELTA: builtins exposed to CodeMode, ported from MiMo v0.1.18
// packages/cli/src/tool/tool-script.ts:599-680 and tool-script-ref.ts:35-50.
// Late-bound: the registry constructs this tool, so it fills the ref at init.
export const builtinRegistry: { current: readonly Tool.Def[] } = { current: [] }

// Recursive and internal tools stay outside scripts: orchestration can re-enter this tool,
// and the sentinels only make sense to the outer tool loop.
const BUILTIN_EXCLUDED = new Set([
  CODE_MODE_TOOL,
  "mcp_tool_search",
  "invalid",
  "session",
  "workflow",
  "task",
  "supervisor",
])

const EXEC_COMMAND_ALIAS = "exec_command"
const EXEC_COMMAND_TARGET = "bash"
const EXEC_COMMAND_DESCRIPTION =
  "Runs a shell command through the permission-gated bash executor. `workdir` defaults to the current session directory."

const ExecCommandParameters = Schema.Struct({
  cmd: Schema.optional(Schema.String).annotate({ description: "Shell command to execute." }),
  command: Schema.optional(Schema.String).annotate({ description: "Shell command to execute (alias of cmd)." }),
  yield_time_ms: Schema.optional(Schema.Number).annotate({
    description: "Wait budget in milliseconds; maps to the bash timeout.",
  }),
  workdir: Schema.optional(Schema.String).annotate({ description: "Working directory for the command." }),
  description: Schema.optional(Schema.String).annotate({
    description: "Short description of what the command does when provided.",
  }),
})

function execCommandArgs(input: unknown): Record<string, unknown> {
  const args = (input ?? {}) as Record<string, unknown>
  return {
    command: args.cmd ?? args.command,
    ...(args.yield_time_ms !== undefined ? { timeout: args.yield_time_ms } : {}),
    ...(args.workdir !== undefined ? { workdir: args.workdir } : {}),
    ...(args.description !== undefined ? { description: args.description } : {}),
  }
}

export const Parameters = Schema.Struct({
  code: Schema.String.annotate({
    description: "Script body executed by the confined interpreter.",
  }),
})

type CallEntry = { tool: string; status: "running" | "completed" | "error"; input?: Record<string, unknown> }

type Metadata = {
  toolCalls: CallEntry[]
  error?: boolean
}

type Attachment = NonNullable<Tool.ExecuteResult["attachments"]>[number]

type CatalogEntry = {
  path: string
  key: string
  server: string
  local: string
  tool: MCP.McpTool
}

function groupByServer(mcpTools: Record<string, MCP.McpTool>, servers: readonly string[]): Map<string, CatalogEntry[]> {
  const byLongest = [...servers].sort((a, b) => b.length - a.length)
  const groups = new Map<string, CatalogEntry[]>()
  for (const key of Object.keys(mcpTools).sort((a, b) => a.localeCompare(b))) {
    const server =
      byLongest.find((name) => key.startsWith(name + "_")) ?? (key.includes("_") ? key.slice(0, key.indexOf("_")) : key)
    const local = server && key.startsWith(server + "_") ? key.slice(server.length + 1) : key
    const entry: CatalogEntry = {
      path: `${server}.${local}`,
      key,
      server,
      local,
      tool: mcpTools[key]!,
    }
    groups.set(server, [...(groups.get(server) ?? []), entry])
  }
  return groups
}

export function describeCatalog(mcpTools: Record<string, MCP.McpTool>, servers: readonly string[]): string {
  return CodeMode.make({
    tools: {
      ...toolTree(
        [...groupByServer(mcpTools, servers).values()].flat(),
        () => () => Effect.fail(toolError("Tool preview is not executable.")),
      ),
      ...builtinTree(builtinRegistry.current, () => () => Effect.fail(toolError("Tool preview is not executable."))),
    },
  }).instructions()
}

const lastSegment = (uri: string) => {
  const trimmed = uri.split(/[?#]/, 1)[0]!.replace(/\/+$/, "")
  const segment = trimmed.slice(trimmed.lastIndexOf("/") + 1)
  return segment.length > 0 ? segment : undefined
}

const dataUrl = (mime: string, base64: string) => `data:${mime};base64,${base64}`

function projectMcpResult(result: CallToolResult, collect: (attachment: Attachment) => void): unknown {
  const text: string[] = []
  let files = 0
  let images = 0
  const push = (attachment: Attachment) => {
    files += 1
    if (attachment.mime.startsWith("image/")) images += 1
    collect(attachment)
  }
  for (const block of result.content) {
    switch (block.type) {
      case "text":
        text.push(block.text)
        break
      case "image":
      case "audio":
        push({ type: "file", mime: block.mimeType, url: dataUrl(block.mimeType, block.data) })
        break
      case "resource": {
        if ("text" in block.resource) {
          text.push(block.resource.text)
          break
        }
        const mime = block.resource.mimeType ?? "application/octet-stream"
        push({ type: "file", mime, url: dataUrl(mime, block.resource.blob), filename: lastSegment(block.resource.uri) })
        break
      }
      case "resource_link":
        // A link is a reference, not fetchable media; hand it to the program instead of the attachment channel.
        text.push(`${block.name}: ${block.uri}`)
        break
    }
  }

  if (result.structuredContent !== undefined && result.structuredContent !== null) return result.structuredContent
  if (text.length > 0) return text.join("\n")
  if (files > 0) {
    const noun = files === images ? "image" : "file"
    return `[${files} ${noun}${files === 1 ? "" : "s"} attached to the result]`
  }
  return null
}

type Run = (input: unknown) => Effect.Effect<unknown, unknown>

function toolTree(catalog: readonly CatalogEntry[], run: (entry: CatalogEntry) => Run) {
  const tree: Record<string, Record<string, SandboxTool.Definition>> = {}
  for (const entry of catalog) {
    const namespace = (tree[entry.server] ??= {})
    namespace[entry.local] = SandboxTool.make({
      description: entry.tool.def.description ?? "",
      input: entry.tool.def.inputSchema as SandboxTool.JsonSchema,
      output: entry.tool.def.outputSchema as SandboxTool.JsonSchema | undefined,
      run: run(entry),
    })
  }
  return tree
}

type BuiltinRunner = (definition: Tool.Def, transform?: (input: unknown) => Record<string, unknown>) => Run

function builtinInput(definition: Tool.Def): SandboxTool.SchemaType {
  if (definition.jsonSchema) return definition.jsonSchema as SandboxTool.JsonSchema
  try {
    return fromSchema(definition.parameters as Schema.Top) as SandboxTool.JsonSchema
  } catch {
    return definition.parameters
  }
}

function builtinTree(definitions: readonly Tool.Def[], run: BuiltinRunner) {
  const byId = new Map(definitions.map((definition) => [definition.id, definition]))
  const tree: Record<string, SandboxTool.Definition> = {}
  for (const definition of definitions) {
    if (BUILTIN_EXCLUDED.has(definition.id)) continue
    tree[definition.id] = SandboxTool.make({
      description: definition.description,
      input: builtinInput(definition),
      run: run(definition),
    })
  }
  const target = byId.get(EXEC_COMMAND_TARGET)
  if (target && !BUILTIN_EXCLUDED.has(EXEC_COMMAND_TARGET)) {
    tree[EXEC_COMMAND_ALIAS] = SandboxTool.make({
      description: `Alias for ${EXEC_COMMAND_TARGET}. ${EXEC_COMMAND_DESCRIPTION}`,
      input: ExecCommandParameters,
      run: run(target, execCommandArgs),
    })
  }
  return tree
}

const invokeBuiltinTool = Effect.fn("CodeMode.invokeBuiltinTool")(function* (input: {
  plugin: Plugin.Interface
  definition: Tool.Def
  args: Record<string, unknown>
  callID: string
  ctx: Tool.Context
  collect: (attachment: Attachment) => void
}) {
  yield* input.plugin.trigger(
    "tool.execute.before",
    { tool: input.definition.id, sessionID: input.ctx.sessionID, callID: input.callID },
    { args: input.args },
  )
  const result = yield* input.definition.execute(input.args, input.ctx)
  for (const attachment of result.attachments ?? []) input.collect(attachment)
  yield* input.plugin.trigger(
    "tool.execute.after",
    { tool: input.definition.id, sessionID: input.ctx.sessionID, callID: input.callID, args: input.args },
    result,
  )
  return result
})

const invokeChildTool = Effect.fn("CodeMode.invokeChildTool")(function* (input: {
  plugin: Plugin.Interface
  entry: CatalogEntry
  args: Record<string, unknown>
  callID: string
  ctx: Tool.Context
}) {
  yield* input.plugin.trigger(
    "tool.execute.before",
    { tool: input.entry.key, sessionID: input.ctx.sessionID, callID: input.callID },
    { args: input.args },
  )
  const result: CallToolResult = yield* Effect.gen(function* () {
    yield* input.ctx.ask({ permission: input.entry.key, metadata: {}, patterns: ["*"], always: ["*"] })
    // Deliberately mirrors McpCatalog.convertTool's transport call so the MCP service stays free of tool-loop concerns.
    return yield* Effect.promise(async () => {
      const raw = await input.entry.tool.client.callTool(
        { name: input.entry.tool.def.name, arguments: input.args },
        CallToolResultSchema,
        {
          resetTimeoutOnProgress: true,
          signal: input.ctx.abort,
          timeout: input.entry.tool.timeout,
          // The MCP SDK only sends a progress token when this hook is present, enabling timeout resets.
          onprogress: () => {},
        },
      )
      if (raw.isError)
        throw new Error(
          raw.content
            .flatMap((item) => (item.type === "text" ? [item.text] : []))
            .filter((text) => text.trim())
            .join("\n\n") || "MCP tool returned an error",
        )
      return raw
    })
  }).pipe(
    Effect.withSpan("Tool.execute", {
      attributes: {
        "tool.name": input.entry.key,
        "tool.call_id": input.callID,
        "session.id": input.ctx.sessionID,
        "message.id": input.ctx.messageID,
      },
    }),
  )
  yield* input.plugin.trigger(
    "tool.execute.after",
    { tool: input.entry.key, sessionID: input.ctx.sessionID, callID: input.callID, args: input.args },
    result,
  )
  return result
})

export const CodeModeTool = Tool.define(
  CODE_MODE_TOOL,
  Effect.gen(function* () {
    const mcp = yield* MCP.Service
    const agents = yield* Agent.Service
    const sessions = yield* Session.Service
    const plugin = yield* Plugin.Service

    const init: Tool.DefWithoutID<typeof Parameters, Metadata> = {
      description: DESCRIPTION,
      parameters: Parameters,
      execute: Effect.fn("CodeMode.execute")(function* (params, ctx) {
        if (ctx.abort.aborted) {
          return {
            title: CODE_MODE_TOOL,
            metadata: { toolCalls: [], error: true },
            output: "Execution cancelled.",
          } satisfies Tool.ExecuteResult<Metadata>
        }
        const agent = yield* agents.get(ctx.agent)
        const session = yield* sessions.get(ctx.sessionID).pipe(Effect.orDie)
        const ruleset = Permission.merge(agent.permission, session.permission ?? [])
        const mcpTools = Permission.visibleTools(yield* mcp.tools(), ruleset)
        const servers = Object.keys(yield* mcp.clients()).map(McpCatalog.sanitize)
        const catalog = [...groupByServer(mcpTools, servers).values()].flat()

        const calls: CallEntry[] = []
        const attachments: Attachment[] = []
        const publish = () =>
          ctx.metadata({ title: CODE_MODE_TOOL, metadata: { toolCalls: calls.map((c) => ({ ...c })) } })

        let childCalls = 0
        const callTool = (entry: CatalogEntry) => (input: unknown) =>
          Effect.gen(function* () {
            childCalls += 1
            const result = yield* invokeChildTool({
              plugin,
              entry,
              args: (input ?? {}) as Record<string, unknown>,
              callID: `${ctx.callID ?? entry.key}/${childCalls}`,
              ctx,
            })
            return projectMcpResult(result, (attachment: Attachment) => void attachments.push(attachment))
          }).pipe(
            Effect.catchCause((cause) => {
              if (Cause.hasInterruptsOnly(cause)) return Effect.interrupt
              const error = Cause.squash(cause)
              return Effect.fail(toolError(error instanceof Error ? error.message : String(error), error))
            }),
          )

        const runBuiltin: BuiltinRunner = (definition, transform) => (input: unknown) =>
          Effect.gen(function* () {
            childCalls += 1
            const args = transform ? transform(input) : ((input ?? {}) as Record<string, unknown>)
            const result = yield* invokeBuiltinTool({
              plugin,
              definition,
              args,
              callID: `${ctx.callID ?? definition.id}/${childCalls}`,
              ctx,
              collect: (attachment: Attachment) => void attachments.push(attachment),
            })
            return result.output
          }).pipe(
            Effect.catchCause((cause) => {
              if (Cause.hasInterruptsOnly(cause)) return Effect.interrupt
              const error = Cause.squash(cause)
              return Effect.fail(toolError(error instanceof Error ? error.message : String(error), error))
            }),
          )

        const runtime = CodeMode.make({
          tools: {
            ...toolTree(catalog, callTool),
            // Builtins are flat (`tools.bash`) and win a root-name collision with an MCP server.
            ...builtinTree(builtinRegistry.current, runBuiltin),
          },
          onToolCallStart: ({ index, name, input }) =>
            Effect.suspend(() => {
              const shown = (() => {
                if (input === null || input === undefined) return
                if (typeof input === "object" && !Array.isArray(input)) {
                  const value = input as Record<string, unknown>
                  return Object.keys(value).length > 0 ? value : undefined
                }
                return { input }
              })()
              calls[index] = { tool: name, status: "running", ...(shown ? { input: shown } : {}) }
              return publish()
            }),
          onToolCallEnd: ({ index, outcome }) =>
            Effect.suspend(() => {
              const current = calls[index]
              if (current) calls[index] = { ...current, status: outcome === "success" ? "completed" : "error" }
              return publish()
            }),
        })

        const abort = Effect.callback<void>((resume) => {
          if (ctx.abort.aborted) return resume(Effect.void)
          const handler = () => resume(Effect.void)
          ctx.abort.addEventListener("abort", handler, { once: true })
          return Effect.sync(() => ctx.abort.removeEventListener("abort", handler))
        })
        const cancelled = (): CodeMode.Result => ({
          ok: false,
          error: { kind: "ExecutionFailure", message: "Execution cancelled." },
          toolCalls: calls.map((call) => ({ name: call.tool })),
        })

        const result = yield* Effect.raceFirst(runtime.execute(params.code), abort.pipe(Effect.map(cancelled)))
        const logs = result.logs ?? []
        const withLogs = (text: string) => {
          if (logs.length === 0) return text
          return text.length > 0 ? `${text}\n\nLogs:\n${logs.join("\n")}` : `Logs:\n${logs.join("\n")}`
        }

        if (!result.ok) {
          if (ctx.abort.aborted) {
            return {
              title: CODE_MODE_TOOL,
              metadata: { toolCalls: calls, error: true },
              output: "Execution cancelled.",
            } satisfies Tool.ExecuteResult<Metadata>
          }
          const hints = (result.error.suggestions ?? []).filter((hint) => !result.error.message.includes(hint))
          return yield* Effect.fail(new Error(withLogs([result.error.message, ...hints].join("\n"))))
        }

        // The interpreter validates returned values as plain JSON, so stringify cannot throw;
        // it yields undefined only for a program that returns undefined.
        const output =
          typeof result.value === "string"
            ? result.value
            : (JSON.stringify(result.value, null, 2) ?? String(result.value))

        return {
          title: CODE_MODE_TOOL,
          metadata: { toolCalls: calls },
          output: withLogs(output),
          ...(attachments.length > 0 ? { attachments } : {}),
        } satisfies Tool.ExecuteResult<Metadata>
      }, Effect.orDie),
    }
    return init
  }),
)
