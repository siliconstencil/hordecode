// What the shared packages need from the session service. The app's service
// (packages/opencode/src/session/session.ts) registers under the same tag and is the only implementation;
// packages/opencode/src/effect/supervisor-node.ts checks at compile time that it fits.
import { Context, type Effect, type Option } from "effect"
import type { Ruleset } from "@opencode-ai/core/permission/index"
import type { MessageV2 } from "./message-v2"
import type { MessageID, SessionID } from "./schema"

export interface Info {
  readonly id: SessionID
  readonly projectID: string
  readonly directory: string
  readonly parentID?: SessionID | undefined
  readonly contextFrom?: SessionID | undefined
  readonly contextWatermark?: MessageID | undefined
  readonly title: string
  readonly permission?: Ruleset | undefined
}

/** The session does not exist, or was deleted meanwhile. */
export interface NotFound extends Error {
  readonly _tag: "NotFoundError"
}

export interface Interface {
  readonly create: (input?: {
    parentID?: SessionID
    contextFrom?: SessionID
    contextWatermark?: MessageID
    title?: string
    permission?: Ruleset
    /** Directory of the child, when the caller places it elsewhere than the parent. */
    directory?: string
  }) => Effect.Effect<Info, Error>
  readonly get: (id: SessionID) => Effect.Effect<Info, NotFound>
  readonly remove: (sessionID: SessionID) => Effect.Effect<void, NotFound>
  readonly setPermission: (input: { sessionID: SessionID; permission: Ruleset }) => Effect.Effect<void>
  /** `agentID` picks a slice: undefined or "main" is the main agent, "*" every message, else that subagent. */
  readonly messages: (input: {
    sessionID: SessionID
    limit?: number
    agentID?: string
  }) => Effect.Effect<MessageV2.WithParts[], NotFound>
  /** First match, newest first. The slice defaults to "main", as in `messages`. */
  readonly findMessage: (
    sessionID: SessionID,
    predicate: (msg: MessageV2.WithParts) => boolean,
    options?: { agentID?: string },
  ) => Effect.Effect<Option.Option<MessageV2.WithParts>, NotFound>
  readonly lastMainMessageID: (sessionID: SessionID) => Effect.Effect<MessageID | undefined>
  readonly updateMessage: <T extends MessageV2.Info>(msg: T) => Effect.Effect<T>
  readonly updatePart: <T extends MessageV2.Part>(part: T) => Effect.Effect<T>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/Session") {}
