import { PeerSecrets } from "@/peer/secrets"
import { isPeerOrigin } from "@/peer/origin"
import path from "path"
import { Effect, Schema } from "effect"
import { InstanceState } from "@/effect/instance-state"
import { SessionCwd } from "@opencode-ai/core/tool/session-cwd"
import { FSUtil } from "@opencode-ai/core/fs-util"
import { Ripgrep } from "@opencode-ai/core/ripgrep"
import { assertDreamReadScope, assertExternalDirectoryEffect } from "./external-directory"
import DESCRIPTION from "./grep.txt"
import * as Tool from "./tool"
import { looksLikeEnvFile, readPattern } from "@/permission/env-file"

export const Parameters = Schema.Struct({
  pattern: Schema.String.annotate({ description: "The regex pattern to search for in file contents" }),
  path: Schema.optional(Schema.String).annotate({
    description: "The directory to search in. Defaults to the current working directory. External or absolute directories MUST be passed via this field, not embedded in `include`.",
  }),
  include: Schema.optional(Schema.String).annotate({
    description: 'File pattern to include in the search (e.g. "*.js", "*.{ts,tsx}") — relative glob only. Do not embed an absolute directory in `include`; pass external/absolute directories via `path` instead. An absolute path in `include` will be rejected with a clear error.',
  }),
})

export const GrepTool = Tool.define(
  "grep",
  Effect.gen(function* () {
    const fs = yield* FSUtil.Service
    const ripgrep = yield* Ripgrep.Service
    return {
      description: DESCRIPTION,
      parameters: Parameters,
      execute: (params: { pattern: string; path?: string; include?: string }, ctx: Tool.Context) =>
        Effect.gen(function* () {
          const empty = {
            title: params.pattern,
            metadata: { matches: 0, truncated: false },
            output: "No files found",
          }
          if (!params.pattern) {
            throw new Error("pattern is required")
          }

          yield* ctx.ask({
            permission: "grep",
            patterns: [params.pattern],
            always: ["*"],
            metadata: {
              pattern: params.pattern,
              path: params.path,
              include: params.include,
            },
          })

          const ins = yield* InstanceState.context
          // Session cwd (change_directory) anchors relative paths; MiMo Code 0.1.11 tool/grep.ts:48.
          const base = SessionCwd.get(ctx.sessionID, ins.directory)
          const requested = path.isAbsolute(params.path ?? base) ? (params.path ?? base) : path.join(base, params.path ?? ".")
          const requestedInfo = yield* fs.stat(requested).pipe(Effect.catch(() => Effect.succeed(undefined)))
          yield* assertExternalDirectoryEffect(ctx, requested, {
            bypass: false,
            kind: requestedInfo?.type === "Directory" ? "directory" : "file",
          })
          // Fork: opencode 1.19.6 tool/grep.ts:55 stops at external_directory; the dream/distill memory scope is the departure.
          yield* assertDreamReadScope(ctx, requested)

          if (params.include && path.isAbsolute(params.include)) {
            throw new Error(
              `grep include must not be an absolute path (got "${params.include}"). Pass the directory via the \`path\` parameter and use a relative glob for \`include\` (e.g. { pattern: "${params.pattern}", include: "${path.basename(params.include ?? "") || "*.txt"}", path: "${path.dirname(params.include ?? "") || "/tmp/dir"}" }).`,
            )
          }

          const search = FSUtil.resolve(requested)
          const info = yield* fs.stat(search).pipe(Effect.catch(() => Effect.succeed(undefined)))
          const cwd = info?.type === "Directory" ? search : path.dirname(search)
          const result = yield* ripgrep.grep({
            cwd,
            pattern: params.pattern,
            include: params.include,
            limit: 100,
            signal: ctx.abort,
          })
          if (result.length === 0) return empty

          const found = result.map((item) => ({
            path: path.resolve(
              requestedInfo?.type === "Directory" ? requested : path.dirname(requested),
              item.entry.path,
            ),
            line: item.line,
            text: item.text,
          }))
          // Hordecode-own: a directory search by a peer-triggered turn skips credential, key and env files.
          const peer = isPeerOrigin(ctx.sessionID, ctx.messageID)
          const rows = peer ? found.filter((item) => !PeerSecrets.isSecretPath(item.path)) : found

          // Hordecode R11: matched env files go through the same `read` rule as the read tool.
          const envFiles = [...new Set(rows.map((row) => row.path).filter(looksLikeEnvFile))]
          if (envFiles.length > 0) {
            const patterns = envFiles.map((file) => readPattern(file, ins.worktree))
            yield* ctx.ask({ permission: "read", patterns, always: patterns, metadata: { files: envFiles } })
          }

          const limit = 100
          const truncated = rows.length === limit
          const final = rows
          if (final.length === 0) return empty

          const total = rows.length
          const hasMore = truncated || result.length === limit
          const output = [`Found ${total} matches${hasMore ? " (more matches available)" : ""}`]

          let current = ""
          for (const match of final) {
            if (current !== match.path) {
              if (current !== "") output.push("")
              current = match.path
              output.push(`${match.path}:`)
            }
            output.push(`  Line ${match.line}: ${match.text}`)
          }

          if (truncated) {
            output.push("")
            output.push("(Results truncated. Consider using a more specific path or pattern.)")
          }

          return {
            title: params.pattern,
            metadata: {
              matches: total,
              truncated,
            },
            output: output.join("\n"),
          }
        }).pipe(Effect.orDie),
    }
  }),
)
