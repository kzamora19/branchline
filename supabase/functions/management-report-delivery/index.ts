import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { buildManagementReport } from "../../../management-reports.mjs";
import { runDeliveryCycle } from "./delivery.mjs";

const headers = { "Content-Type": "application/json" };
const reply = (status: number, body: Record<string, unknown>) => new Response(JSON.stringify(body), { status, headers });

const digest = async (text: string) => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))))
  .map(b => b.toString(16).padStart(2, "0")).join("");

Deno.serve(async req => {
  if (req.method !== "POST") return reply(405, { error: "POST required." });
  const secret = Deno.env.get("CRON_SECRET");
  if (!secret || req.headers.get("x-cron-secret") !== secret) return reply(401, { error: "Scheduler secret required." });
  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });

  const all = async (query: () => any) => {
    const rows: any[] = [];
    for (let offset = 0; ; offset += 1000) {
      const { data, error } = await query().range(offset, offset + 999);
      if (error) throw new Error(error.message);
      rows.push(...data);
      if (data.length < 1000) return rows;
    }
  };
  const cache = new Map<string, Promise<unknown>>();
  const loadInputs = (item: any) => {
    const key = [item.dealerId, item.from, item.to, (item.branchIds || []).join(",")].join("|");
    if (!cache.has(key)) cache.set(key, (async () => {
      const branches = await all(() => admin.from("branches").select("id,name,dealer_id").eq("dealer_id", item.dealerId).order("id"));
      const scope = item.branchIds?.length ? item.branchIds : branches.map(b => b.id);
      const profiles = await all(() => admin.from("profiles").select("id,role,active,branch_id,full_name,login_id").eq("dealer_id", item.dealerId).order("id"));
      const sales = await all(() => admin.from("sales").select("id,branch_id,sold_on,ps_id,customer_name,invoice_number")
        .eq("dealer_id", item.dealerId).in("branch_id", scope).gte("sold_on", item.from).lte("sold_on", item.to).order("id"));
      const lines: any[] = [];
      for (let i = 0; i < sales.length; i += 200) {
        const ids = sales.slice(i, i + 200).map(s => s.id);
        lines.push(...await all(() => admin.from("sale_lines").select("id,sale_id,brand,category,quantity,selling_price,srp").in("sale_id", ids).order("id")));
      }
      return { branches, profiles, sales, lines };
    })());
    return cache.get(key);
  };

  try {
    // No live channel adapters are registered until the owner approves a delivery channel.
    const summary = await runDeliveryCycle({ rpc: (name: string, args: Record<string, unknown>) => admin.rpc(name, args), loadInputs,
      buildManagementReport, channels: {}, digest });
    return reply(200, summary);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error("Management report delivery cycle failed", message);
    return reply(500, { error: "Delivery cycle failed." });
  }
});
