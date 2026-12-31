import { Context, Effect, Layer, Queue } from "effect"
import { Database } from "../storage"
import { EventV2 } from "../event"
import { SessionV1 } from "../v1/session"
import { MessageV2 } from "../session/message-v2"
import { Config } from "../config/index"
import { InstanceState } from "../effect"
import { extract, DEFAULT_KINDS, type Kind } from "./extract"
import { deleteHistoryRows, upsertHistoryBody } from "./chunk-write"
import { makeResolver, type Resolver } from "./resolve"
import { Log } from "../util"

const log = Log.create({ service: "history.writer" })

type Job =
  | { type: "upsert"; part: MessageV2.Part; time: number }
  | { type: "delete"; partID: string }

export interface Interface {
  readonly init: () => Effect.Effect<void>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/History.Writer") {}

export const layer: Layer.Layer<Service, never, Config.Service | EventV2.Service> = Layer.effect(
  Service,
  Effect.gen(function* () {
    const cfg = yield* Config.Service
    const events = yield* EventV2.Service

    const state = yield* InstanceState.make<{ started: boolean }>(
      Effect.fn("History.Writer.state")(function* (_ctx) {
        const config = yield* cfg.get()
        const kinds = config.history?.kinds ?? DEFAULT_KINDS
        const enabled = new Set<Kind>(kinds as readonly Kind[])
        if (enabled.size === 0) return { started: true }

        const queue = yield* Queue.bounded<Job>(1024)
        const resolver = makeResolver()
        const recent = new Map<string, number>()
        let lastDropLog = 0
        const offer = (key: string, job: Job) => {
          const now = performance.now()
          if (now - (recent.get(key) ?? -Infinity) < 100) return
          recent.set(key, now)
          if (recent.size > 1024) {
            const oldest = recent.keys().next().value
            if (oldest !== undefined) recent.delete(oldest)
          }
          if (Queue.offerUnsafe(queue, job)) return
          if (now - lastDropLog < 1000) return
          lastDropLog = now
          log.error("write queue full, dropped history job", { key, depth: 1024 })
        }

        // MiMo v0.1.18 history/writer.ts:31-38 listens on its Bus; sessions here publish through EventV2.
        const unsubscribe = yield* events.listen((event) =>
          Effect.sync(() => {
            if (event.type === SessionV1.Event.PartUpdated.type) {
              const data = event.data as { part: MessageV2.Part; time: number }
              offer(`upsert:${data.part.id}:${data.time}`, { type: "upsert", part: data.part, time: data.time })
            }
            if (event.type === SessionV1.Event.PartRemoved.type) {
              const data = event.data as { partID: string }
              offer(`delete:${data.partID}`, { type: "delete", partID: data.partID })
            }
          }),
        )
        yield* Effect.addFinalizer(() => unsubscribe)

        yield* Effect.forever(
          Effect.gen(function* () {
            const job = yield* Queue.take(queue)
            yield* handle(job, resolver, enabled).pipe(
              Effect.catchCause((cause) =>
                Effect.sync(() => log.error("history write failed", { cause: String(cause) })),
              ),
            )
          }),
        ).pipe(Effect.forkScoped)

        return { started: true }
      }),
    )

    return Service.of({
      init: Effect.fn("History.Writer.init")(function* () {
        yield* InstanceState.get(state)
      }),
    })
  }),
)

function handle(job: Job, resolver: Resolver, enabled: ReadonlySet<Kind>) {
  if (job.type === "delete") {
    // MiMo v0.1.18
    // history/writer.ts:57-95 writes through synchronous Database.use; that
    // native busy wait blocked the JS thread for the full 5 s lock and delayed
    // SIGINT. Use the yielding legacy retry already used by backfill.
    return Effect.promise(() =>
      Database.transactionAsync((tx) => deleteHistoryRows(tx, job.partID), { label: "history.writer" }),
    )
  }
  return Effect.gen(function* () {
    const part = job.part
    const role = yield* resolver.role(part.messageID)
    const extracted = extract(part, role, enabled)
    if (!extracted) return
    const projectID = yield* resolver.projectID(part.sessionID)

    yield* Effect.promise(() =>
      Database.transactionAsync(
        (tx) => {
          upsertHistoryBody(tx, {
            part_id: part.id,
            session_id: part.sessionID,
            message_id: part.messageID,
            project_id: projectID,
            kind: extracted.kind,
            tool_name: extracted.tool_name,
            body: extracted.body,
            body_idx: extracted.body_idx,
            time_created: job.time,
          })
        },
        { label: "history.writer" },
      ),
    )
  })
}
