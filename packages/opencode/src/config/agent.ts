export * as ConfigAgent from "./agent"

import { reason, reportLoadProblem } from "@/config/load-problems"
import path from "path"
import { Exit, Schema } from "effect"
import { Glob } from "@opencode-ai/core/util/glob"
import { ConfigAgentV1 } from "@opencode-ai/core/v1/config/agent"
import { configEntryNameFromPath } from "./entry-name"
import * as ConfigMarkdown from "./markdown"
import { ConfigParse } from "./parse"
import { findUnknownAgentKeys, warnUnknownConfigKeys } from "./unknown-keys"
import { isRecord } from "@/util/record"

// A color changes nothing but the look, so a wrong one is reported and left out; every other wrong field stops the start.
function checkColor<T extends Record<string, unknown>>(config: T, item: string): T {
  if (!("color" in config)) return config
  if (Exit.isSuccess(Schema.decodeUnknownExit(ConfigAgentV1.Info)({ color: config.color }))) return config
  reportLoadProblem(`Agent file ${item} has an unknown color (${String(config.color).slice(0, 40)}); the default color is used`)
  return { ...config, color: undefined }
}

export async function load(dir: string) {
  const result: Record<string, ConfigAgentV1.Info> = {}
  for (const item of await Glob.scan("{agent,agents}/**/*.md", {
    cwd: dir,
    absolute: true,
    dot: true,
    symlink: true,
  })) {
    const md = await ConfigMarkdown.parse(item).catch((error) => {
      reportLoadProblem(`Agent file ${item} could not be read: ${reason(error)}`)
      return undefined
    })
    if (!md) continue
    if (isRecord(md.data)) warnUnknownConfigKeys(item, findUnknownAgentKeys("", md.data))

    const name = configEntryNameFromPath(path.relative(dir, item), ["agent/", "agents/"])

    const config = {
      name,
      ...md.data,
      prompt: md.content.trim(),
    }
    result[config.name] = ConfigParse.schema(ConfigAgentV1.Info, checkColor(config, item), item)
  }
  return result
}

export async function loadMode(dir: string) {
  const result: Record<string, ConfigAgentV1.Info> = {}
  for (const item of await Glob.scan("{mode,modes}/*.md", {
    cwd: dir,
    absolute: true,
    dot: true,
    symlink: true,
  })) {
    const md = await ConfigMarkdown.parse(item).catch((error) => {
      reportLoadProblem(`Agent file ${item} could not be read: ${reason(error)}`)
      return undefined
    })
    if (!md) continue
    if (isRecord(md.data)) warnUnknownConfigKeys(item, findUnknownAgentKeys("", md.data))

    const config = {
      name: configEntryNameFromPath(path.relative(dir, item), ["mode/", "modes/"]),
      ...md.data,
      prompt: md.content.trim(),
    }
    // A wrong field stops the start with the file and field named, as for agent/*.md: without its file a mode would run
    // with none of the limits the file sets. opencode 1.19.6 and MiMo 0.1.12 drop such a file without a word.
    result[config.name] = { ...ConfigParse.schema(ConfigAgentV1.Info, checkColor(config, item), item), mode: "primary" as const }
  }
  return result
}
