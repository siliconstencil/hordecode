#!/usr/bin/env bun
// Checks the translated READMEs against README.md. Everything that is not prose must be the same: code blocks,
// inline code, links, images, badges, the number of headings and table rows. The last line of a translation names the
// README.md it was made from, so a changed original is noticed. Its one extra link is the note that points to README.md.
//   bun script/readme-translations.ts [--dir <folder>] [--stamp]
import path from "path"
import { readdirSync } from "fs"

const root = path.resolve(import.meta.dir, "..")
const at = process.argv.indexOf("--dir")
const dir = at > 0 ? path.resolve(process.argv[at + 1]!) : root
const stamp = process.argv.includes("--stamp")
const source = await Bun.file(path.join(dir, "README.md")).text()
const hash = new Bun.CryptoHasher("sha256").update(source).digest("hex").slice(0, 12)
const mark = `<!-- translated from README.md ${hash} -->`

function shape(text: string) {
  const code = text.match(/^```[\s\S]*?^```/gm) ?? []
  const prose = text.replace(/^```[\s\S]*?^```/gm, "")
  return {
    "code blocks": code,
    "inline code": (prose.match(/`[^`\n]+`/g) ?? []).toSorted(),
    links: [...prose.matchAll(/\]\(([^)\s]+)\)|(?:href|src)="([^"]+)"/g)].map((m) => m[1] ?? m[2]!).toSorted(),
    headings: (prose.match(/^#{1,6} /gm) ?? []).map((x) => x.trim()),
    "table rows": [String((prose.match(/^\|/gm) ?? []).length)],
    "list items": [String((prose.match(/^\s*- /gm) ?? []).length)],
  }
}

const want = shape(source)
want.links = [...want.links, "README.md"].toSorted()
const files = readdirSync(dir).filter((name) => /^README\.[a-z]+\.md$/.test(name))
let bad = 0
for (const name of files) {
  const file = path.join(dir, name)
  const text = await Bun.file(file).text()
  const got = shape(text)
  const problems = Object.entries(want).flatMap(([key, list]) => {
    const other = got[key as keyof typeof got]
    if (JSON.stringify(list) === JSON.stringify(other)) return []
    const missing = list.filter((x) => !other.includes(x)).slice(0, 3)
    const extra = other.filter((x) => !list.includes(x)).slice(0, 3)
    return [`${key}: ${list.length} expected, ${other.length} found; missing ${JSON.stringify(missing)}; extra ${JSON.stringify(extra)}`]
  })
  if (problems.length === 0 && stamp)
    await Bun.write(file, text.replace(/\n*<!-- translated from README\.md \w+ -->\s*$/, "").trimEnd() + `\n\n${mark}\n`)
  else if (!stamp && !text.includes(mark)) problems.push("made from another version of README.md")
  if (problems.length) bad++
  console.log(problems.length ? `${name}: ${problems.join("\n  ")}` : `${name}: ok`)
}
console.log(`${files.length} translations, ${bad} with problems`)
if (bad) process.exit(1)
