import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { Flock } from "@opencode-ai/shared/util/flock"
import path from "path"
import { randomUUID } from "crypto"
import fs from "fs/promises"
import { Effect, Layer, Record, Result, Schema, Context } from "effect"
import { NonNegativeInt } from "@opencode-ai/core/schema"
import { Global } from "@opencode-ai/core/global"
import { FSUtil } from "@opencode-ai/core/fs-util"

export const OAUTH_DUMMY_KEY = "opencode-oauth-dummy-key"

const file = path.join(Global.Path.data, "auth.json")
const lockWaitMs = 5_000

const reason = (cause: unknown) => {
  const code = (cause as NodeJS.ErrnoException | undefined)?.code
  if (code === "ENOSPC" || code === "EDQUOT" || code === "EFBIG") return "no space left on device"
  if (code === "EACCES" || code === "EPERM" || code === "EROFS") return "permission denied"
  return code ?? (cause instanceof Error ? cause.message : String(cause))
}

const fail = (message: string) => (cause: unknown) => new AuthError({ message: `${message}: ${reason(cause)}`, cause })

export class Oauth extends Schema.Class<Oauth>("OAuth")({
  type: Schema.Literal("oauth"),
  refresh: Schema.String,
  access: Schema.String,
  expires: NonNegativeInt,
  accountId: Schema.optional(Schema.String),
  enterpriseUrl: Schema.optional(Schema.String),
}) {}

export class Api extends Schema.Class<Api>("ApiAuth")({
  type: Schema.Literal("api"),
  key: Schema.String,
  metadata: Schema.optional(Schema.Record(Schema.String, Schema.String)),
}) {}

export class WellKnown extends Schema.Class<WellKnown>("WellKnownAuth")({
  type: Schema.Literal("wellknown"),
  key: Schema.String,
  token: Schema.String,
}) {}

export const Info = Schema.Union([Oauth, Api, WellKnown]).annotate({ discriminator: "type", identifier: "Auth" })
export type Info = Schema.Schema.Type<typeof Info>

export class AuthError extends Schema.TaggedErrorClass<AuthError>()("AuthError", {
  message: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {}

export interface Interface {
  readonly get: (providerID: string) => Effect.Effect<Info | undefined, AuthError>
  readonly all: () => Effect.Effect<Record<string, Info>, AuthError>
  readonly set: (key: string, info: Info) => Effect.Effect<void, AuthError>
  readonly remove: (key: string) => Effect.Effect<void, AuthError>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/Auth") {}

const writeAtomic = (data: Record<string, unknown>) =>
  Effect.tryPromise({
    try: async () => {
      await fs.mkdir(path.dirname(file), { recursive: true })
      const temp = `${file}.tmp-${process.pid}-${randomUUID()}`
      try {
        const handle = await fs.open(temp, "w", 0o600)
        try {
          await handle.writeFile(JSON.stringify(data, null, 2))
          await handle.sync()
        } finally {
          await handle.close()
        }
        await fs.chmod(temp, 0o600)
        await fs.rename(temp, file)
      } catch (err) {
        await fs.unlink(temp).catch(() => {})
        throw err
      }
      const dir = await fs.open(path.dirname(file), "r").catch(() => undefined)
      if (dir) {
        await dir.sync().catch(() => {})
        await dir.close().catch(() => {})
      }
    },
    catch: (err) => err,
  }).pipe(Effect.mapError(fail("Failed to write auth data")))

const withLock = <A>(work: Effect.Effect<A, AuthError>) =>
  Effect.acquireRelease(
    Effect.tryPromise({
      try: () => Flock.acquire("auth.json", { timeoutMs: lockWaitMs, ownerLiveness: true }),
      catch: fail("Failed to lock auth data"),
    }),
    (lease) => Effect.tryPromise({ try: () => lease.release(), catch: (err) => err }).pipe(Effect.ignore),
  ).pipe(
    Effect.flatMap(() => work),
    Effect.scoped,
  )

const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const fsys = yield* FSUtil.Service
    const decode = Schema.decodeUnknownOption(Info)

    const read = Effect.fn("Auth.read")(function* () {
      const content = process.env.HORDECODE_AUTH_CONTENT ?? process.env.OPENCODE_AUTH_CONTENT
      if (content) {
        try {
          return JSON.parse(content) as Record<string, unknown>
        } catch {
          // The value holds keys: only the fact is logged.
          yield* Effect.logWarning("HORDECODE_AUTH_CONTENT is not valid JSON and is ignored; the stored logins are used")
        }
      }

      return (yield* fsys.readJson(file).pipe(Effect.orElseSucceed(() => ({})))) as Record<string, unknown>
    })

    // Hordecode-own: set/remove used read(), which turns an unparsable auth.json into {},
    // so the next login rewrote the file with one provider and erased every other key. Writes now refuse a file
    // that exists but does not parse; a missing file is still an empty start. Departs from opencode-1.19.6
    // packages/opencode/src/auth/index.ts:65,79.
    const readForWrite = Effect.fn("Auth.readForWrite")(function* () {
      // Only a missing file is an empty start: any other read error would also make all() return {} and erase the keys.
      const text = yield* Effect.tryPromise({
        try: () =>
          fs.readFile(file, "utf8").catch((error: NodeJS.ErrnoException) => {
            if (error.code === "ENOENT") return ""
            throw error
          }),
        catch: (error) => new Error(`${file} cannot be read (${(error as NodeJS.ErrnoException).code ?? "unknown"})`),
      })
      if (text.trim() === "") return {} as Record<string, unknown>
      return yield* Effect.try({
        try: () => JSON.parse(text) as Record<string, unknown>,
        catch: () =>
          new Error(`${file} is damaged (not valid JSON); fix or move it before logging in again, it may hold other keys`),
      })
    })

    const all = Effect.fn("Auth.all")(function* () {
      const data = yield* read()
      return Record.filterMap(data, (value) => Result.fromOption(decode(value), () => undefined))
    })

    const get = Effect.fn("Auth.get")(function* (providerID: string) {
      return (yield* all())[providerID]
    })

    const set = Effect.fn("Auth.set")(function* (key: string, info: Info) {
      const norm = key.replace(/\/+$/, "")
      yield* withLock(
        Effect.gen(function* () {
          yield* readForWrite().pipe(Effect.mapError(fail("Refusing to overwrite auth data")))
          const data = yield* all()
          if (norm !== key) delete data[key]
          delete data[norm + "/"]
          yield* writeAtomic({ ...data, [norm]: info })
        }),
      )
    })

    const remove = Effect.fn("Auth.remove")(function* (key: string) {
      const norm = key.replace(/\/+$/, "")
      yield* withLock(
        Effect.gen(function* () {
          yield* readForWrite().pipe(Effect.mapError(fail("Refusing to overwrite auth data")))
          const data = yield* all()
          delete data[key]
          delete data[norm]
          yield* writeAtomic(data)
        }),
      )
    })

    return Service.of({ get, all, set, remove })
  }),
)

export const node = LayerNode.make({ service: Service, layer: layer, deps: [FSUtil.node] })

export * as Auth from "."
