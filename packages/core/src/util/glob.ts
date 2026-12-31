import { glob, globSync, type GlobOptions } from "glob"
import { minimatch } from "minimatch"

export namespace Glob {
  export interface Options {
    cwd?: string
    absolute?: boolean
    include?: "file" | "all"
    dot?: boolean
    symlink?: boolean
  }

  function toGlobOptions(options: Options): GlobOptions {
    return {
      cwd: options.cwd,
      absolute: options.absolute,
      dot: options.dot,
      follow: options.symlink ?? false,
      nodir: options.include !== "all",
    }
  }

  // Sorted: the walk order of glob changes between calls, and the order decides which of two same-named skills, agents or
  // tools wins and how the lists in the prompt are ordered (upstream 1.19.6 util/glob.ts returns the walk order).
  export async function scan(pattern: string, options: Options = {}): Promise<string[]> {
    return ((await glob(pattern, toGlobOptions(options))) as string[]).sort()
  }

  export function scanSync(pattern: string, options: Options = {}): string[] {
    return (globSync(pattern, toGlobOptions(options)) as string[]).sort()
  }

  export function match(pattern: string, filepath: string): boolean {
    return minimatch(filepath, pattern, { dot: true })
  }
}
