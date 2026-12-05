import { database } from "@/server/db";
import { createProductEventMaintenanceHandler } from "@/server/product-events/maintenance";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const maintain = createProductEventMaintenanceHandler(database.db, {
  secret: process.env.CRON_SECRET,
});

export const GET = maintain;
export const POST = maintain;
