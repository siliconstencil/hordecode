// Must stay the first import: Hordecode flags are read at import time, and this sets the
// experimental switch env vars from the global config before flag.ts is evaluated.
import "./config/switch-env"
import yargs from "yargs"
import { hideBin } from "yargs/helpers"
import { RunCommand } from "./cli/cmd/run"
import { GenerateCommand } from "./cli/cmd/generate"
import { ConsoleCommand } from "./cli/cmd/account"
import { ProvidersCommand } from "./cli/cmd/providers"
import { AgentCommand } from "./cli/cmd/agent"
import { UpgradeCommand } from "./cli/cmd/upgrade"
import { UninstallCommand } from "./cli/cmd/uninstall"
import { ModelsCommand } from "./cli/cmd/models"
import { flushOutput } from "./cli/flush-output"
import { UI } from "./cli/ui"
import { Log } from "@opencode-ai/core/util"
import { Installation } from "./installation"
import { InstallationVersion } from "@opencode-ai/core/installation/version"
import { Otlp } from "@opencode-ai/core/observability/otlp"
import { FormatError } from "./cli/error"
import { ServeCommand } from "./cli/cmd/serve"
import { DebugCommand } from "./cli/cmd/debug"
import { StatsCommand } from "./cli/cmd/stats"
import { McpCommand } from "./cli/cmd/mcp"
import { GithubCommand } from "./cli/cmd/github"
import { ExportCommand } from "./cli/cmd/export"
// PARITY cli/cmd/import.ts stays untouched; the preflight wrapper adds the
// exact-directory refusal.
import { ImportIsolatedCommand } from "./cli/cmd/import-guard"
import { AttachCommand } from "./cli/cmd/attach"
import { TuiThreadCommand } from "./cli/cmd/tui"
import { AcpCommand } from "./cli/cmd/acp"
import { EOL } from "os"
import { WebCommand } from "./cli/cmd/web"
import { PrCommand } from "./cli/cmd/pr"
import { SessionCommand } from "./cli/cmd/session"
import { DbCommand } from "./cli/cmd/db"
import { MemoryCommand } from "./cli/cmd/memory"
import { PeerCommand } from "./cli/cmd/peer"
import { TrustCommand, UntrustCommand } from "./cli/cmd/trust"
import { errorMessage } from "./util/error"
import { PluginCommand } from "./cli/cmd/plug"
import { Heap } from "./cli/heap"
import { Uncaught } from "./cli/uncaught"
import { keepDetached } from "./cli/hangup"
import path from "path"

const args = hideBin(process.argv)
const scriptName = path.basename(process.argv0 || "horde")

function show(out: string) {
  const text = out.trimStart()
  if (!text.startsWith(scriptName + " ")) {
    process.stderr.write(UI.logo() + EOL + EOL)
    process.stderr.write(text + EOL)
    return
  }
  process.stderr.write(out)
}

const cli = yargs(args)
  .parserConfiguration({ "populate--": true })
  .scriptName(scriptName)
  .wrap(100)
  .help("help", "show help")
  .alias("help", "h")
  .version("version", "show version number", InstallationVersion)
  .alias("version", "v")
  .option("print-logs", {
    describe: "print logs to stderr",
    type: "boolean",
  })
  .option("log-level", {
    describe: "log level",
    type: "string",
    choices: ["DEBUG", "INFO", "WARN", "ERROR"],
  })
  .option("pure", {
    describe: "run without external plugins",
    type: "boolean",
  })
  .middleware(async (opts) => {
    // HORDECODE_ first per docs/NETWORK.md:6
    if (opts.printLogs) {
      process.env.HORDECODE_PRINT_LOGS = "1"
      process.env.OPENCODE_PRINT_LOGS = "1"
    }
    if (opts.logLevel) {
      process.env.HORDECODE_LOG_LEVEL = opts.logLevel
      process.env.OPENCODE_LOG_LEVEL = opts.logLevel
    }
    if (opts.pure) {
      process.env.OPENCODE_PURE = "1"
    }

    await Log.init({
      print: opts.printLogs ?? false,
      dev: Installation.isLocal(),
      level: (() => {
        if (opts.logLevel) return opts.logLevel as Log.Level
        if (Installation.isLocal()) return "DEBUG"
        return "INFO"
      })(),
    })
    Heap.start()
    if (Uncaught.carriesSessions(opts._[0])) {
      // On the full screen a line on stderr would break the picture; the log has it.
      const screen = opts._[0] === undefined || opts._[0] === "attach"
      Uncaught.install("process", screen ? undefined : (line) => process.stderr.write(line + EOL))
      Uncaught.endWithOutput()
      keepDetached()
    }

    // TG1c: the TUI marker is process-local; a nested CLI must not inherit it.
    delete process.env.HORDECODE_TUI
    process.env.AGENT = "1"
    process.env.OPENCODE = "1"
    process.env.OPENCODE_PID = String(process.pid)
  })
  .usage("")
  .completion("completion", "generate shell completion script")
  .command(AcpCommand)
  .command(McpCommand)
  .command(TrustCommand)
  .command(UntrustCommand)
  .command(TuiThreadCommand)
  .command(AttachCommand)
  .command(RunCommand)
  .command(GenerateCommand)
  .command(DebugCommand)
  .command(ConsoleCommand)
  .command(ProvidersCommand)
  .command(AgentCommand)
  .command(UpgradeCommand)
  .command(UninstallCommand)
  .command(ServeCommand)
  .command(WebCommand)
  .command(ModelsCommand)
  .command(StatsCommand)
  .command(ExportCommand)
  .command(ImportIsolatedCommand)
  .command(GithubCommand)
  .command(PrCommand)
  .command(SessionCommand)
  .command(PluginCommand)
  .command(DbCommand)
  .command(MemoryCommand)
  .command(PeerCommand)
  .fail((msg, err) => {
    // Hordecode: a mistyped word printed the whole help first and the reason last (opencode 1.19.6 src/index.ts:104-115).
    if (msg?.startsWith("Unknown argument")) {
      process.stderr.write(`${msg}\nSee what is possible with --help after the command.\n`)
      process.exit(1)
    }
    if (
      msg?.startsWith("Not enough non-option arguments") ||
      msg?.startsWith("Invalid values:") ||
      // Hordecode (departs from opencode 1.19.6 src/index.ts:104-115): a missing
      // required option exited 1 with no output.
      msg?.startsWith("Missing required argument")
    ) {
      if (err) throw err
      cli.showHelp(show)
    }
    if (err) throw err
    if (msg) process.stderr.write("\n" + msg + "\n")
    process.exit(1)
  })
  .strict()

try {
  if (args.includes("-h") || args.includes("--help")) {
    await cli.parse(args, (err: Error | undefined, _argv: unknown, out: string) => {
      if (err) throw err
      if (!out) return
      show(out)
    })
  } else {
    await cli.parse()
  }
} catch (e) {
  const formatted = FormatError(e)
  if (formatted) UI.error(formatted)
  if (formatted === undefined) {
    UI.error("Unexpected error" + EOL)
    process.stderr.write(errorMessage(e) + EOL)
  }
  process.exitCode = 1
} finally {
  // Some subprocesses don't react properly to SIGTERM and similar signals.
  // Most notably, some docker-container-based MCP servers don't handle such signals unless
  // run using `docker run --init`.
  // Explicitly exit to avoid any hanging subprocesses.
  // Hordecode: flush the last OTLP span batch first; process.exit() skips layer finalizers.
  await Otlp.flush()
  await flushOutput()
  process.exit()
}
