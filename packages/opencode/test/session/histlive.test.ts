// @ts-nocheck
import { describe, expect } from "bun:test"
import { SessionProjector } from "@opencode-ai/core/session/projector"
import { Effect, Layer } from "effect"
import { sql } from "drizzle-orm"
import { Database } from "@opencode-ai/core/database/database"
import { History } from "@opencode-ai/core/history"
import { Service as WriterService, layer as writerLayer } from "@opencode-ai/core/history/writer"
import { EventV2 } from "@opencode-ai/core/event"
import { Session as SessionNs } from "@/session/session"
import { SessionV1 } from "@opencode-ai/core/v1/session"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { testEffect, pollWithTimeout } from "../lib/effect"
import { RuntimeFlags } from "@/effect/runtime-flags"
import { EventV2Bridge } from "@/event-v2-bridge"
import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { InstanceStore } from "@/project/instance-store"
import { InstanceBootstrap } from "@/project/bootstrap"
import { InstanceRef } from "@opencode-ai/core/effect/instance-ref"
import { Bus } from "@opencode-ai/bus"
import { Config } from "@/config/config"
import { TestConfig } from "../fixture/config"

const it = testEffect(
  Layer.mergeAll(
    AppNodeBuilder.build(
      LayerNode.group([
        SessionNs.node,
        EventV2Bridge.node,
        SessionProjector.node,
        CrossSpawnSpawner.node,
        InstanceStore.node,
        Database.node,
        EventV2.node,
        Config.node,
      ]),
      [
        [RuntimeFlags.node, RuntimeFlags.layer({ experimentalWorkspaces: false })],
        [
          InstanceBootstrap.node,
          Layer.succeed(InstanceBootstrap.Service, InstanceBootstrap.Service.of({ run: Effect.void })),
        ],
        [Config.node, TestConfig.layer()],
      ],
    ),
    History.layer,
    Bus.defaultLayer,
  ),
)

describe("HISTLIVE live history writer", () => {
  it.instance("indexes a live user text part and removes it on PartRemoved", () =>
    Effect.gen(function* () {
      const session = yield* SessionNs.Service
      const database = yield* Database.Service
      const history = yield* History.Service
      const events = yield* EventV2.Service
      const config = yield* Config.Service
      const bus = yield* Bus.Service
      const writer = writerLayer.pipe(
        Layer.provide(Layer.succeed(EventV2.Service, events)),
        Layer.provide(Layer.succeed(Config.Service, config as never)),
        Layer.provide(Layer.succeed(Bus.Service, bus)),
      )
      yield* Effect.gen(function* () {
        const writers = yield* WriterService
        yield* writers.init()
        const info = yield* session.create({})
        const messageID = SessionV1.MessageID.ascending("msg_live")
        const partID = SessionV1.PartID.ascending("prt_live")
        yield* database.db.run(
          sql`INSERT INTO message (id, session_id, time_created, time_updated, data) VALUES (${messageID}, ${info.id}, 1, 1, '{"role":"user"}')`,
        )
        // The test DB fixture has the tables but not the FTS index/triggers the
        // production migrations create; mirror the current body_idx schema.
        yield* database.db.run(sql`DROP TABLE IF EXISTS history_fts_idx`)
        yield* database.db.run(sql`DROP TRIGGER IF EXISTS history_fts_ai`)
        yield* database.db.run(sql`DROP TRIGGER IF EXISTS history_fts_ad`)
        yield* database.db.run(sql`DROP TRIGGER IF EXISTS history_fts_au`)
        yield* database.db.run(
          sql`CREATE VIRTUAL TABLE history_fts_idx USING fts5(body_idx, content='history_fts', content_rowid='rowid', tokenize='unicode61 remove_diacritics 1')`,
        )
        yield* database.db.run(sql`CREATE TRIGGER history_fts_ai AFTER INSERT ON history_fts BEGIN INSERT INTO history_fts_idx(rowid, body_idx) VALUES (NEW.rowid, CASE WHEN NEW.body_idx = '' THEN NEW.body ELSE NEW.body_idx END); END`)
        yield* database.db.run(sql`CREATE TRIGGER history_fts_ad AFTER DELETE ON history_fts BEGIN INSERT INTO history_fts_idx(history_fts_idx, rowid, body_idx) VALUES('delete', OLD.rowid, CASE WHEN OLD.body_idx = '' THEN OLD.body ELSE OLD.body_idx END); END`)
        yield* database.db.run(sql`CREATE TRIGGER history_fts_au AFTER UPDATE ON history_fts BEGIN INSERT INTO history_fts_idx(history_fts_idx, rowid, body_idx) VALUES('delete', OLD.rowid, CASE WHEN OLD.body_idx = '' THEN OLD.body ELSE OLD.body_idx END); INSERT INTO history_fts_idx(rowid, body_idx) VALUES (NEW.rowid, CASE WHEN NEW.body_idx = '' THEN NEW.body ELSE NEW.body_idx END); END`)
        yield* session.updatePart({
          id: partID,
          sessionID: info.id,
          messageID,
          type: "text",
          text: "HISTLIVE marker 4242",
        })
        yield* pollWithTimeout(
          history.search({ query: "HISTLIVE", scope: "global" }).pipe(
            Effect.map((rows) => (rows.some((row) => row.part_id === partID) ? rows : undefined)),
          ),
          "live part was not indexed",
        )

        // D3: a hidden checkpoint-writer child is left out of search; an ordinary child is kept.
        const writerSession = yield* session.create({ parentID: info.id, title: "checkpoint-writer: msg_a..msg_b" })
        const childSession = yield* session.create({ parentID: info.id, title: "child task" })
        const put = (sessionID, tag) =>
          Effect.gen(function* () {
            const mid = SessionV1.MessageID.ascending(`msg_${tag}`)
            const pid = SessionV1.PartID.ascending(`prt_${tag}`)
            yield* database.db.run(
              sql`INSERT INTO message (id, session_id, time_created, time_updated, data) VALUES (${mid}, ${sessionID}, 2, 2, '{"role":"assistant"}')`,
            )
            yield* session.updatePart({ id: pid, sessionID, messageID: mid, type: "text", text: "HISTWRITER copy 77" })
            return pid
          })
        const writerPart = yield* put(writerSession.id, "wr")
        const childPart = yield* put(childSession.id, "ch")
        const hits = yield* pollWithTimeout(
          history.search({ query: "HISTWRITER", scope: "global" }).pipe(
            Effect.map((rows) => (rows.some((row) => row.part_id === childPart) ? rows : undefined)),
          ),
          "child part was not indexed",
        )
        const indexed = yield* database.db.all(sql`SELECT part_id FROM history_fts WHERE part_id = ${writerPart}`)
        expect(indexed.length).toBe(1)
        expect(hits.some((row) => row.part_id === writerPart)).toBe(false)
        // The found words stand as they are in the text.
        expect(hits.find((row) => row.part_id === childPart)?.snippet).toBe("HISTWRITER copy 77")
        // The running turn is no history of its own: its part is left out, earlier ones stay.
        const found = (since: number) =>
          history
            .search({ query: "HISTWRITER", scope: "global", current: { session_id: childSession.id, since } })
            .pipe(Effect.map((rows) => rows.some((row) => row.part_id === childPart)))
        expect(yield* found(0)).toBe(false)
        expect(yield* found(Date.now() + 60_000)).toBe(true)
        // An earlier search call repeats the words that were searched for; it is found only when asked for by name.
        yield* database.db.run(
          sql`INSERT INTO history_fts (part_id, session_id, message_id, project_id, kind, tool_name, body, body_idx, time_created) SELECT 'prt_echo', session_id, message_id, project_id, 'tool_input', 'history', 'HISTWRITER query', 'HISTWRITER query', 3 FROM history_fts WHERE part_id = ${childPart}`,
        )
        const echo = (tool_name?: string) =>
          history
            .search({ query: "HISTWRITER", scope: "global", tool_name })
            .pipe(Effect.map((rows) => rows.some((row) => row.part_id === "prt_echo")))
        expect(yield* echo()).toBe(false)
        expect(yield* echo("history")).toBe(true)

        // Folders without git share the project id "global": a project search stays in its own folder.
        yield* database.db.run(sql`PRAGMA foreign_keys = OFF`)
        yield* database.db.run(sql`UPDATE session SET project_id = 'global', directory = '/lab/alpha' WHERE id = ${childSession.id}`)
        yield* database.db.run(sql`UPDATE history_fts SET project_id = 'global' WHERE session_id = ${childSession.id}`)
        const from = (directory: string, scope?: "global") =>
          history.search({ query: "HISTWRITER", scope }).pipe(
            Effect.provideService(InstanceRef, { directory, worktree: "/", project: { id: "global" } }),
            Effect.map((rows) => rows.some((row) => row.part_id === childPart)),
          )
        expect(yield* from("/lab/alpha")).toBe(true)
        expect(yield* from("/lab/alpha/")).toBe(true)
        expect(yield* from("/lab/beta")).toBe(false)
        expect(yield* from("/lab/alpha/sub")).toBe(false)
        expect(yield* from("/lab/beta", "global")).toBe(true)

        yield* session.removePart({ sessionID: info.id, messageID, partID })
        yield* pollWithTimeout(
          history.search({ query: "HISTLIVE", scope: "global" }).pipe(
            Effect.map((rows) => (rows.some((row) => row.part_id === partID) ? undefined : true)),
          ),
          "part was not removed from history",
        )
      }).pipe(Effect.provide(writer))
    }),
  )
})
