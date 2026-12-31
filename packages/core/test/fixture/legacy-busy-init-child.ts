const { Database } = await import("../../src/storage")
Database.Client()
Database.close()
