import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useSearchParams } from "react-router-dom";
import { Calendar, Cloud, Copy, Info, Loader2, Play, Stethoscope, Upload } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { useAccess } from "@/hooks/useAccess";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { AXES, THEMES, dataCoverage, domainList, nsPeriod, periodDays, periodLabel, type DomainData, type NsPeriod, type NsQuery, type NsResult, type TimePrefix, type TimeUnit } from "@/lib/netskope";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { TooltipProvider } from "@/components/ui/tooltip";
import { DomainHeatmap, SummaryTab, ThemeTab, type Scope } from "./NetskopeViews";
import { parseRhFile, type SheetRow } from "@/lib/rhFile";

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


const SELECT_CLASS = "bg-background border border-border text-foreground font-bold text-sm rounded-lg px-3 py-1.5 focus:ring-2 focus:ring-primary outline-none cursor-pointer";

/** Filtre de période, identique à celui des écrans Cortex et Varonis. */
function PeriodFilter({ prefix, setPrefix, value, setValue, unit, setUnit }: {
  readonly prefix: TimePrefix; readonly setPrefix: (v: TimePrefix) => void;
  readonly value: number; readonly setValue: (v: number) => void;
  readonly unit: TimeUnit; readonly setUnit: (v: TimeUnit) => void;
}) {
  return (
    <div className="flex flex-wrap sm:flex-nowrap items-center gap-2 bg-secondary/20 p-2 rounded-xl border border-border">
      <Calendar className="w-4 h-4 text-muted-foreground ml-2" />
      <select aria-label="Type de période" value={prefix} onChange={(e) => setPrefix(e.target.value as TimePrefix)} className={SELECT_CLASS}>
        <option value="last">Dernier(s)</option>
        <option value="this">Ce/Cette</option>
      </select>
      {prefix === "last" && (
        <input aria-label="Nombre" type="number" min="1" value={value} onChange={(e) => setValue(Math.max(1, Number(e.target.value) || 1))}
          className="bg-background border border-border text-foreground font-bold text-sm rounded-lg px-3 py-1.5 w-20 focus:ring-2 focus:ring-primary outline-none" />
      )}
      <select aria-label="Unité" value={unit} onChange={(e) => setUnit(e.target.value as TimeUnit)} className={SELECT_CLASS}>
        <option value="days">{prefix === "this" ? "Jour" : "Jour(s)"}</option>
        <option value="months">Mois</option>
        <option value="years">{prefix === "this" ? "Année" : "Année(s)"}</option>
      </select>
    </div>
  );
}

/** Période affichée en clair, et avertissements : journée en cours non calculée, période avant les premières données. */
function PeriodNotice({ period, coverage }: { readonly period: NsPeriod; readonly coverage: { oldest: string; newest: string } | null }) {
  const days = periodDays(period);
  const today = new Date().toISOString().slice(0, 10);
  let warning: string | null = null;
  if (days === 0 || period.from >= today) warning = "Les chiffres d'une journée sont calculés le lendemain matin (vers 6 h 30) : la journée en cours n'est pas encore disponible. Choisissez « Dernier(s) 1 jour » pour voir hier.";
  else if (coverage && period.from < coverage.oldest) warning = `Les données Netskope commencent le ${periodLabel({ from: coverage.oldest, to: coverage.oldest }).replace(/^le /, "")} : la période choisie n'est couverte qu'en partie, et la comparaison avec la période précédente peut manquer.`;
  return (
    <div className="space-y-2">
      <p className="text-xs text-muted-foreground">
        Période affichée : <span className="font-semibold text-foreground">{periodLabel(period)}</span>{days > 1 && ` (${days} jours)`}, en heure UTC.
        Les évolutions comparent à la période précédente de même durée.
      </p>
      {warning && (
        <p className="flex items-start gap-2 p-3 rounded-xl border border-sky-500/30 bg-sky-500/10 text-sky-600 text-sm">
          <Info className="w-4 h-4 mt-0.5 shrink-0" /> {warning}
        </p>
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
// Comparaison des domaines
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Référentiel RH (RSSI) : e-mail -> domaine, envoyé sous forme d'empreintes
// ---------------------------------------------------------------------------

interface RhStatus { rows: number; importedAt: string | null; domains: string[] }

async function sha256Hex(text: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function RhImport({ onImported }: { readonly onImported: () => void }) {
  const status = useQuery({ queryKey: ["netskope-rh"], queryFn: () => callProxy<RhStatus>({ action: "rh_status" }) });
  const [sheet, setSheet] = useState<SheetRow[] | null>(null);
  const [fileName, setFileName] = useState("");
  const [emailCol, setEmailCol] = useState("");
  const [domainCol, setDomainCol] = useState("");
  const [busy, setBusy] = useState(false);

  const columns = useMemo(() => (sheet?.[0] ? Object.keys(sheet[0]) : []), [sheet]);
  const preview = useMemo(() => {
    if (!sheet || !emailCol || !domainCol) return null;
    const valid = sheet.filter((r) => EMAIL_RE.test(String(r[emailCol] ?? "").trim()) && String(r[domainCol] ?? "").trim());
    return { valid: valid.length, invalid: sheet.length - valid.length, domains: new Set(valid.map((r) => String(r[domainCol]).trim())).size };
  }, [sheet, emailCol, domainCol]);

  const readFile = async (file: File) => {
    try {
      const rows = parseRhFile(file.name, new Uint8Array(await file.arrayBuffer()));
      if (rows.length === 0) throw new Error("vide");
      setSheet(rows);
      setFileName(file.name);
      const cols = rows[0] ? Object.keys(rows[0]) : [];
      setEmailCol(cols.find((c) => /mail/i.test(c)) ?? "");
      setDomainCol(cols.find((c) => /domaine|direction/i.test(c)) ?? "");
    } catch {
      toast.error("Fichier illisible ou vide : attendu un fichier Excel (.xlsx) ou CSV avec une ligne d'en-tête");
    }
  };

  const send = async () => {
    if (!sheet || !emailCol || !domainCol) return;
    setBusy(true);
    try {
      const rows: { h: string; d: string }[] = [];
      for (const r of sheet) {
        const email = String(r[emailCol] ?? "").trim().toLowerCase();
        const d = String(r[domainCol] ?? "").trim().slice(0, 100);
        if (EMAIL_RE.test(email) && d) rows.push({ h: await sha256Hex(email), d });
      }
      const res = await callProxy<{ rows: number; domains: string[] }>({ action: "import_rh", rows });
      toast.success(`Référentiel importé : ${res.rows.toLocaleString("fr-FR")} personnes, ${res.domains.length} domaines`);
      setSheet(null);
      setFileName("");
      status.refetch();
      onImported();
    } catch (e) {
      toast.error((e as Error).message);
    }
    setBusy(false);
  };

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-base flex items-center gap-2"><Upload className="w-4 h-4" /> Référentiel RH (découpage par domaine)</CardTitle>
        <p className="text-sm text-muted-foreground">
          Seules l'empreinte de l'e-mail (calculée dans votre navigateur) et le domaine sont envoyés : aucune adresse ni aucun nom n'est stocké.
          Fichier Excel (.xlsx) ou CSV (séparateur point-virgule, virgule ou tabulation). Le découpage est appliqué au calcul
          suivant, sur les 7 derniers jours puis chaque jour.
        </p>
      </CardHeader>
      <CardContent className="space-y-3">
        <p className="text-sm">
          {status.data?.rows
            ? <>Référentiel en place : <strong>{status.data.rows.toLocaleString("fr-FR")}</strong> personnes, <strong>{status.data.domains.length}</strong> domaines
                {status.data.importedAt && <> — importé le {new Date(status.data.importedAt).toLocaleDateString("fr-FR")}</>}.</>
            : <span className="text-muted-foreground">Aucun référentiel importé.</span>}
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <Input type="file" accept=".xlsx,.xls,.csv,.txt" className="w-80" aria-label="Fichier RH"
            onChange={(e) => { const f = e.target.files?.[0]; if (f) readFile(f); e.target.value = ""; }} />
          {fileName && <span className="text-xs text-muted-foreground">{fileName} · {sheet?.length.toLocaleString("fr-FR")} lignes</span>}
        </div>
        {sheet && (
          <div className="flex flex-wrap items-center gap-2">
            <Select value={emailCol} onValueChange={setEmailCol}>
              <SelectTrigger className="w-56" aria-label="Colonne e-mail"><SelectValue placeholder="Colonne e-mail…" /></SelectTrigger>
              <SelectContent>{columns.map((c) => <SelectItem key={c} value={c}>{c}</SelectItem>)}</SelectContent>
            </Select>
            <Select value={domainCol} onValueChange={setDomainCol}>
              <SelectTrigger className="w-56" aria-label="Colonne domaine"><SelectValue placeholder="Colonne domaine…" /></SelectTrigger>
              <SelectContent>{columns.map((c) => <SelectItem key={c} value={c}>{c}</SelectItem>)}</SelectContent>
            </Select>
            <Button type="button" size="sm" onClick={send} disabled={busy || !preview?.valid}>
              {busy && <Loader2 className="w-4 h-4 mr-2 animate-spin" />}Importer
            </Button>
          </div>
        )}
        {preview && (
          <p className="text-xs text-muted-foreground">
            {preview.valid.toLocaleString("fr-FR")} lignes valides, {preview.domains} domaines
            {preview.invalid > 0 && <>, {preview.invalid.toLocaleString("fr-FR")} lignes ignorées (e-mail ou domaine manquant)</>}.
            L'import remplace le référentiel existant.
          </p>
        )}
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
  const [prefix, setPrefix] = useState<TimePrefix>("last");
  const [count, setCount] = useState(30);
  const [unit, setUnit] = useState<TimeUnit>("days");
  const period = useMemo(() => nsPeriod(prefix, count, unit), [prefix, count, unit]);
  const coverage = useMemo(() => dataCoverage(results), [results]);
  const byKey = useMemo(() => new Map(queries.map((q) => [q.key, q])), [queries]);

  const domainQuery = useQuery({
    queryKey: ["netskope-domains", period.from, period.to],
    queryFn: () => callProxy<DomainData>({ action: "domains", from: period.from, to: period.to }),
    enabled: !!data && results.length > 0 && periodDays(period) > 0,
    staleTime: 10 * 60_000,
  });
  const domains = useMemo(() => domainList(domainQuery.data), [domainQuery.data]);
  const [domainPicked, setDomainPicked] = useState("all");
  const domain = domainPicked === "all" || domains.includes(domainPicked) ? domainPicked : "all";
  const scope: Scope = { domain, data: domainQuery.data };
  const [tab, setTab] = useState("synthese");

  return (
    <TooltipProvider>
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
        <div>
          <h2 className="text-2xl font-black text-foreground flex items-center gap-3"><Cloud className="w-7 h-7 text-primary" /> Usages cloud — Netskope</h2>
          <p className="text-sm text-muted-foreground mt-1">Pilotage des risques liés aux usages cloud et web : Shadow IT, fuites de données, IA générative, culture cyber et couverture des postes. Données agrégées, sans information nominative.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {domains.length > 0 && (
            <Select value={domain} onValueChange={setDomainPicked}>
              <SelectTrigger className="w-56" aria-label="Périmètre"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">Tous les domaines</SelectItem>
                {domains.map((d) => <SelectItem key={d} value={d}>{d}</SelectItem>)}
              </SelectContent>
            </Select>
          )}
          <PeriodFilter prefix={prefix} setPrefix={setPrefix} value={count} setValue={setCount} unit={unit} setUnit={setUnit} />
        </div>
      </div>

      {showDiag && <NetskopeDiagnostic queries={queries} />}

      {isLoading && <p className="text-sm text-muted-foreground flex items-center gap-2"><Loader2 className="w-4 h-4 animate-spin" /> Chargement…</p>}
      {error && <p className="text-sm text-rose-600">{(error as Error).message}</p>}
      {data && results.length === 0 && (
        <Card><CardContent className="p-6 text-sm text-muted-foreground">Aucun calcul Netskope pour le moment. Les indicateurs apparaissent après le premier calcul quotidien (5 h 30 UTC).</CardContent></Card>
      )}

      {data && results.length > 0 && (
        <Tabs value={tab} onValueChange={setTab} className="space-y-4">
          <PeriodNotice period={period} coverage={coverage} />
          <TabsList className="h-auto flex-wrap justify-start">
            <TabsTrigger value="synthese">Synthèse</TabsTrigger>
            {THEMES.map((t) => <TabsTrigger key={t.axis} value={t.axis}>{t.tab}</TabsTrigger>)}
            <TabsTrigger value="domaines">Domaines</TabsTrigger>
          </TabsList>
          <TabsContent value="synthese"><SummaryTab byKey={byKey} results={results} period={period} scope={scope} /></TabsContent>
          {THEMES.map((t) => (
            <TabsContent key={t.axis} value={t.axis}>
              <ThemeTab axis={t.axis} question={AXES.find((a) => a.key === t.axis)?.question ?? ""} queries={queries} results={results} period={period} scope={scope} />
            </TabsContent>
          ))}
          <TabsContent value="domaines" className="space-y-4">
            {domainQuery.data && domains.length > 0
              ? <DomainHeatmap data={domainQuery.data} byKey={byKey} onPick={(d) => { setDomainPicked(d); setTab("synthese"); }} />
              : <Card><CardContent className="p-6 text-sm text-muted-foreground">Pas de chiffres par domaine sur cette période. Ils apparaissent après l'import de la base RH et le calcul suivant.</CardContent></Card>}
            {role === "rssi" && <RhImport onImported={() => domainQuery.refetch()} />}
          </TabsContent>
        </Tabs>
      )}
      {role === "rssi" && data && results.length === 0 && <RhImport onImported={() => domainQuery.refetch()} />}
    </div>
    </TooltipProvider>
  );
}
