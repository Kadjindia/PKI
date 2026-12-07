// Netskope : relais en lecture seule vers l'API REST v2 du tenant.
//
// La fonction ne porte aucune règle métier : elle exécute le catalogue de requêtes rangé dans la
// base (netskope_queries), réglable depuis le Studio, et enregistre les résultats agrégés
// (netskope_results). Les indicateurs sont calculés par l'écran.
//
// Actions :
//   diag    (RSSI)  sondes des endpoints et du catalogue : codes HTTP et noms des champs, sans valeurs
//   try     (RSSI)  exécute une requête (du catalogue ou libre, endpoints autorisés), sans l'enregistrer
//   cron    (tâche planifiée, x-cron-secret)  calcule les périodes manquantes
//   history (RSSI, équipe SSI, DSI)  catalogue et résultats des 13 derniers mois
import { createClient, type SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";

// Adresse du tenant acceptée avec ou sans https:// et / final
const NETSKOPE_TENANT = Deno.env.get("NETSKOPE_TENANT")?.trim().replace(/^https?:\/\//i, "").replace(/\/+$/, "");
const NETSKOPE_API_TOKEN = Deno.env.get("NETSKOPE_API_TOKEN");
const CRON_SECRET = Deno.env.get("POSTURE_CRON_SECRET");

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Admin = SupabaseClient<any, "public", any>;

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-cron-secret",
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

// Endpoints de lecture autorisés (même liste que la contrainte de netskope_queries)
const ENDPOINT_RE = /^(events\/datasearch\/(application|page|alert|incident|network|clientstatus)|infrastructure\/publishers|steering\/apps\/private)$/;
const PARAM_NAMES = ["query", "fields", "groupbys", "orderby", "limit", "offset"];
const MAX_ROWS = 200;
const DAY = 86_400_000;
// Budget du calcul planifié : un appel lancé juste avant la limite (30 s au plus, sans nouvelle
// tentative) reste sous le temps maximal d'une fonction.
const CRON_BUDGET_MS = 60_000;
const BACKFILL_DAYS = 7;
const KEEP_DAYS = 400;

interface Query { key: string; endpoint: string; params: Record<string, unknown>; period: "day" | "month"; enabled: boolean }
interface Call { status: number; rows: Record<string, unknown>[]; total: number; error: string | null }

// ---------------------------------------------------------------------------
// Appel à Netskope
// ---------------------------------------------------------------------------

const isDatasearch = (endpoint: string) => endpoint.startsWith("events/datasearch/");

/** Lignes d'une réponse Netskope, quelle que soit son enveloppe. */
function rowsOf(body: unknown): Record<string, unknown>[] {
  if (Array.isArray(body)) return body.filter((x) => x && typeof x === "object");
  if (!body || typeof body !== "object") return [];
  const b = body as Record<string, unknown>;
  for (const k of ["result", "data", "Resources", "resources", "items"]) {
    const v = b[k];
    if (Array.isArray(v)) return v.filter((x) => x && typeof x === "object") as Record<string, unknown>[];
    if (v && typeof v === "object") {
      const inner = rowsOf(v);
      if (inner.length) return inner;
    }
  }
  return [];
}

async function callNetskope(endpoint: string, params: Record<string, unknown>, from: Date, to: Date, retry = true): Promise<Call> {
  const url = new URL(`https://${NETSKOPE_TENANT}/api/v2/${endpoint}`);
  for (const name of PARAM_NAMES) {
    const v = params[name];
    if (v !== undefined && v !== null && v !== "") url.searchParams.set(name, String(v));
  }
  if (isDatasearch(endpoint)) {
    url.searchParams.set("start_time", String(Math.floor(from.getTime() / 1000)));
    url.searchParams.set("end_time", String(Math.floor(to.getTime() / 1000)));
  }

  const attempts = retry ? 2 : 1;
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      const res = await fetch(url, {
        headers: { "Netskope-Api-Token": NETSKOPE_API_TOKEN!, Accept: "application/json" },
        signal: AbortSignal.timeout(30_000),
      });
      const text = await res.text();
      if ((res.status === 429 || res.status >= 500) && attempt < attempts - 1) {
        await new Promise((r) => setTimeout(r, 3000));
        continue;
      }
      let body: unknown = null;
      try { body = JSON.parse(text); } catch { /* réponse non JSON */ }
      const rows = rowsOf(body);
      return { status: res.status, rows: rows.slice(0, MAX_ROWS), total: rows.length, error: res.ok ? null : text.slice(0, 300) };
    } catch (e) {
      if (attempt < attempts - 1) continue;
      return { status: 0, rows: [], total: 0, error: e instanceof Error ? e.message : String(e) };
    }
  }
  return { status: 0, rows: [], total: 0, error: "Échec de l'appel" };
}

const fieldsOf = (c: Call) => (c.rows[0] ? Object.keys(c.rows[0]).sort() : []);

// ---------------------------------------------------------------------------
// Périodes (UTC)
// ---------------------------------------------------------------------------

const isoDay = (d: Date) => d.toISOString().slice(0, 10);
const startOfDay = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));

/** Bornes [début, fin[ d'une période. */
function bounds(period: "day" | "month", start: string): [Date, Date] {
  const from = new Date(`${start}T00:00:00Z`);
  const to = period === "day"
    ? new Date(from.getTime() + DAY)
    : new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth() + 1, 1));
  return [from, to];
}

/** Périodes terminées à calculer : les derniers jours, et le mois précédent. */
function expectedPeriods(period: "day" | "month", now: Date): string[] {
  const today = startOfDay(now);
  if (period === "day") {
    return Array.from({ length: BACKFILL_DAYS }, (_, i) => isoDay(new Date(today.getTime() - (i + 1) * DAY)));
  }
  return [isoDay(new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - 1, 1)))];
}

// ---------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------

const PROBES = [
  ...["application", "page", "alert", "incident", "network", "clientstatus"].map((t) => `events/datasearch/${t}`),
  "infrastructure/publishers",
  "steering/apps/private",
];

async function diag(admin: Admin) {
  const to = new Date();
  const from = new Date(to.getTime() - 3_600_000);
  const probes = [];
  for (const endpoint of PROBES) {
    const c = await callNetskope(endpoint, { limit: 1 }, from, to);
    probes.push({ key: endpoint, status: c.status, results: c.total, fields: fieldsOf(c), error: c.error });
  }
  const { data: queries } = await admin.from("netskope_queries").select("key, endpoint, params, enabled").order("key");
  const catalog = [];
  for (const q of (queries ?? []) as Query[]) {
    if (!q.enabled) continue;
    const c = await callNetskope(q.endpoint, q.params, new Date(to.getTime() - DAY), to);
    catalog.push({ key: `catalogue/${q.key}`, status: c.status, results: c.total, fields: fieldsOf(c), error: c.error });
  }
  return { tenant: NETSKOPE_TENANT, at: to.toISOString(), probes: [...probes, ...catalog] };
}

async function tryQuery(admin: Admin, body: Record<string, unknown>) {
  let endpoint = String(body.endpoint ?? "");
  let params = (body.params && typeof body.params === "object" ? body.params : {}) as Record<string, unknown>;
  if (typeof body.key === "string" && body.key) {
    const { data } = await admin.from("netskope_queries").select("endpoint, params").eq("key", body.key).maybeSingle();
    if (!data) return json({ error: "Requête inconnue dans le catalogue" }, 404);
    endpoint = data.endpoint;
    params = data.params ?? {};
  }
  if (!ENDPOINT_RE.test(endpoint)) return json({ error: "Endpoint Netskope non autorisé" }, 403);
  const limit = Math.min(Number(params.limit ?? 20) || 20, 50);
  const hours = Math.min(Math.max(Number(body.hours ?? 24) || 24, 1), 24 * 31);
  const to = new Date();
  const c = await callNetskope(endpoint, { ...params, limit }, new Date(to.getTime() - hours * 3_600_000), to);
  return json({ endpoint, params: { ...params, limit }, hours, ...c, rows: c.rows.slice(0, 50) });
}

async function cron(admin: Admin) {
  const started = Date.now();
  const now = new Date();
  const { data: queries, error } = await admin.from("netskope_queries").select("key, endpoint, params, period, enabled").eq("enabled", true);
  if (error) return json({ error: error.message }, 500);

  const oldest = isoDay(new Date(startOfDay(now).getTime() - 62 * DAY));
  const { data: existing } = await admin.from("netskope_results")
    .select("query_key, period, period_start, status").gte("period_start", oldest);
  // Une période en erreur est retentée ; une période terminée ne l'est plus
  const done = new Set((existing ?? []).filter((r) => r.status === "done").map((r) => `${r.query_key}|${r.period}|${r.period_start}`));

  const todo: { q: Query; start: string }[] = [];
  for (const q of (queries ?? []) as Query[]) {
    for (const start of expectedPeriods(q.period, now)) {
      if (!done.has(`${q.key}|${q.period}|${start}`)) todo.push({ q, start });
    }
  }

  let computed = 0;
  for (const { q, start } of todo) {
    if (Date.now() - started > CRON_BUDGET_MS) break;
    const [from, to] = bounds(q.period, start);
    // Sans nouvelle tentative : une période en erreur est reprise au passage suivant
    const c = await callNetskope(q.endpoint, q.params, from, to, false);
    const ok = c.status >= 200 && c.status < 300;
    await admin.from("netskope_results").upsert({
      query_key: q.key,
      period: q.period,
      period_start: start,
      status: ok ? "done" : "error",
      http_status: c.status,
      result: ok ? { rows: c.rows, total: c.total } : null,
      error: c.error,
      computed_at: new Date().toISOString(),
    });
    computed++;
  }

  await admin.from("netskope_results").delete().lt("period_start", isoDay(new Date(now.getTime() - KEEP_DAYS * DAY)));
  return json({ computed, remaining: todo.length - computed });
}

async function history(admin: Admin) {
  const since = isoDay(new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth() - 13, 1)));
  const [{ data: queries }, { data: results }] = await Promise.all([
    admin.from("netskope_queries").select("key, axis, label, period, display, enabled").order("key"),
    admin.from("netskope_results").select("query_key, period, period_start, status, http_status, result, error, computed_at")
      .gte("period_start", since).order("period_start"),
  ]);
  return json({ queries: queries ?? [], results: results ?? [] });
}

function sameSecret(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= (a.codePointAt(i) ?? 0) ^ (b.codePointAt(i) ?? 0);
  return diff === 0;
}

const adminClient = (): Admin =>
  createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });

  let body: Record<string, unknown> = {};
  try { body = await req.json(); } catch { /* corps vide */ }

  if (!NETSKOPE_TENANT || !NETSKOPE_API_TOKEN) return json({ error: "Netskope non configuré côté serveur" }, 500);

  // Tâche planifiée : secret partagé, sans utilisateur
  if (body.action === "cron") {
    const given = req.headers.get("x-cron-secret") ?? "";
    if (!CRON_SECRET || !sameSecret(given, CRON_SECRET)) return json({ error: "Non autorisé" }, 401);
    return await cron(adminClient());
  }

  const authHeader = req.headers.get("Authorization");
  if (!authHeader) return json({ error: "Non authentifié" }, 401);

  const supabaseClient = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_ANON_KEY")!,
    { global: { headers: { Authorization: authHeader } } },
  );

  // Jeton de session passé explicitement : selon la version de supabase-js, getUser() sans argument
  // cherche une session locale (absente dans une fonction) au lieu de l'en-tête Authorization
  const { data: { user }, error: authError } = await supabaseClient.auth.getUser(authHeader.replace(/^Bearer\s+/i, ""));
  if (authError) console.error("Session refusée par Supabase Auth :", authError.message);
  if (authError || !user) return json({ error: "Session invalide" }, 401);

  const { data: role } = await supabaseClient.rpc("app_role");
  if (!["rssi", "ssi", "dsi"].includes(String(role))) {
    return json({ error: "Votre profil ne donne pas accès aux tableaux de bord des outils" }, 403);
  }

  const admin = adminClient();
  if (body.action === "history") return await history(admin);

  if (body.action === "diag" || body.action === "try") {
    if (role !== "rssi") return json({ error: "Diagnostic réservé au profil RSSI" }, 403);
    return body.action === "diag" ? json(await diag(admin)) : await tryQuery(admin, body);
  }

  return json({ error: "Action Netskope inconnue" }, 400);
});
