import type { Argv } from "yargs"
import { gatedItems, unchangedSinceTrust } from "@opencode-ai/core/config/gated"
import { listTrusted, revokeTrust } from "@opencode-ai/project/workspace-trust"
import { TrustGate } from "@/project/trust-gate"
import { cmd } from "./cmd"

// Hordecode-own: manage project trust outside a session; `--trust` on run, serve, attach and the TUI records the same
// entry. opencode 1.19.6 has no project trust.
export const TrustCommand = cmd({
  command: "trust [target]",
  describe: "trust a project directory (`horde trust list` prints the trusted ones)",
  builder: (yargs: Argv) =>
    yargs.positional("target", { type: "string", describe: "directory to trust (default: the current one), or `list`" }),
  handler: async (args) => {
    if (args.target === "list") {
      for (const root of await listTrusted())
        console.log(root + (unchangedSinceTrust(root) ? "" : "\t(settings changed: run `horde trust` there again)"))
      return
    }
    const root = TrustGate.resolveWorktree(args.target ?? process.cwd())
    const keys = gatedItems(root).map((item) => item.key)
    const outcome = await TrustGate.trustDirectory(root)
    if (outcome.status === "refused") {
      process.exitCode = 1
      return
    }
    for (const key of keys) console.error("  " + key)
  },
})

export const UntrustCommand = cmd({
  command: "untrust [target]",
  describe: "remove the trust record of a project directory",
  builder: (yargs: Argv) =>
    yargs.positional("target", { type: "string", describe: "directory to untrust (default: the current one)" }),
  handler: async (args) => {
    const root = TrustGate.resolveWorktree(args.target ?? process.cwd())
    if (!(await listTrusted()).includes(root)) {
      console.error(`${root} has no trust record`)
      process.exitCode = 1
      return
    }
    await revokeTrust(root)
    console.error(`removed trust for ${root}`)
  },
})
