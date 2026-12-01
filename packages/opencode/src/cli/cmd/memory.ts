import type { Argv } from "yargs"
import os from "node:os"
import path from "node:path"
import { Effect } from "effect"
import { Config } from "@/config/config"
import { Database } from "@opencode-ai/core/database/database"
import { Global } from "@opencode-ai/core/global"
import { migrateProjectMemoryKey } from "@opencode-ai/memory/migrate-project"
import { effectCmd, fail } from "../effect-cmd"
import { cmd } from "./cmd"

const MigrateProjectCommand = effectCmd({
  command: "migrate-project <oldID> <newID>",
  describe: "move project memory from one project id to another (dry run by default)",
  instance: false,
  builder: (yargs: Argv) =>
    yargs
      .positional("oldID", {
        type: "string",
        demandOption: true,
        describe: "project id the memory is currently stored under",
      })
      .positional("newID", {
        type: "string",
        demandOption: true,
        describe: "project id the memory should move to",
      })
      .option("apply", {
        type: "boolean",
        default: false,
        describe: "apply the migration; without this only the plan is printed",
      }),
  handler: Effect.fn("Cli.memory.migrateProject")(function* (args: {
    oldID: string
    newID: string
    apply: boolean
  }) {
    const { db } = yield* Database.Service
    const config = yield* Config.Service
    const cfg = yield* config.get()
    const cc = cfg.memory?.cc_index ? path.join(os.homedir(), ".claude", "projects") : undefined
    const result = yield* Effect.tryPromise({
      try: () =>
        migrateProjectMemoryKey({
          db,
          root: Global.Path.memory,
          oldID: args.oldID,
          newID: args.newID,
          dryRun: !args.apply,
          cc,
        }),
      catch: (e) => e as Error,
    }).pipe(Effect.catch((e) => fail(String(e))))
    console.log(JSON.stringify(result, null, 2))
  }),
})

export const MemoryCommand = cmd({
  command: "memory",
  describe: "project memory maintenance",
  builder: (yargs) => yargs.command(MigrateProjectCommand).demandCommand(),
  async handler() {},
})
