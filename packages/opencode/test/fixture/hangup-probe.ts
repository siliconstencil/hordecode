import { keepDetached } from "../../src/cli/hangup"

// What signal-exit 3 and 4 do: they take SIGHUP over, and end the process when nobody else listens.
const taken = () => {
  if (process.listenerCount("SIGHUP") > 1) return
  process.off("SIGHUP", taken)
  process.kill(process.pid, "SIGHUP")
}
process.on("SIGHUP", taken)
if (process.argv[2] === "keep") keepDetached()
console.log("ready")
setTimeout(() => {
  console.log("still here")
  process.exit(0)
}, 700)
