import { createClient } from "npm:@supabase/supabase-js@2";

const CORTEX_FQDN = Deno.env.get("CORTEX_FQDN");
const CORTEX_API_KEY_ID = Deno.env.get("CORTEX_API_KEY_ID");
const CORTEX_API_KEY = Deno.env.get("CORTEX_API_KEY");

// Liste blanche des endpoints Cortex autorisés (lecture uniquement).
// Le chemin est concaténé au FQDN : sans cette liste, un chemin comme
// "@autre-site.com/x" enverrait la requête signée vers un autre serveur.
// Ajouter ici tout nouvel endpoint utilisé par le front.
const ALLOWED_PATHS = new Set([
  "/public_api/v1/incidents/get_incidents/",
  "/public_api/v1/alerts/get_alerts_multi_events/",
  "/public_api/v1/endpoints/get_endpoint/",
  "/public_api/v1/xql/start_xql_query/",
  "/public_api/v1/xql/get_query_results/",
]);

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
};

Deno.serve(async (req) => {
  // 1. CORS Preflight
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  console.log("=== NOUVELLE REQUÊTE CORTEX ===");

  try {
    // 2. Auth Supabase
    const authHeader = req.headers.get("Authorization");
    if (!authHeader) {
      console.error("Erreur: Header Authorization manquant");
      return new Response(JSON.stringify({ error: "Non authentifié" }), { status: 401, headers: corsHeaders });
    }

    const supabaseClient = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_ANON_KEY")!,
      { global: { headers: { Authorization: authHeader } } }
    );

    // Jeton de session passé explicitement : selon la version de supabase-js, getUser() sans argument
    // cherche une session locale (absente dans une fonction) au lieu de l'en-tête Authorization
    const { data: { user }, error: authError } = await supabaseClient.auth.getUser(authHeader.replace(/^Bearer\s+/i, ""));
    if (authError) console.error("Session refusée par Supabase Auth :", authError.message);
    if (authError || !user) {
      console.error("Erreur Auth Supabase:", authError);
      return new Response(JSON.stringify({ error: "Session invalide" }), { status: 401, headers: corsHeaders });
    }

    // Profil : tableaux de bord des outils réservés aux profils RSSI, équipe SSI et DSI
    const { data: role } = await supabaseClient.rpc("app_role");
    if (!["rssi", "ssi", "dsi"].includes(String(role))) {
      return new Response(JSON.stringify({ error: "Votre profil ne donne pas accès aux tableaux de bord des outils" }), { status: 403, headers: corsHeaders });
    }

    // 3. Secrets Cortex (AVEC .trim() POUR NETTOYER LES ESPACES CACHÉS)
    if (!CORTEX_FQDN || !CORTEX_API_KEY_ID || !CORTEX_API_KEY) {
      console.error("Erreur: Secrets Cortex manquants");
      return new Response(JSON.stringify({ error: "Configuration serveur manquante" }), { status: 500, headers: corsHeaders });
    }

    const cleanApiKey = CORTEX_API_KEY.trim();
    const cleanApiId = CORTEX_API_KEY_ID.trim();
    const cleanFqdn = CORTEX_FQDN.trim();

    // 4. Extraction du body
    const reqBodyText = await req.text();
    let reqBody: any = {};
    if (reqBodyText) {
      try {
        reqBody = JSON.parse(reqBodyText);
      } catch (e) {
        console.error("Erreur parsing JSON:", e);
      }
    }

    const targetPath = typeof reqBody.path === "string" ? reqBody.path : "";
    const payload = reqBody.payload || {};

    if (!ALLOWED_PATHS.has(targetPath)) {
      console.warn(`Appel Cortex refusé : ${targetPath}`);
      return new Response(JSON.stringify({ error: "Endpoint Cortex non autorisé" }), {
        status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // 5. Hash Cryptographique avec génération aléatoire sécurisée (crypto.getRandomValues)
    const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
    const randomValues = new Uint8Array(64);
    crypto.getRandomValues(randomValues);
    const nonce = Array.from(randomValues, (v) => chars[v % chars.length]).join('');

    const timestamp = Date.now().toString();

    const authString = `${cleanApiKey}${nonce}${timestamp}`;
    const encoder = new TextEncoder();
    const data = encoder.encode(authString);
    const hashBuffer = await crypto.subtle.digest('SHA-256', data);
    const hashArray = Array.from(new Uint8Array(hashBuffer));
    const hashedAuthKey = hashArray.map(b => b.toString(16).padStart(2, '0')).join('');

    // 6. Appel Cortex
    const cortexUrl = `https://${cleanFqdn}${targetPath}`;
    console.log(`Envoi à Cortex : ${cortexUrl}`);

    const cortexResponse = await fetch(cortexUrl, {
      method: "POST",
      headers: {
        "x-xdr-timestamp": timestamp,
        "x-xdr-nonce": nonce,
        "x-xdr-auth-id": cleanApiId,
        "Authorization": hashedAuthKey,
        "Content-Type": "application/json",
        "Accept": "application/json"
      },
      body: JSON.stringify(payload)
    });

    const responseText = await cortexResponse.text();

    if (!cortexResponse.ok) {
      console.error(`Erreur Cortex (${cortexResponse.status}):`, responseText);
    } else {
      console.log(`Succès Cortex (${cortexResponse.status})`);
    }

    return new Response(responseText, {
      status: cortexResponse.status,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });

  } catch (err: any) {
    console.error("Crash global Edge Function:", err.message);
    return new Response(JSON.stringify({ error: err.message }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" }
    });
  }
});