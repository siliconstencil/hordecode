import { spyOn } from "bun:test"
import { Effect } from "effect"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { Npm } from "@opencode-ai/core/npm"
import * as Trust from "@opencode-ai/project/workspace-trust"
import { Account } from "../../../src/account/account"
import { Auth } from "../../../src/auth"
import { Config } from "../../../src/config/config"
import { InstanceRef } from "../../../src/effect/instance-ref"
import { AccountTest } from "../../fake/account"
import { AuthTest } from "../../fake/auth"
import { NpmTest } from "../../fake/npm"

// Stubbed: the real services read the machine's stored credentials.
const layer = LayerNode.compile(LayerNode.group([Config.node]), [
  [Auth.node, AuthTest.empty],
  [Account.node, AccountTest.empty],
  [Npm.node, NpmTest.noop],
])
const directory = process.cwd()
// The project file may set the name only in a trusted project.
spyOn(Trust, "listTrustedSync").mockReturnValue([directory])
const project = { id: directory, directory, worktree: directory, time: { created: 0, updated: 0 }, sandboxes: [] }
const info = await Effect.runPromise(
  Config.Service.use((config) => config.get()).pipe(
    Effect.provideService(InstanceRef, { directory, worktree: directory, project } as never),
    Effect.provide(layer),
    Effect.scoped,
  ),
)
console.log(`USERNAME=${info.username}`)
process.exit(0)
