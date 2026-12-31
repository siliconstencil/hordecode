import { Schema } from "effect"
import { HttpApi, HttpApiEndpoint, HttpApiGroup, OpenApi } from "effect/unstable/httpapi"
import { UsageLimits } from "@opencode-ai/schema/usage-limits"
import { UpstreamError } from "../errors"
import { Authorization } from "../middleware/authorization"
import { InstanceContextMiddleware } from "../middleware/instance-context"
import { WorkspaceRoutingMiddleware, WorkspaceRoutingQuery } from "../middleware/workspace-routing"
import { described } from "./metadata"

// Served as a V1 instance route in the style of groups/diagnostics.ts. Upstream 2.x exposes the
// same data through packages/protocol/src/groups/usage.ts behind the Console login; this route has no Console part.
const root = "/hordecode"

export const UsageApi = HttpApi.make("usage").add(
  HttpApiGroup.make("usage")
    .add(
      HttpApiEndpoint.get("go", `${root}/usage/go`, {
        query: WorkspaceRoutingQuery,
        success: described(
          Schema.NullOr(UsageLimits.Go),
          "The OpenCode Go meters, or null when no opencode-go API key is configured or Go does not cover it",
        ),
        error: UpstreamError,
      }).annotateMerge(
        OpenApi.annotations({
          identifier: "usage.go",
          summary: "Get OpenCode Go usage",
          description:
            "The rolling, weekly and monthly OpenCode Go meters for the configured opencode-go API key. Cached for 60 seconds. Answers 502 when the Go usage endpoint is unavailable.",
        }),
      ),
    )
    .annotateMerge(
      OpenApi.annotations({
        title: "usage",
        description: "OpenCode Go usage meters.",
      }),
    )
    .middleware(InstanceContextMiddleware)
    .middleware(WorkspaceRoutingMiddleware)
    .middleware(Authorization),
)
