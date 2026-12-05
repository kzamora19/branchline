import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { SMTPClient } from "https://deno.land/x/denomailer@1.6.0/mod.ts";
import { buildManagementReport } from "../../../management-reports.mjs";
import { runDeliveryCycle } from "./delivery.mjs";
import { createEmailChannel, createTestInboxChannel, resendTransport } from "./channels.mjs";

const headers = { "Content-Type": "application/json" };
const reply = (status: number, body: Record<string, unknown>) => new Response(JSON.stringify(body), { status, headers });

const digest = async (text: string) => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))))
  .map(b => b.toString(16).padStart(2, "0")).join("");

type Mail = { from: string; to: string; subject: string; text: string; html: string; headers: Record<string, string>; idempotencyKey: string };

// Server-only secrets choose the transport; nothing is configured by default.
function emailTransport(): ((mail: Mail) => Promise<void>) | null {
  const provider = (Deno.env.get("REPORT_EMAIL_PROVIDER") ?? "").toLowerCase();
  if (provider === "resend") return resendTransport({ apiKey: Deno.env.get("RESEND_API_KEY") });
  if (provider !== "smtp" && provider !== "gmail") return null;
  const gmail = provider === "gmail";
  const hostname = gmail ? "smtp.gmail.com" : Deno.env.get("REPORT_SMTP_HOST") ?? "";
  const port = gmail ? 465 : Number(Deno.env.get("REPORT_SMTP_PORT") ?? "465");
  const tls = gmail || Deno.env.get("REPORT_SMTP_TLS") !== "false";
  const username = gmail ? Deno.env.get("GMAIL_USER") : Deno.env.get("REPORT_SMTP_USER");
  const raw = (gmail ? Deno.env.get("GMAIL_APP_PASSWORD") : Deno.env.get("REPORT_SMTP_PASSWORD")) ?? "";
  const password = gmail ? raw.replace(/\s+/g, "") : raw;
  if (!hostname || !Number.isInteger(port)) throw new Error("SMTP report transport is not fully configured.");
  // Plaintext is allowed only for an unauthenticated relay such as a local capture inbox; credentials always need TLS or STARTTLS.
  const allowUnsecure = !tls && !username;
  return async mail => {
    const client = new SMTPClient({ connection: { hostname, port, tls, ...(username ? { auth: { username, password } } : {}) }, debug: { allowUnsecure } });
    try {
      await client.send({ from: mail.from, to: mail.to, subject: mail.subject, content: mail.text, html: mail.html, headers: mail.headers });
    } catch {
      throw new Error("SMTP delivery was not accepted.");
    } finally {
      try { await client.close(); } catch { /* connection already closed */ }
    }
  };
}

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
    const channels: Record<string, unknown> = {};
    const transport = emailTransport();
    const sender = Deno.env.get("REPORT_EMAIL_FROM") ?? "";
    if (transport) {
      channels.email = createEmailChannel({ transport, from: sender, resolveAddress: async (id: string) => {
        const { data, error } = await admin.auth.admin.getUserById(id);
        if (error || !data?.user) throw new Error("Recipient account could not be read.");
        if (data.user.banned_until && Date.parse(data.user.banned_until) > Date.now()) throw new Error("Recipient account is suspended.");
        return data.user.email ?? "";
      } });
      const inbox = Deno.env.get("REPORT_TEST_INBOX");
      if (inbox) channels.test = createTestInboxChannel({ transport, from: sender, inbox });
    }
    const summary = await runDeliveryCycle({ rpc: (name: string, args: Record<string, unknown>) => admin.rpc(name, args), loadInputs,
      buildManagementReport, channels, digest });
    return reply(200, summary);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error("Management report delivery cycle failed", message);
    return reply(500, { error: "Delivery cycle failed." });
  }
});
