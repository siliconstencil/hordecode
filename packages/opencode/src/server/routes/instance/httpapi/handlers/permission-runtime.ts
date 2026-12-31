import { PermissionLedger } from "@/permission/ledger"
import { InstanceState } from "@/effect/instance-state"
import { Permission } from "@/permission"
import { Effect } from "effect"
import { HttpApiBuilder } from "effect/unstable/httpapi"
import { InstanceHttpApi } from "../api"

export const permissionRuntimeHandlers = HttpApiBuilder.group(InstanceHttpApi, "permission-runtime", (handlers) =>
  Effect.gen(function* () {
    const svc = yield* Permission.Service

    const skipAll = Effect.fn("PermissionHttpApi.skipAll")(function* () {
      return yield* svc.skipAll()
    })

    const setSkipAll = Effect.fn("PermissionHttpApi.setSkipAll")(function* (ctx: {
      payload: { enabled: boolean }
      query: { workspace?: string; directory?: string }
    }) {
      // query.workspace/directory threads through WorkspaceRoutingMiddleware; declaring it here
      // makes HttpApi validate it and treat an omitted workspace as the default directory.
      void ctx.query
      yield* svc.setSkipAll(ctx.payload.enabled)
      return yield* svc.skipAll()
    })

    const careful = Effect.fn("PermissionHttpApi.careful")(function* () {
      return yield* svc.careful()
    })

    const setCareful = Effect.fn("PermissionHttpApi.setCareful")(function* (ctx: {
      payload: { enabled: boolean }
      query: { workspace?: string; directory?: string }
    }) {
      void ctx.query
      yield* svc.setCareful(ctx.payload.enabled)
      return yield* svc.careful()
    })

    const approvals = Effect.fn("PermissionHttpApi.approvals")(function* () {
      return yield* svc.approvals()
    })

    const history = Effect.fn("PermissionHttpApi.history")(function* () {
      const { directory } = yield* InstanceState.context
      return PermissionLedger.list({ directory, limit: 100 }).map((row) => ({
        time: row.time,
        kind: row.kind,
        ...(row.session_id ? { sessionID: row.session_id } : {}),
        permission: row.permission,
        patterns: row.patterns,
        answer: row.answer,
        by: row.decided_by,
        ...(row.note ? { note: row.note } : {}),
      }))
    })

    const revokeApprovals = Effect.fn("PermissionHttpApi.revokeApprovals")(function* (ctx: {
      payload: { permission?: string; pattern?: string }
      query: { workspace?: string; directory?: string }
    }) {
      void ctx.query
      return yield* svc.revokeApprovals(ctx.payload)
    })

    return handlers
      .handle("approvals", approvals)
      .handle("history", history)
      .handle("revokeApprovals", revokeApprovals)
      .handle("skipAll", skipAll)
      .handle("setSkipAll", setSkipAll)
      .handle("careful", careful)
      .handle("setCareful", setCareful)
  }),
)
