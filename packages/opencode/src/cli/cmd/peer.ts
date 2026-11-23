import type { Argv } from "yargs"
import { Effect } from "effect"
import { ulid } from "ulid"
import { effectCmd, fail } from "../effect-cmd"
import { Config } from "@/config/config"
import { InstanceState } from "@/effect/instance-state"
import { PeerIdentity } from "@/peer/identity"
import { PeerMessage } from "@/peer/message"

const ListCommand = effectCmd({
  command: "list",
  describe: "list instances admitted by this instance's peer.accept policy",
  instance: false,
  builder: (yargs: Argv) =>
    yargs.option("directory", { type: "string", describe: "only instances in this directory" }),
  handler: Effect.fn("Cli.peer.list")(function* (args: { directory?: string }) {
    const messages = yield* PeerMessage.Service
    const rows = (yield* messages.listPeers()).filter((row) => !args.directory || row.directory === args.directory)
    if (rows.length === 0) return
    console.log(["id", "pid", "directory", "version", "heartbeat_age_ms", "state"].join("\t"))
    for (const row of rows)
      console.log(
        [row.id, row.pid, row.directory, row.version, Date.now() - row.heartbeatAt, row.stale ? "stale" : "active"].join(
          "\t",
        ),
      )
  }),
})

const SendCommand = effectCmd({
  command: "send",
  describe: "send one durable message to another instance on this machine",
  builder: (yargs: Argv) =>
    yargs
      .option("to", { type: "string", describe: "receiver instance id (see `peer list`)" })
      .option("to-directory", { type: "string", describe: "resolve the receiver from its directory" })
      .option("session", { type: "string", demandOption: true, describe: "receiver session id" })
      .option("message", { type: "string", demandOption: true, describe: "plain text, at most 16 KiB" })
      .option("message-id", { type: "string", describe: "idempotency key, defaults to a fresh ULID" })
      .option("reply-to", { type: "string", describe: "message id this message replies to" })
      .option("conversation-id", { type: "string", describe: "client-side conversation grouping" })
      .option("hop", { type: "number", describe: "forwarding hop, 0..3" })
      .option("ttl-ms", { type: "number", describe: "time to live in ms, capped at 24 h" }),
  handler: Effect.fn("Cli.peer.send")(function* (args: {
    to?: string
    toDirectory?: string
    session: string
    message: string
    messageId?: string
    replyTo?: string
    conversationId?: string
    hop?: number
    ttlMs?: number
  }) {
    const cfg = yield* Config.Service.use((config) => config.get())
    if (!cfg.peer?.enabled) return yield* fail("peer-db/1 is disabled; set peer.enabled to true in the config")
    const messages = yield* PeerMessage.Service
    const instance = yield* InstanceState.context
    let receiver = args.to
    if (!receiver) {
      if (!args.toDirectory) return yield* fail("pass --to or --to-directory")
      const peers = yield* messages.list({ directory: args.toDirectory })
      if (peers.length !== 1) return yield* fail(`found ${peers.length} active peer instance(s) in ${args.toDirectory}; pass --to`)
      receiver = peers[0].id
    }
    const result = yield* messages
      .send({
        senderInstanceId: PeerIdentity.id,
        senderDirectory: instance.directory,
        receiverInstanceId: receiver,
        receiverSessionId: args.session,
        messageId: args.messageId ?? ulid(),
        text: args.message,
        replyTo: args.replyTo,
        conversationId: args.conversationId,
        hop: args.hop,
        ttlMs: args.ttlMs,
      })
      .pipe(
        Effect.catchTag("PeerRejected", (error) =>
          fail(`refused: ${error.reason} (${error.detail})`),
        ),
      )
    console.log(JSON.stringify(result))
  }),
})

const ReceiptCommand = effectCmd({
  command: "receipt <messageId>",
  describe: "show the delivery state of a peer message",
  instance: false,
  builder: (yargs: Argv) => yargs.positional("messageId", { type: "string", demandOption: true }),
  handler: Effect.fn("Cli.peer.receipt")(function* (args: { messageId: string }) {
    const messages = yield* PeerMessage.Service
    const rows = yield* messages.receipt({ instanceId: PeerIdentity.id, messageId: args.messageId })
    console.log(JSON.stringify(rows, null, 2))
  }),
})

const SweepCommand = effectCmd({
  command: "sweep",
  describe: "requeue stale claims and expire messages past their TTL",
  instance: false,
  handler: Effect.fn("Cli.peer.sweep")(function* () {
    const messages = yield* PeerMessage.Service
    console.log(JSON.stringify(yield* messages.sweep()))
  }),
})

export const PeerCommand = effectCmd({
  command: "peer",
  describe: "same-machine peer-db/1 messaging between Hordecode instances",
  instance: false,
  builder: (yargs: Argv) => yargs.command(ListCommand).command(SendCommand).command(ReceiptCommand).command(SweepCommand).demandCommand(),
  handler: Effect.fn("Cli.peer")(function* () {}),
})
