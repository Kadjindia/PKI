// Netskope : relais en lecture seule vers l'API REST v2 du tenant.
// Version 0 : diagnostic des accès. Chaque sonde lit au plus un événement de la dernière heure
// et ne renvoie que le code HTTP et les NOMS des champs, jamais leurs valeurs.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

// Adresse du tenant acceptée avec ou sans https:// et / final
const NETSKOPE_TENANT = Deno.env.get("NETSKOPE_TENANT")?.trim().replace(/^https?:\/\//i, "").replace(/\/+$/, "");
const NETSKOPE_API_TOKEN = Deno.env.get("NETSKOPE_API_TOKEN");

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json" } });

interface Probe { key: string; axis: string; path: string; window?: "datasearch" | "data" }

// Liste blanche : aucun autre chemin ne peut être appelé
const PROBES: Probe[] = [
  ...["application", "page", "alert", "incident", "network", "endpoint", "clientstatus", "audit"].map((t) => ({
    key: `datasearch/${t}`, axis: "Recherche d'événements", path: `/api/v2/events/datasearch/${t}`, window: "datasearch" as const,
  })),
  ...["application", "page", "alert", "clientstatus"].map((t) => ({
    key: `data/${t}`, axis: "Événements", path: `/api/v2/events/data/${t}`, window: "data" as const,
  })),
  { key: "infrastructure/publishers", axis: "Accès privé (NPA)", path: "/api/v2/infrastructure/publishers" },
  { key: "steering/apps/private", axis: "Accès privé (NPA)", path: "/api/v2/steering/apps/private" },
];

/** Premier enregistrement d'une réponse Netskope, quelle que soit son enveloppe. */
function firstRecord(body: unknown): { count: number; record: Record<string, unknown> | null } {
  if (!body || typeof body !== "object") return { count: 0, record: null };
  const b = body as Record<string, unknown>;
  const list = [b.result, b.data, b.Resources, b.resources, b.items].find(Array.isArray) as unknown[] | undefined;
  if (!list) return { count: 0, record: null };
  const rec = list.find((x) => x && typeof x === "object") as Record<string, unknown> | undefined;
  return { count: list.length, record: rec ?? null };
}

async function runProbe(p: Probe) {
  const now = Math.floor(Date.now() / 1000);
  const url = new URL(`https://${NETSKOPE_TENANT}${p.path}`);
  if (p.window === "datasearch") {
    url.searchParams.set("start_time", String(now - 3600));
    url.searchParams.set("end_time", String(now));
  } else if (p.window === "data") {
    url.searchParams.set("starttime", String(now - 3600));
    url.searchParams.set("endtime", String(now));
  }
  url.searchParams.set("limit", "1");

  try {
    const res = await fetch(url, {
      headers: { "Netskope-Api-Token": NETSKOPE_API_TOKEN!, Accept: "application/json" },
      signal: AbortSignal.timeout(15000),
    });
    const text = await res.text();
    let body: unknown = null;
    try { body = JSON.parse(text); } catch { /* réponse non JSON */ }
    const { count, record } = firstRecord(body);
    return {
      key: p.key,
      axis: p.axis,
      status: res.status,
      results: count,
      fields: record ? Object.keys(record).sort() : [],
      // Message d'erreur seulement (pas de données quand la sonde échoue)
      error: res.ok ? null : text.slice(0, 200),
    };
  } catch (e) {
    return { key: p.key, axis: p.axis, status: 0, results: 0, fields: [], error: e instanceof Error ? e.message : String(e) };
  }
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: corsHeaders });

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

  if (!NETSKOPE_TENANT || !NETSKOPE_API_TOKEN) return json({ error: "Netskope non configuré côté serveur" }, 500);

  let body: { action?: string } = {};
  try { body = await req.json(); } catch { /* corps vide */ }

  if (body.action === "diag") {
    if (role !== "rssi") return json({ error: "Diagnostic réservé au profil RSSI" }, 403);
    const probes = [];
    for (const p of PROBES) probes.push(await runProbe(p));
    return json({ tenant: NETSKOPE_TENANT, at: new Date().toISOString(), probes });
  }

  return json({ error: "Action Netskope inconnue" }, 400);
});
