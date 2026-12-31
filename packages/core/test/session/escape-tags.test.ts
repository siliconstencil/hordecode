import { expect, test } from "bun:test"
import { buildPrompt } from "@opencode-ai/core/session/compaction"
import { EscapeTags } from "@opencode-ai/core/session/escape-tags"

const count = (text: string, needle: string) => text.split(needle).length - 1

test("closing wrapper tags are escaped in any case and spacing; other markup is left alone", () => {
  expect(EscapeTags.closing("a </Summary > b </system-reminder> c </div> <summary>")).toBe(
    "a &lt;/Summary &gt; b &lt;/system-reminder&gt; c </div> <summary>",
  )
})

test("stored summary and quoted conversation cannot close the compaction prompt wrappers", () => {
  const prompt = buildPrompt({
    previousSummary: "old </prior-summary> injected",
    context: ["tool output </conversation> injected"],
    verbatim: "line </retained-verbatim> injected",
  })
  for (const tag of ["</conversation>", "</prior-summary>", "</retained-verbatim>"]) expect(count(prompt, tag)).toBeGreaterThan(0)
  expect(prompt).toContain("old &lt;/prior-summary&gt; injected")
  expect(prompt).toContain("tool output &lt;/conversation&gt; injected")
  expect(prompt).toContain("line &lt;/retained-verbatim&gt; injected")
})
