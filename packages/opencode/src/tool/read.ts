import { Effect, Option, Schema, Scope, Stream } from "effect"
import { permissionPaths } from "@/project/instance-context"
import { NonNegativeInt } from "@opencode-ai/core/schema"
import * as path from "path"
import * as Tool from "./tool"
import { isUtf8 } from "node:buffer"
import { NOT_UTF8_READ_NOTE } from "@/util/bom"
import { FSUtil } from "@opencode-ai/core/fs-util"
import { LSP } from "@/lsp/lsp"
// FORK_DELTA: port of MiMo v0.1.16 packages/cli/src/tool/read.txt:1; the
// media allowlist is narrowed to the formats this read tool actually attaches.
import DESCRIPTION from "./read.txt"
import { InstanceState } from "@/effect/instance-state"
import { SessionCwd } from "@opencode-ai/core/tool/session-cwd"
import { assertDreamReadScope, assertExternalDirectoryEffect } from "./external-directory"
import { Instruction } from "../session/instruction"
import { isPdfAttachment, sniffAttachmentMime } from "@opencode-ai/core/util/media"
import { Provider } from "@/provider/provider"
import { Config } from "@/config/config"

const DEFAULT_READ_LIMIT = 2000
const MAX_LINE_LENGTH = 2000
const ENCODING_CHECK_MAX_BYTES = 10 * 1024 * 1024
const MAX_LINE_SUFFIX = `... (line truncated to ${MAX_LINE_LENGTH} chars)`
const MAX_BYTES = 50 * 1024
const MAX_BYTES_LABEL = `${MAX_BYTES / 1024} KB`
const SAMPLE_BYTES = 4096
const SUPPORTED_IMAGE_MIMES = new Set(["image/jpeg", "image/png", "image/gif", "image/webp"])

class ReadStop extends Schema.TaggedErrorClass<ReadStop>()("ReadStop", {}) {}

// `offset` and `limit` were originally `z.coerce.number()` — the runtime
// coercion was useful when the tool was called from a shell but serves no
// purpose in the LLM tool-call path (the model emits typed JSON). The JSON
// Schema output is identical (`type: "number"`), so the LLM view is
// unchanged; purely CLI-facing uses must now send numbers rather than strings.
export const Parameters = Schema.Struct({
  filePath: Schema.String.annotate({ description: "The absolute path to the file or directory to read" }),
  offset: Schema.optional(Schema.Int).annotate({
    description: "The line number to start reading from (1-indexed); negative: the last N lines, e.g. -50",
  }),
  limit: Schema.optional(NonNegativeInt).annotate({
    description: "The maximum number of lines to read (defaults to 2000)",
  }),
})

type Display =
  | {
      type: "directory"
      path: string
      entries: string[]
      offset: number
      totalEntries: number
      truncated: boolean
    }
  | {
      type: "file"
      path: string
      text: string
      lineStart: number
      lineEnd: number
      totalLines: number
      truncated: boolean
    }

type Metadata = {
  preview: string
  truncated: boolean
  loaded: string[]
  display?: Display
  reuse?: {
    key: string
    digest: string
    kind: "text"
    from?: string
  }
}

// Fork delta: upstream 1.19.6 tool/read.ts:1-434 always returns the file
// content; read reuse is fork-only.
// Read reuse keys an earlier read by content identity, not by position in the
// transcript. A hit is only valid while that earlier part's output is still in
// the history the model sees, so the metadata records a digest of exactly what
// was returned; prune soft-trims output and compaction drops it, and either
// changes or removes that output.
function reuseKey(filepath: string, offset: number, limit: number, mtimeMs: number, size: number) {
  return [filepath, offset, limit, mtimeMs, size].join("\u0000")
}

// Fork delta: upstream 1.19.6 tool/read.ts has no digest at all; the digest
// scope below is fork-only.
// The digest covers only the payload between <content> and </content>: a plugin
// transform (the harness DCP plugin appends a message-id marker to the
// in-memory tool output) can change the wrapper text while the payload the
// model read stays the same. A prune soft-trim rewrites the payload itself, so
// a trimmed output still fails the comparison.
function reusePayload(output: string) {
  const start = output.indexOf("<content>")
  if (start === -1) return output
  const end = output.indexOf("</content>", start)
  if (end === -1) return output
  return output.slice(start + "<content>".length, end)
}

function digest(text: string) {
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash.toString(16)
}

function reuseHit(ctx: Tool.Context<Metadata>, key: string) {
  for (let i = ctx.messages.length - 1; i >= 0; i--) {
    const msg = ctx.messages[i]
    // A finished summary is the compaction boundary: everything before it has
    // left the model-visible history even if the rows still exist.
    if (msg.info.summary) return undefined
    if (msg.info.sessionID !== ctx.sessionID) continue
    for (let j = msg.parts.length - 1; j >= 0; j--) {
      const part = msg.parts[j]
      if (part.type !== "tool" || part.tool !== "read") continue
      if (part.state.status !== "completed") continue
      if (part.state.time.compacted) continue
      const reuse = (part.state.metadata as Metadata | undefined)?.reuse
      if (!reuse || reuse.kind !== "text" || reuse.key !== key) continue
      if (reuse.digest !== digest(reusePayload(part.state.output))) continue
      return part
    }
  }
  return undefined
}

export const ReadTool = Tool.define<
  typeof Parameters,
  Metadata,
  FSUtil.Service | Instruction.Service | LSP.Service | Provider.Service | Scope.Scope
>(
  "read",
  Effect.gen(function* () {
    const fs = yield* FSUtil.Service
    const instruction = yield* Instruction.Service
    const lsp = yield* LSP.Service
    const provider = yield* Provider.Service
    const scope = yield* Scope.Scope

    const miss = Effect.fn("ReadTool.miss")(function* (filepath: string) {
      // The file can appear between the check and this message: calls of one message start together, so a read next to the
      // command that writes the file runs first. "Not found, did you mean <the same path>" made agents doubt the tool.
      const appeared = yield* fs.stat(filepath).pipe(Effect.catch(() => Effect.void))
      if (appeared)
        return yield* Effect.fail(
          new Error(
            `${filepath} did not exist when this read started, but exists now. Tool calls in one message run at the same time; read it again in the next message.`,
          ),
        )
      const dir = path.dirname(filepath)
      const base = path.basename(filepath)
      const items = yield* fs.readDirectory(dir).pipe(
        Effect.map((items) =>
          items
            .filter(
              (item) =>
                item.toLowerCase().includes(base.toLowerCase()) || base.toLowerCase().includes(item.toLowerCase()),
            )
            .map((item) => path.join(dir, item))
            .slice(0, 3),
        ),
        Effect.catch(() => Effect.succeed([] as string[])),
      )

      if (items.length > 0) {
        return yield* Effect.fail(
          new Error(`File not found: ${filepath}\n\nDid you mean one of these?\n${items.join("\n")}`),
        )
      }

      return yield* Effect.fail(new Error(`File not found: ${filepath}`))
    })

    const list = Effect.fn("ReadTool.list")(function* (filepath: string) {
      const items = yield* fs.readDirectoryEntries(filepath)
      return yield* Effect.forEach(
        items,
        Effect.fnUntraced(function* (item) {
          if (item.type === "directory") return item.name + "/"
          if (item.type !== "symlink") return item.name

          const target = yield* fs.stat(path.join(filepath, item.name)).pipe(Effect.catch(() => Effect.void))
          if (target?.type === "Directory") return item.name + "/"
          return item.name
        }),
        { concurrency: "unbounded" },
      ).pipe(Effect.map((items: string[]) => items.sort((a, b) => a.localeCompare(b))))
    })

    const warm = Effect.fn("ReadTool.warm")(function* (filepath: string) {
      // LSP warm-up is optional; do not let a background defect fail an otherwise successful read.
      yield* lsp.touchFile(filepath).pipe(Effect.ignoreCause, Effect.forkIn(scope))
    })

    const readSample = Effect.fn("ReadTool.readSample")(function* (
      filepath: string,
      fileSize: number,
      sampleSize: number,
    ) {
      if (fileSize === 0) return new Uint8Array()

      return yield* Effect.scoped(
        Effect.gen(function* () {
          const file = yield* fs.open(filepath, { flag: "r" })
          return Option.getOrElse(yield* file.readAlloc(Math.min(sampleSize, fileSize)), () => new Uint8Array())
        }),
      )
    })

    const lines = Effect.fn("ReadTool.lines")(function* (filepath: string, opts: { limit: number; offset: number }) {
      const start = opts.offset - 1
      const raw: string[] = []
      const flags = { bytes: 0, count: 0, cut: false, more: false, done: false }

      // Note: prefer manual TextDecoder over Stream.decodeText — when the source stream
      // ends without flushing, decodeText drops the final unterminated line. We also
      // avoid Stream.runForEachWhile (it currently swallows the final unterminated
      // line of the upstream splitLines pipeline) and use a tagged error to stop the
      // upstream file stream as soon as the byte cap is reached.
      const decoder = new TextDecoder("utf-8")
      yield* fs.stream(filepath).pipe(
        Stream.map((bytes) => decoder.decode(bytes, { stream: true })),
        Stream.splitLines,
        Stream.runForEach((text) =>
          Effect.gen(function* () {
            if (flags.done) return yield* new ReadStop()
            flags.count += 1
            if (flags.count <= start) return

            if (raw.length >= opts.limit) {
              flags.more = true
              return
            }

            const line = text.length > MAX_LINE_LENGTH ? text.substring(0, MAX_LINE_LENGTH) + MAX_LINE_SUFFIX : text
            const size = Buffer.byteLength(line, "utf-8") + (raw.length > 0 ? 1 : 0)
            if (flags.bytes + size <= MAX_BYTES) {
              raw.push(line)
              flags.bytes += size
              return
            }

            flags.cut = true
            flags.more = true
            flags.done = true
            return yield* new ReadStop()
          }),
        ),
        Effect.catchTag("ReadStop", () => Effect.void),
      )

      return { raw, count: flags.count, cut: flags.cut, more: flags.more, offset: opts.offset }
    })

    // A negative offset counts from the end (opencode 2.2.7 #62147). The line count takes one extra pass over the file.
    const fromEnd = Effect.fn("ReadTool.fromEnd")(function* (filepath: string, offset: number) {
      const state = { newlines: 0, last: 10 }
      yield* fs.stream(filepath).pipe(
        Stream.runForEach((bytes) =>
          Effect.sync(() => {
            for (let i = bytes.indexOf(10); i !== -1; i = bytes.indexOf(10, i + 1)) state.newlines += 1
            if (bytes.length > 0) state.last = bytes[bytes.length - 1]!
          }),
        ),
      )
      return Math.max(1, state.newlines + (state.last === 10 ? 0 : 1) + offset + 1)
    })

    const isBinaryFile = (filepath: string, bytes: Uint8Array) => {
      const ext = path.extname(filepath).toLowerCase()
      switch (ext) {
        case ".zip":
        case ".tar":
        case ".gz":
        case ".exe":
        case ".dll":
        case ".so":
        case ".class":
        case ".jar":
        case ".war":
        case ".7z":
        case ".doc":
        case ".docx":
        case ".xls":
        case ".xlsx":
        case ".ppt":
        case ".pptx":
        case ".odt":
        case ".ods":
        case ".odp":
        case ".bin":
        case ".dat":
        case ".obj":
        case ".o":
        case ".a":
        case ".lib":
        case ".wasm":
        case ".pyc":
        case ".pyo":
          return true
      }

      if (bytes.length === 0) return false

      let nonPrintableCount = 0
      for (let i = 0; i < bytes.length; i++) {
        if (bytes[i] === 0) return true
        if (bytes[i] < 9 || (bytes[i] > 13 && bytes[i] < 32)) {
          nonPrintableCount++
        }
      }

      return nonPrintableCount / bytes.length > 0.3
    }

    const run = Effect.fn("ReadTool.execute")(function* (
      params: Schema.Schema.Type<typeof Parameters>,
      ctx: Tool.Context<Metadata>,
    ) {
      const instance = yield* InstanceState.context
      let filepath = params.filePath
      if (!path.isAbsolute(filepath)) {
        // Session cwd (change_directory) anchors relative paths; MiMo Code 0.1.11 tool/read.ts:153.
        filepath = path.resolve(SessionCwd.get(ctx.sessionID, instance.directory), filepath)
      }
      if (process.platform === "win32") {
        filepath = FSUtil.normalizePath(filepath)
      }
      const title = path.relative(instance.worktree, filepath)

      const stat = yield* fs.stat(filepath).pipe(
        Effect.catchIf(
          (err) => "reason" in err && err.reason._tag === "NotFound",
          () => Effect.succeed(undefined),
        ),
      )

      yield* assertExternalDirectoryEffect(ctx, filepath, {
        bypass: Boolean(ctx.extra?.["bypassCwdCheck"]),
        kind: stat?.type === "Directory" ? "directory" : "file",
      })
      // Fork: opencode 1.19.6 tool/read.ts:250 stops at external_directory; the dream/distill memory scope is the departure.
      yield* assertDreamReadScope(ctx, filepath)

      yield* ctx.ask({
        permission: "read",
        patterns: permissionPaths(filepath, instance),
        always: ["*"],
        metadata: {},
      })

      if (!stat) return yield* miss(filepath)

      if (stat.type === "Directory") {
        const items = yield* list(filepath)
        const limit = params.limit ?? DEFAULT_READ_LIMIT
        const asked = params.offset || 1
        const offset = asked < 0 ? Math.max(1, items.length + asked + 1) : asked
        const start = offset - 1
        const sliced = items.slice(start, start + limit)
        const truncated = start + sliced.length < items.length

        return {
          title,
          output: [
            `<path>${filepath}</path>`,
            `<type>directory</type>`,
            `<entries>`,
            sliced.join("\n"),
            truncated
              ? `\n(Showing ${sliced.length} of ${items.length} entries. Use 'offset' parameter to read beyond entry ${offset + sliced.length})`
              : `\n(${items.length} entries)`,
            `</entries>`,
          ].join("\n"),
          metadata: {
            preview: sliced.slice(0, 20).join("\n"),
            truncated,
            loaded: [] as string[],
            display: {
              type: "directory" as const,
              path: filepath,
              entries: sliced,
              offset,
              totalEntries: items.length,
              truncated,
            },
          },
        }
      }

      const asked = params.offset || 1
      const offset = asked < 0 ? yield* fromEnd(filepath, asked) : asked
      const limit = params.limit ?? DEFAULT_READ_LIMIT

      const configService = yield* Effect.serviceOption(Config.Service)
      const config = Option.isNone(configService)
        ? undefined
        : yield* configService.value.get().pipe(Effect.catch(() => Effect.succeed(undefined)))
      const mtimeMs = Option.isNone(stat.mtime) ? undefined : stat.mtime.value.getTime()
      // Without an mtime the file's identity cannot be proven, so no reuse.
      const key =
        mtimeMs === undefined ? undefined : reuseKey(filepath, offset, limit, mtimeMs, Number(stat.size))
      const hit = key === undefined || config?.tool?.read?.reuse === false ? undefined : reuseHit(ctx, key)

      if (hit) {
        const reuse = (hit.state as { metadata?: Metadata }).metadata?.reuse
        if (reuse) {
          const loaded = yield* instruction.resolve(ctx.messages, filepath, ctx.messageID)
          yield* warm(filepath)
          let output = [
            `<path>${filepath}</path>`,
            `<type>file</type>`,
            `File unchanged since the read at ${hit.id}; its content is above in this conversation.`,
          ].join("\n")
          if (loaded.length > 0) {
            output += `\n\n<system-reminder>\n${loaded.map((item) => item.content).join("\n\n")}\n</system-reminder>`
          }
          return {
            title,
            output,
            metadata: {
              preview: output,
              truncated: false,
              loaded: loaded.map((item) => item.filepath),
              reuse: { ...reuse, from: hit.id },
            },
          }
        }
      }

      const loaded = yield* instruction.resolve(ctx.messages, filepath, ctx.messageID)
      const sample = yield* readSample(filepath, Number(stat.size), SAMPLE_BYTES)

      const mime = sniffAttachmentMime(sample, FSUtil.mimeType(filepath))

      if (SUPPORTED_IMAGE_MIMES.has(mime)) {
        // The active model is carried on ctx.extra.model (set on both the
        // agent-call path and the @file resolution path). Fail closed when the
        // capability is unknown or disabled, mirroring the upstream read.ts behavior.
        const activeModel = (ctx.extra as { model?: Provider.Model } | undefined)?.model
        const supportsImage = activeModel?.capabilities.input.image ?? false
        if (!supportsImage) {
          const preferred = yield* provider.getVisionModel().pipe(Effect.orElseSucceed(() => undefined))
          const preferredRef = preferred ? `${preferred.providerID}/${preferred.id}` : undefined
          const dispatch = preferredRef
            ? `dispatch a vision-capable subagent via a supervisor tool call, using a model with vision support (e.g. ${preferredRef})`
            : `no vision-capable model is configured — ask the user to configure one or use an OCR tool`
          const warning = [
            `Cannot read image "${path.basename(filepath)}" — the current model has no vision support, so its visual content is unavailable.`,
            `If you need to understand the image visually, ${dispatch}.`,
            `If you instead need the file's raw binary structure, use a shell tool such as \`hexdump -C ${filepath}\` — do not use the read tool for that.`,
          ].join("\n")
          return {
            title,
            output: warning,
            metadata: { preview: warning, truncated: false, loaded: [] as string[] },
          }
        }
        const bytes = yield* fs.readFile(filepath)
        const msg = "Image read successfully"
        return {
          title,
          output: msg,
          metadata: {
            preview: msg,
            truncated: false,
            loaded: loaded.map((item) => item.filepath),
          },
          attachments: [
            {
              type: "file" as const,
              mime,
              url: `data:${mime};base64,${Buffer.from(bytes).toString("base64")}`,
            },
          ],
        }
      }

      if (isPdfAttachment(mime)) {
        const bytes = yield* fs.readFile(filepath)
        const msg = "PDF read successfully"
        return {
          title,
          output: msg,
          metadata: {
            preview: msg,
            truncated: false,
            loaded: loaded.map((item) => item.filepath),
          },
          attachments: [
            {
              type: "file" as const,
              mime,
              url: `data:${mime};base64,${Buffer.from(bytes).toString("base64")}`,
            },
          ],
        }
      }

      if (isBinaryFile(filepath, sample)) {
        return yield* Effect.fail(new Error(`Cannot read binary file: ${filepath}`))
      }

      const file = yield* lines(filepath, { limit, offset })
      if (file.count < file.offset && !(file.count === 0 && file.offset === 1)) {
        return yield* Effect.fail(
          new Error(`Offset ${file.offset} is out of range for this file (${file.count} lines)`),
        )
      }

      let output = [`<path>${filepath}</path>`, `<type>file</type>`, "<content>\n"].join("\n")
      output += file.raw.map((line, i) => `${i + file.offset}: ${line}`).join("\n")

      const last = file.offset + file.raw.length - 1
      const next = last + 1
      const truncated = file.more || file.cut
      if (file.cut) {
        output += `\n\n(Output capped at ${MAX_BYTES_LABEL}. Showing lines ${file.offset}-${last}. Use offset=${next} to continue.)`
      } else if (file.more) {
        output += `\n\n(Showing lines ${file.offset}-${last} of ${file.count}. Use offset=${next} to continue.)`
      } else {
        output += `\n\n(End of file - total ${file.count} lines)`
      }
      output += "\n</content>"
      // U+FFFD can be real text, so the bytes decide; nothing extra is read for a file without it.
      if (
        file.raw.some((line) => line.includes("\uFFFD")) &&
        Number(stat.size) <= ENCODING_CHECK_MAX_BYTES &&
        !isUtf8(yield* fs.readFile(filepath))
      )
        output += `\n${NOT_UTF8_READ_NOTE}`

      yield* warm(filepath)

      if (loaded.length > 0) {
        output += `\n\n<system-reminder>\n${loaded.map((item) => item.content).join("\n\n")}\n</system-reminder>`
      }

      return {
        title,
        output,
        metadata: {
          preview: file.raw.slice(0, 20).join("\n"),
          truncated,
          loaded: loaded.map((item) => item.filepath),
          reuse:
            key === undefined
              ? undefined
              : { key, digest: digest(reusePayload(output)), kind: "text" as const },
          display: {
            type: "file" as const,
            path: filepath,
            text: file.raw.join("\n"),
            lineStart: file.offset,
            lineEnd: last,
            totalLines: file.count,
            truncated,
          },
        },
      }
    })

    return {
      description: DESCRIPTION,
      parameters: Parameters,
      execute: (params: Schema.Schema.Type<typeof Parameters>, ctx: Tool.Context<Metadata>) =>
        run(params, ctx).pipe(Effect.orDie),
    }
  }),
)
