import fs from "node:fs"
import path from "node:path"

// One onnxruntime registration per process. The build ships a single binding: the vendor copy that
// onnxruntime-node/dist/binding.js requires from
// <exe-dir>/vendor/node_modules/onnxruntime-node/bin/napi-v6/<platform>/<arch>/. The runtime library
// sits beside it, so linux and darwin resolve it through the binding's $ORIGIN rpath. Windows does not
// search the binding's folder: onnxruntime.dll is loaded by absolute path first and the binding reuses
// that module by name. Missing files degrade to keyword-only search.
const loadWindowsRuntime = () => {
  if (process.platform !== "win32") return
  try {
    const dir = path.resolve(
      path.dirname(process.execPath),
      "vendor",
      "node_modules",
      "onnxruntime-node",
      "bin",
      "napi-v6",
      process.platform,
      process.arch,
    )
    const dll = path.join(dir, "onnxruntime.dll")
    if (!fs.existsSync(dll)) return
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { dlopen } = require("bun:ffi") as typeof import("bun:ffi")
    dlopen(dll, { OrtGetApiBase: { args: [], returns: "ptr" } })
  } catch (e) {
    // A missing system runtime (on Windows the Microsoft Visual C++ Redistributable) lands here.
    console.warn(`onnxruntime runtime library failed to load, memory search stays keyword-only: ${String(e)}`)
  }
}

export const prepareOrtRuntime = () => {
  // On win32 the runtime DLL must be in memory before the transformers pipeline loads.
  loadWindowsRuntime()
  // ORT_WASM_DIR stays exe-relative (shipped runtime artifact).
  process.env.ORT_WASM_DIR ??= path.join(path.dirname(process.execPath), "vendor")
}
