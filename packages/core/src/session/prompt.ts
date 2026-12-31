/**
 * Core V2 SessionPrompt contract.
 *
 * The V2 loop body retired; opencode V1
 * (packages/opencode/src/session/prompt.ts) is the single session loop. This
 * module keeps the service tag, Interface and input schemas the app and the
 * supervisor mount against: opencode/src/effect/supervisor-node.ts provides
 * this tag from the V1 implementation.
 */
export { AgentAttachment, FileAttachment, Prompt, Source } from "@opencode-ai/schema/prompt"

import { SessionID, MessageID } from "./schema"
import { MessageV2 } from "./message-v2"
import { ModelID, ProviderID } from "../provider/schema"
import { Context, Effect, Schema } from "effect"

// ---------------------------------------------------------------------------
// Input types (Effect Schema)
// ---------------------------------------------------------------------------

export const PromptInput = Schema.Struct({
  sessionID: SessionID,
  messageID: Schema.optional(MessageID),
  model: Schema.optional(
    Schema.Struct({
      providerID: ProviderID,
      modelID: ModelID,
    }),
  ),
  modelRef: Schema.optional(Schema.String),
  agent: Schema.optional(Schema.String),
  agentID: Schema.optional(Schema.String),
  task_id: Schema.optional(Schema.String),
  steps: Schema.optional(Schema.Number),
  source: Schema.optional(Schema.Literals(["user", "spawn", "hook"])),
  noReply: Schema.optional(Schema.Boolean),
  tools: Schema.optional(Schema.Record(Schema.String, Schema.Boolean)),
  system: Schema.optional(Schema.String),
  variant: Schema.optional(Schema.String),
  parts: Schema.Array(Schema.Any),
})
export type PromptInput = Schema.Schema.Type<typeof PromptInput>

export const LoopInput = Schema.Struct({
  sessionID: SessionID,
  agentID: Schema.optional(Schema.String),
  task_id: Schema.optional(Schema.String),
  steps: Schema.optional(Schema.Number),
})

export const ShellInput = Schema.Struct({
  sessionID: SessionID,
  messageID: Schema.optional(MessageID),
  agent: Schema.String,
  model: Schema.optional(
    Schema.Struct({
      providerID: ProviderID,
      modelID: ModelID,
    }),
  ),
  modelRef: Schema.optional(Schema.String),
  command: Schema.String,
})
export type ShellInput = Schema.Schema.Type<typeof ShellInput>

export const CommandInput = Schema.Struct({
  messageID: Schema.optional(MessageID),
  sessionID: SessionID,
  agent: Schema.optional(Schema.String),
  model: Schema.optional(Schema.String),
  arguments: Schema.String,
  command: Schema.String,
  variant: Schema.optional(Schema.String),
  parts: Schema.optional(Schema.Array(Schema.Any)),
})
export type CommandInput = Schema.Schema.Type<typeof CommandInput>

export { applyHarnessInjection } from "./harness-injection"

// ---------------------------------------------------------------------------
// Interface
// ---------------------------------------------------------------------------

export interface Interface {
  readonly cancel: (sessionID: SessionID) => Effect.Effect<void>
  readonly prompt: (input: PromptInput) => Effect.Effect<MessageV2.WithParts>
  readonly loop: (input: Schema.Schema.Type<typeof LoopInput>) => Effect.Effect<MessageV2.WithParts>
  readonly shell: (input: ShellInput) => Effect.Effect<MessageV2.WithParts>
  readonly command: (input: CommandInput) => Effect.Effect<MessageV2.WithParts>
  readonly resolvePromptParts: (template: string) => Effect.Effect<PromptInput["parts"]>
  readonly sweepOrphanAssistants: (sessionID: SessionID) => Effect.Effect<void>
  readonly predict: (input: { sessionID: SessionID }) => Effect.Effect<string>
}

export interface SupervisorPromptOps {
  cancel(sessionID: SessionID): void
  resolvePromptParts(template: string): Effect.Effect<any>
  prompt(input: any): Effect.Effect<any>
}

// Distinct from the mounted opencode copy: the app mounts the V1 implementation
// under this tag, and a shared tag would let either implementation satisfy a
// lookup.
export class Service extends Context.Service<Service, Interface>()("@opencode/CoreSessionPrompt") {}

export * as SessionPrompt from "./prompt"
