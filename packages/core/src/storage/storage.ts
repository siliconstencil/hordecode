// The storage contract of the shared packages; the app's service (packages/opencode/src/storage/storage.ts) registers
// under the same tag and is the only implementation.
import { NamedError } from "@opencode-ai/shared/util/error"
import { Context, type Effect } from "effect"
import z from "zod"

export const NotFoundError = NamedError.create("NotFoundError", z.object({ message: z.string() }))

export interface Interface {
  readonly remove: (key: string[]) => Effect.Effect<void, unknown>
  readonly read: <T>(key: string[]) => Effect.Effect<T, unknown>
  readonly write: <T>(key: string[], content: T) => Effect.Effect<void, unknown>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/Storage") {}
