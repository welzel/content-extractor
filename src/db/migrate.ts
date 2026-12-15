import { config } from "../config.js";
import { migrate, pgDb } from "./index.js";
const db = pgDb(config.DATABASE_URL);
await migrate(db);
await db.close();
