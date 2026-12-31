import path from "path"
import os from "os"

// Extraction now prunes sibling version dirs under the data root, so no skill test
// may resolve the real data root. HORDECODE_HOME is read once at import time.
process.env["HORDECODE_HOME"] = path.join(process.env.HORDECODE_TEST_TMP || process.env.TMPDIR || os.tmpdir(), `skill-test-home-${process.pid}`)
