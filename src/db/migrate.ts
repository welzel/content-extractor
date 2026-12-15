import { config } from "../config.js";
import { migrate, openDb } from "./index.js";
const db = await openDb(config.DATABASE_URL);
await migrate(db);
await db.close();
