import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
};

// Extraction de la logique métier pour réduire la complexité cognitive de Deno.serve
async function handleJsonPayload(req: Request, supabase: any) {
  const body = await req.json();
  const { kpi_id, period, value, source_type, source_label, source_file_name,
          aggregation, selected_column, selected_sheet, raw_data, detail_rows,
          file_base64, file_content_type, file_name } = body;

  if (!kpi_id || !period || value === undefined) {
    return new Response(
      JSON.stringify({ error: "Missing kpi_id, period, or value" }),
      { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  }

  let fileUrl: string | null = null;

  // Upload file if provided as base64
  if (file_base64 && file_name) {
    const binaryStr = atob(file_base64);
    const bytes = new Uint8Array(binaryStr.length);

    for (let i = 0; i < binaryStr.length; i++) {
      bytes[i] = binaryStr.codePointAt(i) || 0;
    }

    const filePath = `${kpi_id}/${period}/${Date.now()}-${file_name}`;
    const { error: uploadError } = await supabase.storage
      .from("kpi-files")
      .upload(filePath, bytes, { contentType: file_content_type || "application/octet-stream", upsert: true });

    if (uploadError) {
      console.error("Upload error:", uploadError);
    } else {
      const { data: urlData } = supabase.storage.from("kpi-files").getPublicUrl(filePath);
      fileUrl = urlData.publicUrl;
    }
  }

  // Insert entry
  const { data: entry, error: insertError } = await supabase
    .from("kpi_entries")
    .insert({
      kpi_id,
      value,
      period,
      source_type: source_type || "manual",
      source_label: source_label || "Saisie manuelle",
      source_file_name: source_file_name || null,
      source_file_path: fileUrl,
      aggregation: aggregation || null,
      selected_column: selected_column || null,
      selected_sheet: selected_sheet || null,
      raw_data: raw_data || null,
      detail_rows: detail_rows || null,
    })
    .select()
    .single();

  if (insertError) {
    return new Response(
      JSON.stringify({ error: "Insert failed", details: insertError.message }),
      { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  }

  return new Response(
    JSON.stringify({ success: true, entry, file_url: fileUrl }),
    { headers: { ...corsHeaders, "Content-Type": "application/json" } }
  );
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  try {
    // Vérification de l'utilisateur : la clé service ci-dessous contourne la RLS,
    // elle ne doit être utilisée que pour un utilisateur authentifié.
    const authHeader = req.headers.get("Authorization");
    if (!authHeader) {
      return new Response(
        JSON.stringify({ error: "Non authentifié" }),
        { status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    const userClient = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_ANON_KEY")!,
      { global: { headers: { Authorization: authHeader } } }
    );
    // Jeton de session passé explicitement : selon la version de supabase-js, getUser() sans argument
    // cherche une session locale (absente dans une fonction) au lieu de l'en-tête Authorization
    const { data: { user }, error: authError } = await userClient.auth.getUser(authHeader.replace(/^Bearer\s+/i, ""));
    if (authError) console.error("Session refusée par Supabase Auth :", authError.message);
    if (authError || !user) {
      return new Response(
        JSON.stringify({ error: "Session invalide" }),
        { status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }
    // Profil : la saisie des indicateurs est réservée au RSSI (les autres profils sont en lecture seule)
    const { data: role } = await userClient.rpc("app_role");
    if (role !== "rssi") {
      return new Response(
        JSON.stringify({ error: "Votre profil est en lecture seule : modification impossible" }),
        { status: 403, headers: { ...corsHeaders, "Content-Type": "application/json" } }
      );
    }

    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
    );

    const contentType = req.headers.get("content-type") || "";

    if (contentType.includes("application/json")) {
      return await handleJsonPayload(req, supabase);
    }

    return new Response(
      JSON.stringify({ error: "Unsupported content type" }),
      { status: 400, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  } catch (err) {
    return new Response(
      JSON.stringify({ error: "Server error", details: String(err) }),
      { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  }
});