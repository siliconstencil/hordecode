import { expect, test } from "bun:test"
import { describeConsent } from "../../src/component/dialog-approvals"

const base = { time: 0, kind: "answer", permission: "bash", patterns: ["git  status\n-s"], answer: "once", by: "user" }

test("an earlier answer says what was asked, what was answered and who answered", () => {
  expect(describeConsent(base).title).toBe("once  bash  git status -s")
  expect(describeConsent(base).description).toEndWith(", you")
  expect(describeConsent({ ...base, by: "auto_mode" }).description).toEndWith(", auto-approve")
  const contact = { ...base, permission: "session_contact", patterns: ["ses_a:ses_b"], answer: "reject" }
  expect(describeConsent({ ...contact, note: "Release plan" }).title).toBe("reject  contact with session Release plan")
  expect(describeConsent(contact).title).toBe("reject  contact with session ses_b")
  const approval = { ...base, permission: "session_approval", patterns: ["ses_child"], answer: "once" }
  expect(describeConsent({ ...approval, note: "Worker" }).title).toBe("once  answer for child Worker")
  expect(describeConsent(approval).title).toBe("once  answer for child ses_child")
  expect(describeConsent({ ...base, kind: "mode", permission: "skip_all", patterns: [], answer: "on" }).title).toBe("Auto-approve on")
})
