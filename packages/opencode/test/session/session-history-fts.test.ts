import { describe, expect } from "bun:test"
import { SessionProjector } from "@opencode-ai/core/session/projector"
import { Effect, Layer } from "effect"
import { sql } from "drizzle-orm"
import { Database } from "@opencode-ai/core/database/database"
import { History } from "@opencode-ai/core/history"
import { Session as SessionNs } from "@/session/session"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { testEffect } from "../lib/effect"
import { RuntimeFlags } from "@/effect/runtime-flags"
import { EventV2Bridge } from "@/event-v2-bridge"
import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { InstanceStore } from "@/project/instance-store"
import { InstanceBootstrap } from "@/project/bootstrap"
import { HistoryTool } from "@/tool/history"
import { Tool } from "@/tool/tool"
import { Truncate } from "@/tool/truncate"
import { Agent } from "@/agent/agent"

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
      ]),
      [
        [RuntimeFlags.node, RuntimeFlags.layer({ experimentalWorkspaces: false })],
        [
          InstanceBootstrap.node,
          Layer.succeed(InstanceBootstrap.Service, InstanceBootstrap.Service.of({ run: Effect.void })),
        ],
      ],
    ),
    History.layer,
    Layer.mock(Agent.Service, { get: () => Effect.succeed({ name: "build" } as Agent.Info) }),
    Layer.mock(Truncate.Service, {
      output: (text: string) => Effect.succeed({ content: text, truncated: false } as const),
    }),
  ),
)

describe("session delete history index cleanup", () => {
  it.instance("removes only that session's history_fts rows", () =>
    Effect.gen(function* () {
      const session = yield* SessionNs.Service
      const database = yield* Database.Service
      const info = yield* session.create({})
      yield* database.db.run(
        sql`INSERT INTO history_fts (part_id, session_id, message_id, project_id, kind, tool_name, body, time_created) VALUES ('prt_a', ${info.id}, 'msg_a', 'proj', 'user_text', NULL, 'body', 1)`,
      )
      yield* database.db.run(
        sql`INSERT INTO history_fts (part_id, session_id, message_id, project_id, kind, tool_name, body, time_created) VALUES ('prt_b', ${info.id}, 'msg_b', 'proj', 'assistant_text', NULL, 'body', 2)`,
      )
      yield* database.db.run(
        sql`INSERT INTO history_fts (part_id, session_id, message_id, project_id, kind, tool_name, body, time_created) VALUES ('prt_c', 'other', 'msg_c', 'proj', 'user_text', NULL, 'body', 3)`,
      )
      yield* session.remove(info.id)
      const rows = yield* database.db.all<{ session_id: string }>(
        sql`SELECT session_id FROM history_fts WHERE session_id IN (${info.id}, 'other') ORDER BY part_id`,
      )
      expect(rows.map((row) => row.session_id)).toEqual(["other"])
    }),
  )
})

describe("history get part", () => {
  it.instance("returns the requested slice from a seeded part", () =>
    Effect.gen(function* () {
      const session = yield* SessionNs.Service
      const database = yield* Database.Service
      const info = yield* session.create({})
      yield* database.db.run(
        sql`INSERT INTO message (id, session_id, time_created, time_updated, data) VALUES ('msg_get', ${info.id}, 1, 1, '{"role":"assistant"}')`,
      )
      yield* database.db.run(
        sql`INSERT INTO part (id, message_id, session_id, time_created, time_updated, data) VALUES ('prt_get', 'msg_get', ${info.id}, 1, 1, '{"type":"text","text":"Hello history slice"}')`,
      )

      const tool = yield* HistoryTool
      const def = yield* Tool.init(tool)
      const result = yield* def.execute(
        { operation: "get", part_id: "prt_get", offset: 6, length: 7 },
        {
          sessionID: info.id,
          messageID: "msg_get",
          agent: "build",
          abort: new AbortController().signal,
          messages: [],
        } as never,
      )
      expect(result.output).toContain("history")
      expect(result.output).not.toContain("Hello")
      expect(result.metadata.count).toBe(1)
    }),
  )
})
