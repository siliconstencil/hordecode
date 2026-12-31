import { loggers } from "../../src/observability/logging"

console.log(JSON.stringify({ count: loggers().length }))
