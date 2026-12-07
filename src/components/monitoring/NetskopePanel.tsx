import { useState } from "react";
import { useSearchParams } from "react-router-dom";
import { Copy, Loader2, Stethoscope } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { useAccess } from "@/hooks/useAccess";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

interface ProbeResult { key: string; axis: string; status: number; results: number; fields: string[]; error: string | null }
interface DiagResult { tenant: string; at: string; probes: ProbeResult[] }

const verdict = (p: ProbeResult) => {
  if (p.status === 0) return { text: "Injoignable", tone: "text-rose-600" };
  if (p.status === 401 || p.status === 403) return { text: "Droit manquant", tone: "text-amber-600" };
  if (p.status === 404) return { text: "Inexistant", tone: "text-muted-foreground" };
  if (p.status >= 200 && p.status < 300) return { text: p.results > 0 ? "OK" : "OK, vide", tone: "text-emerald-600" };
  return { text: `Erreur ${p.status}`, tone: "text-rose-600" };
};

const asText = (d: DiagResult) => [
  `Diagnostic Netskope ${d.at}`,
  ...d.probes.map((p) => `${p.key} | ${p.status} | ${verdict(p).text} | ${p.fields.join(", ")}${p.error ? ` | ${p.error}` : ""}`),
].join("\n");

async function errorMessage(error: unknown): Promise<string> {
  const ctx = (error as { context?: Response }).context;
  try {
    const body = await ctx?.json();
    if (body?.error) return String(body.error);
  } catch { /* corps illisible */ }
  return error instanceof Error ? error.message : String(error);
}

/** Diagnostic des accès à l'API Netskope (RSSI, ?diag=1) : codes HTTP et noms des champs, sans valeurs. */
function NetskopeDiagnostic() {
  const [result, setResult] = useState<DiagResult | null>(null);
  const [running, setRunning] = useState(false);

  const run = async () => {
    setRunning(true);
    const { data, error } = await supabase.functions.invoke("netskope-proxy", { body: { action: "diag" } });
    setRunning(false);
    if (error) {
      toast.error(await errorMessage(error));
      return;
    }
    setResult(data as DiagResult);
  };

  const copy = async () => {
    if (!result) return;
    await navigator.clipboard.writeText(asText(result));
    toast.success("Résultat copié");
  };

  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between gap-3 space-y-0">
        <CardTitle className="text-base flex items-center gap-2">
          <Stethoscope className="w-4 h-4" /> Diagnostic de l'accès Netskope
        </CardTitle>
        <div className="flex gap-2">
          {result && (
            <Button type="button" variant="outline" size="sm" onClick={copy}>
              <Copy className="w-4 h-4 mr-2" /> Copier
            </Button>
          )}
          <Button type="button" size="sm" onClick={run} disabled={running}>
            {running && <Loader2 className="w-4 h-4 mr-2 animate-spin" />}
            Tester l'accès
          </Button>
        </div>
      </CardHeader>
      <CardContent className="space-y-3">
        <p className="text-sm text-muted-foreground">
          Lecture seule : chaque test lit au plus un événement de la dernière heure et n'affiche que les noms des champs, jamais leurs valeurs.
        </p>
        {result && (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Test</TableHead>
                <TableHead>Résultat</TableHead>
                <TableHead>Champs disponibles</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {result.probes.map((p) => {
                const v = verdict(p);
                return (
                  <TableRow key={p.key}>
                    <TableCell className="font-mono text-xs whitespace-nowrap">{p.key}</TableCell>
                    <TableCell className={`text-sm font-medium whitespace-nowrap ${v.tone}`}>{v.text} <span className="text-muted-foreground font-normal">({p.status})</span></TableCell>
                    <TableCell className="text-xs text-muted-foreground break-all">{p.fields.join(", ") || p.error || "—"}</TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}

export default function NetskopePanel() {
  const { role } = useAccess();
  const [params] = useSearchParams();
  const showDiag = role === "rssi" && params.get("diag") === "1";

  return (
    <div className="space-y-6">
      {showDiag && <NetskopeDiagnostic />}
      <div className="flex flex-col items-center justify-center min-h-[40vh] space-y-4 rounded-2xl border-2 border-dashed border-muted-foreground/20 bg-muted/10 p-8 text-center shadow-sm opacity-80">
        <h2 className="text-4xl md:text-5xl font-black text-muted-foreground tracking-tight">🚧 À venir</h2>
        <p className="text-lg text-muted-foreground/70 max-w-md">Le panneau Netskope est encore en cours de développement.</p>
      </div>
    </div>
  );
}
