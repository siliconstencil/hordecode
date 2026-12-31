import fs from "node:fs"

process.on("exit", () => {
  const target = process.env.ENVFIX_A2_EXIT_PROBE
  if (!target) return
  fs.writeFileSync(
    target,
    JSON.stringify({
      hordecode: process.env.HORDECODE_PRINT_LOGS ?? null,
      opencode: process.env.OPENCODE_PRINT_LOGS ?? null,
    }),
  )
})
