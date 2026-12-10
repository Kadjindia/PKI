import { createClient, type SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";
import {
  hostsPage, detectionsPage, fixedPage, kbPage, policiesPage, posturePage, mergePosture, buildResults, summaryOf, vulnIndex, qualysError, nextPageUrl,
  csamPage, wasPage, wasAppsPage, kbDetails, splitHosts, fixedRowsOfPages, qualysDate, FIXED_WINDOW_DAYS,
  withPageSize, smallerPage, skipHost,
  type FixedRow,
} from "./parse.ts";
import { gatewayToken, gatewayUrl } from "./gateway.ts";
import { handleAssets, handleAsset, handleVuln, handleInventory, handleInventoryAsset, handleWebApps } from "./details.ts";

// --- Secrets configurés côté Supabase (Project Settings > Edge Functions > Secrets) ---
const QUALYS_BASE_URL = (Deno.env.get("QUALYS_BASE_URL") ?? "https://qualysapi.qg2.apps.qualys.eu").trim().replace(/\/$/, "");
const QUALYS_USERNAME = Deno.env.get("QUALYS_USERNAME");
const QUALYS_PASSWORD = Deno.env.get("QUALYS_PASSWORD");
// Même secret que la tâche planifiée de la posture Varonis
const CRON_SECRET = Deno.env.get("POSTURE_CRON_SECRET");

// ---------------------------------------------------------------------------
// Qualys VMDR : une photo des vulnérabilités chaque nuit.
//
// Qualys met ~1 min 30 à préparer chaque page de résultats : la base fait l'appel
// (pg_net, voir la migration qualys_snapshots) et la fonction, appelée toutes les
// 2 min par la tâche planifiée, lit la réponse, en extrait les chiffres de la page
// puis demande la suivante. Un seul appel à Qualys à la fois (l'abonnement en
// autorise 2 simultanés et 300 par heure). Lecture seule.
//
// Étapes : hosts (liste des actifs, couverture, TruRisk) -> detections (vulnérabilités
// de sévérité 3 à 5 ouvertes, dérogations comprises) -> fixed (vulnérabilités corrigées
// sur 90 jours : délais réels) -> kb (titres, CISA KEV, ransomware, exploit public,
// corrigeable) -> policies et posture (conformité Policy Audit ; une erreur à ces étapes
// n'empêche pas la photo) -> csam (inventaire : agents, Shadow IT, fin de support des systèmes)
// -> was (applications web) -> photo, et index des vulnérabilités pour la recherche d'exposition.
// CSAM et WAS sont appelés directement (réponses rapides) ; une erreur y est notée sans
// empêcher la photo.
// ---------------------------------------------------------------------------

const HOST_PAGE = 1000; // actifs par page de la liste des actifs (~1 s par actif chez Qualys)
// Actifs par page de vulnérabilités. Certains actifs portent ~2 000 vulnérabilités (1,5 Mo chacun) :
// une page de 100 actifs a atteint 41,5 Mo et n'a jamais été rangée par pg_net.
const DETECTION_PAGE = 50;
const KB_CHUNK = 400; // vulnérabilités par appel à la base de connaissances (réduit si Qualys est trop lent)
const KB_MIN_CHUNK = 25;
// Finalisation du détail : actifs par lot d'indicateurs, lignes supprimées par table et par appel
const DETAIL_HOSTS = 300;
const DETAIL_PURGE = 1000;
// Fiches de la base de connaissances déjà enregistrées (qualys_kb) : relues au plus une fois par semaine
const KB_REFRESH_MS = 7 * 24 * 3600 * 1000;
const KB_REFRESH_PER_NIGHT = 4000;
// Enregistrements (actif × contrôle) par page de l'état de conformité : Qualys compte des enregistrements,
// pas des actifs (environ 150 contrôles par actif), et chaque appel a un coût fixe élevé : grandes pages.
const POSTURE_PAGE = 25_000;
const MAX_POLICIES = 20; // politiques de conformité suivies au plus
const KEEP_INDEX = 60; // photos dont on garde l'index des vulnérabilités (recherche, tendance)

const REQUEST_TIMEOUT_MS = 15 * 60 * 1000; // attente maximale d'une réponse de Qualys
const CONCURRENCY_WAIT_MS = 3 * 60 * 1000; // pause si les 2 appels simultanés sont pris
const MAX_ATTEMPTS = 3;
const RUN_TIMEOUT_MS = 12 * 60 * 60 * 1000;
// La conformité (Policy Audit) est lente : budget par nuit. Les politiques non évaluées
// sont reprises en priorité la nuit suivante ; leur dernier résultat reste affiché.
const COMPLIANCE_BUDGET_MS = 3 * 60 * 60 * 1000;
// CSAM et WAS : appel direct depuis la fonction, attente limitée au temps restant du passage
const DIRECT_TIMEOUT_MS = 100_000;
const CSAM_PAGE = 100;
// Champs volumineux dont le tableau de bord n'a pas besoin (logiciels installés surtout) : réponse plus légère.
// Si Qualys refuse ce paramètre, la lecture reprend sans lui.
const CSAM_EXCLUDE = "software,openPort,volume,networkInterface,service,userAccount,processor";
// Lecture de conformité interrompue (budget de temps) : reprise à cet endroit la nuit suivante
const PC_PROGRESS_KEY = "pc_progress";
const PC_PROGRESS_MAX_AGE_MS = 14 * 24 * 3600 * 1000;
const WAS_PAGE = 1000;
// Un passage de la tâche planifiée travaille au plus ~110 s (limite des fonctions : 150 s)
const CRON_BUDGET_MS = 110_000;
const POLL_MS = 8_000;
const STEP_LEASE_MS = 140_000;

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-cron-secret",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

// deno-lint-ignore no-explicit-any
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>;
/** Client Supabase avec la clé de service (base non typée). */
// deno-lint-ignore no-explicit-any
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Admin = SupabaseClient<any, "public", any>;

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });
}

function adminClient(): Admin {
  return createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
}

// ---------------------------------------------------------------------------
// Moteur : une étape = lire la réponse attendue, en tirer les chiffres, demander la suite
// ---------------------------------------------------------------------------

/** Bornes d'une plage d'actifs dans l'adresse (« &id_min=…&id_max=… »). */
function hostBounds(range: { min?: number; max?: number }): string {
  let out = "";
  if (range.min != null) out += "&id_min=" + range.min;
  if (range.max != null) out += "&id_max=" + range.max;
  return out;
}

const firstUrl = {
  hosts: () => `${QUALYS_BASE_URL}/api/5.0/fo/asset/host/?action=list&details=All&show_trurisk=1&show_tags=1&show_asset_id=1&truncation_limit=${HOST_PAGE}`,
  detections: (range: { min?: number; max?: number } = {}) => `${QUALYS_BASE_URL}/api/5.0/fo/asset/host/vm/detection/?action=list&severities=3-5&status=New,Active,Re-Opened&include_ignored=1&show_results=0&show_qds=1&truncation_limit=${DETECTION_PAGE}${hostBounds(range)}`,
  fixed: (sinceIso: string) => `${QUALYS_BASE_URL}/api/5.0/fo/asset/host/vm/detection/?action=list&severities=3-5&status=Fixed&detection_updated_since=${sinceIso}&show_results=0&truncation_limit=${DETECTION_PAGE}`,
  policies: () => `${QUALYS_BASE_URL}/api/2.0/fo/compliance/policy/?action=list&details=Basic`,
  posture: (policyId: string) => `${QUALYS_BASE_URL}/api/2.0/fo/compliance/posture/info/?action=list&policy_id=${encodeURIComponent(policyId)}&details=Basic&truncation_limit=${POSTURE_PAGE}`,
  kb: (ids: string[]) => `${QUALYS_BASE_URL}/api/2.0/fo/knowledge_base/vuln/?action=list&details=All&ids=${ids.join(",")}`,
};

/** Début de la période d'observation des vulnérabilités corrigées. */
const fixedSince = () => new Date(Date.now() - FIXED_WINDOW_DAYS * 24 * 3600 * 1000);
/** Corrections comptées avec un jour de décalage : Qualys peut traiter un scan quelques heures après coup. */
const FIXED_LAG_MS = 24 * 3600 * 1000;
/** Conformité : une politique est réévaluée au plus une fois par semaine. */
const COMPLIANCE_REFRESH_MS = 6 * 24 * 3600 * 1000;

const basicAuth = () => "Basic " + btoa(`${QUALYS_USERNAME}:${QUALYS_PASSWORD}`);

async function request(admin: Admin, url: string): Promise<number> {
  const { data, error } = await admin.rpc("qualys_http_get", { url, auth: basicAuth(), timeout_ms: REQUEST_TIMEOUT_MS });
  if (error) throw new Error(`Appel Qualys : ${error.message}`);
  return Number(data);
}

async function response(admin: Admin, id: number): Promise<Row | null> {
  const { data, error } = await admin.rpc("qualys_http_response", { request_id: id });
  if (error) throw new Error(`Réponse Qualys : ${error.message}`);
  return (Array.isArray(data) ? data[0] : data) ?? null;
}

async function savePage(admin: Admin, snapshotId: string, kind: string, page: number, agg: unknown) {
  const { error } = await admin.from("qualys_pages").upsert({ snapshot_id: snapshotId, kind, page, agg });
  if (error) throw new Error(`Enregistrement de la page : ${error.message}`);
}

/**
 * Détail de la photo (actifs, vulnérabilités par actif, fiches, inventaires) : écrit au fil des pages.
 * Une erreur ici (migration non appliquée…) est notée sans arrêter le calcul : la photo agrégée reste complète.
 */
async function saveDetail(admin: Admin, state: Row, table: string, rows: Row[], snapId: string | null, chunk = 500, onConflict?: string) {
  if (!rows.length) return;
  try {
    for (let i = 0; i < rows.length; i += chunk) {
      const part = rows.slice(i, i + chunk).map((r) => (snapId ? { snapshot_id: snapId, ...r } : r));
      const { error } = await admin.from(table).upsert(part, onConflict ? { onConflict } : undefined); // NOSONAR : lots écrits un par un (taille des requêtes)
      if (error) throw new Error(error.message);
    }
  } catch (e) {
    state.detailError = `${table} : ${(e as Error).message}`.slice(0, 300);
    console.error("Détail Qualys :", state.detailError);
  }
}

/** Index des vulnérabilités de la photo (recherche d'exposition), et ménage des anciens index. */
async function saveIndex(admin: Admin, snapId: string, rows: Row[]) {
  for (let i = 0; i < rows.length; i += 1000) {
    // upsert : l'étape finale peut être rejouée après une interruption
    const { error } = await admin.from("qualys_vulns").upsert(rows.slice(i, i + 1000).map((r) => ({ snapshot_id: snapId, ...r })), { onConflict: "snapshot_id,qid" }); // NOSONAR : lots écrits un par un
    if (error) throw new Error(`Index des vulnérabilités : ${error.message}`);
  }
  const { data: old } = await admin.from("qualys_snapshots").select("id").eq("status", "done")
    .order("started_at", { ascending: false }).range(KEEP_INDEX - 1, KEEP_INDEX + 500);
  const ids = (old ?? []).map((r: Row) => r.id);
  if (ids.length) await admin.from("qualys_vulns").delete().in("snapshot_id", ids);
}

/** Vulnérabilités « fin de vie » connues d'après la dernière photo (titres EOL/Obsolete de son index). */
async function knownEolQids(admin: Admin): Promise<string[]> {
  const { data: last } = await admin.from("qualys_snapshots").select("id").eq("status", "done")
    .order("started_at", { ascending: false }).limit(1).maybeSingle();
  if (!last) return [];
  const { data } = await admin.from("qualys_vulns").select("qid").eq("snapshot_id", last.id).ilike("title", "EOL%Obsolete%").limit(5000);
  return (data ?? []).map((r: Row) => String(r.qid));
}

/** Jeton de la Gateway (CSAM), gardé le temps de son utilisation (valable 4 h chez Qualys). */
let gwCache: { token: string; until: number } | null = null;
async function gatewayAuth(): Promise<string> {
  if (gwCache && gwCache.until > Date.now()) return gwCache.token;
  const gw = await gatewayToken(gatewayUrl(QUALYS_BASE_URL, Deno.env.get("QUALYS_GATEWAY_URL")), QUALYS_USERNAME!, QUALYS_PASSWORD!);
  if (!gw.token) throw new Error(gw.detail);
  gwCache = { token: gw.token, until: Date.now() + 3 * 3600 * 1000 };
  return gw.token;
}

async function directFetch(url: string, init: RequestInit, timeoutMs: number): Promise<{ status: number; body: string }> {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  return { status: res.status, body: await res.text() };
}

type DirectPhase = "csam" | "was" | "wasapps";
const NEXT_DIRECT: Record<DirectPhase, string> = { csam: "was", was: "wasapps", wasapps: "policies" };
const WAS_HEADERS = () => ({ Authorization: basicAuth(), "Content-Type": "text/xml", Accept: "application/xml", "X-Requested-With": "pki-dashboard" });

/** Recherche QPS (WAS) : au plus WAS_PAGE résultats, après l'identifiant `after`. */
function wasRequest(extra: string, after: string | null): string {
  const afterId = after ? '<Criteria field="id" operator="GREATER">' + Number(after) + "</Criteria>" : "";
  const criteria = extra + afterId;
  const filters = criteria ? "<filters>" + criteria + "</filters>" : "";
  return `<ServiceRequest><preferences><limitResults>${WAS_PAGE}</limitResults></preferences>${filters}</ServiceRequest>`;
}

/** Réponse QPS en échec (HTTP ou code de réponse) : message d'erreur, sinon null. */
function qpsError(what: string, res: { status: number; body: string }): string | null {
  const code = /<responseCode>([A-Z_]+)<\/responseCode>/.exec(res.body)?.[1];
  if (res.status >= 200 && res.status < 300 && (!code || code === "SUCCESS")) return null;
  return `${what} : ${code ?? "HTTP " + res.status}`;
}

/** Une page de l'inventaire CSAM (Gateway). Renvoie false s'il faut réessayer sans exclusion de champs. */
async function csamStep(admin: Admin, snapId: string, state: Row, timeoutMs: number, now: number): Promise<boolean> {
  const gw = gatewayUrl(QUALYS_BASE_URL, Deno.env.get("QUALYS_GATEWAY_URL"));
  const exclude = state.csamPlain ? "" : "&excludeFields=" + CSAM_EXCLUDE;
  const after = state.next ? "&lastSeenAssetId=" + encodeURIComponent(state.next) : "";
  const url = `${gw}/rest/2.0/search/am/asset?pageSize=${CSAM_PAGE}${exclude}${after}`;
  const res = await directFetch(url, { method: "POST", headers: { Authorization: `Bearer ${await gatewayAuth()}`, "Content-Type": "application/json", Accept: "application/json" }, body: "{}" }, timeoutMs);
  if (res.status === 401) gwCache = null;
  if (res.status === 400 && !state.csamPlain) { state.csamPlain = true; return false; }
  if (res.status < 200 || res.status >= 300) throw new Error(`CSAM : HTTP ${res.status}`);
  const json = JSON.parse(res.body);
  if (json.responseCode && json.responseCode !== "SUCCESS") throw new Error(`CSAM : ${json.responseCode} ${json.responseMessage ?? ""}`.trim());
  const { agg, rows, next } = csamPage(json, now);
  await savePage(admin, snapId, "csam", state.page, agg);
  await saveDetail(admin, state, "qualys_csam_assets", rows, snapId, 200);
  state.page++;
  state.next = next;
  return true;
}

/** Une page de l'inventaire complet des applications web (y compris celles sans vulnérabilité). */
async function wasAppsStep(admin: Admin, snapId: string, state: Row, timeoutMs: number) {
  const res = await directFetch(`${QUALYS_BASE_URL}/qps/rest/3.0/search/was/webapp`, { method: "POST", headers: WAS_HEADERS(), body: wasRequest("", state.next) }, timeoutMs);
  const err = qpsError("WAS (applications)", res);
  if (err) throw new Error(err);
  const { rows, next } = wasAppsPage(res.body);
  await saveDetail(admin, state, "qualys_was_apps", rows, snapId);
  state.page++;
  state.next = next;
}

/** Une page des vulnérabilités des applications web. */
async function wasStep(admin: Admin, snapId: string, state: Row, timeoutMs: number, now: number) {
  const body = wasRequest('<Criteria field="type" operator="EQUALS">VULNERABILITY</Criteria>', state.next);
  const res = await directFetch(`${QUALYS_BASE_URL}/qps/rest/3.0/search/was/finding`, { method: "POST", headers: WAS_HEADERS(), body }, timeoutMs);
  const err = qpsError("WAS", res);
  if (err) throw new Error(err);
  const { agg, rows, next } = wasPage(res.body, now, fixedSince().getTime());
  await savePage(admin, snapId, "was", state.page, agg);
  await saveDetail(admin, state, "qualys_was_findings", rows, snapId);
  state.page++;
  state.next = next;
}

/** Une page de CSAM ou de WAS. Une erreur persistante est notée (csamerror / waserror) et l'on passe à la suite. */
async function directStep(admin: Admin, snapId: string, state: Row, save: (patch?: Row) => Promise<unknown>, deadline: number): Promise<StepOutcome> {
  const phase = state.phase as DirectPhase;
  // Pas assez de temps dans ce passage pour attendre une réponse : le suivant s'en charge
  const timeoutMs = Math.min(DIRECT_TIMEOUT_MS, deadline - Date.now() - 5_000);
  if (timeoutMs < 30_000) { await save(); return "waiting"; }
  const nextPhase = () => {
    state.phase = NEXT_DIRECT[phase];
    if (state.phase === "policies") state.pcStartedAt = new Date().toISOString();
    state.page = 0; state.next = null; state.attempts = 0;
  };
  try {
    const now = Date.now();
    if (phase === "csam") {
      if (!(await csamStep(admin, snapId, state, timeoutMs, now))) { await save(); return "waiting"; }
    } else if (phase === "wasapps") {
      await wasAppsStep(admin, snapId, state, timeoutMs);
    } else {
      await wasStep(admin, snapId, state, timeoutMs, now);
    }
    state.attempts = 0;
    if (!state.next) nextPhase();
    await save();
    return "advanced";
  } catch (e) {
    if (++state.attempts < MAX_ATTEMPTS) { await save(); return "waiting"; }
    await savePage(admin, snapId, `${phase}error`, 0, { message: (e as Error).message });
    nextPhase();
    await save();
    return "advanced";
  }
}

/**
 * Liste des vulnérabilités rencontrées, pour la base de connaissances (titres, menaces). Les fiches déjà
 * enregistrées (qualys_kb) sont reprises telles quelles ; Qualys n'est interrogé que pour les nouvelles
 * vulnérabilités et pour les fiches de plus d'une semaine (4 000 au plus par nuit, les plus anciennes d'abord).
 */
async function enterKb(admin: Admin, snapId: string, state: Row) {
  const { data: pages } = await admin.from("qualys_pages").select("agg").eq("snapshot_id", snapId).eq("kind", "detections");
  const ids: string[] = [...new Set<string>((pages ?? []).flatMap((p: Row) => Object.keys(p.agg.qids ?? {})))].sort((a, b) => Number(a) - Number(b));
  const since = new Date(Date.now() - KB_REFRESH_MS).toISOString();
  const rows: Row[] = [];
  let tableOk = true;
  for (let i = 0; i < ids.length; i += 300) {
    const { data, error } = await admin.from("qualys_kb").select("qid, title, flags, cves, updated_at").in("qid", ids.slice(i, i + 300)); // NOSONAR : lots lus un par un
    if (error) { tableOk = false; break; } // table absente : tout est relu chez Qualys
    rows.push(...(data ?? []));
  }
  // Fiches de plus d'une semaine : relues par lots (les plus anciennes d'abord), pour étaler la charge
  const stale = new Set(rows.filter((k) => String(k.updated_at) < since).sort((a, b) => String(a.updated_at).localeCompare(String(b.updated_at)))
    .slice(0, KB_REFRESH_PER_NIGHT).map((k) => String(k.qid)));
  const known = new Set<string>();
  let cached: Record<string, [string, number, string]> = {};
  let cachedPage = 100_000;
  for (const k of tableOk ? rows : []) {
    if (stale.has(String(k.qid))) continue;
    known.add(String(k.qid));
    cached[String(k.qid)] = [k.title ?? "", Number(k.flags) || 0, ((k.cves ?? []) as string[]).slice(0, 5).join(", ")];
    if (Object.keys(cached).length >= 1000) { await savePage(admin, snapId, "kb", cachedPage++, cached); cached = {}; } // NOSONAR : pages écrites une par une
  }
  if (Object.keys(cached).length) await savePage(admin, snapId, "kb", cachedPage, cached);
  state.kbIds = ids.filter((id) => !known.has(id));
  state.kbPos = 0;
  state.kbChunk = KB_CHUNK;
  state.kbSkipped = 0;
  state.phase = state.kbIds.length ? "kb" : "csam";
  state.page = 0;
}

/** Début de la lecture des vulnérabilités corrigées : depuis le dernier calcul (curseur), ou 90 jours au premier passage. */
async function enterFixed(admin: Admin, state: Row) {
  let cursor: string | null = null;
  try {
    const { data } = await admin.from("qualys_meta").select("value").eq("key", "fixed_cursor").maybeSingle();
    cursor = data?.value ?? null;
  } catch { cursor = null; }
  // Dates toujours ramenées à la forme ISO « …Z » (la base renvoie « …+00:00 »)
  const cursorMs = cursor ? Date.parse(String(cursor)) : Number.NaN;
  const floorMs = fixedSince().getTime();
  const untilMs = Date.now() - FIXED_LAG_MS;
  const sinceMs = Math.min(Number.isFinite(cursorMs) && cursorMs > floorMs ? cursorMs : floorMs, untilMs - 1000);
  state.fixedSince = new Date(sinceMs).toISOString();
  state.fixedUntil = new Date(untilMs).toISOString();
  state.phase = "fixed";
  state.page = 0;
  state.next = null;
}

/**
 * Ajoute les corrections lues à la table cumulée et avance le curseur (une transaction, idempotente
 * par photo), puis renvoie l'historique (13 mois). Si la table n'existe pas (migration non appliquée),
 * on se contente des corrections lues pendant la photo.
 */
async function mergeFixed(admin: Admin, snapId: string, pages: { kind: string; agg: Row }[], state: Row): Promise<FixedRow[] | undefined> {
  if (state.fixedUntil) {
    const { error } = await admin.rpc("qualys_merge_fixed", { snapshot: snapId, rows: fixedRowsOfPages(pages), new_cursor: state.fixedUntil });
    if (error) { console.error("Cumul des corrections :", error.message); return undefined; }
  }
  // Sans lecture cette nuit (erreur Qualys), l'historique déjà en base sert aux indicateurs
  const since = new Date(Date.now() - 400 * 24 * 3600 * 1000).toISOString().slice(0, 10);
  const rows: FixedRow[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error: e } = await admin.from("qualys_fixed_daily").select("day, severity, asset_type, n, in_sla, days_sum, hist").gte("day", since).range(from, from + 999); // NOSONAR : pagination
    if (e) { console.error("Lecture des corrections :", e.message); return undefined; }
    rows.push(...((data ?? []) as FixedRow[]));
    if (!data || data.length < 1000) break;
  }
  return rows;
}

/** Réponse Qualys en erreur : délai, erreur réseau, HTTP ou message d'erreur Qualys ; sinon null. */
function responseError(res: Row, content: string): string | null {
  if (res.timed_out) return "Délai dépassé";
  if (res.error_msg) return String(res.error_msg);
  if (res.status_code !== 200) return qualysError(content) ?? `HTTP ${res.status_code}`;
  return qualysError(content);
}

/** Limite d'appels simultanés ou horaire atteinte : réessayer plus tard. */
const isThrottled = (res: Row, content: string) => res.status_code === 409 || /concurrency|rate limit/i.test(qualysError(content) ?? "");

/** Identifiants refusés : inutile de réessayer. */
const credentialsRefused = (res: Row, err: string) => res.status_code === 401 || /login|password/i.test(err);

/** Délai d'attente d'une réponse dépassé. */
const responseOverdue = (requestedAt: string) => Date.now() - Date.parse(requestedAt) > REQUEST_TIMEOUT_MS + 5 * 60_000;

/** Identifiants des actifs lus à la première étape (liste complète du parc). */
async function knownHostIds(admin: Admin, snapId: string): Promise<number[]> {
  const { data } = await admin.from("qualys_pages").select("agg").eq("snapshot_id", snapId).eq("kind", "hosts");
  return (data ?? []).flatMap((p: Row) => (p.agg.ids ?? []) as number[]);
}

/**
 * Page qui ne revient pas (trop longue à produire, trop lourde ou illisible) : on redemande
 * moins d'actifs à la fois (50 → 12 → 3 → 1). À un seul actif, après MAX_ATTEMPTS échecs,
 * cet actif est ignoré et noté : la photo se termine sans lui au lieu d'échouer.
 */
async function shrinkLane(admin: Admin, snapId: string, state: Row, lane: Row): Promise<void> {
  const size = lane.limit ?? DETECTION_PAGE;
  const url = lane.next ?? firstUrl.detections(lane.range);
  if (size > 1) {
    lane.limit = smallerPage(size);
    lane.next = withPageSize(url, lane.limit);
    lane.attempts = 0;
    return;
  }
  if (++lane.attempts < MAX_ATTEMPTS) return;
  const { skipped, next } = skipHost(url, await knownHostIds(admin, snapId), 1);
  if (skipped != null) state.skippedHosts = [...(state.skippedHosts ?? []), skipped];
  lane.attempts = 0;
  lane.next = next;
  if (!next) lane.done = true;
}

/**
 * Réponse attendue sur une plage d'actifs. Renvoie « progressed » si une page a été lue,
 * un message s'il faut abandonner la photo, ou null (pas encore de réponse, ou à réessayer).
 */
async function readLane(admin: Admin, snapId: string, state: Row, lane: Row, i: number): Promise<"progressed" | { fatal: string } | null> {
  const res = await response(admin, lane.request);
  if (!res) {
    if (responseOverdue(lane.requestedAt)) {
      lane.request = null;
      await shrinkLane(admin, snapId, state, lane);
    }
    return null;
  }
  const content = String(res.content ?? "");
  const id = lane.request;
  lane.request = null;
  await admin.rpc("qualys_http_forget", { request_id: id });
  if (isThrottled(res, content)) {
    lane.waitUntil = new Date(Date.now() + CONCURRENCY_WAIT_MS).toISOString();
    return null;
  }
  const err = responseError(res, content);
  if (err) {
    if (credentialsRefused(res, err)) return { fatal: `Identifiants Qualys refusés : ${err}` };
    // Délai dépassé ou réponse illisible (erreur réseau) : même traitement qu'une page qui ne revient pas
    if (res.timed_out || res.error_msg) { await shrinkLane(admin, snapId, state, lane); return null; }
    if (++lane.attempts >= MAX_ATTEMPTS) return { fatal: `Qualys : ${err}` };
    return null;
  }
  lane.attempts = 0;
  const { rows, ...agg } = detectionsPage(content, Date.now(), state.eolQids ?? []);
  await savePage(admin, snapId, "detections", i * 100_000 + lane.page, agg);
  await saveDetail(admin, state, "qualys_asset_vulns", rows, snapId, 25);
  lane.page++;
  state.pages++;
  lane.next = nextPageUrl(content, QUALYS_BASE_URL);
  // Passage difficile franchi : la taille des pages remonte doucement (un passage lourd est souvent long)
  if (lane.next && (lane.limit ?? DETECTION_PAGE) < DETECTION_PAGE) {
    lane.limit = Math.min(DETECTION_PAGE, lane.limit * 2);
    lane.next = withPageSize(lane.next, lane.limit);
  }
  if (!lane.next) lane.done = true;
  return "progressed";
}

/** Une plage d'actifs : lecture de la réponse attendue, puis demande de la page suivante. */
async function laneStep(admin: Admin, snapId: string, state: Row, lane: Row, i: number): Promise<{ progressed: boolean; fatal?: string }> {
  if (lane.done) return { progressed: false };
  let progressed = false;
  if (lane.request) {
    const read = await readLane(admin, snapId, state, lane, i);
    if (read && read !== "progressed") return { progressed: false, fatal: read.fatal };
    if (read !== "progressed") return { progressed: false };
    progressed = true;
  }
  const waiting = lane.waitUntil && Date.parse(lane.waitUntil) > Date.now();
  if (!lane.done && !lane.request && !waiting) {
    lane.request = await request(admin, lane.next ?? firstUrl.detections(lane.range));
    lane.requestedAt = new Date().toISOString();
    lane.waitUntil = null;
    progressed = true;
  }
  return { progressed };
}

/** Vulnérabilités ouvertes, deux plages d'actifs à la fois (l'abonnement autorise deux appels simultanés). */
async function advanceLanes(admin: Admin, snapId: string, state: Row, save: (patch?: Row) => Promise<unknown>, fail: (m: string) => Promise<StepOutcome>): Promise<StepOutcome> {
  let progressed = false;
  let fatal: string | undefined;
  for (const [i, lane] of (state.lanes as Row[]).entries()) {
    const r = await laneStep(admin, snapId, state, lane, i); // NOSONAR : deux plages au plus, traitées l'une après l'autre
    if (r.fatal) { fatal = r.fatal; break; }
    if (r.progressed) progressed = true;
  }
  if (fatal) return await fail(fatal);
  if ((state.lanes as Row[]).every((l) => l.done)) {
    state.lanes = undefined;
    await enterFixed(admin, state);
  }
  await save();
  return progressed ? "advanced" : "waiting";
}

/** Conformité de la dernière photo, par politique (reprise pour les politiques non réévaluées). */
async function previousPolicies(admin: Admin): Promise<Row[]> {
  const { data } = await admin.from("qualys_snapshots").select("results").eq("status", "done")
    .not("results->compliance", "is", null).order("started_at", { ascending: false }).limit(1).maybeSingle();
  return (data?.results?.compliance?.policies ?? []) as Row[];
}

/** Date de dernière évaluation de chaque politique (y compris celles sans actif, absentes des résultats). */
async function lastPolicyDates(admin: Admin): Promise<Record<string, string>> {
  const { data } = await admin.from("qualys_meta").select("value").eq("key", "pc_dates").maybeSingle();
  const dates: Record<string, string> = { ...((data?.value ?? {}) as Record<string, string>) };
  for (const p of await previousPolicies(admin)) if ((p.evaluatedAt ?? "") > (dates[p.id] ?? "")) dates[p.id] = p.evaluatedAt;
  return dates;
}

/** Politique lue jusqu'au bout : notée, pour ne la relire qu'une fois par semaine. */
async function markPolicyRead(admin: Admin, policyId: string) {
  const { data } = await admin.from("qualys_meta").select("value").eq("key", "pc_dates").maybeSingle();
  const value = { ...((data?.value ?? {}) as Record<string, string>), [policyId]: new Date().toISOString() };
  const { error } = await admin.from("qualys_meta").upsert({ key: "pc_dates", value });
  if (error) throw new Error(`Dates de conformité : ${error.message}`);
}

/** Lecture de conformité interrompue : politique, page suivante et chiffres déjà lus. */
async function pcProgress(admin: Admin): Promise<Row | null> {
  const { data } = await admin.from("qualys_meta").select("value").eq("key", PC_PROGRESS_KEY).maybeSingle();
  const v = data?.value as Row | undefined;
  const age = Date.now() - Date.parse(v?.savedAt ?? "");
  // Âge illisible (NaN) : la reprise est ignorée
  if (!v?.policyId || !v.next || !v.agg || !(age < PC_PROGRESS_MAX_AGE_MS)) return null; // NOSONAR : « >= » laisserait passer une date illisible
  return v;
}

async function setPcProgress(admin: Admin, value: Row | null) {
  const { error } = value
    ? await admin.from("qualys_meta").upsert({ key: PC_PROGRESS_KEY, value })
    : await admin.from("qualys_meta").delete().eq("key", PC_PROGRESS_KEY);
  if (error) throw new Error(`Reprise de la conformité : ${error.message}`);
}

/** Budget écoulé au milieu d'une politique : on note où reprendre et ce qui est déjà lu. */
async function savePcProgress(admin: Admin, snapId: string, state: Row) {
  const policyId = state.policyIds?.[state.policyIdx];
  if (state.phase !== "posture" || !policyId || !state.next) return;
  const { data } = await admin.from("qualys_pages").select("agg").eq("snapshot_id", snapId).eq("kind", "posture");
  const agg = mergePosture((data ?? []).map((p: Row) => p.agg).filter((a: Row) => a.policyId === policyId));
  if (agg) await setPcProgress(admin, { policyId, next: state.next, agg, savedAt: new Date().toISOString() });
}

type StepOutcome = "advanced" | "waiting" | "skipped" | "finished";

/** Une étape du calcul : client, photo, état (modifié sur place) et fonctions d'enregistrement. */
interface Step {
  admin: Admin; snapId: string; state: Row; deadline: number;
  save: (patch?: Row) => Promise<void>;
  fail: (message: string) => Promise<"finished">;
}

/**
 * Le temps manque pendant les dernières étapes : on garde tout ce qui est fini plutôt que de tout perdre.
 * Renvoie l'issue de l'étape si le calcul est arrêté, sinon null.
 */
async function stopIfOutOfTime(s: Step, startedAt: string): Promise<StepOutcome | null> {
  const { admin, snapId, state } = s;
  const elapsed = Date.now() - Date.parse(startedAt);
  const nearEnd = elapsed > RUN_TIMEOUT_MS - 20 * 60_000;
  const inCompliance = state.phase === "policies" || state.phase === "posture";
  const pcOver = inCompliance && state.pcStartedAt && Date.now() - Date.parse(state.pcStartedAt) > COMPLIANCE_BUDGET_MS;
  if (pcOver || (nearEnd && ["csam", "was", "wasapps", "policies", "posture"].includes(state.phase))) {
    if (state.request) await admin.rpc("qualys_http_forget", { request_id: state.request });
    state.request = null;
    await savePcProgress(admin, snapId, state);
    if (inCompliance) {
      await savePage(admin, snapId, "pcmeta", 0, { done: state.pcDone ?? [], total: state.pcTotal ?? state.policyIds?.length ?? 0, stopped: true });
    } else {
      await savePage(admin, snapId, `${state.phase}error`, 0, { message: "Interrompu : durée maximale du calcul atteinte." });
    }
    state.phase = "final";
    await s.save();
    return "advanced";
  }
  if (elapsed > RUN_TIMEOUT_MS) return await s.fail("Calcul abandonné : durée maximale dépassée.");
  return null;
}

/**
 * Vulnérabilités corrigées illisibles cette nuit : on le note, le curseur n'avance pas (rien n'est
 * perdu pour le calcul suivant) et l'historique déjà en base sert aux indicateurs.
 */
async function fixedError(s: Step, err: string): Promise<StepOutcome> {
  const { admin, snapId, state } = s;
  if (++state.attempts < MAX_ATTEMPTS && !/invalid|unsupported|parameter/i.test(err)) { await s.save(); return "waiting"; }
  await savePage(admin, snapId, "fixederror", 0, { message: err });
  await admin.from("qualys_pages").delete().eq("snapshot_id", snapId).eq("kind", "fixed");
  state.fixedUntil = undefined;
  state.attempts = 0;
  state.next = null;
  await enterKb(admin, snapId, state);
  await s.save();
  return "advanced";
}

/** Paquet de fiches trop lent : redemandé deux fois plus petit ; au plus petit, ces fiches sont sautées pour la nuit. */
async function kbError(s: Step): Promise<StepOutcome> {
  const { state } = s;
  if (state.kbChunk > KB_MIN_CHUNK) {
    state.kbChunk = Math.max(KB_MIN_CHUNK, Math.floor(state.kbChunk / 2));
    state.attempts = 0;
  } else if (++state.attempts >= MAX_ATTEMPTS) {
    state.kbSkipped = (state.kbSkipped ?? 0) + Math.min(state.kbChunk, state.kbIds.length - state.kbPos);
    state.kbPos += state.kbChunk;
    state.attempts = 0;
    if (state.kbPos >= state.kbIds.length) { state.phase = "csam"; state.page = 0; }
  }
  await s.save();
  return "waiting";
}

/** Conformité indisponible (droits, module) : on le note et on termine la photo. */
async function complianceError(s: Step, err: string, status: number): Promise<StepOutcome> {
  const { admin, snapId, state } = s;
  if (++state.attempts < MAX_ATTEMPTS && !/not authorized|permission|subscri|401|403/i.test(`${err} ${status}`)) { await s.save(); return "waiting"; }
  await savePage(admin, snapId, "pcerror", 0, { message: err });
  // Une reprise devenue illisible ne doit pas bloquer les nuits suivantes
  await setPcProgress(admin, null);
  state.attempts = 0;
  state.phase = "final";
  await s.save();
  return "advanced";
}

/** Réponse en erreur : selon l'étape, on réessaie, on passe à la suite ou on abandonne la photo. */
async function phaseError(s: Step, res: Row, err: string): Promise<StepOutcome> {
  const { state } = s;
  if (state.phase === "fixed") return await fixedError(s, err);
  if (state.phase === "kb") return await kbError(s);
  if (state.phase === "policies" || state.phase === "posture") return await complianceError(s, err, Number(res.status_code));
  if (credentialsRefused(res, err)) return await s.fail(`Identifiants Qualys refusés : ${err}`);
  if (++state.attempts >= MAX_ATTEMPTS) return await s.fail(`Qualys : ${err}`);
  await s.save();
  return "waiting";
}

/** Fiches de la base de connaissances reçues. */
async function kbContent(s: Step, content: string) {
  const { admin, snapId, state } = s;
  await savePage(admin, snapId, "kb", state.page, kbPage(content));
  await saveDetail(admin, state, "qualys_kb", kbDetails(content).map((r) => ({ ...r, updated_at: new Date().toISOString() })), null, 200, "qid");
  state.page++;
  state.next = null;
  state.kbPos = (state.kbPos ?? 0) + (state.kbReq ?? KB_CHUNK);
  if (state.kbPos >= state.kbIds.length) { state.phase = "csam"; state.page = 0; }
}

/**
 * Liste des politiques reçue. Les politiques évaluées le moins récemment passent en premier ;
 * réévaluation hebdomadaire : seules les politiques évaluées il y a plus de 6 jours (ou jamais) sont relues.
 */
async function policiesContent(s: Step, content: string) {
  const { admin, snapId, state } = s;
  const list = policiesPage(content).slice(0, MAX_POLICIES);
  await savePage(admin, snapId, "policies", 0, { list });
  const last = await lastPolicyDates(admin);
  const due = list.map((x) => x.id).filter((id) => !last[id] || Date.now() - Date.parse(last[id]) > COMPLIANCE_REFRESH_MS);
  due.sort((a, b) => (last[a] ?? "").localeCompare(last[b] ?? ""));
  state.policyIds = due;
  state.pcTotal = list.length;
  state.policyIdx = 0;
  state.pcDone = [];
  state.page = 0;
  state.next = null;
  // Politique interrompue la nuit précédente : reprise en premier, là où la lecture s'était arrêtée
  const prog = await pcProgress(admin);
  if (prog && list.some((x) => x.id === prog.policyId)) {
    state.policyIds = [prog.policyId, ...state.policyIds.filter((id: string) => id !== prog.policyId)];
    // Reprise d'une lecture commencée avec une autre taille de page : on garde la position, pas la taille
    state.next = String(prog.next).replace(/truncation_limit=\d+/, `truncation_limit=${POSTURE_PAGE}`);
    await savePage(admin, snapId, "posture", 0, prog.agg);
    state.page = 1;
  }
  if (state.policyIds.length) {
    state.phase = "posture";
    return;
  }
  await savePage(admin, snapId, "pcmeta", 0, { done: [], total: list.length, stopped: false });
  state.phase = "final";
}

/** Page de conformité reçue : page suivante, politique suivante, ou fin de la conformité. */
async function postureContent(s: Step, content: string) {
  const { admin, snapId, state } = s;
  await savePage(admin, snapId, "posture", state.page, posturePage(content, state.policyIds[state.policyIdx]));
  state.page++;
  state.next = nextPageUrl(content, QUALYS_BASE_URL);
  if (state.next) return;
  state.pcDone = [...(state.pcDone ?? []), state.policyIds[state.policyIdx]];
  if (state.policyIdx === 0) await setPcProgress(admin, null);
  await markPolicyRead(admin, state.policyIds[state.policyIdx]);
  if (++state.policyIdx >= state.policyIds.length) {
    await savePage(admin, snapId, "pcmeta", 0, { done: state.pcDone, total: state.pcTotal ?? state.policyIds.length, stopped: false });
    state.phase = "final";
  }
}

/** Fin de la liste des actifs : vulnérabilités ouvertes, deux moitiés du parc lues en parallèle. */
async function enterDetections(s: Step) {
  const { admin, snapId, state } = s;
  state.eolQids = await knownEolQids(admin);
  const ids = await knownHostIds(admin, snapId);
  state.skippedHosts = [];
  state.lanes = splitHosts(ids).map((range) => ({ range, next: null, request: null, requestedAt: null, attempts: 0, page: 0, done: false, waitUntil: null }));
  state.phase = "detections";
  state.page = 0;
}

/** Page des actifs, des vulnérabilités (lecture simple) ou des corrigées reçue. */
async function pagedContent(s: Step, content: string, now: number) {
  const { admin, snapId, state } = s;
  let agg: Row;
  if (state.phase === "hosts") {
    const { rows, ...rest } = hostsPage(content, now);
    agg = rest;
    await saveDetail(admin, state, "qualys_assets", rows, snapId);
  } else if (state.phase === "detections") {
    const { rows, ...rest } = detectionsPage(content, now, state.eolQids ?? []);
    agg = rest;
    await saveDetail(admin, state, "qualys_asset_vulns", rows, snapId, 25);
  } else {
    agg = fixedPage(content, Date.parse(state.fixedSince ?? fixedSince().toISOString()), Date.parse(state.fixedUntil ?? new Date().toISOString()));
  }
  await savePage(admin, snapId, state.phase, state.page, agg);
  state.page++;
  state.pages++;
  if (state.phase === "hosts") state.hostsTotal = (state.hostsTotal ?? 0) + agg.total;
  state.next = nextPageUrl(content, QUALYS_BASE_URL);
  if (state.next) return;
  if (state.phase === "hosts") await enterDetections(s);
  else if (state.phase === "detections") await enterFixed(admin, state);
  else await enterKb(admin, snapId, state);
}

/** Chiffres de la page reçue, puis page suivante ou étape suivante. */
async function pageContent(s: Step, content: string) {
  const now = Date.now();
  s.state.attempts = 0;
  if (s.state.phase === "kb") await kbContent(s, content);
  else if (s.state.phase === "policies") await policiesContent(s, content);
  else if (s.state.phase === "posture") await postureContent(s, content);
  else await pagedContent(s, content, now);
  await s.save();
  return "advanced" as const;
}

/** 1. Une réponse est attendue : pas encore arrivée, limite d'appels, erreur, ou page à lire. */
async function readResponse(s: Step): Promise<StepOutcome> {
  const { admin, state } = s;
  const res = await response(admin, state.request);
  if (!res) {
    if (responseOverdue(state.requestedAt)) {
      state.request = null;
      if (++state.attempts >= MAX_ATTEMPTS) return await s.fail("Qualys ne répond pas.");
    }
    await s.save();
    return "waiting";
  }
  const content = String(res.content ?? "");
  const id = state.request;
  state.request = null;
  if (isThrottled(res, content)) {
    // Limite d'appels simultanés ou horaire atteinte : on repassera plus tard
    state.waitUntil = new Date(Date.now() + CONCURRENCY_WAIT_MS).toISOString();
    await admin.rpc("qualys_http_forget", { request_id: id });
    await s.save();
    return "waiting";
  }
  const err = responseError(res, content);
  await admin.rpc("qualys_http_forget", { request_id: id });
  if (err) return await phaseError(s, res, err);
  return await pageContent(s, content);
}

/**
 * Détail : indicateurs de menace par actif, puis ménage des photos précédentes, par petits lots,
 * sur autant de passages que nécessaire.
 */
async function detailStep(s: Step) {
  const { admin, snapId, state, deadline } = s;
  if (!state.detailRanges) {
    const { data: hp } = await admin.from("qualys_pages").select("agg").eq("snapshot_id", snapId).eq("kind", "hosts");
    const ids = (hp ?? []).flatMap((p: Row) => (p.agg.ids ?? []) as number[]).sort((a: number, b: number) => a - b);
    const ranges: [number, number][] = [];
    for (let i = 0; i < ids.length; i += DETAIL_HOSTS) ranges.push([ids[i], ids[Math.min(i + DETAIL_HOSTS, ids.length) - 1]]);
    state.detailRanges = ranges;
    state.detailPos = 0;
  }
  while (state.detailPos < state.detailRanges.length && Date.now() < deadline - 25_000) {
    const [a, b] = state.detailRanges[state.detailPos];
    const { error: ce } = await admin.rpc("qualys_detail_counts", { snap: snapId, host_min: a, host_max: b }); // NOSONAR : lots successifs, chacun dans le temps imparti
    if (ce) { state.detailError ??= `Indicateurs du détail : ${ce.message}`.slice(0, 300); state.detailPos = state.detailRanges.length; break; }
    state.detailPos++;
  }
  while (state.detailPos >= state.detailRanges.length && !state.detailDone && Date.now() < deadline - 25_000) {
    const { data: n, error: pe } = await admin.rpc("qualys_detail_purge", { snap: snapId, max_rows: DETAIL_PURGE }); // NOSONAR : ménage par lots successifs
    // Un ménage incomplet sera repris à la photo suivante : il ne bloque pas celle-ci
    if (pe || !Number(n)) state.detailDone = true;
  }
  await s.save();
  return "advanced" as const;
}

/** 2. Fin : détail par actif (en plusieurs passages), puis photo. */
async function finalStep(s: Step): Promise<StepOutcome> {
  const { admin, snapId, state } = s;
  if (!state.detailDone) return await detailStep(s);
  const { data: pages, error } = await admin.from("qualys_pages").select("kind, agg").eq("snapshot_id", snapId);
  if (error) throw new Error(error.message);
  const fixedDaily = await mergeFixed(admin, snapId, pages ?? [], state);
  const results = buildResults(pages ?? [], Date.now(), { previousPolicies: await previousPolicies(admin), fixedDaily });
  await saveIndex(admin, snapId, vulnIndex(pages ?? []));
  (results as Row).details = { available: !state.detailError, error: state.detailError ?? null, kbSkipped: state.kbSkipped ?? 0, skippedHosts: state.skippedHosts ?? [] };
  state.kbIds = undefined;
  state.eolQids = undefined;
  state.policyIds = undefined;
  state.pcDone = undefined;
  state.lanes = undefined;
  state.detailRanges = undefined;
  await s.save({ status: "done", results, summary: summaryOf(results), finished_at: new Date().toISOString() });
  await admin.from("qualys_pages").delete().eq("snapshot_id", snapId);
  return "finished";
}

/** 4. Adresse de la demande suivante, selon l'étape. */
function nextUrl(state: Row): string {
  switch (state.phase) {
    case "kb": return firstUrl.kb(state.kbIds.slice(state.kbPos ?? 0, (state.kbPos ?? 0) + state.kbReq));
    case "policies": return firstUrl.policies();
    case "posture": return state.next ?? firstUrl.posture(state.policyIds[state.policyIdx]);
    case "fixed": return state.next ?? firstUrl.fixed(qualysDate(state.fixedSince));
    case "detections": return state.next ?? firstUrl.detections();
    default: return state.next ?? firstUrl.hosts();
  }
}

/**
 * Fait avancer la photo en cours d'une étape. Verrou (step_lock_until) : deux passages
 * ne travaillent jamais en même temps sur la même photo.
 */
async function advance(admin: Admin, snapId: string, deadline: number): Promise<StepOutcome> {
  const nowIso = new Date().toISOString();
  const { data: snap } = await admin.from("qualys_snapshots")
    .update({ step_lock_until: new Date(Date.now() + STEP_LEASE_MS).toISOString() })
    .eq("id", snapId).eq("status", "running").lt("step_lock_until", nowIso)
    .select("id, state, started_at").maybeSingle();
  if (!snap) return "skipped";

  const state: Row = { phase: "hosts", page: 0, pages: 0, attempts: 0, ...snap.state };
  const save = async (patch: Row = {}) => {
    const { error } = await admin.from("qualys_snapshots").update({ state, step_lock_until: "epoch", ...patch }).eq("id", snapId);
    if (error) throw new Error(error.message);
  };
  const fail = async (message: string) => {
    if (state.request) await admin.rpc("qualys_http_forget", { request_id: state.request });
    await save({ status: "error", last_error: message, finished_at: new Date().toISOString() });
    return "finished" as const;
  };
  const s: Step = { admin, snapId, state, deadline, save, fail };

  const stopped = await stopIfOutOfTime(s, snap.started_at);
  if (stopped) return stopped;
  // Vulnérabilités ouvertes : deux lectures en parallèle
  if (state.phase === "detections" && state.lanes) return await advanceLanes(admin, snapId, state, save, fail);
  if (state.request) return await readResponse(s);
  if (state.waitUntil && Date.parse(state.waitUntil) > Date.now()) {
    await save();
    return "waiting";
  }
  state.waitUntil = null;
  if (state.phase === "final") return await finalStep(s);
  // 3. Inventaire (CSAM) et applications web (WAS) : appels directs
  if (state.phase === "csam" || state.phase === "was" || state.phase === "wasapps") return await directStep(admin, snapId, state, save, deadline);
  // 4. Demande suivante
  if (state.phase === "kb") state.kbReq = state.kbChunk ?? KB_CHUNK;
  state.request = await request(admin, nextUrl(state));
  state.requestedAt = new Date().toISOString();
  await save();
  return "advanced";
}

async function runningSnapshot(admin: Admin): Promise<Row | null> {
  const { data } = await admin.from("qualys_snapshots").select("id, started_at").eq("status", "running").limit(1).maybeSingle();
  return data;
}

/** Tâche planifiée : démarre une photo (start) et la fait avancer pendant ~110 s. */
async function handleCron(admin: Admin, start: boolean) {
  if (start && !(await runningSnapshot(admin))) {
    const { error } = await admin.from("qualys_snapshots").insert({ state: { phase: "hosts", page: 0, pages: 0, attempts: 0 } });
    if (error && error.code !== "23505") throw new Error(error.message);
  }
  const deadline = Date.now() + CRON_BUDGET_MS;
  let snap = await runningSnapshot(admin);
  while (snap && Date.now() < deadline) {
    const outcome = await advance(admin, snap.id, deadline); // NOSONAR : étapes successives d'un même calcul
    if (outcome === "skipped" || outcome === "finished") break;
    // Réponse attendue : Qualys met ~1 min 30, on repasse régulièrement tant que le budget le permet
    if (outcome === "waiting") {
      if (Date.now() + POLL_MS > deadline) break;
      await new Promise((r) => setTimeout(r, POLL_MS)); // NOSONAR : attente voulue de la réponse Qualys
    }
    snap = await runningSnapshot(admin); // NOSONAR
  }
  return jsonResponse({ running: Boolean(await runningSnapshot(admin)) });
}

/** Écran : dernière photo terminée et avancement du calcul en cours. */
async function handleStatus(admin: Admin) {
  const { data: latest } = await admin.from("qualys_snapshots").select("started_at, finished_at, results")
    .eq("status", "done").order("started_at", { ascending: false }).limit(1).maybeSingle();
  const { data: running } = await admin.from("qualys_snapshots").select("started_at, state").eq("status", "running").limit(1).maybeSingle();
  const { data: failed } = await admin.from("qualys_snapshots").select("started_at, last_error")
    .eq("status", "error").order("started_at", { ascending: false }).limit(1).maybeSingle();
  const progress = running && {
    startedAt: running.started_at,
    phase: running.state?.phase ?? "hosts",
    pages: running.state?.pages ?? 0,
    // Nombre de pages attendu : liste des actifs + vulnérabilités (une page pour 150 actifs)
    expected: running.state?.hostsTotal ? Math.ceil(running.state.hostsTotal / HOST_PAGE) + Math.ceil(running.state.hostsTotal / DETECTION_PAGE) : null,
  };
  return jsonResponse({
    latest: latest ? { date: latest.finished_at ?? latest.started_at, ...latest.results } : null,
    running: progress,
    // Dernier échec, s'il est plus récent que la dernière photo
    lastError: failed && (!latest || failed.started_at > latest.started_at) ? failed.last_error : null,
  });
}

/** Évolution : la dernière photo de chaque jour. */
async function handleHistory(admin: Admin) {
  const { data, error } = await admin.from("qualys_snapshots").select("started_at, summary")
    .eq("status", "done").not("summary", "is", null).order("started_at", { ascending: true }).limit(400);
  if (error) throw new Error(error.message);
  const byDay = new Map<string, Row>();
  for (const s of data ?? []) byDay.set(String(s.started_at).slice(0, 10), { date: s.started_at, ...s.summary });
  return jsonResponse({ points: [...byDay.values()] });
}

const SEARCH_COLS = "qid, severity, hosts, servers, overdue, first_found, title, cves, flags";

/** Vulnérabilités de la photo correspondant à la recherche (QID exact, CVE ou titre), les plus répandues d'abord. */
async function searchMatches(admin: Admin, snapId: string, q: string): Promise<Row[]> {
  const like = "%" + q.replace(/[\\%_]/g, (c) => "\\" + c) + "%";
  const found = new Map<number, Row>();
  if (/^\d+$/.test(q)) {
    const { data } = await admin.from("qualys_vulns").select(SEARCH_COLS).eq("snapshot_id", snapId).eq("qid", Number(q));
    for (const r of data ?? []) found.set(r.qid, r);
  }
  for (const col of ["cves", "title"]) {
    const { data, error } = await admin.from("qualys_vulns").select(SEARCH_COLS).eq("snapshot_id", snapId).ilike(col, like) // NOSONAR : deux colonnes, l'une après l'autre
      .order("hosts", { ascending: false }).limit(25);
    if (error) throw new Error(error.message);
    for (const r of data ?? []) found.set(r.qid, r);
  }
  return [...found.values()].sort((a, b) => b.hosts - a.hosts).slice(0, 25);
}

/** Évolution du nombre d'actifs touchés, photo après photo, pour les vulnérabilités trouvées. */
async function searchTrend(admin: Admin, snaps: Row[], qids: number[]): Promise<Row[]> {
  if (!qids.length) return [];
  const dates = new Map<string, string>(snaps.map((x: Row) => [x.id, x.started_at]));
  const { data } = await admin.from("qualys_vulns").select("snapshot_id, hosts")
    .in("snapshot_id", [...dates.keys()]).in("qid", qids).limit(10000);
  const bySnap = new Map<string, number>();
  for (const r of data ?? []) bySnap.set(r.snapshot_id, (bySnap.get(r.snapshot_id) ?? 0) + r.hosts);
  // Photos sans ligne : plus aucun actif touché (après la première apparition)
  const ordered = [...dates.entries()].sort((a, b) => String(a[1]).localeCompare(String(b[1])));
  const trend: Row[] = [];
  let seen = false;
  for (const [id, date] of ordered) {
    const n = bySnap.get(id) ?? 0;
    if (n) seen = true;
    if (seen) trend.push({ date, hosts: n });
  }
  return trend;
}

/** Recherche d'exposition : une CVE, un QID ou un mot du titre, dans la dernière photo, et sa tendance. */
async function handleSearch(admin: Admin, raw: unknown) {
  const text = typeof raw === "string" || typeof raw === "number" ? String(raw) : "";
  const q = text.trim().slice(0, 100);
  if (q.length < 3) return jsonResponse({ error: "Saisir au moins 3 caractères (CVE, QID ou mot du titre)." }, 400);
  const { data: snaps } = await admin.from("qualys_snapshots").select("id, started_at").eq("status", "done")
    .order("started_at", { ascending: false }).limit(KEEP_INDEX);
  const latest = snaps?.[0];
  if (!latest) return jsonResponse({ query: q, date: null, matches: [], trend: [] });
  const matches = await searchMatches(admin, latest.id, q);
  const trend = await searchTrend(admin, snaps ?? [], matches.slice(0, 10).map((m) => m.qid));
  return jsonResponse({ query: q, date: latest.started_at, matches, trend });
}

function sameSecret(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= (a.codePointAt(i) ?? 0) ^ (b.codePointAt(i) ?? 0);
  return diff === 0;
}

/** Actions de l'écran (utilisateur connecté) ; sans action reconnue : état du calcul. */
const SCREEN_ACTIONS: Record<string, (admin: Admin, body: Row) => Promise<Response>> = {
  history: (admin) => handleHistory(admin),
  search: (admin, body) => handleSearch(admin, body.q),
  assets: async (admin) => jsonResponse(await handleAssets(admin)),
  asset: async (admin, body) => jsonResponse(await handleAsset(admin, body.hostId)),
  vuln: async (admin, body) => jsonResponse(await handleVuln(admin, body.qid)),
  inventory: async (admin) => jsonResponse(await handleInventory(admin)),
  "inventory-asset": async (admin, body) => jsonResponse(await handleInventoryAsset(admin, body.assetId)),
  webapps: async (admin) => jsonResponse(await handleWebApps(admin)),
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });
  try {
    const body: Row = await req.json().catch(() => ({}));
    if (!QUALYS_USERNAME || !QUALYS_PASSWORD) return jsonResponse({ error: "Qualys non configuré côté serveur (secrets manquants)" }, 500);

    // Tâche planifiée : authentifiée par un secret partagé
    if (body.action === "cron") {
      if (!CRON_SECRET || !sameSecret(req.headers.get("x-cron-secret") ?? "", CRON_SECRET)) return jsonResponse({ error: "Non autorisé" }, 401);
      return await handleCron(adminClient(), body.start === true);
    }

    // Écran : utilisateur connecté
    const authHeader = req.headers.get("Authorization");
    if (!authHeader) return jsonResponse({ error: "Non authentifié" }, 401);
    const client = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, { global: { headers: { Authorization: authHeader } } });
    // Jeton de session passé explicitement : selon la version de supabase-js, getUser() sans argument
    // cherche une session locale (absente dans une fonction) au lieu de l'en-tête Authorization
    const { data: { user }, error: authError } = await client.auth.getUser(authHeader.replace(/^Bearer\s+/i, ""));
    if (authError) console.error("Session refusée par Supabase Auth :", authError.message);
    if (authError || !user) return jsonResponse({ error: "Session invalide" }, 401);
    // Profil : tableaux de bord des outils réservés aux profils RSSI, équipe SSI et DSI
    const { data: role } = await client.rpc("app_role");
    if (!["rssi", "ssi", "dsi"].includes(String(role))) return jsonResponse({ error: "Votre profil ne donne pas accès aux tableaux de bord des outils" }, 403);

    const action = String(body.action);
    const handler = Object.hasOwn(SCREEN_ACTIONS, action) ? SCREEN_ACTIONS[action] : undefined;
    return handler ? await handler(adminClient(), body) : await handleStatus(adminClient());
  } catch (err) {
    console.error("Erreur qualys-proxy:", (err as Error).message);
    return jsonResponse({ error: (err as Error).message }, 500);
  }
});
