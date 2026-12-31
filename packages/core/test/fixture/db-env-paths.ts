import { Database } from "../../src/database/database"
import { Path } from "../../src/storage/db"

console.log(JSON.stringify({ database: Database.path(), storage: Path }))
