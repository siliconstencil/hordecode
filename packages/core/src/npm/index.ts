export * as Npm from "."

import { Option } from "effect"
import { Npm } from "../npm"

export {
  InstallFailedError,
  Service,
  node,
  layer,
  defaultLayer,
  sanitize,
  install,
  outdated,
} from "../npm/v2"
export type { EntryPoint, Interface } from "../npm/v2"

export async function add(pkg: string) {
  const entry = await Npm.add(pkg)
  return {
    directory: entry.directory,
    entrypoint: Option.getOrUndefined(entry.entrypoint),
  }
}

export async function which(pkg: string, bin?: string) {
  return Option.getOrUndefined(await Npm.which(pkg, bin))
}
