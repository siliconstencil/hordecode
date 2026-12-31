import { Layer } from "effect"
import { FailureClassifier } from "@opencode-ai/supervisor/failure-classifier"
import { SessionRetry } from "./retry"

// The classifier of the live V1 loop, which is the loop a supervisor child turn runs.
// `provider` only labels the retry action the boolean projection drops.
// Same oracle as packages/opencode/src/session/retry.ts:116, the loop's own.
export const liveLayer = Layer.succeed(
  FailureClassifier.Service,
  FailureClassifier.Service.of({
    retryable: (error) => !!SessionRetry.retryable(error, ""),
  }),
)

export * as FailureClassifierLive from "./failure-classifier"
