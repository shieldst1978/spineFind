/**
 * Loads subscriptions and their prices from a JSON file (kept out of git: platform_exports/), skipping
 * any already there (same bundle and name). Everything after that is edited on the Value page.
 *
 *   DATABASE_URL=… npx tsx --conditions=react-server scripts/seed-subscriptions.ts --cloud <file.json> [--dry-run] [--production]
 */
import fs from "node:fs";
import { sql } from "drizzle-orm";
import { createDb } from "../src/db/client";
import { subscriptionFormats, subscriptionPrices, subscriptions } from "../src/db/schema";

type Row = { bundle?: string; name: string; role: string; pence: number; from: string; ended?: string; estimated?: boolean; formats?: string[]; notes?: string };

const args = process.argv.slice(2);
const flags = new Set(args.filter((a) => a.startsWith("--")));
const file = args.find((a) => !a.startsWith("--"));

async function main() {
  if (!file) throw new Error("Give the JSON file to load.");
  const rows = JSON.parse(fs.readFileSync(file, "utf8")) as Row[];
  const { kind, db, migrate, client } = createDb();
  if (kind !== "postgres" || !flags.has("--cloud")) throw new Error("Run against a hosted database with DATABASE_URL set and --cloud.");
  const host = new URL(process.env.DATABASE_URL!).hostname;
  if (process.env.NEON_PROD_DATABASE_URL && new URL(process.env.NEON_PROD_DATABASE_URL).hostname === host && !flags.has("--production")) {
    throw new Error(`DATABASE_URL is the production database (${host}). Add --production to really run against it.`);
  }
  const dryRun = flags.has("--dry-run");
  console.log(`${dryRun ? "Dry run (nothing saved) against" : "Loading into"} ${host}`);
  if (!dryRun) await migrate("./drizzle");

  const formats = (await db.execute<{ id: number; name: string }>(sql`select id, name from viewing_formats`)).rows;
  const formatId = (name: string) => {
    const f = formats.find((x) => x.name.toLowerCase() === name.toLowerCase());
    if (!f) throw new Error(`No viewing format called "${name}".`);
    return Number(f.id);
  };
  const existing = dryRun ? [] : await db.select({ name: subscriptions.name, bundle: subscriptions.bundle }).from(subscriptions);
  for (const r of rows) {
    const ids = (r.formats ?? []).map(formatId);
    if (existing.some((e) => e.name === r.name && (e.bundle ?? null) === (r.bundle ?? null))) {
      console.log(`already there: ${r.bundle ? `${r.bundle} · ` : ""}${r.name}`);
      continue;
    }
    console.log(`${dryRun ? "would add" : "adding"}: ${r.bundle ? `${r.bundle} · ` : ""}${r.name}, £${(r.pence / 100).toFixed(2)} from ${r.from}${r.ended ? ` to ${r.ended}` : ""} → ${r.formats?.join(", ") || "(no formats)"}`);
    if (dryRun) continue;
    await db.transaction(async (tx) => {
      const [s] = await tx.insert(subscriptions).values({ name: r.name, bundle: r.bundle ?? null, role: r.role, endedOn: r.ended ?? null, notes: r.notes ?? null }).returning({ id: subscriptions.id });
      await tx.insert(subscriptionPrices).values({ subscriptionId: s.id, fromDate: r.from, monthlyPence: r.pence, estimated: !!r.estimated });
      if (ids.length) await tx.insert(subscriptionFormats).values(ids.map((formatId) => ({ subscriptionId: s.id, formatId })));
    });
  }
  await client.close();
}

main().then(() => process.exit(0), (e) => {
  console.error(e.message ?? e);
  process.exit(1);
});
