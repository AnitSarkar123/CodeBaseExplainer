import { applyNeonSchema } from "../lib/db/schema.ts";

// pnpm neon:migrate — apply the app's schema to the database in DATABASE_URL_UNPOOLED.
const url = process.env.DATABASE_URL_UNPOOLED ?? process.env.DATABASE_URL;
if (!url) throw new Error("DATABASE_URL (or DATABASE_URL_UNPOOLED) is not set");

applyNeonSchema(url, (line) => console.log(line))
  .then((result) => {
    console.log(result.failed ? `stopped: ${result.failed}` : `done: ${result.tables} public tables`);
    if (result.failed) process.exitCode = 1;
  })
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
