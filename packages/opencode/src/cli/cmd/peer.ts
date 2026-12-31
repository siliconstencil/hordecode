import type { Argv } from "yargs"
import { Effect } from "effect"
import { autoMessageId } from "../../tool/peer"
import { effectCmd, fail } from "../effect-cmd"
import { Config } from "@/config/config"
import { InstanceState } from "@/effect/instance-state"
import { PeerIdentity } from "@/peer/identity"
import { PeerMessage } from "@/peer/message"
import { PeerExchange } from "@/peer/exchange"

const ListCommand = effectCmd({
  command: "list",
  describe: "list instances admitted by this instance's peer.accept policy",
  instance: false,
  builder: (yargs: Argv) =>
    yargs.option("directory", { type: "string", describe: "only instances in this directory" }),
  handler: Effect.fn("Cli.peer.list")(function* (args: { directory?: string }) {
    const messages = yield* PeerMessage.Service
    const rows = (yield* messages.listPeerSessions()).filter((row) => !args.directory || row.directory === args.directory)
    if (rows.length === 0) return
    console.log(["id", "pid", "directory", "version", "heartbeat_age_ms", "state"].join("\t"))
    for (const row of rows) {
      console.log(
        [row.id, row.pid, row.directory, row.version, Date.now() - row.heartbeatAt, row.stale ? "stale" : "active"].join(
          "\t",
        ),
      )
      // Hordecode-own: the root sessions this instance last ran, for `peer send --session`.
      for (const session of row.sessions) console.log(`  ${session.id}\t${session.title}`)
    }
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
      if (!args.toDirectory) {
        // Hordecode-own: resolve the receiver from the session when no instance or directory is given.
        const resolved = yield* messages.resolveSession({ sessionId: args.session })
        // Name the cause and the candidates, as peer_send does (tool/peer.ts).
        if (!resolved.ok) {
          const why =
            resolved.reason === "unknown-session"
              ? `session ${args.session} does not exist`
              : resolved.reason === "no-instance"
                ? `no live instance serves session ${args.session}`
                : `session ${args.session} has not run a turn in any live instance yet, and ${resolved.candidates.length} live instances share its directory`
          const list = resolved.candidates.map((peer) => `  --to ${peer.id}`).join("\n")
          return yield* fail(`cannot resolve the instance: ${why}.${list ? `\nPick one:\n${list}` : ""}\nOr send any message in that session first, then retry.`)
        }
        receiver = resolved.instanceId
      }
    }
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
        // Hordecode-own: an agent's shell exports its session (tool/shell.ts), so a reply can be routed back.
        senderSessionId: process.env["HORDECODE_SESSION_ID"] || undefined,
        // Agents also send through this CLI from a shell; a fresh ULID made a
        // retried call a second message. Same content-derived id as the peer_send tool (10-min window).
        messageId: args.messageId ?? autoMessageId(args.session ?? receiver, args.replyTo, args.message),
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

// Hordecode-own (peer visibility): the listing of the exchange records.
const AuditCommand = effectCmd({
  command: "audit",
  describe: "list messages between sessions: from, to, text hash and length, tools run, result",
  instance: false,
  builder: (yargs: Argv) =>
    yargs
      .option("session", { type: "string", describe: "only messages from or to this session" })
      .option("limit", { type: "number", default: 50, describe: "newest rows to show" }),
  handler: Effect.fn("Cli.peer.audit")(function* (args: { session?: string; limit: number }) {
    for (const row of PeerExchange.list({ sessionID: args.session, limit: args.limit }))
      console.log(
        JSON.stringify({
          id: row.id,
          at: new Date(row.created_at).toISOString(),
          lane: row.lane,
          from: row.from_session_id ?? row.from_instance_id,
          to: row.to_session_id,
          text_sha256: row.text_hash,
          text_length: row.text_length,
          tools: row.tools ? JSON.parse(row.tools) : null,
          state: row.state,
          result: row.result,
          reply_length: row.reply_length,
          cost: row.cost,
        }),
      )
  }),
})

export const PeerCommand = effectCmd({
  command: "peer",
  describe: "same-machine peer-db/1 messaging between Hordecode instances",
  instance: false,
  builder: (yargs: Argv) => yargs.command(ListCommand).command(SendCommand).command(ReceiptCommand).command(SweepCommand).command(AuditCommand).demandCommand(),
  handler: Effect.fn("Cli.peer")(function* () {}),
})
