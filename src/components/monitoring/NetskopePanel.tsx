import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useSearchParams } from "react-router-dom";
import { ArrowDownRight, ArrowUpRight, Cloud, Copy, Loader2, Minus, Play, Stethoscope, Upload, Users } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { useAccess } from "@/hooks/useAccess";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import {
  AXES, COMEX, UNMATCHED, abandonRate, availableMonths, displayLabel, domainIndicator, domainList, domainUsers,
  formatValue, indicator, monthFigure, newLabels, perHundred, previousMonth, share, trend,
  type DomainData, type Indicator, type NsQuery, type NsResult,
} from "@/lib/netskope";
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

/** Périmètre affiché : tous les domaines (« all ») ou un domaine du référentiel RH. */
interface Scope { domain: string; data: DomainData | undefined }

function scopedIndicator(query: NsQuery, results: NsResult[], month: string, scope: Scope): Indicator {
  return scope.domain === "all" ? indicator(query, results, month) : domainIndicator(scope.data, query.key, scope.domain);
}

function Unavailable({ ind, scoped }: { readonly ind: Exclude<Indicator, { state: "ok" }>; readonly scoped?: boolean }) {
  if (ind.state === "missing") {
    return <p className="text-sm text-muted-foreground">{scoped ? "Pas de données pour ce domaine (ou indicateur non découpé par domaine)." : "Pas encore de données pour ce mois."}</p>;
  }
  let reason = "erreur de la source";
  if (ind.httpStatus === 401 || ind.httpStatus === 403) reason = "droit manquant sur le compte de service Netskope";
  else if (ind.httpStatus === 404) reason = "source absente de ce tenant";
  else if (ind.httpStatus === 0) reason = "Netskope injoignable";
  return <p className="text-sm text-amber-600">Source indisponible : {reason}{ind.httpStatus ? ` (${ind.httpStatus})` : ""}.</p>;
}

function ComexCard({ def, query, results, month, scope }: {
  readonly def: (typeof COMEX)[number]; readonly query: NsQuery | undefined; readonly results: NsResult[]; readonly month: string; readonly scope: Scope;
}) {
  const ind: Indicator = query ? scopedIndicator(query, results, month, scope) : { state: "missing" };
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

function QueryFigure({ query, results, month, scope }: { readonly query: NsQuery; readonly results: NsResult[]; readonly month: string; readonly scope: Scope }) {
  const ind = scopedIndicator(query, results, month, scope);
  // Nouvelles applications à risque : présentes ce mois, absentes le mois précédent
  let fresh: string[] | null = null;
  if (query.key === "shadow_risky_apps" && ind.state === "ok") {
    const before = scope.domain === "all"
      ? monthFigure(query, results, previousMonth(month))?.top ?? null
      : scope.data?.figures[scope.data.previous]?.[query.key]?.[scope.domain]?.top ?? null;
    fresh = before ? newLabels(ind.top, before) : null;
  }
  return (
    <div className="rounded-lg border border-border p-4 space-y-2">
      <p className="text-sm font-semibold text-foreground">{query.label}</p>
      {ind.state !== "ok" && <Unavailable ind={ind} scoped={scope.domain !== "all"} />}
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
      {query.key === "shadow_risky_apps" && ind.state === "ok" && (
        <div className="border-t border-border pt-2 text-xs">
          {fresh === null && <span className="text-muted-foreground">Nouvelles applications à risque : pas de mois précédent pour comparer.</span>}
          {fresh !== null && fresh.length === 0 && <span className="text-muted-foreground">Aucune nouvelle application à risque ce mois.</span>}
          {fresh !== null && fresh.length > 0 && (
            <>
              <span className="font-semibold text-amber-600">{fresh.length} nouvelle{fresh.length > 1 ? "s" : ""} application{fresh.length > 1 ? "s" : ""} à risque ce mois</span>
              <span className="text-muted-foreground"> : {fresh.slice(0, 10).join(", ")}{fresh.length > 10 ? "…" : ""}</span>
            </>
          )}
        </div>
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

const DOMAIN_COLUMNS = [
  { key: "shadow_risky_volume", title: "Shadow IT à risque", per100: true },
  { key: "dlp_alerts", title: "Alertes DLP", per100: true },
  { key: "compromised_credentials", title: "Identifiants compromis", per100: false },
  { key: "genai_users", title: "Activités IA générative", per100: true },
  { key: "coaching_decisions", title: "Abandon après avertissement", per100: false, abandon: true },
] as const;

function DomainTable({ data, byKey, onPick }: {
  readonly data: DomainData; readonly byKey: Map<string, NsQuery>; readonly onPick: (d: string) => void;
}) {
  const domains = domainList(data);
  const cols = DOMAIN_COLUMNS.filter((c) => byKey.has(c.key));
  const fig = (key: string, d: string) => data.figures[data.month]?.[key]?.[d];
  // Tri : Shadow IT à risque pour 100 utilisateurs, du plus exposé au moins exposé
  const score = (d: string) => perHundred(fig("shadow_risky_volume", d)?.value ?? 0, domainUsers(data, d)) ?? -1;
  const sorted = [...domains].sort((a, b) => (a === UNMATCHED ? 1 : b === UNMATCHED ? -1 : score(b) - score(a)));

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-base flex items-center gap-2"><Users className="w-4 h-4" /> Comparaison des domaines</CardTitle>
        <p className="text-sm text-muted-foreground">
          Totaux du mois par domaine, et rapportés à 100 utilisateurs actifs pour comparer des domaines de tailles différentes.
          {data.matchRate !== null && <> {Math.round(data.matchRate * 100)} % de l'activité est rattachée à un domaine du référentiel RH.</>}
        </p>
      </CardHeader>
      <CardContent className="overflow-x-auto">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Domaine</TableHead>
              <TableHead className="text-right">Utilisateurs actifs</TableHead>
              {cols.map((c) => <TableHead key={c.key} className="text-right">{c.title}{c.per100 && <span className="block text-[11px] font-normal">total · pour 100</span>}</TableHead>)}
            </TableRow>
          </TableHeader>
          <TableBody>
            {sorted.map((d) => {
              const users = domainUsers(data, d);
              return (
                <TableRow key={d} className="cursor-pointer" onClick={() => onPick(d)}>
                  <TableCell className={`font-medium ${d === UNMATCHED ? "text-muted-foreground italic" : ""}`}>{d}</TableCell>
                  <TableCell className="text-right tabular-nums">{users.toLocaleString("fr-FR")}</TableCell>
                  {cols.map((c) => {
                    const f = fig(c.key, d);
                    if (!f) return <TableCell key={c.key} className="text-right text-muted-foreground">—</TableCell>;
                    if ("abandon" in c) {
                      const a = abandonRate(f.top);
                      return <TableCell key={c.key} className="text-right tabular-nums">{a === null ? "—" : `${a.toLocaleString("fr-FR")} %`}</TableCell>;
                    }
                    const unit = byKey.get(c.key)?.display.unit;
                    const p = c.per100 ? perHundred(f.value, users) : null;
                    return (
                      <TableCell key={c.key} className="text-right tabular-nums whitespace-nowrap">
                        {formatValue(f.value, unit)}
                        {p !== null && <span className="text-muted-foreground"> · {formatValue(p, unit)}</span>}
                      </TableCell>
                    );
                  })}
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
        <p className="text-[11px] text-muted-foreground mt-2">Cliquez sur un domaine pour afficher tout le tableau de bord sur ce périmètre.</p>
      </CardContent>
    </Card>
  );
}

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
  const months = useMemo(() => availableMonths(results), [results]);
  const [picked, setPicked] = useState<string | null>(null);
  const month = picked ?? months[0] ?? new Date().toISOString().slice(0, 7);
  const byKey = useMemo(() => new Map(queries.map((q) => [q.key, q])), [queries]);

  const domainQuery = useQuery({
    queryKey: ["netskope-domains", month],
    queryFn: () => callProxy<DomainData>({ action: "domains", month }),
    enabled: !!data && results.length > 0,
    staleTime: 10 * 60_000,
  });
  const domains = useMemo(() => domainList(domainQuery.data), [domainQuery.data]);
  const [domainPicked, setDomainPicked] = useState("all");
  const domain = domainPicked === "all" || domains.includes(domainPicked) ? domainPicked : "all";
  const scope: Scope = { domain, data: domainQuery.data };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
        <div>
          <h2 className="text-2xl font-black text-foreground flex items-center gap-3"><Cloud className="w-7 h-7 text-primary" /> Usages cloud — Netskope</h2>
          <p className="text-sm text-muted-foreground mt-1">Pilotage des risques liés aux usages cloud et web : Shadow IT, fuites de données, IA générative, culture cyber et couverture des postes. Données agrégées, sans information nominative.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {domains.length > 0 && (
            <Select value={domain} onValueChange={setDomainPicked}>
              <SelectTrigger className="w-56" aria-label="Périmètre"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">Tous les domaines</SelectItem>
                {domains.map((d) => <SelectItem key={d} value={d}>{d}</SelectItem>)}
              </SelectContent>
            </Select>
          )}
          {months.length > 0 && (
            <Select value={month} onValueChange={setPicked}>
              <SelectTrigger className="w-48" aria-label="Mois"><SelectValue /></SelectTrigger>
              <SelectContent>{months.map((m) => <SelectItem key={m} value={m}>{formatMonth(m)}</SelectItem>)}</SelectContent>
            </Select>
          )}
        </div>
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
            {COMEX.map((def) => <ComexCard key={def.key} def={def} query={byKey.get(def.key)} results={results} month={month} scope={scope} />)}
          </div>
          {domain === "all" && domainQuery.data && domains.length > 0 && (
            <DomainTable data={domainQuery.data} byKey={byKey} onPick={setDomainPicked} />
          )}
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
                  {own.map((q) => <QueryFigure key={q.key} query={q} results={results} month={month} scope={scope} />)}
                </CardContent>
              </Card>
            );
          })}
        </>
      )}

      {role === "rssi" && <RhImport onImported={() => domainQuery.refetch()} />}
    </div>
  );
}
