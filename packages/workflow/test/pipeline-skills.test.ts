import { describe, expect, it } from "bun:test"
import { pipelineSkillRules } from "../src/pipeline-skills"

describe("pipelineSkillRules", () => {
  it("re-allows the harness namespace for the harness pipeline", () => {
    expect(pipelineSkillRules("harness")).toEqual([{ permission: "skill", pattern: "harness:*", action: "allow" }])
  })
  it("re-allows the research namespace for research pipelines", () => {
    for (const n of ["deep-research", "fact-check", "research-experiment"])
      expect(pipelineSkillRules(n)).toEqual([{ permission: "skill", pattern: "research:*", action: "allow" }])
  })
  it("adds nothing for other or inline workflows", () => {
    expect(pipelineSkillRules("inline")).toBeUndefined()
    expect(pipelineSkillRules(undefined)).toBeUndefined()
  })
})
