import { describe, expect } from "bun:test"
import { SessionProjector } from "@opencode-ai/core/session/projector"
import { Effect, Layer } from "effect"
import { sql } from "drizzle-orm"
import { Database } from "@opencode-ai/core/database/database"
import { Session as SessionNs } from "@/session/session"
import { CrossSpawnSpawner } from "@opencode-ai/core/cross-spawn-spawner"
import { testEffect } from "../lib/effect"
import { RuntimeFlags } from "@/effect/runtime-flags"
import { EventV2Bridge } from "@/event-v2-bridge"
import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { InstanceStore } from "@/project/instance-store"
import { InstanceBootstrap } from "@/project/bootstrap"

const it = testEffect(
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
      const rows = yield* database.db.all<{ session_id: string }>(sql`SELECT session_id FROM history_fts ORDER BY part_id`)
      expect(rows.map((row) => row.session_id)).toEqual(["other"])
    }),
  )
})
