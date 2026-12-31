export type ToolChoice = "auto" | "required" | "none"

// Some endpoints refuse a forced tool choice, also behind one model name whose requests are routed to several backends.
// The prompt already asks for the same thing (STRUCTURED_OUTPUT_SYSTEM_PROMPT with its repair turns, MAX_STEPS_PROMPT),
// so after one refusal this process stops forcing that value for that model. The values are learned apart: a refused
// "required" must not switch off "none", which ends a run at its step limit.
const refused = new Set<string>()

type Model = { readonly providerID: string; readonly id: string }
const key = (model: Model, choice: ToolChoice) => `${choice} ${model.providerID}/${model.id}`

/** True once per model and value: the provider refused the forced choice and a second request without it makes sense. */
export function learnRefusal(model: Model, choice: ToolChoice | undefined, message: string) {
  if (!choice || choice === "auto" || refused.has(key(model, choice))) return false
  if (!/tool[_ ]?choice/i.test(message)) return false
  if (!/not support|unsupported|only (?:supports? )?["'`]?auto|invalid|not allowed/i.test(message)) return false
  refused.add(key(model, choice))
  return true
}

export function effective(model: Model, choice: ToolChoice | undefined) {
  if (!choice || choice === "auto") return choice
  return model.providerID === "meta" || refused.has(key(model, choice)) ? undefined : choice
}

/** For tests: one process runs many files against the same mock model. */
export const forget = () => refused.clear()

export * as SessionToolChoice from "./tool-choice"
