import { Config } from "@/config/config"
import { AppRuntime } from "@/effect/app-runtime"
import { Flag } from "@opencode-ai/core/flag/flag"
import { Installation } from "@/installation"
import { InstallationVersion } from "@opencode-ai/core/installation/version"
import { GlobalBus } from "@/bus/global"

export async function upgrade() {
  const config = await AppRuntime.runPromise(Config.Service.use((cfg) => cfg.getGlobal()))
  if (config.autoupdate === false || Flag.OPENCODE_DISABLE_AUTOUPDATE) return
  // Lazy detection (installation/index.ts releaseSource): no package-manager subprocess at startup.
  const method = Installation.releaseSource()
  const latest = await Installation.latest(method).catch(() => {})
  if (!latest) return

  if (Flag.OPENCODE_ALWAYS_NOTIFY_UPDATE) {
    GlobalBus.emit("event", {
      directory: "global",
      payload: {
        type: Installation.Event.UpdateAvailable.type,
        properties: { version: latest },
      },
    })
    return
  }

  // Announce only newer releases in the same major line (upstream 1.19.3 upgrade.ts:17,
  // Installation.isUpdate); a build ahead of the latest release gets no notice.
  if (!Installation.isUpdate(InstallationVersion, latest)) return

  // Checking never installs anything: a newer version is announced and the user chooses in the
  // update dialog (upstream v1.19.0 packages/opencode/src/cli/upgrade.ts:7,21-36).
  GlobalBus.emit("event", {
    directory: "global",
    payload: {
      type: Installation.Event.UpdateAvailable.type,
      properties: { version: latest },
    },
  })
}
