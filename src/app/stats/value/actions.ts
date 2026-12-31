"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import {
  createSubscription, deletePrice, deleteSubscription, ROLES, setPrice, updateSubscription, validFormatIds,
  type Price, type Role, type SubscriptionInput,
} from "@/db/value";

const text = (v: FormDataEntryValue | null) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim() : "");
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const PAGE = "/stats/value";

function back(form: FormData, extra: Record<string, string> = {}): never {
  const p = text(form.get("period"));
  const q = new URLSearchParams({ ...(/^(12m|\d{4})$/.test(p) && p !== "12m" ? { period: p } : {}), ...extra });
  revalidatePath(PAGE);
  redirect(q.size ? `${PAGE}?${q}` : PAGE);
}

/** "£14", "14.00", "8.99" → pence; a yearly price becomes its monthly share. */
function priceFrom(form: FormData): Price | string {
  const raw = text(form.get("price")).replace(/[£,\s]/g, "");
  if (!/^\d{1,5}(\.\d{1,2})?$/.test(raw)) return "Enter the price in pounds, like 14.00 (0 for free).";
  const yearly = text(form.get("per")) === "year";
  const pence = Math.round((Number(raw) * 100) / (yearly ? 12 : 1));
  const fromDate = text(form.get("from"));
  if (!DATE.test(fromDate)) return "Pick the date the price started.";
  return { fromDate, pence, estimated: form.get("estimated") === "on" };
}

async function subscriptionFrom(form: FormData): Promise<SubscriptionInput | string> {
  const name = text(form.get("name")).slice(0, 80);
  if (!name) return "Give the subscription a name.";
  const role = text(form.get("role")) as Role;
  const endedOn = text(form.get("ended"));
  if (endedOn && !DATE.test(endedOn)) return "The end date isn't a date.";
  const ids = form.getAll("format").map((v) => Number(v)).filter((n) => Number.isInteger(n) && n > 0);
  return {
    name,
    bundle: text(form.get("bundle")).slice(0, 60) || null,
    role: ROLES.some((r) => r.role === role) ? role : "service",
    endedOn: endedOn || null,
    notes: text(form.get("notes")).slice(0, 300) || null,
    formatIds: await validFormatIds(ids),
  };
}

export async function addSubscription(form: FormData) {
  const sub = await subscriptionFrom(form);
  const price = priceFrom(form);
  if (typeof sub === "string" || typeof price === "string") back(form, { error: typeof sub === "string" ? sub : (price as string) });
  await createSubscription(sub, price);
  back(form, { saved: sub.name });
}

export async function editSubscription(id: number, form: FormData) {
  const sub = await subscriptionFrom(form);
  if (typeof sub === "string") back(form, { error: sub });
  await updateSubscription(id, sub);
  back(form, { saved: sub.name });
}

export async function addPrice(id: number, form: FormData) {
  const price = priceFrom(form);
  if (typeof price === "string") back(form, { error: price });
  await setPrice(id, price);
  back(form, { saved: "the new price" });
}

export async function removePrice(id: number, fromDate: string, form: FormData) {
  if (DATE.test(fromDate)) await deletePrice(id, fromDate);
  back(form);
}

export async function removeSubscription(id: number, form: FormData) {
  if (text(form.get("confirm")) === "yes") await deleteSubscription(id);
  back(form);
}
