import { createHash } from "node:crypto"
import { Skill } from "@/skill"

// Port of MiMo v0.1.18 session/skill-catalog.ts:1-112 and
// session/skill-reminder.ts:4-25. The catalog moves out of the system prompt so
// the system+tools prefix stays byte-stable, and is announced in the user turn
// as one entry followed by deltas.

export const SKILL_REMINDER_KEY = "skills"
export const SKILL_REMINDER_METADATA_KEY = "skillReminder"

/** Latest announced catalog after this reminder: skill name -> fingerprint. */
export type SkillReminderMeta = {
  kind: "entry" | "delta"
  skills: Record<string, string>
}

export type CatalogSkill = { name: string; description: string; location: string; content: string }

function sha256(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex")
}

// Only what the model sees in a catalog entry. Body edits are read at load
// time, so they do not need a reminder.
export function skillFingerprint(skill: CatalogSkill) {
  return sha256([skill.name, skill.description, skill.location]).slice(0, 16)
}

export function catalogState(skills: readonly CatalogSkill[]): Record<string, string> {
  return Object.fromEntries(
    skills.map((skill) => [skill.name, skillFingerprint(skill)]).toSorted(([a], [b]) => a.localeCompare(b)),
  )
}

export function skillReminderRev(meta: SkillReminderMeta) {
  return `skills:${meta.kind}:${sha256(Object.entries(meta.skills).toSorted(([a], [b]) => a.localeCompare(b)))}`
}

export function readSkillReminderMeta(value: unknown): SkillReminderMeta | undefined {
  if (!value || typeof value !== "object") return undefined
  if (!("kind" in value) || (value.kind !== "entry" && value.kind !== "delta")) return undefined
  if (!("skills" in value) || !value.skills || typeof value.skills !== "object") return undefined
  const skills: Record<string, string> = {}
  for (const [name, fingerprint] of Object.entries(value.skills)) {
    if (typeof fingerprint !== "string") return undefined
    skills[name] = fingerprint
  }
  return { kind: value.kind, skills }
}

export type SkillCatalogChange =
  | { kind: "entry"; skills: CatalogSkill[]; meta: SkillReminderMeta }
  | { kind: "delta"; changed: CatalogSkill[]; removed: string[]; meta: SkillReminderMeta }

/**
 * Compare the current catalog with the latest announced state. Without an
 * announced state, a non-empty catalog needs an entry; with one, any added,
 * changed, or removed skill needs a delta. Undefined means nothing to inject.
 */
export function diffSkillCatalog(input: {
  announced: Record<string, string> | undefined
  current: readonly CatalogSkill[]
}): SkillCatalogChange | undefined {
  const skills = input.current.toSorted((a, b) => a.name.localeCompare(b.name))
  const state = catalogState(skills)
  if (!input.announced) {
    if (skills.length === 0) return undefined
    return { kind: "entry", skills, meta: { kind: "entry", skills: state } }
  }
  const announced = input.announced
  const changed = skills.filter((skill) => announced[skill.name] !== state[skill.name])
  const removed = Object.keys(announced)
    .filter((name) => !(name in state))
    .toSorted()
  if (changed.length === 0 && removed.length === 0) return undefined
  return { kind: "delta", changed, removed, meta: { kind: "delta", skills: state } }
}

// MiMo v0.1.18 session/skill-reminder.ts:4-25.
export function renderSkillCatalogReminder(
  change: SkillCatalogChange,
  opts: { maxDescription?: number },
): string {
  if (change.kind === "entry") {
    return [
      "<system-reminder>",
      "Skill catalog for this conversation. Later reminders may add, change, or remove skills; the most recent catalog state wins.",
      Skill.fmt(change.skills, { verbose: true, maxDescription: opts.maxDescription }),
      "Entries are summaries; a skill's instructions apply only after it is loaded.",
      "</system-reminder>",
    ].join("\n")
  }
  return [
    "<system-reminder>",
    "Skill catalog update. This replaces earlier catalog entries for the skills listed below.",
    ...(change.changed.length > 0
      ? ["Added or changed skills:", Skill.fmt(change.changed, { verbose: true, maxDescription: opts.maxDescription })]
      : []),
    ...(change.removed.length > 0
      ? [`Removed skills (no longer available; do not load or follow them): ${change.removed.join(", ")}`]
      : []),
    "</system-reminder>",
  ].join("\n")
}

export * as SkillCatalog from "./skill-catalog"
