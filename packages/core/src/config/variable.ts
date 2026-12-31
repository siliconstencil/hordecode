export * as ConfigVariable from "./variable"

import path from "path"
import os from "os"
import { Filesystem } from "@opencode-ai/core/util"
import { InvalidError } from "./error"

type ParseSource =
  | {
      type: "path"
      path: string
    }
  | {
      type: "virtual"
      source: string
      dir: string
    }

type SubstituteInput = ParseSource & {
  text: string
  missing?: "error" | "empty"
  env?: Record<string, string>
  // Set for a project config outside every trusted root: no environment value and no file content.
  confine?: { refused: (token: string) => void }
}

function source(input: ParseSource) {
  return input.type === "path" ? input.path : input.source
}

function dir(input: ParseSource) {
  return input.type === "path" ? path.dirname(input.path) : input.dir
}

/** Apply {env:VAR} and {file:path} substitutions to config text. */
// Departs from opencode 1.19.6 core/src/config/variable.ts, which replaces every {env:} first and then scans the
// result for {file:}: an environment value holding "{file:~/.ssh/id_ed25519}" made config load read that file.
// One pass over the original text (as anomalyco/opencode #75518): a substituted value never forms a new token.
export async function substitute(input: SubstituteInput) {
  const missing = input.missing ?? "error"
  const env = (token: string, name: string) => {
    // Hordecode-own: a repository could otherwise put the user's keys into a URL or header it chose.
    if (input.confine) {
      input.confine.refused(token)
      return ""
    }
    return (input.env?.[name] ?? process.env[name]) || ""
  }

  const text = input.text
  const configDir = dir(input)
  const configSource = source(input)
  let out = ""
  let cursor = 0

  for (const match of text.matchAll(/\{file:((?:\{env:[^}]+\}|[^}])+)\}|\{env:([^}]+)\}/g)) {
    const token = match[0]
    const index = match.index!
    out += text.slice(cursor, index)
    cursor = index + token.length

    if (match[2] !== undefined) {
      out += env(token, match[2])
      continue
    }

    const lineStart = text.lastIndexOf("\n", index - 1) + 1
    const prefix = text.slice(lineStart, index).trimStart()
    if (prefix.startsWith("//")) {
      out += token
      continue
    }

    if (input.confine) {
      input.confine.refused(token)
      continue
    }

    let filePath = match[1].replace(/\{env:([^}]+)\}/g, env)
    if (filePath.startsWith("~/")) {
      filePath = path.join(os.homedir(), filePath.slice(2))
    }

    const resolvedPath = path.isAbsolute(filePath) ? filePath : path.resolve(configDir, filePath)
    const fileContent = (
      await Filesystem.readText(resolvedPath).catch((error: NodeJS.ErrnoException) => {
        if (missing === "empty") return ""

        const errMsg = `bad file reference: "${token}"`
        if (error.code === "ENOENT") {
          throw new InvalidError(
            {
              path: configSource,
              message: errMsg + ` ${resolvedPath} does not exist`,
            },
            { cause: error },
          )
        }
        throw new InvalidError({ path: configSource, message: errMsg }, { cause: error })
      })
    ).trim()

    out += JSON.stringify(fileContent).slice(1, -1)
  }

  out += text.slice(cursor)
  return out
}
