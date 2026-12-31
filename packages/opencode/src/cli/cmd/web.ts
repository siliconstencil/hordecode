import { Effect } from "effect"
import { UI } from "../ui"
import { effectCmd, fail } from "../effect-cmd"
import { withNetworkOptions, resolveNetworkOptions } from "../network"
import { openUrl } from "@opencode-ai/core/open"
import { networkInterfaces } from "os"

function getNetworkIPs() {
  const nets = networkInterfaces()
  const results: string[] = []

  for (const name of Object.keys(nets)) {
    const net = nets[name]
    if (!net) continue

    for (const netInfo of net) {
      // Skip internal and non-IPv4 addresses
      if (netInfo.internal || netInfo.family !== "IPv4") continue

      // Skip Docker bridge networks (typically 172.x.x.x)
      if (netInfo.address.startsWith("172.")) continue

      results.push(netInfo.address)
    }
  }

  return results
}

export const WebCommand = effectCmd({
  command: "web",
  builder: (yargs) => withNetworkOptions(yargs),
  describe: "start hordecode server and open web interface",
  // Server loads instances per-request via x-opencode-directory header — no
  // ambient project InstanceContext needed at startup.
  instance: false,
  handler: Effect.fn("Cli.web")(function* (args) {
    const { RuntimeFlags } = yield* Effect.promise(() => import("@/effect/runtime-flags"))
    const { embeddedUI } = yield* Effect.promise(() => import("../../server/shared/ui"))
    const flags = yield* RuntimeFlags.Service
    const embedded = yield* Effect.promise(() => embeddedUI(flags.disableEmbeddedWebUi))
    if (!embedded) {
      return yield* fail(
        "The Hordecode web UI is not available in this build. Rebuild with the embedded web UI, or use `horde` for the terminal UI.",
      )
    }

    const { Server } = yield* Effect.promise(() => import("../../server/server"))
    const opts = yield* resolveNetworkOptions(args)
    const server = yield* Effect.promise(() => Server.listen(opts))
    UI.empty()
    UI.println(UI.logo("  "))
    UI.empty()
    // Fork delta: the browser opens with ?auth_token (consumed by app/src/entry.tsx);
    // a generated password is printed so a reload or another browser can sign in.
    const withToken = (link: string) => {
      const target = new URL(link)
      target.searchParams.set("auth_token", Buffer.from(`${server.auth.username}:${server.auth.password}`).toString("base64"))
      return target.toString()
    }
    if (server.auth.generated)
      UI.println(
        UI.Style.TEXT_INFO_BOLD + "  Sign in:          ",
        UI.Style.TEXT_NORMAL,
        `username ${server.auth.username} password ${server.auth.password} (set HORDECODE_SERVER_PASSWORD to choose your own)`,
      )

    if (opts.hostname === "0.0.0.0") {
      // Show localhost for local access
      const localhostUrl = `http://localhost:${server.port}`
      UI.println(UI.Style.TEXT_INFO_BOLD + "  Local access:      ", UI.Style.TEXT_NORMAL, localhostUrl)

      // Show network IPs for remote access
      const networkIPs = getNetworkIPs()
      if (networkIPs.length > 0) {
        for (const ip of networkIPs) {
          UI.println(
            UI.Style.TEXT_INFO_BOLD + "  Network access:    ",
            UI.Style.TEXT_NORMAL,
            `http://${ip}:${server.port}`,
          )
        }
      }

      if (opts.mdns) {
        UI.println(
          UI.Style.TEXT_INFO_BOLD + "  mDNS:              ",
          UI.Style.TEXT_NORMAL,
          `${opts.mdnsDomain}:${server.port}`,
        )
      }

      // Open localhost in browser
      openUrl(withToken(localhostUrl)).catch(() => {})
    } else {
      const displayUrl = server.url.toString()
      UI.println(UI.Style.TEXT_INFO_BOLD + "  Web interface:    ", UI.Style.TEXT_NORMAL, displayUrl)
      openUrl(withToken(displayUrl)).catch(() => {})
    }

    yield* Effect.never
  }),
})
