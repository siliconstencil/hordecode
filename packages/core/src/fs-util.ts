import { NodeFileSystem } from "@effect/platform-node"
import { basename, dirname, isAbsolute, join, relative, resolve as pathResolve, win32 } from "path"
import { realpathSync } from "fs"
import * as NFS from "fs/promises"
import { lookup } from "mime-types"
import { Context, Effect, FileSystem, Layer, Option, Schema } from "effect"
import { PlatformError, SystemError, systemError } from "effect/PlatformError"
import { Glob } from "./util/glob"
import { serviceUse } from "./effect/service-use"
import { makeGlobalNode } from "./effect/app-node"
import { filesystem } from "./effect/app-node-platform"

export namespace FSUtil {
  export class FileSystemError extends Schema.TaggedErrorClass<FileSystemError>()("FileSystemError", {
    method: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  }) {
    override get message() {
      const detail = this.cause instanceof Error ? this.cause.message : this.cause && String(this.cause)
      return `Filesystem operation failed: ${this.method}${detail ? `: ${detail}` : ""}`
    }
  }

  export type Error = PlatformError | FileSystemError

  export interface DirEntry {
    readonly name: string
    readonly type: "file" | "directory" | "symlink" | "other"
  }

  export interface Interface extends FileSystem.FileSystem {
    readonly isDir: (path: string) => Effect.Effect<boolean>
    readonly isFile: (path: string) => Effect.Effect<boolean>
    readonly existsSafe: (path: string) => Effect.Effect<boolean>
    readonly readFileStringSafe: (path: string) => Effect.Effect<string | undefined, Error>
    readonly readJson: (path: string) => Effect.Effect<unknown, Error>
    readonly writeJson: (path: string, data: unknown, mode?: number) => Effect.Effect<void, Error>
    readonly ensureDir: (path: string) => Effect.Effect<void, Error>
    readonly writeWithDirs: (path: string, content: string | Uint8Array, mode?: number) => Effect.Effect<void, Error>
    readonly readDirectoryEntries: (path: string) => Effect.Effect<DirEntry[], Error>
    readonly resolve: (path: string) => Effect.Effect<string>
    readonly findUp: (target: string, start: string, stop?: string) => Effect.Effect<string[], Error>
    readonly up: (options: { targets: string[]; start: string; stop?: string }) => Effect.Effect<string[], Error>
    readonly globUp: (pattern: string, start: string, stop?: string) => Effect.Effect<string[], Error>
    readonly glob: (pattern: string, options?: Glob.Options) => Effect.Effect<string[], Error>
    readonly globMatch: (pattern: string, filepath: string) => boolean
  }

  const SPACE_REASONS: Record<string, string> = {
    ENOSPC: "no space left on device",
    EDQUOT: "disk quota exceeded",
    EFBIG: "file too large",
  }

  const RENAME_REFUSED = new Set(["EPERM", "EACCES", "EBUSY"])

  const platformReason = (error: Error) => {
    if (!(error instanceof PlatformError)) return undefined
    return error.reason instanceof SystemError ? error.reason : undefined
  }

  const errnoOf = (reason: SystemError) => {
    const code = reason.cause instanceof Error ? (reason.cause as { code?: unknown }).code : undefined
    return typeof code === "string" ? code : undefined
  }

  // FORK_DELTA: the Effect platform error reduces ENOSPC, EDQUOT and EFBIG to reason
  // "Unknown" and names whichever path the write used, so a full disk reads like any
  // other failure. The errno survives on reason.cause; repeat it against the target.
  const explainWriteError = (error: Error, path: string) => {
    const reason = platformReason(error)
    if (!reason) return error
    const code = errnoOf(reason)
    const text = code ? SPACE_REASONS[code] : undefined
    if (!code || !text) return error
    return systemError({
      ...reason,
      cause: reason.cause,
      pathOrDescriptor: path,
      description: `${text} (${code})`,
    })
  }

  // FORK_DELTA: Windows refuses a rename over a file another process holds open with
  // EPERM, EACCES or EBUSY, where an in-place write still succeeds. The errno survives
  // on reason.cause; when a platform keeps only the tag, Busy and PermissionDenied
  // cover the same refusals. The refusal code (or tag) is returned so the caller can
  // report why the atomic path was given up.
  const renameRefusedCode = (error: Error) => {
    const reason = platformReason(error)
    if (!reason) return undefined
    const code = errnoOf(reason)
    if (code) return RENAME_REFUSED.has(code) ? code : undefined
    return reason._tag === "Busy" || reason._tag === "PermissionDenied" ? reason._tag : undefined
  }

  export class Service extends Context.Service<Service, Interface>()("@opencode/FileSystem") {}

  export const use = serviceUse(Service)

  const layer = Layer.effect(
    Service,
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem

      const existsSafe = Effect.fn("FileSystem.existsSafe")(function* (path: string) {
        return yield* fs.exists(path).pipe(Effect.orElseSucceed(() => false))
      })

      const readFileStringSafe = Effect.fn("FileSystem.readFileStringSafe")(function* (path: string) {
        return yield* fs.readFileString(path).pipe(
          Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed(undefined)),
          Effect.catchReason("PlatformError", "PermissionDenied", () => Effect.succeed(undefined)),
        )
      })

      const isDir = Effect.fn("FileSystem.isDir")(function* (path: string) {
        const info = yield* fs.stat(path).pipe(Effect.catch(() => Effect.void))
        return info?.type === "Directory"
      })

      const isFile = Effect.fn("FileSystem.isFile")(function* (path: string) {
        const info = yield* fs.stat(path).pipe(Effect.catch(() => Effect.void))
        return info?.type === "File"
      })

      const readDirectoryEntries = Effect.fn("FileSystem.readDirectoryEntries")(function* (dirPath: string) {
        return yield* Effect.tryPromise({
          try: async () => {
            const entries = await NFS.readdir(dirPath, { withFileTypes: true })
            return entries.map(
              (e): DirEntry => ({
                name: e.name,
                type: e.isDirectory() ? "directory" : e.isSymbolicLink() ? "symlink" : e.isFile() ? "file" : "other",
              }),
            )
          },
          catch: (cause) => new FileSystemError({ method: "readDirectoryEntries", cause }),
        })
      })

      const resolve = Effect.fn("FileSystem.resolve")(function* (path: string) {
        const resolved = pathResolve(windowsPath(path))
        return yield* fs.realPath(resolved).pipe(
          Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed(resolved)),
          Effect.orDie,
        )
      })

      const readJson = Effect.fn("FileSystem.readJson")(function* (path: string) {
        const text = yield* fs.readFileString(path)
        return yield* Effect.try({
          try: () => JSON.parse(text),
          catch: (cause) => new FileSystemError({ method: "readJson", cause }),
        })
      })

      const writeJson = Effect.fn("FileSystem.writeJson")(function* (path: string, data: unknown, mode?: number) {
        yield* writeWithDirs(path, JSON.stringify(data, null, 2), mode)
      })

      const ensureDir = Effect.fn("FileSystem.ensureDir")(function* (path: string) {
        yield* fs.makeDirectory(path, { recursive: true }).pipe(
          // Bun on Windows can throw EEXIST here despite recursive mode.
          // https://github.com/oven-sh/bun/issues/21901
          Effect.catchIf(
            (error) => error.reason._tag === "AlreadyExists",
            (error) => isDir(path).pipe(Effect.flatMap((exists) => (exists ? Effect.void : Effect.fail(error)))),
          ),
        )
      })

      const writeWithDirs = Effect.fn("FileSystem.writeWithDirs")(function* (
        path: string,
        content: string | Uint8Array,
        mode?: number,
      ) {
        // FORK_DELTA: upstream opencode 1.19.6 packages/core/src/fs-util.ts writes in
        // place, so a write that fails after the file was opened leaves the target
        // truncated; a report written that way was observed as 0 bytes on
        // 2026-11-22. Write through a temporary file in the same directory and
        // rename it into place, so a failed write cannot damage the target. An
        // existing target must still be writable: a rename only needs directory
        // permission, so without this check a read-only file could be replaced.
        const existing = yield* fs.stat(path).pipe(Effect.catch(() => Effect.succeed(undefined)))
        if (existing) yield* fs.access(path, { writable: true })
        const writeTo = (target: string) =>
          typeof content === "string" ? fs.writeFileString(target, content) : fs.writeFile(target, content)
        const retryWithDir = (dir: string, effect: Effect.Effect<void, PlatformError>) => (error: PlatformError) =>
          error.reason._tag === "NotFound"
            ? fs.makeDirectory(dir, { recursive: true }).pipe(Effect.andThen(effect))
            : Effect.fail(error)

        // FORK_DELTA: a rename would replace the inode and leave the other hard links
        // on the old content, so a file with more than one link keeps the in-place
        // write and gives up the atomic guarantee.
        if (existing && Option.getOrElse(existing.nlink, () => 1) > 1) {
          const write = writeTo(path)
          yield* write.pipe(
            Effect.catchIf((error) => error.reason._tag === "NotFound", retryWithDir(dirname(path), write)),
            Effect.catch((error) => Effect.fail(explainWriteError(error, path))),
          )
          if (mode) yield* fs.chmod(path, mode)
          return
        }

        // FORK_DELTA: a rename replaces a symlink with a regular file, so resolve an
        // existing target and write through the link instead of over it.
        const destination = existing ? yield* fs.realPath(path) : path
        const targetMode = mode ?? (existing ? existing.mode & 0o777 : undefined)
        const temporary = join(
          dirname(destination),
          `.${basename(destination)}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}.tmp`,
        )
        const write = writeTo(temporary)

        yield* write.pipe(
          Effect.catchIf((error) => error.reason._tag === "NotFound", retryWithDir(dirname(destination), write)),
          Effect.andThen(
            Effect.gen(function* () {
              if (targetMode) yield* fs.chmod(temporary, targetMode)
            }),
          ),
          Effect.andThen(
            // FORK_DELTA: when another process holds the target open, Windows refuses
            // the rename with EPERM, EACCES or EBUSY where an in-place write succeeds.
            // Drop the temporary and write the target in place instead of failing.
            fs.rename(temporary, destination).pipe(
              Effect.catchIf(
                (error) => renameRefusedCode(error) !== undefined,
                (error) =>
                  Effect.gen(function* () {
                    // FORK_DELTA: the target can appear between the first stat and the
                    // rename, so re-check it here. One extra stat, only on this path.
                    const present =
                      existing ??
                      (yield* fs.stat(destination).pipe(Effect.catch(() => Effect.succeed(undefined))))
                    if (!present) return yield* Effect.fail(error)
                    // FORK_DELTA: the in-place write gives up the atomicity the rename
                    // bought, so say so. Upstream opencode 1.19.6
                    // packages/core/src/fs-util.ts writes in place and never renames.
                    // Emitted through Effect's logger, not the util Log barrel: this
                    // module is imported by util/effect-flock, so importing the barrel
                    // from here closes an import cycle.
                    yield* Effect.logWarning(
                      "non-atomic fallback: the rename was refused, the target was written in place",
                    ).pipe(
                      Effect.annotateLogs({
                        service: "fs.util",
                        path: destination,
                        code: renameRefusedCode(error),
                      }),
                    )
                    yield* fs.remove(temporary, { force: true }).pipe(Effect.ignore)
                    const write = writeTo(destination)
                    yield* write.pipe(
                      Effect.catchIf(
                        (error) => error.reason._tag === "NotFound",
                        retryWithDir(dirname(destination), write),
                      ),
                    )
                    if (mode) yield* fs.chmod(destination, mode)
                  }),
              ),
            ),
          ),
          Effect.catch((error) =>
            Effect.gen(function* () {
              yield* fs.remove(temporary, { force: true }).pipe(Effect.ignore)
              return yield* Effect.fail(explainWriteError(error, path))
            }),
          ),
        )
      })

      const glob = Effect.fn("FileSystem.glob")(function* (pattern: string, options?: Glob.Options) {
        return yield* Effect.tryPromise({
          try: () => Glob.scan(pattern, options),
          catch: (cause) => new FileSystemError({ method: "glob", cause }),
        })
      })

      const findUp = Effect.fn("FileSystem.findUp")(function* (target: string, start: string, stop?: string) {
        const result: string[] = []
        let current = start
        while (true) {
          const search = join(current, target)
          if (yield* fs.exists(search)) result.push(search)
          if (stop === current) break
          const parent = dirname(current)
          if (parent === current) break
          current = parent
        }
        return result
      })

      const up = Effect.fn("FileSystem.up")(function* (options: { targets: string[]; start: string; stop?: string }) {
        const result: string[] = []
        let current = options.start
        while (true) {
          for (const target of options.targets) {
            const search = join(current, target)
            if (yield* fs.exists(search)) result.push(search)
          }
          if (options.stop === current) break
          const parent = dirname(current)
          if (parent === current) break
          current = parent
        }
        return result
      })

      const globUp = Effect.fn("FileSystem.globUp")(function* (pattern: string, start: string, stop?: string) {
        const result: string[] = []
        let current = start
        while (true) {
          const matches = yield* glob(pattern, { cwd: current, absolute: true, include: "file", dot: true }).pipe(
            Effect.catch(() => Effect.succeed([] as string[])),
          )
          result.push(...matches)
          if (stop === current) break
          const parent = dirname(current)
          if (parent === current) break
          current = parent
        }
        return result
      })

      return Service.of({
        ...fs,
        existsSafe,
        readFileStringSafe,
        isDir,
        isFile,
        readDirectoryEntries,
        resolve,
        readJson,
        writeJson,
        ensureDir,
        writeWithDirs,
        findUp,
        up,
        globUp,
        glob,
        globMatch: Glob.match,
      })
    }),
  )

  export const node = makeGlobalNode({ service: Service, layer: layer, deps: [filesystem] })

  // Pure helpers that don't need Effect (path manipulation, sync operations)
  export function mimeType(p: string): string {
    return lookup(p) || "application/octet-stream"
  }

  export function normalizePath(p: string): string {
    if (process.platform !== "win32") return p
    const resolved = pathResolve(windowsPath(p))
    try {
      return realpathSync.native(resolved)
    } catch {
      return resolved
    }
  }

  export function normalizePathPattern(p: string): string {
    if (process.platform !== "win32") return p
    if (p === "*") return p
    const match = p.match(/^(.*)[\\/]\*$/)
    if (!match) return normalizePath(p)
    const dir = /^[A-Za-z]:$/.test(match[1]) ? match[1] + "\\" : match[1]
    return join(normalizePath(dir), "*")
  }

  export function resolve(p: string): string {
    const resolved = pathResolve(windowsPath(p))
    try {
      return normalizePath(realpathSync(resolved))
    } catch (e: any) {
      if (e?.code === "ENOENT") return normalizePath(resolved)
      throw e
    }
  }

  export function windowsPath(p: string): string {
    if (process.platform !== "win32") return p
    return p
      .replace(/^\/([a-zA-Z]):(?:[\\/]|$)/, (_, drive) => `${drive.toUpperCase()}:/`)
      .replace(/^\/([a-zA-Z])(?:\/|$)/, (_, drive) => `${drive.toUpperCase()}:/`)
      .replace(/^\/cygdrive\/([a-zA-Z])(?:\/|$)/, (_, drive) => `${drive.toUpperCase()}:/`)
      .replace(/^\/mnt\/([a-zA-Z])(?:\/|$)/, (_, drive) => `${drive.toUpperCase()}:/`)
  }

  // Hordecode: MiMo 8e1df4ab (core/src/fs-util.ts:270) -- a Windows
  // cross-drive/cross-share relative() result is absolute; treat it as outside.
  // Hordecode: r7b -- only an exact leading ".." segment is outside; "..foo" is a name.
  export function isContainedRelative(rel: string): boolean {
    if (rel === "") return true
    if (isAbsolute(rel) || win32.isAbsolute(rel)) return false
    if (rel === "..") return false
    return !rel.startsWith("../") && !rel.startsWith("..\\")
  }

  export function overlaps(a: string, b: string) {
    return contains(a, b) || contains(b, a)
  }

  export function contains(parent: string, child: string) {
    return isContainedRelative(relative(parent, child))
  }
}
