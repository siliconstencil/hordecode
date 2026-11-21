export * as PermissionSaved from "./saved"

import { and, eq } from "drizzle-orm"
import { Context, Effect, Layer, Schema } from "effect"
import { Database } from "../database/database"
import { makeGlobalNode } from "../effect/app-node"
import { ProjectV2 } from "../project"
import { PermissionSavedTable } from "../session/permission.sql"
import { PermissionSaved } from "@opencode-ai/schema/permission-saved"

export const ID = PermissionSaved.ID
export type ID = typeof ID.Type

export const Info = PermissionSaved.Info
export type Info = typeof Info.Type

// SX2: opencode 1.19.6 packages/core/src/permission/saved.ts:46,66 keys rows by
// project only. The wire Info stays byte-identical (PARITY); the runtime entry
// carries the exact directory for non-git rows as an additive optional field.
export type Entry = Info & { readonly directory?: string }

export const ListInput = Schema.Struct({
  projectID: ProjectV2.ID.pipe(Schema.optional),
  // SX2-A: exact directory for a non-git project. When supplied, the read
  // matches only rows stored for that directory. When omitted, the read stays
  // project-only (git and legacy callers).
  directory: Schema.String.pipe(Schema.optional),
}).annotate({ identifier: "PermissionSaved.ListInput" })
export type ListInput = typeof ListInput.Type

export const AddInput = Schema.Struct({
  projectID: ProjectV2.ID,
  directory: Schema.String.pipe(Schema.optional),
  action: Schema.String,
  resources: Schema.Array(Schema.String),
}).annotate({ identifier: "PermissionSaved.AddInput" })
export type AddInput = typeof AddInput.Type

export interface Interface {
  readonly list: (input?: ListInput) => Effect.Effect<ReadonlyArray<Entry>>
  readonly add: (input: AddInput) => Effect.Effect<void>
  readonly remove: (id: ID) => Effect.Effect<void>
}

export class Service extends Context.Service<Service, Interface>()("@opencode/v2/PermissionSaved") {}

const layer = Layer.effect(
  Service,
  Effect.gen(function* () {
    const { db } = yield* Database.Service

    const list = Effect.fn("PermissionSaved.list")(function* (input?: ListInput) {
      const byProject = input?.projectID ? eq(PermissionSavedTable.project_id, input.projectID) : undefined
      // SX2: owner decision -- legacy rows with a NULL directory are not applied
      // in a non-git project; the user is asked once more and a new row is saved.
      // The legacy row stays on disk (no migration, no rewrite); git is unchanged
      // because it never supplies a directory here. Departs from opencode 1.19.6
      // packages/core/src/permission/saved.ts:46,66, which has no directory key.
      const byDirectory =
        input?.directory !== undefined ? eq(PermissionSavedTable.directory, input.directory) : undefined
      const where = and(byProject, byDirectory)
      const rows = yield* db.select().from(PermissionSavedTable).where(where).all().pipe(Effect.orDie)
      return rows.map(
        (row): Entry => ({
          id: row.id as PermissionSaved.ID,
          projectID: row.project_id as ProjectV2.ID,
          // SX2-A: omit the key entirely for git/legacy rows.
          ...(row.directory ? { directory: row.directory } : {}),
          action: row.action,
          resource: row.resource,
        }),
      )
    })

    const add = Effect.fn("PermissionSaved.add")(function* (input: AddInput) {
      if (!input.resources.length) return
      yield* db
        .insert(PermissionSavedTable)
        .values(
          input.resources.map((resource) => ({
            id: ID.create(),
            project_id: input.projectID,
            action: input.action,
            resource,
            directory: input.directory ?? null,
          })),
        )
        .onConflictDoNothing()
        .run()
        .pipe(Effect.orDie)
    })

    const remove = Effect.fn("PermissionSaved.remove")(function* (id: ID) {
      yield* db.delete(PermissionSavedTable).where(eq(PermissionSavedTable.id, id)).run().pipe(Effect.orDie)
    })

    return Service.of({ list, add, remove })
  }),
)

export const node = makeGlobalNode({ service: Service, layer, deps: [Database.node] })
