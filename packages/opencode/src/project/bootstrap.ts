import { makeGlobalNode } from "@opencode-ai/core/effect/app-node"
import { Plugin } from "../plugin"
import { Format } from "../format"
import { LSP } from "@/lsp/lsp"
import { Snapshot } from "../snapshot"
import * as Project from "./project"
import * as Vcs from "./vcs"
import { InstanceState } from "@/effect/instance-state"
import { TrustGate } from "./trust-gate"
import { Effect, Layer } from "effect"
import { Config } from "@/config/config"
import { Service } from "./bootstrap-service"
import { Bus } from "@opencode-ai/bus"
// Boot failure notices.
import { Notice } from "@opencode-ai/core/notice"
import { NoticeNode } from "@/effect/notice-node"
import { EventV2 } from "@opencode-ai/core/event"
import { Service as BackfillService, layer as backfillLayer } from "@opencode-ai/core/history/backfill"
import { Service as WriterService, layer as writerLayer } from "@opencode-ai/core/history/writer"
import { startIndexMigration } from "@opencode-ai/core/history/index-migration"
import { Database as StorageDatabase } from "@opencode-ai/core/storage"
import { wireMetricsSubscriber } from "@/metrics/subscriber"
import { PeerInstance } from "@/peer/instance"
import { PeerMessage } from "@/peer/message"
import { UpkeepScheduler } from "@/database/upkeep"
import { Database } from "@opencode-ai/core/database/database"
import { PeerPoller } from "@/peer/poller"
import { PeerWatch } from "@/peer/watch"
import { Memory } from "@opencode-ai/memory"
import { setModelNotice } from "@opencode-ai/memory/embedding/model-files"
import { FSUtil } from "@opencode-ai/core/fs-util"
import { EffectFlock } from "@opencode-ai/core/util/effect-flock"
import { node as EmbeddingNode } from "@opencode-ai/memory/embedding/service"
import { node as VectorStoreNode } from "@opencode-ai/memory/embedding/vector-store"

export { Service } from "./bootstrap-service"
export type { Interface } from "./bootstrap-service"

// Bridge core Config.Service tag (same runtime key "@opencode/Config" but distinct TS brand)
// into the opencode-package brand so makeGlobalNode deps validation accepts it.
const backfillLayerBranded = backfillLayer as unknown as Layer.Layer<BackfillService, never, Config.Service>

const BackfillNode = makeGlobalNode({
  service: BackfillService,
  layer: backfillLayerBranded,
  deps: [Config.node],
})

const writerLayerBranded = writerLayer as unknown as Layer.Layer<WriterService, never, Config.Service | Bus.Service | EventV2.Service>

export const BusNode = makeGlobalNode({
  service: Bus.Service,
  layer: Bus.defaultLayer,
  deps: [],
})

const WriterNode = makeGlobalNode({
  service: WriterService,
  layer: writerLayerBranded,
  deps: [Config.node, BusNode, EventV2.node],
})

// Bridge core Config.Service into the opencode-package brand, like the writer node.
// Memory lock deps
const memoryLayerBranded = Memory.layer as unknown as Layer.Layer<
  Memory.Service,
  never,
  Database.Service | Config.Service | FSUtil.Service | EffectFlock.Service
>

const MemoryNode = makeGlobalNode({
  service: Memory.Service,
  layer: memoryLayerBranded,
  deps: [Database.node, Config.node, EmbeddingNode, VectorStoreNode, FSUtil.node, EffectFlock.node],
})

// FORK_DELTA: MEMPORT port of MiMo v0.1.16 project/bootstrap.ts:49-57.
// Warm the memory FTS index off the boot path; a missing dir or partial sync must not fail boot.
// Optional boot failure notice hook.
export function reconcileMemoryOnBoot(
  memory: Pick<Memory.Interface, "reconcile">,
  notify?: (message: string) => Effect.Effect<void>,
) {
  return memory.reconcile().pipe(
    Effect.catchCause((cause) =>
      (notify?.("Memory reconcile failed") ?? Effect.void).pipe(
        Effect.ignore,
        Effect.andThen(Effect.logWarning("memory reconcile failed", { cause })),
      ),
    ),
  )
}

const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    // Yield each bootstrap dep at layer init so `run` itself has R = never.
    const config = yield* Config.Service
    const format = yield* Format.Service
    const lsp = yield* LSP.Service
    const plugin = yield* Plugin.Service
    const project = yield* Project.Service
    const snapshot = yield* Snapshot.Service
    const vcs = yield* Vcs.Service
    const backfill = yield* BackfillService
    const writer = yield* WriterService
    const bus = yield* Bus.Service
    // Boot failure notices.
    const notice = yield* Notice.Service
    const peerInstance = yield* PeerInstance.Service
    const peerMessage = yield* PeerMessage.Service
    const database = yield* Database.Service
    const peerPoller = yield* PeerPoller.Service
    const peerWatch = yield* PeerWatch.Service
    const memory = yield* Memory.Service

    const notify = (key: string, message: string) =>
      config
        .get()
        .pipe(
          Effect.map((cfg) => cfg.notices !== false),
          Effect.catchCause(() => Effect.succeed(true)),
          Effect.flatMap((enabled) => notice.note(key, { enabled, message })),
          Effect.ignore,
        )

    const run = Effect.gen(function* () {
      const ctx = yield* InstanceState.context
      yield* Effect.logInfo("bootstrapping", { directory: ctx.directory })
      // K2: decide once per instance before any project code runs, and record the
      // decision so the config loader and every lazy loader read the same answer.
      // upstream opencode 1.19.5 project/bootstrap.ts:62-63 boots config and plugins
      // without a trust decision; the gate departs here.
      const trust = yield* Effect.promise(() => TrustGate.level(ctx))
      yield* Effect.sync(() => TrustGate.remember(ctx, trust))
      if (trust === "untrusted") yield* Effect.sync(() => TrustGate.warnOnce(ctx))
      yield* config.get()
      // Register this process in peer_instance and heartbeat while
      // it runs. The row is the discovery and liveness signal the DB channel
      // needs; it is also what run-state uses to tell a live owner from a
      // dead one. Always on: peer.enabled only gates message exchange.
      // Note peer init failure.
      yield* peerInstance.init().pipe(
        Effect.catchCause((cause) =>
          notify("peer:init", "Peer instance init failed").pipe(
            Effect.andThen(Effect.logWarning("peer instance init failed", { cause })),
          ),
        ),
      )
      // Requeue claims left delivering by a crashed process and
      // expire rows past their TTL before any send or drain can see them.
      // Note peer init failure.
      yield* peerMessage.init().pipe(
        Effect.catchCause((cause) =>
          notify("peer:init", "Peer message init failed").pipe(
            Effect.andThen(Effect.logWarning("peer message init failed", { cause })),
          ),
        ),
      )
      // Hordecode-own (peer visibility): shows notes and approval prompts for this directory's sessions.
      yield* peerWatch.init().pipe(Effect.catchCause((cause) => Effect.logWarning("peer watch init failed", { cause })))
      // One PRAGMA data_version loop for the process. It idles at
      // 250 ms while peer.enabled is false, so runtime enable/disable needs no restart.
      // Note peer init failure.
      yield* peerPoller.init().pipe(
        Effect.catchCause((cause) =>
          notify("peer:init", "Peer poller init failed").pipe(
            Effect.andThen(Effect.logWarning("peer poller init failed", { cause })),
          ),
        ),
      )
      // K5: plugin code is decided per origin by the plugin host, so boot runs the
      // same loader path a lazy trigger() would; user-owned entries keep loading here.
      yield* plugin.init()
      // Fire-and-forget writer -- subscribes to PartUpdated/PartRemoved and drains Queue.forever.
      yield* Effect.logInfo("history writer scheduled", { directory: ctx.directory })
      yield* writer.init().pipe(Effect.catchCause((cause) => Effect.logWarning("history writer init failed", { cause })))
      // Fire-and-forget backfill -- Backfill.init is forkDetach internally, safe to not await.
      // Log scheduled + catch so this never becomes a silent-failure path.
      yield* Effect.logInfo("history backfill scheduled", { directory: ctx.directory })
      // Backfill.init already forkDetaches internally (history/backfill.ts:154) -- caller just schedules.
      // Note backfill start failure.
      yield* backfill.init().pipe(
        Effect.catchCause((cause) =>
          notify("history.backfill", "History backfill failed to start").pipe(
            Effect.andThen(Effect.logWarning("history backfill init failed", { cause })),
          ),
        ),
      )
      // FORK_DELTA: MG2-C1 port of MiMo v0.1.16 history/migration.ts:17-69.
      // Resumable CJK body_idx rebuild at <=5% duty cycle, off the boot path.
      // Note index migration start failure.
      yield* Effect.sync(() => startIndexMigration(StorageDatabase.Client())).pipe(
        Effect.catchCause((cause) =>
          notify("history.index-migration", "History index migration failed to start").pipe(
            Effect.andThen(Effect.logWarning("history index migration init failed", { cause })),
          ),
        ),
      )
      // FORK_DELTA: MEMPORT port of MiMo v0.1.16 project/bootstrap.ts:49-57.
      // Warm the memory FTS index off the boot path; a missing dir or partial sync must not fail boot.
      // Pass boot failure notice hook.
      yield* reconcileMemoryOnBoot(memory, (message) => notify("memory.reconcile", message)).pipe(Effect.forkDetach)
      // Hordecode-own: a model download or its failure is shown as a notice (embedding/model-files.ts).
      const services = yield* Effect.context<never>()
      setModelNotice((message) => Effect.runForkWith(services)(notify(`memory.model:${message}`, message)))
      // Hordecode-own, opt-in (memory.rerank): warm the rerank model off the boot path.
      yield* memory.warmRerank().pipe(Effect.forkDetach)
      // Fire-and-forget metrics subscriber: 4 TryBestDetected publish sites
      // publish sites observable instead of VOID bus. Log-only.
      yield* wireMetricsSubscriber()
        .pipe(Effect.provideService(Bus.Service, bus))
        .pipe(Effect.catchCause((cause) => Effect.logWarning("metrics subscriber init failed", { cause })))
      // Fork addition: no upstream or MiMo counterpart schedules database upkeep.
      // Pass Notice to upkeep.
      yield* UpkeepScheduler.start(config, database, notice)
      yield* Effect.forEach(
        [lsp, format, vcs, snapshot, project],
        (s) => s.init().pipe(Effect.catchCause((cause) => Effect.logWarning("init failed", { cause }))),
        { concurrency: "unbounded", discard: true },
      ).pipe(Effect.withSpan("InstanceBootstrap.init"))
    }).pipe(Effect.withSpan("InstanceBootstrap"))

    return Service.of({ run })
  }),
)

export const node = makeGlobalNode({
  service: Service,
  layer: layer,
  deps: [
    Config.node,
    Format.node,
    LSP.node,
    Plugin.node,
    Project.node,
    Snapshot.node,
    Vcs.node,
    BusNode,
    WriterNode,
    BackfillNode,
    PeerInstance.node,
    PeerMessage.node,
    Database.node,
    PeerPoller.node,
    PeerWatch.node,
    MemoryNode,
    // NoticeNode dependency.
    NoticeNode,
  ],
})

export * as InstanceBootstrap from "./bootstrap"
