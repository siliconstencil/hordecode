import path from "path"
import { Effect, Schema } from "effect"
import { FSUtil } from "@opencode-ai/core/fs-util"
import { isAudioAttachment, isImageAttachment, isVideoAttachment, sniffAttachmentMime } from "@opencode-ai/core/util/media"
import { InstanceState } from "@/effect/instance-state"
import { SessionCwd } from "@opencode-ai/core/tool/session-cwd"
import { assertExternalDirectoryEffect } from "./external-directory"
import * as Tool from "./tool"

// Fork delta: MiMo v0.1.18 tool/read-media.ts:24-50 splits media reads out of
// `read` into read_image/read_audio/read_video (v0.1.16 only has read +
// view_image). Deviations: Hordecode keeps camelCase `filePath` like `read`
// (MiMo uses `file_path`), gates on model capabilities rather than MiMo's
// ModelCapability helper, and attaches the original bytes instead of
// transcoding to png/wav/mp4.
const Parameters = Schema.Struct({
  filePath: Schema.String.annotate({ description: "Absolute path to the media file." }),
})

const IMAGE = new Set(["image/jpeg", "image/png", "image/gif", "image/webp"])
const AUDIO = new Set(["audio/mpeg", "audio/wav", "audio/ogg", "audio/mp4", "audio/flac"])
const VIDEO = new Set(["video/mp4", "video/webm", "video/quicktime"])

type MediaModel = { capabilities?: { input?: Record<string, boolean | undefined> } }

export function supportsMedia(model: MediaModel | undefined, kind: "image" | "audio" | "video") {
  return model?.capabilities?.input?.[kind] === true
}

function makeMediaTool(id: "read_image" | "read_audio" | "read_video", kind: "image" | "audio" | "video", description: string) {
  return Tool.define(
    id,
    Effect.gen(function* () {
      const fs = yield* FSUtil.Service
      return {
        description,
        parameters: Parameters,
        execute: (params: Schema.Schema.Type<typeof Parameters>, ctx: Tool.Context) =>
          Effect.gen(function* () {
            const model = (ctx.extra as { model?: MediaModel } | undefined)?.model
            if (!supportsMedia(model, kind)) {
              return yield* Effect.fail(new Error(`${id} is not allowed because you do not support ${kind} inputs`))
            }
            const instance = yield* InstanceState.context
            const cwd = SessionCwd.get(ctx.sessionID, instance.directory)
            const filepath = path.isAbsolute(params.filePath) ? params.filePath : path.resolve(cwd, params.filePath)

            const stat = yield* fs.stat(filepath).pipe(Effect.catch(() => Effect.succeed(undefined)))
            yield* assertExternalDirectoryEffect(ctx, filepath, { kind: "file" })
            yield* ctx.ask({ permission: "read", patterns: [filepath], always: ["*"], metadata: {} })

            if (!stat) return yield* Effect.fail(new Error(`unable to locate ${kind} at \`${filepath}\``))
            if (stat.type !== "File") return yield* Effect.fail(new Error(`${kind} path \`${filepath}\` is not a file`))

            const bytes = yield* fs.readFile(filepath)
            const mime = sniffAttachmentMime(bytes.subarray(0, 4096), FSUtil.mimeType(filepath))
            const allowed =
              kind === "image"
                ? isImageAttachment(mime) && IMAGE.has(mime)
                : kind === "audio"
                  ? isAudioAttachment(mime) && AUDIO.has(mime)
                  : isVideoAttachment(mime) && VIDEO.has(mime)
            if (!allowed) {
              return yield* Effect.fail(new Error(`${kind} path \`${filepath}\` is not a supported ${kind} file`))
            }

            return {
              title: path.relative(instance.worktree, filepath) || path.basename(filepath),
              output: `${kind[0]!.toUpperCase()}${kind.slice(1)} read successfully`,
              metadata: { mime },
              attachments: [
                {
                  type: "file" as const,
                  mime,
                  url: `data:${mime};base64,${Buffer.from(bytes).toString("base64")}`,
                  filename: path.basename(filepath),
                },
              ],
            }
          }).pipe(Effect.orDie),
      }
    }),
  )
}

export const ReadImageTool = makeMediaTool(
  "read_image",
  "image",
  "Reads an image file and attaches it to the conversation. Use when the current model supports image input; the path must be a JPEG, PNG, GIF, or WebP file.",
)
export const ReadAudioTool = makeMediaTool(
  "read_audio",
  "audio",
  "Reads an audio file and attaches it to the conversation. Supports MP3, WAV, OGG, FLAC, and M4A files.",
)
export const ReadVideoTool = makeMediaTool(
  "read_video",
  "video",
  "Reads a video file and attaches it to the conversation. Supports MP4, WebM, and MOV files.",
)
