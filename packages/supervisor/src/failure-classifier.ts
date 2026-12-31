// Retryability oracle for a settled child-turn error. Injected so the app can supply the
// classifier of the loop that actually ran the turn; supervisor has no opencode dependency.
// MiMo 0.1.12 packages/opencode/src/actor/spawn.ts:162 classifies with the retry
// module of the loop that ran the turn.
import { Context } from "effect"
import type { NamedError } from "@opencode-ai/core/util/error"

export type Err = ReturnType<NamedError["toObject"]>

export interface Interface {
  readonly retryable: (error: Err) => boolean
}

export class Service extends Context.Service<Service, Interface>()("@opencode/FailureClassifier") {}

export * as FailureClassifier from "./failure-classifier"
