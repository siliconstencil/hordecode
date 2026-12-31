// Hordecode-own: the files curl and wget write by an option are written paths, like the target of `cp` or `>`.
// opencode 1.19.6 tool/shell.ts FILES and MiMo 0.1.11 tool/bash.ts know neither command, so
// `curl -o /outside/x` ran without the external_directory question.

type Spec = { long: Set<string>; short: Set<string>; valued: Set<string> }

// `valued` lists the short options that take a value: after one of them the rest of the word is its value.
const SPECS: Record<string, Spec> = {
  curl: {
    long: new Set(["--output", "--output-dir", "--dump-header", "--cookie-jar"]),
    short: new Set(["o", "D", "c"]),
    valued: new Set("AbcCdDeEFhHKmoPQrtTuUwxXyYz"),
  },
  wget: {
    long: new Set(["--output-document", "--directory-prefix", "--output-file", "--append-output"]),
    short: new Set(["O", "P", "o", "a"]),
    // `n` starts the two-letter options (-nc, -nv).
    valued: new Set("OPoaetTwQUARDIXliBn"),
  },
}

const QUOTES = /["']/g
const STREAM = /^(-|\/dev\/(null|stdout|stderr|tty|fd\/\d+))$/

/** The paths a curl or wget command writes, as given in the command (quotes kept). */
export function downloadTargets(command: string | undefined, words: string[]): string[] {
  const spec = command && Object.hasOwn(SPECS, command) ? SPECS[command] : undefined
  if (!spec) return []
  const out: string[] = []
  for (let i = 1; i < words.length; i++) {
    const word = words[i]!
    if (word === "--") break
    if (word.startsWith("--")) {
      const eq = word.indexOf("=")
      if (!spec.long.has(eq < 0 ? word : word.slice(0, eq))) continue
      const value = eq < 0 ? words[++i] : word.slice(eq + 1)
      if (value) out.push(value)
      continue
    }
    if (!word.startsWith("-") || word === "-") continue
    for (let at = 1; at < word.length; at++) {
      const flag = word[at]!
      if (!spec.valued.has(flag)) continue
      const value = word.slice(at + 1) || words[++i]
      if (value && spec.short.has(flag)) out.push(value)
      break
    }
  }
  return out.filter((item) => !STREAM.test(item.replace(QUOTES, "")))
}
