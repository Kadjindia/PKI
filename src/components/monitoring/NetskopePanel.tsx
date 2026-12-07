import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useSearchParams } from "react-router-dom";
import { ArrowDownRight, ArrowUpRight, Cloud, Copy, Loader2, Minus, Play, Stethoscope } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { useAccess } from "@/hooks/useAccess";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import {
  AXES, COMEX, abandonRate, availableMonths, displayLabel, formatValue, indicator, share, trend,
  type Indicator, type NsQuery, type NsResult,
} from "@/lib/netskope";

// ---------------------------------------------------------------------------
// Accès à la fonction netskope-proxy
// ---------------------------------------------------------------------------

async function errorMessage(error: unknown): Promise<string> {
  const ctx = (error as { context?: Response }).context;
  try {
    const body = await ctx?.json();
    if (body?.error) return String(body.error);
  } catch { /* corps illisible */ }
  return error instanceof Error ? error.message : String(error);
}

async function callProxy<T>(body: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.functions.invoke("netskope-proxy", { body });
  if (error) throw new Error(await errorMessage(error));
  return data as T;
}

const formatMonth = (m: string) => new Date(`${m}-01T00:00:00Z`).toLocaleDateString("fr-FR", { month: "long", year: "numeric", timeZone: "UTC" });

// ---------------------------------------------------------------------------
// Affichage d'un indicateur
// ---------------------------------------------------------------------------

function Trend({ value, previous, goodWhenUp }: { readonly value: number; readonly previous: number | null; readonly goodWhenUp?: boolean | null }) {
  const t = trend(value, previous);
  if (t === null) return <span className="text-xs text-muted-foreground">pas de mois précédent</span>;
  let tone = "text-muted-foreground";
  if (goodWhenUp != null && t !== 0) tone = (t > 0) === goodWhenUp ? "text-emerald-600" : "text-rose-600";
  let Icon = Minus;
  if (t > 0) Icon = ArrowUpRight;
  else if (t < 0) Icon = ArrowDownRight;
  return <span className={`text-xs inline-flex items-center gap-0.5 ${tone}`}><Icon className="w-3 h-3" />{t > 0 ? "+" : ""}{t} % vs mois précédent</span>;
}

function Unavailable({ ind }: { readonly ind: Exclude<Indicator, { state: "ok" }> }) {
  if (ind.state === "missing") return <p className="text-sm text-muted-foreground">Pas encore de données pour ce mois.</p>;
  let reason = "erreur de la source";
  if (ind.httpStatus === 401 || ind.httpStatus === 403) reason = "droit manquant sur le compte de service Netskope";
  else if (ind.httpStatus === 404) reason = "source absente de ce tenant";
  else if (ind.httpStatus === 0) reason = "Netskope injoignable";
  return <p className="text-sm text-amber-600">Source indisponible : {reason}{ind.httpStatus ? ` (${ind.httpStatus})` : ""}.</p>;
}

function ComexCard({ def, query, results, month }: {
  readonly def: (typeof COMEX)[number]; readonly query: NsQuery | undefined; readonly results: NsResult[]; readonly month: string;
}) {
  const ind: Indicator = query ? indicator(query, results, month) : { state: "missing" };
  let main: React.ReactNode = "—";
  let sub: React.ReactNode = <span className="text-xs text-muted-foreground">source indisponible</span>;
  if (ind.state === "ok") {
    if (def.kind === "abandon") {
      const now = abandonRate(ind.top);
      main = now === null ? "—" : `${now.toLocaleString("fr-FR")} %`;
      const warned = ind.top?.find((t) => t.label === "useralert")?.value ?? 0;
      sub = <span className="text-xs text-muted-foreground">sur {formatValue(warned)} avertissements</span>;
    } else if (def.kind === "share") {
      const now = share(ind.top, def.pattern);
      main = now === null ? "—" : `${now} %`;
      sub = <span className="text-xs text-muted-foreground">sur {formatValue(ind.value)} au total</span>;
    } else {
      main = formatValue(ind.value, query?.display.unit);
      sub = <Trend value={ind.value} previous={ind.previous} goodWhenUp={def.goodWhenUp} />;
    }
  }
  return (
    <Card className="shadow-sm">
      <CardContent className="p-4 space-y-1">
        <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{def.title}</p>
        <p className="text-2xl font-bold text-foreground">{main}</p>
        <div className="min-h-4">{sub}</div>
        <p className="text-[11px] text-muted-foreground">{def.hint} · cible : {def.target}</p>
      </CardContent>
    </Card>
  );
}

function QueryFigure({ query, results, month }: { readonly query: NsQuery; readonly results: NsResult[]; readonly month: string }) {
  const ind = indicator(query, results, month);
  const unqualified = query.key === "dlp_incident_verdicts" && ind.state === "ok" && !!ind.top?.length
    && ind.top.every((t) => t.label === "new");
  return (
    <div className="rounded-lg border border-border p-4 space-y-2">
      <p className="text-sm font-semibold text-foreground">{query.label}</p>
      {ind.state !== "ok" && <Unavailable ind={ind} />}
      {ind.state === "ok" && !ind.top && (
        <div className="flex items-baseline gap-3">
          <span className="text-xl font-bold">{formatValue(ind.value, query.display.unit)}</span>
          <Trend value={ind.value} previous={ind.previous} />
        </div>
      )}
      {ind.state === "ok" && ind.top && (
        ind.top.length === 0 ? <p className="text-sm text-muted-foreground">Aucun élément sur la période.</p> : (
          <ul className="space-y-1">
            {ind.top.slice(0, 10).map((t) => (
              <li key={t.label} className="flex justify-between gap-3 text-sm">
                <span className="truncate">{displayLabel(query.display.label, t.label)}</span>
                <span className="font-medium tabular-nums">{formatValue(t.value, query.display.unit)}</span>
              </li>
            ))}
            <li className="flex justify-between gap-3 border-t border-border pt-1 text-xs text-muted-foreground">
              <span>Total</span>
              <span className="flex items-center gap-2 tabular-nums">{formatValue(ind.value, query.display.unit)} <Trend value={ind.value} previous={ind.previous} /></span>
            </li>
          </ul>
        )
      )}
      {unqualified && (
        <p className="text-xs text-amber-600">Incidents non qualifiés dans Netskope : taux de faux positifs non calculable.</p>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Diagnostic (RSSI, ?diag=1)
// ---------------------------------------------------------------------------

interface ProbeResult { key: string; status: number; results: number; fields: string[]; error: string | null }
interface DiagResult { tenant: string; at: string; probes: ProbeResult[] }

const verdict = (p: ProbeResult) => {
  if (p.status === 0) return { text: "Injoignable", tone: "text-rose-600" };
  if (p.status === 401 || p.status === 403) return { text: "Droit manquant", tone: "text-amber-600" };
  if (p.status === 404) return { text: "Inexistant", tone: "text-muted-foreground" };
  if (p.status >= 200 && p.status < 300) return { text: p.results > 0 ? "OK" : "OK, vide", tone: "text-emerald-600" };
  return { text: `Erreur ${p.status}`, tone: "text-rose-600" };
};

const diagText = (d: DiagResult) => [
  `Diagnostic Netskope ${d.at}`,
  ...d.probes.map((p) => `${p.key} | ${p.status} | ${verdict(p).text} | ${p.fields.join(", ")}${p.error ? ` | ${p.error}` : ""}`),
].join("\n");

async function copyText(text: string) {
  await navigator.clipboard.writeText(text);
  toast.success("Copié");
}

function NetskopeDiagnostic({ queries }: { readonly queries: NsQuery[] }) {
  const [result, setResult] = useState<DiagResult | null>(null);
  const [running, setRunning] = useState(false);
  const [tryKey, setTryKey] = useState("");
  const [hours, setHours] = useState("24");
  const [tryResult, setTryResult] = useState<unknown>(null);
  const [trying, setTrying] = useState(false);

  const run = async () => {
    setRunning(true);
    try { setResult(await callProxy<DiagResult>({ action: "diag" })); } catch (e) { toast.error((e as Error).message); }
    setRunning(false);
  };
  const runTry = async () => {
    if (!tryKey) return;
    setTrying(true);
    try { setTryResult(await callProxy({ action: "try", key: tryKey, hours: Number(hours) })); } catch (e) { toast.error((e as Error).message); }
    setTrying(false);
  };

  return (
    <Card>
      <CardHeader className="flex flex-row items-center justify-between gap-3 space-y-0">
        <CardTitle className="text-base flex items-center gap-2"><Stethoscope className="w-4 h-4" /> Diagnostic de l'accès Netskope</CardTitle>
        <div className="flex gap-2">
          {result && <Button type="button" variant="outline" size="sm" onClick={() => copyText(diagText(result))}><Copy className="w-4 h-4 mr-2" /> Copier</Button>}
          <Button type="button" size="sm" onClick={run} disabled={running}>{running && <Loader2 className="w-4 h-4 mr-2 animate-spin" />}Tester l'accès</Button>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        <p className="text-sm text-muted-foreground">Lecture seule. Le test d'accès n'affiche que les noms des champs, jamais leurs valeurs.</p>
        {result && (
          <Table>
            <TableHeader><TableRow><TableHead>Test</TableHead><TableHead>Résultat</TableHead><TableHead>Champs disponibles</TableHead></TableRow></TableHeader>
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

        <div className="border-t border-border pt-4 space-y-3">
          <p className="text-sm font-semibold">Essayer une requête du catalogue</p>
          <p className="text-xs text-muted-foreground">Exécute la requête telle qu'elle est réglée dans la table netskope_queries, sans rien enregistrer. Le résultat peut contenir des valeurs : il ne s'affiche qu'ici.</p>
          <div className="flex flex-wrap gap-2 items-center">
            <Select value={tryKey} onValueChange={setTryKey}>
              <SelectTrigger className="w-72" aria-label="Requête à essayer"><SelectValue placeholder="Requête…" /></SelectTrigger>
              <SelectContent>{queries.map((q) => <SelectItem key={q.key} value={q.key}>{q.key}</SelectItem>)}</SelectContent>
            </Select>
            <Input className="w-24" type="number" min={1} max={744} value={hours} onChange={(e) => setHours(e.target.value)} aria-label="Heures" />
            <span className="text-xs text-muted-foreground">heures</span>
            <Button type="button" size="sm" variant="outline" onClick={runTry} disabled={!tryKey || trying}>
              {trying ? <Loader2 className="w-4 h-4 mr-2 animate-spin" /> : <Play className="w-4 h-4 mr-2" />}Essayer
            </Button>
            {tryResult !== null && <Button type="button" size="sm" variant="ghost" onClick={() => copyText(JSON.stringify(tryResult, null, 2))}><Copy className="w-4 h-4 mr-2" />Copier</Button>}
          </div>
          {tryResult !== null && <pre className="max-h-80 overflow-auto rounded-md bg-muted p-3 text-xs">{JSON.stringify(tryResult, null, 2)}</pre>}
        </div>
      </CardContent>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Panneau
// ---------------------------------------------------------------------------

interface History { queries: NsQuery[]; results: NsResult[] }

export default function NetskopePanel() {
  const { role } = useAccess();
  const [params] = useSearchParams();
  const showDiag = role === "rssi" && params.get("diag") === "1";

  const { data, error, isLoading } = useQuery({
    queryKey: ["netskope-history"],
    queryFn: () => callProxy<History>({ action: "history" }),
    staleTime: 10 * 60_000,
  });

  const queries = useMemo(() => (data?.queries ?? []).filter((q) => q.enabled), [data]);
  const results = useMemo(() => data?.results ?? [], [data]);
  const months = useMemo(() => availableMonths(results), [results]);
  const [picked, setPicked] = useState<string | null>(null);
  const month = picked ?? months[0] ?? new Date().toISOString().slice(0, 7);
  const byKey = useMemo(() => new Map(queries.map((q) => [q.key, q])), [queries]);

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
        <div>
          <h2 className="text-2xl font-black text-foreground flex items-center gap-3"><Cloud className="w-7 h-7 text-primary" /> Usages cloud — Netskope</h2>
          <p className="text-sm text-muted-foreground mt-1">Pilotage des risques liés aux usages cloud et web : Shadow IT, fuites de données, IA générative, culture cyber et couverture des postes. Données agrégées, sans information nominative.</p>
        </div>
        {months.length > 0 && (
          <Select value={month} onValueChange={setPicked}>
            <SelectTrigger className="w-48" aria-label="Mois"><SelectValue /></SelectTrigger>
            <SelectContent>{months.map((m) => <SelectItem key={m} value={m}>{formatMonth(m)}</SelectItem>)}</SelectContent>
          </Select>
        )}
      </div>

      {showDiag && <NetskopeDiagnostic queries={queries} />}

      {isLoading && <p className="text-sm text-muted-foreground flex items-center gap-2"><Loader2 className="w-4 h-4 animate-spin" /> Chargement…</p>}
      {error && <p className="text-sm text-rose-600">{(error as Error).message}</p>}
      {data && results.length === 0 && (
        <Card><CardContent className="p-6 text-sm text-muted-foreground">Aucun calcul Netskope pour le moment. Les indicateurs apparaissent après le premier calcul quotidien (5 h 30 UTC).</CardContent></Card>
      )}

      {data && results.length > 0 && (
        <>
          <div className="grid grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 gap-4">
            {COMEX.map((def) => <ComexCard key={def.key} def={def} query={byKey.get(def.key)} results={results} month={month} />)}
          </div>
          {AXES.map((axis) => {
            const own = queries.filter((q) => q.axis === axis.key);
            if (own.length === 0) return null;
            return (
              <Card key={axis.key}>
                <CardHeader className="pb-3">
                  <CardTitle className="text-base">{axis.title}</CardTitle>
                  <p className="text-sm text-muted-foreground">{axis.question}</p>
                </CardHeader>
                <CardContent className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
                  {own.map((q) => <QueryFigure key={q.key} query={q} results={results} month={month} />)}
                </CardContent>
              </Card>
            );
          })}
        </>
      )}
    </div>
  );
}
