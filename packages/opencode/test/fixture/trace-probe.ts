import { trace } from "../../src/cli/cmd/run/trace"

console.log(JSON.stringify({ enabled: trace() !== undefined }))
