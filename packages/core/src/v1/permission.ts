export * as PermissionV1 from "./permission"

import { Schema } from "effect"
export * from "@opencode-ai/schema/permission-v1"
import { ID } from "@opencode-ai/schema/permission-v1"

export class RejectedError extends Schema.TaggedErrorClass<RejectedError>()("PermissionRejectedError", {}) {
  override get message() {
    return "The user rejected permission to use this specific tool call."
  }
}

export class CorrectedError extends Schema.TaggedErrorClass<CorrectedError>()("PermissionCorrectedError", {
  feedback: Schema.String,
}) {
  override get message() {
    return `The user rejected permission to use this specific tool call with the following feedback: ${this.feedback}`
  }
}

export const TIMEOUT_ADVICE =
  "The user did not answer; do not retry the same call in this turn. If it is still needed, ask the user to approve it in your reply."

// No reply arrived within the wait bound. The message is shown in the transcript and returned to the model as the tool result.
export class TimeoutError extends Schema.TaggedErrorClass<TimeoutError>()("PermissionTimeoutError", {
  seconds: Schema.Number,
  command: Schema.Boolean,
}) {
  override get message() {
    // Hordecode D1: the advice sentence follows the fixed prefix, which session/ask-timeout-note.ts parses.
    return `Permission request timed out after ${this.seconds}s, ${this.command ? "command" : "tool call"} not run. ${TIMEOUT_ADVICE}`
  }
}

export class DeniedError extends Schema.TaggedErrorClass<DeniedError>()("PermissionDeniedError", {
  ruleset: Schema.Any,
}) {
  override get message() {
    return `The user has specified a rule which prevents you from using this specific tool call. Here are some of the relevant rules ${JSON.stringify(this.ruleset)}`
  }
}

export class NotFoundError extends Schema.TaggedErrorClass<NotFoundError>()("Permission.NotFoundError", {
  requestID: ID,
}) {}

export type Error = DeniedError | RejectedError | CorrectedError | TimeoutError
