// GPT-family model detection helpers. Ported from MiMo Code
// v0.1.11 (packages/opencode/src/tool/gpt.ts). UsesGPTToolset gates the GPT generation compatibility rules on the
// selected model: gpt-* families except gpt-4 (legacy toolset) and gpt-oss.

export function usesGPTToolset(modelID: string) {
  return modelID.includes("gpt-") && !modelID.includes("oss") && !modelID.includes("gpt-4")
}
