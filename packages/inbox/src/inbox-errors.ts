import { Schema } from "effect"

export class InboxReceiverNotFound extends Schema.TaggedErrorClass<InboxReceiverNotFound>()("InboxReceiverNotFound", {
  receiverSessionID: Schema.String,
  receiverSupervisorID: Schema.String,
}) {}
