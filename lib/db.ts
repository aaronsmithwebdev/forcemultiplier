import { PrismaClient } from "@prisma/client";
const globalDb = globalThis as unknown as { prisma?: PrismaClient };
function createClient() {
  // Each Vercel instance handles concurrent cron and staff requests.
  const url = process.env.DATABASE_URL && new URL(process.env.DATABASE_URL);
  if (
    process.env.VERCEL &&
    url &&
    url.searchParams.get("pgbouncer") === "true" &&
    url.searchParams.get("connection_limit") === "1"
  ) {
    url.searchParams.set("connection_limit", "4");
    return new PrismaClient({ datasourceUrl: url.toString() });
  }
  return new PrismaClient();
}
export const db = globalDb.prisma ?? createClient();
if (process.env.NODE_ENV !== "production") globalDb.prisma = db;
