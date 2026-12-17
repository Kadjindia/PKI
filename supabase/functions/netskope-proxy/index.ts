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
//   domains (RSSI, équipe SSI, DSI)  totaux par domaine d'un mois et du mois précédent
//   import_rh / rh_status (RSSI)  référentiel RH : empreinte de l'e-mail -> domaine
//
// Découpage par domaine : pour les requêtes marquées split_domain, la fonction demande aussi les
// chiffres par utilisateur, rattache chaque utilisateur à son domaine en mémoire (empreinte
// SHA-256 de l'e-mail, table rh_domaines) et n'enregistre que les totaux par domaine.
// Aucune adresse ni aucun nom n'est écrit en base ou dans les journaux.
import { createClient, type SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import { averageMatchRate, rollupMonth, splitByDomain, userOf, withPeriod, compactTop, type DayResult, type Display, type Row } from "./domains.ts";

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
// Lignes demandées pour un classement, avant tri et regroupement du reste
const TOP_FETCH_ROWS = 10_000;
const DAY = 86_400_000;
// Budget du calcul planifié : un appel lancé juste avant la limite (30 s au plus, sans nouvelle
// tentative) doit finir avant la minute que le Supabase auto-hébergé accorde à une fonction
// (au-delà : « WorkerRequestCancelled »). Ce qui reste est repris au passage suivant.
const CRON_BUDGET_MS = 20_000;
// Jours recalculés s'ils manquent : 60, pour que la vue de 30 jours ait sa période précédente
const BACKFILL_DAYS = 60;
const KEEP_DAYS = 400;

// Découpage par domaine : lignes par page, pages au plus
const SPLIT_LIMIT = 10_000;
const SPLIT_MAX_PAGES = 5;
const RH_MAX_ROWS = 20_000;

interface Query { key: string; endpoint: string; params: Record<string, unknown>; period: "day" | "month"; enabled: boolean; split_domain?: boolean; display?: Display }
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

async function callNetskope(endpoint: string, params: Record<string, unknown>, from: Date, to: Date, retry = true, maxRows = MAX_ROWS): Promise<Call> {
  const url = new URL(`https://${NETSKOPE_TENANT}/api/v2/${endpoint}`);
  const withTime = { ...params, query: withPeriod(endpoint, params.query, from, to) };
  for (const name of PARAM_NAMES) {
    const v = withTime[name];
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
      return { status: res.status, rows: rows.slice(0, maxRows), total: rows.length, error: res.ok ? null : text.slice(0, 300) };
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
// Découpage par domaine
// ---------------------------------------------------------------------------

async function sha256(text: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Référentiel RH : empreinte -> domaine (lu par tranches de 1 000, limite de l'API). */
async function loadRh(admin: Admin): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  for (let from = 0; from < RH_MAX_ROWS; from += 1000) {
    const { data, error } = await admin.from("rh_domaines").select("email_hash, domaine").order("email_hash").range(from, from + 999);
    if (error || !data?.length) break;
    for (const r of data) map.set(r.email_hash, r.domaine);
    if (data.length < 1000) break;
  }
  return map;
}

/** Ajoute l'utilisateur en tête des regroupements d'une requête. */
function withUser(params: Record<string, unknown>): Record<string, unknown> {
  const prefix = (v: unknown) => (v ? `user,${String(v)}` : "user");
  return { ...params, fields: prefix(params.fields), groupbys: prefix(params.groupbys), limit: SPLIT_LIMIT, offset: undefined };
}

/** Exécute une requête par utilisateur (pages successives) et la ramène à des totaux par domaine. */
async function splitQuery(q: Query, from: Date, to: Date, rh: Map<string, string>, deadline: number) {
  const params = withUser(q.params);
  const rows: Row[] = [];
  let truncated = false;
  for (let page = 0; page < SPLIT_MAX_PAGES; page++) {
    // Pas de nouvelle page si le temps du passage est écoulé
    if (page > 0 && Date.now() > deadline) { truncated = true; break; }
    const c = await callNetskope(q.endpoint, { ...params, offset: page ? page * SPLIT_LIMIT : undefined }, from, to, false, SPLIT_LIMIT);
    if (c.status < 200 || c.status >= 300) return { ok: false as const, status: c.status, error: c.error };
    // Pagination ignorée par Netskope : la page suivante répète la première
    if (page > 0 && c.rows.length && JSON.stringify(c.rows[0]) === JSON.stringify(rows[0])) { truncated = true; break; }
    rows.push(...c.rows);
    if (c.rows.length < SPLIT_LIMIT) break;
    if (page === SPLIT_MAX_PAGES - 1) truncated = true;
  }

  // Empreinte de chaque utilisateur distinct, calculée une seule fois
  const users = [...new Set(rows.map(userOf).filter((u): u is string => !!u))];
  const domainByUser = new Map<string, string>();
  for (const u of users) {
    const d = rh.get(await sha256(u));
    if (d) domainByUser.set(u, d);
  }
  const split = splitByDomain(rows, (u) => domainByUser.get(u));
  return { ok: true as const, ...split, truncated };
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
  if (/(^|,)\s*user\s*(,|$)/i.test(String(params.groupbys ?? ""))) {
    return json({ error: "Regroupement par utilisateur refusé : l'écran n'affiche pas de données nominatives" }, 400);
  }
  const limit = Math.min(Number(params.limit ?? 20) || 20, 50);
  const hours = Math.min(Math.max(Number(body.hours ?? 24) || 24, 1), 24 * 31);
  const to = new Date();
  const c = await callNetskope(endpoint, { ...params, limit }, new Date(to.getTime() - hours * 3_600_000), to);
  return json({ endpoint, params: { ...params, limit }, hours, ...c, rows: c.rows.slice(0, 50) });
}

async function cron(admin: Admin) {
  const started = Date.now();
  const now = new Date();
  const { data: queries, error } = await admin.from("netskope_queries").select("key, endpoint, params, period, enabled, split_domain, display").eq("enabled", true);
  if (error) return json({ error: error.message }, 500);

  const oldest = isoDay(new Date(startOfDay(now).getTime() - 62 * DAY));
  const { data: existing } = await admin.from("netskope_results")
    .select("query_key, period, period_start, status").gte("period_start", oldest);
  // Une période en erreur est retentée ; une période terminée ne l'est plus
  const done = new Set((existing ?? []).filter((r) => r.status === "done").map((r) => `${r.query_key}|${r.period}|${r.period_start}`));

  // Référentiel RH : sans lui, pas de découpage par domaine. Une période déjà calculée sans
  // découpage est reprise une fois le référentiel importé.
  const rh = await loadRh(admin);
  if (rh.size > 0) {
    const { data: undivided } = await admin.from("netskope_results")
      .select("query_key, period, period_start").gte("period_start", oldest).eq("status", "done").is("by_domain", null);
    const split = new Set(((queries ?? []) as Query[]).filter((q) => q.split_domain).map((q) => q.key));
    for (const r of undivided ?? []) if (split.has(r.query_key)) done.delete(`${r.query_key}|${r.period}|${r.period_start}`);
  }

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
    // Classement : toutes les lignes sont demandées puis triées ici (Netskope ne trie pas), pour
    // garder les plus fortes et le nombre exact d'éléments distincts
    const isTop = q.display?.shape === "top" && isDatasearch(q.endpoint);
    const c = isTop
      ? await callNetskope(q.endpoint, { ...q.params, limit: TOP_FETCH_ROWS }, from, to, false, TOP_FETCH_ROWS)
      : await callNetskope(q.endpoint, q.params, from, to, false);
    let ok = c.status >= 200 && c.status < 300;
    let status = c.status;
    let err = c.error;
    let byDomain: unknown = null;
    let matchRate: number | null = null;
    if (ok && q.split_domain && rh.size > 0 && isDatasearch(q.endpoint)) {
      const s = await splitQuery(q, from, to, rh, started + CRON_BUDGET_MS);
      if (s.ok) {
        byDomain = s.byDomain;
        matchRate = s.matchRate;
        if (s.truncated) err = "Découpage par domaine incomplet (trop de lignes)";
      } else {
        ok = false;
        status = s.status;
        err = `Découpage par domaine : ${s.error ?? "erreur"}`;
      }
    }
    await admin.from("netskope_results").upsert({
      query_key: q.key,
      period: q.period,
      period_start: start,
      status: ok ? "done" : "error",
      http_status: status,
      result: ok ? (isTop ? compactTop(c.rows, q.display ?? {}) : { rows: c.rows, total: c.total }) : null,
      by_domain: ok ? byDomain : null,
      match_rate: ok ? matchRate : null,
      error: err,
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

/**
 * Totaux par domaine d'une période de jours UTC (from et to inclus, AAAA-MM-JJ) et de la
 * période précédente de même durée, requête par requête. Un mois AAAA-MM reste accepté.
 */
async function domains(admin: Admin, body: Record<string, unknown>) {
  const isDay = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`));
  let from: string, to: string;
  if (isDay(body.from) && isDay(body.to)) {
    from = body.from; to = body.to;
  } else if (typeof body.month === "string" && /^\d{4}-\d{2}$/.test(body.month)) {
    const [y, m] = body.month.split("-").map(Number);
    from = `${body.month}-01`; to = isoDay(new Date(Date.UTC(y, m, 0)));
  } else {
    return json({ error: "Période invalide" }, 400);
  }
  const span = Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY) + 1;
  if (span < 1 || span > KEEP_DAYS) return json({ error: "Période invalide" }, 400);
  const prevTo = isoDay(new Date(Date.parse(`${from}T00:00:00Z`) - DAY));
  const prevFrom = isoDay(new Date(Date.parse(`${from}T00:00:00Z`) - span * DAY));
  const current = `${from}_${to}`, previous = `${prevFrom}_${prevTo}`;

  const { data: queries } = await admin.from("netskope_queries").select("key, display").eq("split_domain", true);
  const { data: rows, error } = await admin.from("netskope_results")
    .select("query_key, period_start, by_domain, match_rate")
    .gte("period_start", prevFrom).lte("period_start", to).eq("status", "done").not("by_domain", "is", null);
  if (error) return json({ error: error.message }, 500);

  const out: Record<string, Record<string, unknown>> = { [current]: {}, [previous]: {} };
  const all: DayResult[] = [];
  for (const q of queries ?? []) {
    for (const [key, a, z] of [[current, from, to], [previous, prevFrom, prevTo]]) {
      const days = ((rows ?? []) as (DayResult & { query_key: string })[])
        .filter((r) => r.query_key === q.key && r.period_start.slice(0, 10) >= a && r.period_start.slice(0, 10) <= z);
      if (key === current) all.push(...days);
      const figure = rollupMonth(days, (q.display ?? {}) as Display);
      if (Object.keys(figure).length) out[key][q.key] = figure;
    }
  }
  return json({ month: current, previous, figures: out, matchRate: averageMatchRate(all) });
}

/** Remplace le référentiel RH : [{ h: empreinte SHA-256, d: domaine }]. */
async function importRh(admin: Admin, body: Record<string, unknown>) {
  const rows = Array.isArray(body.rows) ? body.rows as { h?: unknown; d?: unknown }[] : null;
  if (!rows?.length) return json({ error: "Référentiel vide" }, 400);
  if (rows.length > RH_MAX_ROWS) return json({ error: `Référentiel trop grand (${RH_MAX_ROWS} lignes au plus)` }, 400);
  const clean = new Map<string, string>();
  for (const r of rows) {
    const h = String(r.h ?? "").toLowerCase();
    const d = String(r.d ?? "").trim();
    if (!/^[0-9a-f]{64}$/.test(h) || !d || d.length > 100) return json({ error: "Ligne invalide dans le référentiel" }, 400);
    clean.set(h, d);
  }
  const { error: delError } = await admin.from("rh_domaines").delete().neq("email_hash", "");
  if (delError) return json({ error: delError.message }, 500);
  const now = new Date().toISOString();
  const list = [...clean.entries()].map(([email_hash, domaine]) => ({ email_hash, domaine, imported_at: now }));
  for (let i = 0; i < list.length; i += 1000) {
    const { error: insError } = await admin.from("rh_domaines").insert(list.slice(i, i + 1000));
    if (insError) return json({ error: insError.message }, 500);
  }
  return json({ rows: list.length, domains: [...new Set(list.map((r) => r.domaine))].sort() });
}

async function rhStatus(admin: Admin) {
  const rh = await loadRh(admin);
  const { data: last } = await admin.from("rh_domaines").select("imported_at").order("imported_at", { ascending: false }).limit(1).maybeSingle();
  return json({ rows: rh.size, importedAt: last?.imported_at ?? null, domains: [...new Set(rh.values())].sort() });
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
  if (body.action === "domains") return await domains(admin, body);

  if (body.action === "import_rh" || body.action === "rh_status") {
    if (role !== "rssi") return json({ error: "Référentiel RH réservé au profil RSSI" }, 403);
    return body.action === "import_rh" ? await importRh(admin, body) : await rhStatus(admin);
  }

  if (body.action === "diag" || body.action === "try") {
    if (role !== "rssi") return json({ error: "Diagnostic réservé au profil RSSI" }, 403);
    return body.action === "diag" ? json(await diag(admin)) : await tryQuery(admin, body);
  }

  return json({ error: "Action Netskope inconnue" }, 400);
});
