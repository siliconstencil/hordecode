import { Schema } from "effect"
import { permissionPaths } from "@/project/instance-context"
import * as path from "path"
import { Effect } from "effect"
import * as Tool from "./tool"
import { LSP } from "@/lsp/lsp"
import { createTwoFilesPatch } from "diff"
// FORK_DELTA: port of MiMo v0.1.16 packages/cli/src/tool/write.txt:1; the
// large-file caution is limited to the model output limit this tool cannot raise.
import DESCRIPTION from "./write.txt"
import { EventV2Bridge } from "@/event-v2-bridge"
import { FileSystem } from "@opencode-ai/core/filesystem"
import { Watcher } from "@opencode-ai/core/filesystem/watcher"
import { Format } from "../format"
import { FSUtil } from "@opencode-ai/core/fs-util"
import { InstanceState } from "@/effect/instance-state"
import { SessionCwd } from "@opencode-ai/core/tool/session-cwd"
import { EffectFlock } from "@opencode-ai/core/util/effect-flock"
import {
  MEMORY_LOCK_TIMEOUT_MS,
  isMemoryPath,
  memoryLockKey,
  memoryRootLockKey,
  memoryLockMessage,
} from "@opencode-ai/core/tool/memory-path-guard"
import { RecoverableError } from "@opencode-ai/core/tool/recoverable"
import { assertFileRead } from "./read-state"
import { trimDiff } from "./edit"
import { assertWriteAllowed, askEditUnlessMemory } from "./external-directory"
import * as Bom from "@/util/bom"
import { watchFile, withFileLock } from "./file-lock"

const MAX_PROJECT_DIAGNOSTICS_FILES = 5

export const Parameters = Schema.Struct({
  content: Schema.String.annotate({ description: "The content to write to the file" }),
  filePath: Schema.String.annotate({
    description: "The absolute path to the file to write (must be absolute, not relative)",
  }),
})

export const WriteTool = Tool.define(
  "write",
  Effect.gen(function* () {
    const lsp = yield* LSP.Service
    const fs = yield* FSUtil.Service
    const events = yield* EventV2Bridge.Service
    const format = yield* Format.Service
    const flock = yield* EffectFlock.Service

    return {
      description: DESCRIPTION,
      parameters: Parameters,
      execute: (params: { content: string; filePath: string }, ctx: Tool.Context) =>
        Effect.gen(function* () {
          const instance = yield* InstanceState.context
          const filepath = path.isAbsolute(params.filePath)
            ? params.filePath
            : // Session cwd (change_directory) anchors relative paths; MiMo Code 0.1.11 tool/write.ts:38.
              path.join(SessionCwd.get(ctx.sessionID, instance.directory), params.filePath)
          yield* assertWriteAllowed(ctx, filepath)

          // Hold the cross-process memory lock from read-guard through write/format
          const memory = isMemoryPath(filepath)
          const writeBody = Effect.gen(function* () {
            const unchanged = yield* watchFile(fs, filepath)
            const exists = yield* fs.existsSafe(filepath)
            // Replacing any existing non-empty file needs a current read, as edit does. Memory files are shared
            // by concurrent writers, dream and other sessions of the project; real use showed whole-file writes
            // dropping another session's change, and the same write over any other file drops edits the model
            // never saw. An empty existing file has nothing to lose. opencode 1.19.6 tool/write.ts:44 and
            // MiMo 0.1.11 tool/write.ts:39 have no read guard on write; this is the departure.
            if (exists) {
              const info = yield* fs.stat(filepath).pipe(Effect.catch(() => Effect.succeed(undefined)))
              if (!info || Number(info.size) > 0) assertFileRead(ctx, filepath, "write", instance.directory)
            }
            const source = exists
              ? // Hordecode-own: opencode 1.19.6 and 2.5.0 tool/write.ts turn such a file into UTF-8 without a word.
                yield* Bom.readText(fs, filepath)
              : { bom: false, text: "" }
            const next = Bom.split(params.content)
            const desiredBom = source.bom || next.bom
            const contentOld = source.text
            // Hordecode-own: keep the line ends of an all-CRLF file when the new text brings no CR of its own;
            // mixed files and content with its own CR stay as given. opencode 1.19.6 tool/write.ts:64 and
            // MiMo 0.1.11 tool/write.ts:50 write the given text as is.
            const existingAllCrlf =
              exists && source.text.includes("\r\n") && !/[\r\n]/.test(source.text.replaceAll("\r\n", ""))
            const contentNew = existingAllCrlf && !next.text.includes("\r") ? next.text.replaceAll("\n", "\r\n") : next.text

            const diff = trimDiff(createTwoFilesPatch(filepath, filepath, contentOld, contentNew))
            yield* askEditUnlessMemory(ctx, filepath, { patterns: permissionPaths(filepath, instance), diff })

            yield* unchanged
            yield* fs.writeWithDirs(filepath, Bom.join(contentNew, desiredBom), exists ? undefined : 0o644)
            if (yield* format.file(filepath)) {
              yield* Bom.syncFile(fs, filepath, desiredBom)
            }
            return { exists }
          }).pipe(withFileLock([filepath]))
          const { exists } = yield* memory
            ? flock
                .withSharedLock(
                  flock.withLock(writeBody, memoryLockKey(filepath), undefined, MEMORY_LOCK_TIMEOUT_MS),
                  memoryRootLockKey(),
                  undefined,
                  MEMORY_LOCK_TIMEOUT_MS,
                )
                .pipe(
                Effect.catchTag("LockTimeoutError", (e) =>
                  Effect.die(new RecoverableError(memoryLockMessage("write", filepath, e))),
                ),
                Effect.catchTag("LockCompromisedError", (e) =>
                  Effect.die(new RecoverableError(memoryLockMessage("write", filepath, e))),
                ),
              )
            : writeBody
          yield* events.publish(FileSystem.Event.Edited, { file: filepath })
          yield* events.publish(Watcher.Event.Updated, {
            file: filepath,
            event: exists ? "change" : "add",
          })

          let output = "Wrote file successfully."
          yield* lsp.touchFile(filepath, "document")
          const diagnostics = yield* lsp.diagnostics()
          const normalizedFilepath = FSUtil.normalizePath(filepath)
          let projectDiagnosticsCount = 0
          for (const [file, issues] of Object.entries(diagnostics)) {
            const current = file === normalizedFilepath
            if (!current && projectDiagnosticsCount >= MAX_PROJECT_DIAGNOSTICS_FILES) continue
            const block = LSP.Diagnostic.report(current ? filepath : file, issues)
            if (!block) continue
            if (current) {
              output += `\n\nLSP errors detected in this file, please fix:\n${block}`
              continue
            }
            projectDiagnosticsCount++
            output += `\n\nLSP errors detected in other files:\n${block}`
          }

          return {
            title: path.relative(instance.worktree, filepath),
            metadata: {
              diagnostics,
              filepath,
              exists: exists,
            },
            output,
          }
        }).pipe(Effect.orDie),
    }
  }),
)
