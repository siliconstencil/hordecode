import { permissionPaths } from "@/project/instance-context"
import fs from "fs/promises"
import * as path from "path"
import { Effect, Schema } from "effect"
import * as Tool from "./tool"
import { EventV2Bridge } from "@/event-v2-bridge"
import { Watcher } from "@opencode-ai/core/filesystem/watcher"
import { InstanceState } from "@/effect/instance-state"
import { SessionCwd } from "@opencode-ai/core/tool/session-cwd"
import { Patch } from "../patch"
import { createTwoFilesPatch, diffLines } from "diff"
import { assertWriteAllowed } from "./external-directory"
import { assertFileRead } from "./read-state"
import { EffectFlock } from "@opencode-ai/core/util/effect-flock"
import {
  MEMORY_LOCK_TIMEOUT_MS,
  isMemoryPath,
  memoryLockKey,
  memoryRootLockKey,
  memoryLockMessage,
} from "@opencode-ai/core/tool/memory-path-guard"
import { RecoverableError } from "@opencode-ai/core/tool/recoverable"
import { trimDiff } from "./edit"
import { LSP } from "@/lsp/lsp"
import { FSUtil } from "@opencode-ai/core/fs-util"
import DESCRIPTION from "./apply_patch.txt"
import { FileSystem } from "@opencode-ai/core/filesystem"
import { Format } from "../format"
import * as Bom from "@/util/bom"
import { watchFile, withFileLock } from "./file-lock"

export const Parameters = Schema.Struct({
  patchText: Schema.String.annotate({ description: "The full patch text that describes all changes to be made" }),
})

// Is the move target the file itself? "rename" is one file under two spellings (a linked directory, or a case-only
// rename on macOS and Windows). "in-place" has nothing to move: the same path, or a link moved onto its own target.
const isSameFile = (from: string, to: string) =>
  Effect.promise(async (): Promise<false | "rename" | "in-place"> => {
    if (from === to) return "in-place"
    const real = await Promise.all([fs.realpath(from), fs.realpath(to)]).catch(() => undefined)
    if (!real || real[0] !== real[1]) return false
    return (await fs.lstat(from)).isSymbolicLink() ? "in-place" : "rename"
  })

export const ApplyPatchTool = Tool.define(
  "apply_patch",
  Effect.gen(function* () {
    const lsp = yield* LSP.Service
    const afs = yield* FSUtil.Service
    const format = yield* Format.Service
    const events = yield* EventV2Bridge.Service
    const flock = yield* EffectFlock.Service

    const run = Effect.fn("ApplyPatchTool.execute")(function* (
      params: Schema.Schema.Type<typeof Parameters>,
      ctx: Tool.Context,
    ) {
      if (!params.patchText) {
        return yield* Effect.fail(new Error("patchText is required"))
      }

      // Parse the patch to get hunks
      let hunks: Patch.Hunk[]
      try {
        const parseResult = Patch.parsePatch(params.patchText)
        hunks = parseResult.hunks
      } catch (error) {
        return yield* Effect.fail(new Error(`apply_patch verification failed: ${error}`))
      }

      if (hunks.length === 0) {
        const normalized = params.patchText.replace(/\r\n/g, "\n").replace(/\r/g, "\n").trim()
        if (normalized === "*** Begin Patch\n*** End Patch") {
          return yield* Effect.fail(new Error("patch rejected: empty patch"))
        }
        return yield* Effect.fail(new Error("apply_patch verification failed: no hunks found"))
      }

      const instance = yield* InstanceState.context

      // Hold the cross-process memory lock from hunk read through write/format
      const targets = hunks
        .flatMap((hunk) => (hunk.type === "update" && hunk.move_path ? [hunk.path, hunk.move_path] : [hunk.path]))
        .map((target) => path.resolve(SessionCwd.get(ctx.sessionID, instance.directory), target))
      const memoryKeys = Array.from(
        new Set(targets.filter((target) => isMemoryPath(target)).map((target) => memoryLockKey(target))),
      ).sort()

      const apply = Effect.gen(function* () {
      // Validate file paths and check permissions
      const fileChanges: Array<{
        filePath: string
        oldContent: string
        newContent: string
        type: "add" | "update" | "delete" | "move"
        movePath?: string
        sameFile?: boolean
        diff: string
        patch: string
        additions: number
        deletions: number
        bom: boolean
      }> = []

      let totalDiff = ""
      const unchanged = yield* Effect.forEach(targets, (target) => watchFile(afs, target))

      for (const hunk of hunks) {
        // Session cwd (change_directory) anchors relative paths; MiMo Code 0.1.11 tool/apply_patch.ts:69.
        const filePath = path.resolve(SessionCwd.get(ctx.sessionID, instance.directory), hunk.path)
        yield* assertWriteAllowed(ctx, filePath)

        switch (hunk.type) {
          case "add": {
            // Adding over an existing non-empty file replaces it and needs a current read, like write.
            // Hordecode-own: opencode 1.19.6 tool/apply_patch.ts:77 and MiMo 0.1.11 tool/apply_patch.ts:76 add over an existing file without asking for a read.
            if (yield* afs.existsSafe(filePath)) {
              yield* Bom.readText(afs, filePath)
              const info = yield* afs.stat(filePath).pipe(Effect.catch(() => Effect.succeed(undefined)))
              if (!info || Number(info.size) > 0) assertFileRead(ctx, filePath, "apply_patch", instance.directory)
            }
            const oldContent = ""
            const newContent =
              hunk.contents.length === 0 || hunk.contents.endsWith("\n") ? hunk.contents : `${hunk.contents}\n`
            const next = Bom.split(newContent)
            // MiMo v0.1.17 tool/apply_patch.ts:76,119,158 publishes untrimmed patches; `diff` is the trimmed permission preview.
            const patch = createTwoFilesPatch(filePath, filePath, oldContent, next.text)
            const diff = trimDiff(patch)

            let additions = 0
            let deletions = 0
            for (const change of diffLines(oldContent, next.text)) {
              if (change.added) additions += change.count || 0
              if (change.removed) deletions += change.count || 0
            }

            fileChanges.push({
              filePath,
              oldContent,
              newContent: next.text,
              type: "add",
              diff,
              patch,
              additions,
              deletions,
              bom: next.bom,
            })

            totalDiff += patch + "\n"
            break
          }

          case "update": {
            // Check if file exists for update
            const stats = yield* afs.stat(filePath).pipe(Effect.catch(() => Effect.succeed(undefined)))
            if (!stats || stats.type === "Directory") {
              return yield* Effect.fail(
                new Error(`apply_patch verification failed: Failed to read file to update: ${filePath}`),
              )
            }

            const source = yield* Bom.readText(afs, filePath)
            const oldContent = source.text
            let newContent = oldContent
            let bom = source.bom

            // Apply the update chunks to get new content
            try {
              const fileUpdate = Patch.deriveNewContentsFromChunks(
                filePath,
                hunk.chunks,
                Bom.join(source.text, source.bom),
              )
              newContent = fileUpdate.content
              bom = fileUpdate.bom
            } catch (error) {
              return yield* Effect.fail(new Error(`apply_patch verification failed: ${error}`))
            }

            const patch = createTwoFilesPatch(filePath, filePath, oldContent, newContent)
            const diff = trimDiff(patch)

            let additions = 0
            let deletions = 0
            for (const change of diffLines(oldContent, newContent)) {
              if (change.added) additions += change.count || 0
              if (change.removed) deletions += change.count || 0
            }

            const moveTarget = hunk.move_path
              ? path.resolve(SessionCwd.get(ctx.sessionID, instance.directory), hunk.move_path)
              : undefined
            const sameFile = moveTarget ? yield* isSameFile(filePath, moveTarget) : false
            const movePath = sameFile === "in-place" ? undefined : moveTarget
            yield* assertWriteAllowed(ctx, movePath)
            // Hordecode-own: opencode 1.19.6 and MiMo 0.1.11 tool/apply_patch.ts replace an existing move target
            // without a word, and remove the file when the target is another path of the file itself.
            const targetInfo = movePath
              ? yield* afs.stat(movePath).pipe(Effect.catch(() => Effect.succeed(undefined)))
              : undefined
            if (movePath && targetInfo && !sameFile && Number(targetInfo.size) > 0)
              assertFileRead(ctx, movePath, "apply_patch", instance.directory)

            fileChanges.push({
              filePath,
              oldContent,
              newContent,
              type: movePath ? "move" : "update",
              movePath,
              sameFile: sameFile === "rename",
              diff,
              patch,
              additions,
              deletions,
              bom,
            })

            totalDiff += patch + "\n"
            break
          }

          case "delete": {
            // opencode 2.5.0 packages/core/src/file-mutation.ts InvalidUtf8Error
            const source = yield* Bom.readText(afs, filePath).pipe(
              Effect.catch((error) =>
                Effect.fail(
                  new Error(
                    `apply_patch verification failed: ${error instanceof Error ? error.message : String(error)}`,
                  ),
                ),
              ),
            )
            const contentToDelete = source.text
            const deletePatch = createTwoFilesPatch(filePath, filePath, contentToDelete, "")
            const deleteDiff = trimDiff(deletePatch)

            const deletions = contentToDelete.split("\n").length

            fileChanges.push({
              filePath,
              oldContent: contentToDelete,
              newContent: "",
              type: "delete",
              diff: deleteDiff,
              patch: deletePatch,
              additions: 0,
              deletions,
              bom: source.bom,
            })

            totalDiff += deletePatch + "\n"
            break
          }
        }
      }

      // Build per-file metadata for UI rendering (used for both permission and result)
      const files = fileChanges.map((change) => ({
        filePath: change.filePath,
        relativePath: path.relative(instance.worktree, change.movePath ?? change.filePath).replaceAll("\\", "/"),
        type: change.type,
        patch: change.patch,
        additions: change.additions,
        deletions: change.deletions,
        ...(change.movePath ? { movePath: change.movePath } : {}),
      }))

      // Check permissions if needed
      // NOTE: permissionChanges already excludes memory-tree paths (filtered
      // below), so this ask never fires for memory writes — the
      // askEditUnlessMemory deferral used by write.ts/edit.ts is structurally
      // already satisfied here. Left as a direct ctx.ask.
      const permissionChanges = fileChanges.filter(
        (change) => !isMemoryPath(change.movePath ?? change.filePath),
      )
      if (permissionChanges.length > 0) {
        const relativePaths = permissionChanges.map((c) =>
          path.relative(instance.worktree, c.filePath).replaceAll("\\", "/"),
        )
        // Hordecode-own: a move also writes its target; opencode 1.19.6 tool/apply_patch.ts:205 asks for the source only.
        const patterns = permissionChanges
          .flatMap((c) => [c.filePath, ...(c.movePath ? [c.movePath] : [])])
          .flatMap((file) => permissionPaths(file, instance))
          .map((file) => file.replaceAll("\\", "/"))
        yield* ctx.ask({
          permission: "edit",
          patterns,
          always: ["*"],
          metadata: {
            filepath: relativePaths.join(", "),
            diff: permissionChanges.map((change) => change.diff).join("\n") + "\n",
            files: files.filter((file) => !isMemoryPath(file.movePath ?? file.filePath)),
          },
        })
      }

      // All files are checked before the first write, so a refused patch changes nothing.
      yield* Effect.all(unchanged, { discard: true })

      // Apply the changes
      const updates: Array<{ file: string; event: "add" | "change" | "unlink" }> = []

      for (const change of fileChanges) {
        const edited = change.type === "delete" ? undefined : (change.movePath ?? change.filePath)
        switch (change.type) {
          case "add":
            // Create parent directories (recursive: true is safe on existing/root dirs)

            yield* afs.writeWithDirs(change.filePath, Bom.join(change.newContent, change.bom))
            updates.push({ file: change.filePath, event: "add" })
            break

          case "update":
            yield* afs.writeWithDirs(change.filePath, Bom.join(change.newContent, change.bom))
            updates.push({ file: change.filePath, event: "change" })
            break

          case "move":
            if (change.movePath) {
              // Create parent directories (recursive: true is safe on existing/root dirs)

              if (change.sameFile) {
                yield* afs.writeWithDirs(change.filePath, Bom.join(change.newContent, change.bom))
                yield* afs.rename(change.filePath, change.movePath)
              } else {
                yield* afs.writeWithDirs(change.movePath, Bom.join(change.newContent, change.bom))
                yield* afs.remove(change.filePath)
              }
              updates.push({ file: change.filePath, event: "unlink" })
              updates.push({ file: change.movePath, event: "add" })
            }
            break

          case "delete":
            yield* afs.remove(change.filePath)
            updates.push({ file: change.filePath, event: "unlink" })
            break
        }

        if (edited) {
          if (yield* format.file(edited)) {
            yield* Bom.syncFile(afs, edited, change.bom)
          }
          yield* events.publish(FileSystem.Event.Edited, { file: edited })
        }
      }

      // Publish file change events
      for (const update of updates) {
        yield* events.publish(Watcher.Event.Updated, update)
      }

      // Notify LSP of file changes and collect diagnostics
      for (const change of fileChanges) {
        if (change.type === "delete") continue
        const target = change.movePath ?? change.filePath
        yield* lsp.touchFile(target, "document")
      }
      const diagnostics = yield* lsp.diagnostics()

      // Generate output summary
      const summaryLines = fileChanges.map((change) => {
        if (change.type === "add") {
          return `A ${path.relative(instance.worktree, change.filePath).replaceAll("\\", "/")}`
        }
        if (change.type === "delete") {
          return `D ${path.relative(instance.worktree, change.filePath).replaceAll("\\", "/")}`
        }
        const target = change.movePath ?? change.filePath
        return `M ${path.relative(instance.worktree, target).replaceAll("\\", "/")}`
      })
      let output = `Success. Updated the following files:\n${summaryLines.join("\n")}`

      for (const change of fileChanges) {
        if (change.type === "delete") continue
        const target = change.movePath ?? change.filePath
        const block = LSP.Diagnostic.report(target, diagnostics[FSUtil.normalizePath(target)] ?? [])
        if (!block) continue
        const rel = path.relative(instance.worktree, target).replaceAll("\\", "/")
        output += `\n\nLSP errors detected in ${rel}, please fix:\n${block}`
      }

      return {
        title: output,
        metadata: {
          diff: totalDiff,
          files,
          diagnostics,
        },
        output,
      }
      }).pipe(withFileLock(targets))
      if (memoryKeys.length === 0) return yield* apply
      // Hordecode-own; extends the file-tool memory lock to shell: shared root lock, then the file keys.
      return yield* flock.withSharedLock(Effect.scoped(
        Effect.gen(function* () {
          for (const key of memoryKeys) {
            yield* flock.acquire(key, undefined, MEMORY_LOCK_TIMEOUT_MS).pipe(
              Effect.catchTag("LockTimeoutError", (e) =>
                Effect.die(new RecoverableError(memoryLockMessage("apply_patch", memoryKeys.join(", "), e))),
              ),
              Effect.catchTag("LockCompromisedError", (e) =>
                Effect.die(new RecoverableError(memoryLockMessage("apply_patch", memoryKeys.join(", "), e))),
              ),
            )
          }
          return yield* apply
        }),
      ), memoryRootLockKey(), undefined, MEMORY_LOCK_TIMEOUT_MS).pipe(
        Effect.catchTag("LockTimeoutError", (e) =>
          Effect.die(new RecoverableError(memoryLockMessage("apply_patch", memoryKeys.join(", "), e))),
        ),
        Effect.catchTag("LockCompromisedError", (e) =>
          Effect.die(new RecoverableError(memoryLockMessage("apply_patch", memoryKeys.join(", "), e))),
        ),
      )
    })

    return {
      description: DESCRIPTION,
      parameters: Parameters,
      execute: (params: Schema.Schema.Type<typeof Parameters>, ctx: Tool.Context) =>
        run(params, ctx).pipe(Effect.orDie),
    }
  }),
)
