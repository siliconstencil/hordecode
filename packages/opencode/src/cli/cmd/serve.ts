import { Effect } from "effect"
import { effectCmd } from "../effect-cmd"
import { withNetworkOptions, resolveNetworkOptions } from "../network"
// Serve shutdown installer; shutdown behavior lives in serve-shutdown.ts.
import { installServeShutdown } from "../serve-shutdown"

export const ServeCommand = effectCmd({
  command: "serve",
  builder: (yargs) =>
    withNetworkOptions(yargs).option("trust", {
      type: "boolean",
      describe: "trust the project in the current directory and load its project code",
      default: false,
    }),
  describe: "starts a headless hordecode server",
  // Server loads instances per-request via x-opencode-directory header — no
  // need for an ambient project InstanceContext at startup.
  instance: false,
  handler: Effect.fn("Cli.serve")(function* (args) {
    const { Server } = yield* Effect.promise(() => import("../../server/server"))
    const opts = yield* resolveNetworkOptions(args)
    const server = yield* Effect.promise(() => Server.listen(opts))
    console.log(`hordecode server listening on http://${server.hostname}:${server.port}`)
    // Fork delta: a password is generated when none is set (upstream 2.5.0
    // cli/src/server-process.ts:228 prints it in the foreground); a user-set one is never echoed.
    if (server.auth.generated)
      console.log(
        `server username ${server.auth.username} password ${server.auth.password} (generated; set HORDECODE_SERVER_PASSWORD to choose your own)`,
      )
    // Stop tool children and settle the run before serve exits
    installServeShutdown(server)
    // Fork addition: with no ambient instance, database upkeep never
    // started in a headless serve without a client; start it here on the global config.
    // The scheduler runs once per process, so a later instance bootstrap is a no-op.
    const { UpkeepScheduler } = yield* Effect.promise(() => import("../../database/upkeep"))
    const { Config } = yield* Effect.promise(() => import("../../config/config"))
    const { Database } = yield* Effect.promise(() => import("@opencode-ai/core/database/database"))
    // No notice service without an instance: passes are logged (db_upkeep_log, log file).
    yield* UpkeepScheduler.start(yield* Config.Service, yield* Database.Service, undefined, { global: true })

    yield* Effect.never
  }),
})
