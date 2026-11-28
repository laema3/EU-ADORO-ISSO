import { defineConfig } from "drizzle-kit";
import * as dotenv from "dotenv";

dotenv.config();

const databaseUrl =
  process.env.DATABASE_URL ||
  process.env.DATABASE_PUBLIC_URL ||
  process.env.POSTGRES_URL;

let dbCredentials: any;

if (databaseUrl && databaseUrl.trim().length > 0) {
  dbCredentials = {
    url: databaseUrl.trim(),
  };
} else {
  const sqlHost = process.env.SQL_HOST || process.env.PGHOST;
  const sqlDbName = process.env.SQL_DB_NAME || process.env.PGDATABASE;
  const user = process.env.SQL_ADMIN_USER || process.env.PGUSER;
  const password = process.env.SQL_ADMIN_PASSWORD || process.env.PGPASSWORD;
  const port = process.env.SQL_PORT || process.env.PGPORT;

  if (!sqlHost) {
    throw new Error("DATABASE_URL or SQL_HOST must be set in environment variables.");
  }
  if (!sqlDbName) {
    throw new Error("DATABASE_URL or SQL_DB_NAME must be set in environment variables.");
  }
  if (!user) {
    throw new Error("DATABASE_URL or SQL_ADMIN_USER must be set in environment variables.");
  }
  if (!password) {
    throw new Error("DATABASE_URL or SQL_ADMIN_PASSWORD must be set in environment variables.");
  }

  dbCredentials = {
    host: sqlHost,
    port: port ? parseInt(port, 10) : 5432,
    user,
    password,
    database: sqlDbName,
    ssl: false,
  };
}

export default defineConfig({
  schema: "./src/db/schema.ts",
  out: "./drizzle",
  dialect: "postgresql",
  schemaFilter: ["public"],
  dbCredentials,
  verbose: true,
});
