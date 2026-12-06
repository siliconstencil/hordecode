import { Context, Effect, Layer, Queue } from "effect"
import { Database } from "../storage"
import { Bus } from "@opencode-ai/bus"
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

export const layer: Layer.Layer<Service, never, Config.Service | Bus.Service | EventV2.Service> = Layer.effect(
  Service,
  Effect.gen(function* () {
    const cfg = yield* Config.Service
    const bus = yield* Bus.Service
    const events = yield* EventV2.Service

    const state = yield* InstanceState.make<{ started: boolean }>(
      Effect.fn("History.Writer.state")(function* (_ctx) {
        const config = yield* cfg.get()
        const kinds = config.history?.kinds ?? DEFAULT_KINDS
        const enabled = new Set<Kind>(kinds as readonly Kind[])
        if (enabled.size === 0) return { started: true }

        const queue = yield* Queue.unbounded<Job>()
        const resolver = makeResolver()

        yield* bus.subscribeCallback(MessageV2.Event.PartUpdated, (evt) => {
          const p = evt.properties as { part: MessageV2.Part; time: number }
          Queue.offerUnsafe(queue, { type: "upsert", part: p.part, time: p.time })
        })
        yield* bus.subscribeCallback(MessageV2.Event.PartRemoved, (evt) => {
          const p = evt.properties as { partID: string }
          Queue.offerUnsafe(queue, { type: "delete", partID: p.partID })
        })
        // FORK_DELTA: MiMo v0.1.18 history/writer.ts:31-38 has a single Bus.
        // The live engine publishes SessionV1 events through EventV2, so the
        // legacy Bus subscription never sees a live prompt; mirror the v1
        // PartUpdated/PartRemoved payloads into the same queue.
        const unsubscribe = yield* events.listen((event) =>
          Effect.sync(() => {
            if (event.type === SessionV1.Event.PartUpdated.type) {
              const data = event.data as { part: MessageV2.Part; time: number }
              Queue.offerUnsafe(queue, { type: "upsert", part: data.part, time: data.time })
            }
            if (event.type === SessionV1.Event.PartRemoved.type) {
              const data = event.data as { partID: string }
              Queue.offerUnsafe(queue, { type: "delete", partID: data.partID })
            }
          }),
        )
        yield* Effect.addFinalizer(() => unsubscribe)

        yield* Effect.forever(
          Effect.gen(function* () {
            const job = yield* Queue.take(queue)
            yield* handle(job, resolver, enabled).pipe(
              Effect.catchCause((cause) =>
                Effect.sync(() => log.warn("write failed", { cause: String(cause) })),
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
    return Effect.sync(() => Database.use((db) => deleteHistoryRows(db, job.partID)))
  }
  return Effect.gen(function* () {
    const part = job.part
    const role = yield* resolver.role(part.messageID)
    const extracted = extract(part, role, enabled)
    if (!extracted) return
    const projectID = yield* resolver.projectID(part.sessionID)

    Database.use((db) =>
      upsertHistoryBody(db, {
        part_id: part.id,
        session_id: part.sessionID,
        message_id: part.messageID,
        project_id: projectID,
        kind: extracted.kind,
        tool_name: extracted.tool_name,
        body: extracted.body,
        body_idx: extracted.body_idx,
        time_created: job.time,
      }),
    )
  })
}
