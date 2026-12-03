import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const BITSIGHT_TOKEN = Deno.env.get("BITSIGHT_TOKEN");
const BITSIGHT_COMPANY_GUID = Deno.env.get("BITSIGHT_COMPANY_GUID");
const BITSIGHT_BASE_URL = "https://api.bitsighttech.com/ratings/v1";

// Sous-chemins autorisés sous /companies/{GUID} ("" = fiche de l'entreprise).
// Sans cette liste, un chemin "../<autre-guid>" permettait de sortir du périmètre.
const ALLOWED_PATHS = new Set(["", "findings", "assets"]);

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  const authHeader = req.headers.get("Authorization");
  if (!authHeader) {
    return new Response(JSON.stringify({ error: "Non authentifié" }), {
      status: 401,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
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
    return new Response(JSON.stringify({ error: "Session invalide" }), {
      status: 401,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  // Profil : tableaux de bord des outils réservés aux profils RSSI, équipe SSI et DSI
  const { data: role } = await supabaseClient.rpc("app_role");
  if (!["rssi", "ssi", "dsi"].includes(String(role))) {
    return new Response(JSON.stringify({ error: "Votre profil ne donne pas accès aux tableaux de bord des outils" }), {
      status: 403,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  if (!BITSIGHT_TOKEN || !BITSIGHT_COMPANY_GUID) {
    return new Response(JSON.stringify({ error: "BitSight non configuré côté serveur" }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  const url = new URL(req.url);
  const targetPath = url.searchParams.get("path") ?? "";
  if (!ALLOWED_PATHS.has(targetPath)) {
    return new Response(JSON.stringify({ error: "Chemin BitSight non autorisé" }), {
      status: 403,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
  const extraParams = new URLSearchParams(url.search);
  extraParams.delete("path");

  const bitsightUrl = `${BITSIGHT_BASE_URL}/companies/${BITSIGHT_COMPANY_GUID}${targetPath ? "/" + targetPath : ""}?${extraParams.toString()}`;

  const credentials = btoa(`${BITSIGHT_TOKEN}:`);
  const bitsightResponse = await fetch(bitsightUrl, {
    headers: {
      Authorization: `Basic ${credentials}`,
      Accept: "application/json",
    },
  });

  const data = await bitsightResponse.text();

  return new Response(data, {
    status: bitsightResponse.status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
});