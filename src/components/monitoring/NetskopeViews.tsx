// Netskope : vues de l'écran par thèmes (synthèse, thèmes, domaines) et petits graphiques.
// Les graphiques sont en une seule teinte (--viz-*) ; le vert, l'orange et le rouge ne
// servent qu'à l'état d'un indicateur, toujours avec une icône et un mot.

import { ResponsiveContainer, BarChart, Bar, Cell, XAxis, YAxis, CartesianGrid, Tooltip as RechartsTooltip, LabelList } from "recharts";
import { AlertOctagon, AlertTriangle, CheckCircle2, Info, Minus, Users } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import {
  ATTENTION_HELP, COMEX, COMEX_HELP, DOMAIN_HELP, HERO, QUERY_HELP, STACKS, UNMATCHED,
  abandonRate, attentionPoints, comexStatus, comexValue, dailySeries, displayLabel, domainIndicator, domainList, domainUsers,
  evolutionText, formOf, formatValue, heroValue, indicator, monthFigure, newLabels, perHundred, previousMonth, samePeriodBefore,
  type ComexDef, type DomainData, type Indicator, type Level, type NsAxis, type NsQuery, type NsResult, type Status, type TopEntry,
} from "@/lib/netskope";

// ---------------------------------------------------------------------------
// Périmètre et chiffres
// ---------------------------------------------------------------------------

/** Périmètre affiché : tous les domaines (« all ») ou un domaine du référentiel RH. */
export interface Scope { domain: string; data: DomainData | undefined }
type Fig = { value: number; top: TopEntry[] | null };

function scopedIndicator(query: NsQuery, results: NsResult[], month: string, scope: Scope): Indicator {
  return scope.domain === "all" ? indicator(query, results, month) : domainIndicator(scope.data, query.key, scope.domain);
}

/** Chiffre du mois et du mois précédent (mêmes jours pour un mois commencé), sur le périmètre. */
function figures(query: NsQuery, results: NsResult[], month: string, scope: Scope): { now: Fig | null; prev: Fig | null } {
  if (scope.domain !== "all") {
    const d = scope.data;
    return { now: d?.figures[d.month]?.[query.key]?.[scope.domain] ?? null, prev: d?.figures[d.previous]?.[query.key]?.[scope.domain] ?? null };
  }
  const own = results.filter((r) => r.query_key === query.key);
  return { now: monthFigure(query, own, month), prev: monthFigure(query, samePeriodBefore(query, own, month), previousMonth(month)) };
}

const shortMonth = (m: string) => new Date(`${m}-01T00:00:00Z`).toLocaleDateString("fr-FR", { month: "short", timeZone: "UTC" });
const formatDay = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString("fr-FR", { day: "numeric", month: "long", timeZone: "UTC" });

/** Six derniers mois jusqu'au mois affiché (inclus), du plus ancien au plus récent. */
function lastMonths(month: string, n = 6): string[] {
  const out = [month];
  while (out.length < n) out.unshift(previousMonth(out[0]));
  return out;
}

// ---------------------------------------------------------------------------
// Éléments communs
// ---------------------------------------------------------------------------

const TOOLTIP_STYLE = {
  contentStyle: { background: "hsl(var(--popover))", border: "1px solid hsl(var(--border))", borderRadius: 8, fontSize: 12 },
  labelStyle: { color: "hsl(var(--popover-foreground))", fontWeight: 700 },
  itemStyle: { color: "hsl(var(--popover-foreground))" },
  cursor: { fill: "hsl(var(--muted) / 0.5)" },
};
const AXIS_TICK = { fill: "hsl(var(--muted-foreground))", fontSize: 11 };

/** Icône « i » : explication de l'indicateur au survol (ou au focus clavier). */
export function Help({ text, title }: { readonly text: string | undefined; readonly title: string }) {
  if (!text) return null;
  return (
    <Tooltip delayDuration={150}>
      <TooltipTrigger asChild>
        <button type="button" aria-label={`Explication : ${title}`} className="inline-flex text-muted-foreground hover:text-foreground focus-visible:text-foreground">
          <Info className="w-3.5 h-3.5" />
        </button>
      </TooltipTrigger>
      <TooltipContent className="max-w-xs text-xs leading-relaxed">
        <p className="font-semibold mb-1">{title}</p>
        <p>{text}</p>
      </TooltipContent>
    </Tooltip>
  );
}

const LEVEL_STYLE: Record<Level, { color: string; icon: typeof Info }> = {
  good: { color: "var(--status-good)", icon: CheckCircle2 },
  warn: { color: "var(--status-warn)", icon: AlertTriangle },
  crit: { color: "var(--status-crit)", icon: AlertOctagon },
  info: { color: "hsl(var(--muted-foreground))", icon: Minus },
};

export function StatusPill({ status, label }: { readonly status: Status | { level: Level; text: string }; readonly label?: string }) {
  const s = LEVEL_STYLE[status.level];
  return (
    <span className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold whitespace-nowrap"
      style={{ color: s.color, background: `color-mix(in srgb, ${s.color} 14%, transparent)` }}>
      <s.icon className="w-3 h-3" />{label ?? status.text}
    </span>
  );
}

function Unavailable({ ind, scoped }: { readonly ind: Exclude<Indicator, { state: "ok" }>; readonly scoped?: boolean }) {
  if (ind.state === "missing") {
    return <p className="text-sm text-muted-foreground">{scoped ? "Pas de données pour ce domaine (ou indicateur non découpé par domaine)." : "Pas encore de données pour ce mois."}</p>;
  }
  let reason = "erreur de la source";
  if (ind.httpStatus === 401 || ind.httpStatus === 403) reason = "droit manquant sur le compte de service Netskope";
  else if (ind.httpStatus === 404) reason = "source absente de ce tenant";
  else if (ind.httpStatus === 0) reason = "Netskope injoignable";
  return <p className="text-sm" style={{ color: "var(--status-warn)" }}>Source indisponible : {reason}{ind.httpStatus ? ` (${ind.httpStatus})` : ""}.</p>;
}

// ---------------------------------------------------------------------------
// Graphiques
// ---------------------------------------------------------------------------

/**
 * Colonnes par mois (cartes de synthèse) : le mois affiché en plus foncé, chiffre au survol.
 * Un mois en cours, incomplet, est dessiné en clair pour ne pas le lire comme une baisse.
 */
function MonthColumns({ points, format, title, partial }: {
  readonly points: { month: string; value: number | null }[]; readonly format: (n: number) => string; readonly title: string; readonly partial: boolean;
}) {
  const known = points.filter((p) => p.value !== null);
  const data = known.map((p, i) => ({ label: shortMonth(p.month), value: p.value ?? 0, missing: false, last: i === known.length - 1 }));
  if (data.length < 2) return null;
  
  return (
    <div className="h-24 w-full max-w-[220px]" role="img" aria-label={`${title} : évolution sur ${points.length} mois`}>
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} margin={{ top: 16, right: 0, left: 0, bottom: 0 }} barCategoryGap={3} maxBarSize={28}>
          <XAxis dataKey="label" tick={AXIS_TICK} tickLine={false} axisLine={false} interval={0} />
          <YAxis hide domain={[0, "auto"]} />
          <RechartsTooltip {...TOOLTIP_STYLE} formatter={(v, _n, item) => [`${format(Number(v))}${item?.payload?.last && partial ? " (mois en cours)" : ""}`, title]} />
          <Bar dataKey="value" radius={[4, 4, 0, 0]} isAnimationActive={false}>
            {data.map((d) => <Cell key={d.label} fill={d.last ? "var(--viz-strong)" : "var(--viz-1)"} fillOpacity={d.last && partial ? 0.4 : 1} />)}
            <LabelList dataKey="value" position="top" content={({ x, y, width, index, value }) => (index === data.length - 1 && !data[index].missing ? (
              <text x={Number(x) + Number(width) / 2} y={Number(y) - 4} textAnchor="middle" fontSize={11} fontWeight={600} fill="hsl(var(--foreground))">{format(Number(value))}</text>
            ) : null)} />
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

/** Histogramme jour par jour : le jour le plus haut est mis en avant et chiffré. */
function DayColumns({ points, format, title }: { readonly points: { day: string; value: number }[]; readonly format: (n: number) => string; readonly title: string }) {
  const peak = points.reduce((m, p, i, a) => (p.value > a[m].value ? i : m), 0);
  const data = points.map((p) => ({ ...p, label: String(Number(p.day.slice(8, 10))) }));
  return (
    <div className="h-64" role="img" aria-label={`${title} : chiffre de chaque jour du mois`}>
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} margin={{ top: 20, right: 4, left: 4, bottom: 0 }} barCategoryGap={2}>
          <CartesianGrid vertical={false} stroke="hsl(var(--border))" />
          <XAxis dataKey="label" tick={AXIS_TICK} tickLine={false} axisLine={{ stroke: "hsl(var(--border))" }} interval="preserveStartEnd" minTickGap={8} />
          <YAxis tick={AXIS_TICK} tickLine={false} axisLine={false} width={64} tickFormatter={(v) => (Number(v) === 0 ? "0" : format(Number(v)))} />
          <RechartsTooltip {...TOOLTIP_STYLE} labelFormatter={(_, p) => (p?.[0] ? formatDay(String(p[0].payload.day)) : "")} formatter={(v) => [format(Number(v)), title]} />
          <Bar dataKey="value" radius={[4, 4, 0, 0]} isAnimationActive={false}>
            {data.map((d, i) => <Cell key={d.day} fill={i === peak ? "var(--viz-strong)" : "var(--viz-1)"} />)}
            <LabelList dataKey="value" position="top" content={({ x, y, width, index, value }) => (index === peak ? (
              <text x={Number(x) + Number(width) / 2} y={Number(y) - 5} textAnchor="middle" fontSize={11} fontWeight={600} fill="hsl(var(--foreground))">{format(Number(value))}</text>
            ) : null)} />
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

/** Classement en barres horizontales : libellé, barre, valeur. */
function RankBars({ top, field, unit, fresh, limit = 8 }: { readonly top: TopEntry[]; readonly field?: string; readonly unit?: string; readonly fresh?: Set<string>; readonly limit?: number }) {
  const shown = top.slice(0, limit);
  const max = Math.max(...shown.map((t) => t.value), 1);
  return (
    <ul className="space-y-2.5">
      {shown.map((t) => (
        <li key={t.label} className="grid grid-cols-[minmax(0,9rem)_1fr] items-center gap-3 text-sm">
          <span className="truncate" title={displayLabel(field, t.label)}>
            {displayLabel(field, t.label)}
            {fresh?.has(t.label) && <span className="ml-1.5 text-[10px] font-semibold uppercase" style={{ color: "var(--status-warn)" }}>nouveau</span>}
          </span>
          <span className="flex items-center gap-2 min-w-0">
            <span className="h-4 rounded" style={{ width: `${Math.max(2, (t.value / max) * 80)}%`, background: "var(--viz-1)" }} />
            <span className="font-semibold tabular-nums whitespace-nowrap">{formatValue(t.value, unit)}</span>
          </span>
        </li>
      ))}
      {top.length > limit && <li className="text-xs text-muted-foreground">+ {top.length - limit} autres</li>}
    </ul>
  );
}

/** Répartition en barre 100 % : la part « bonne » d'abord, en foncé. */
function StackBar({ top, pattern, field }: { readonly top: TopEntry[]; readonly pattern: RegExp; readonly field?: string }) {
  const total = top.reduce((s, t) => s + t.value, 0);
  if (total === 0) return <p className="text-sm text-muted-foreground">Aucune activité sur la période.</p>;
  const ordered = [...top.filter((t) => pattern.test(t.label)), ...top.filter((t) => !pattern.test(t.label))];
  const fills = ["var(--viz-strong)", "var(--viz-soft)", "hsl(var(--muted))"];
  const pct = (v: number) => Math.round((v / total) * 1000) / 10;
  const main = pct(ordered.filter((t) => pattern.test(t.label)).reduce((s, t) => s + t.value, 0));
  return (
    <div className="space-y-2">
      <p className="text-3xl font-bold">{main.toLocaleString("fr-FR")} %</p>
      <div className="flex h-5 w-full gap-0.5 overflow-hidden rounded">
        {ordered.map((t, i) => <div key={t.label} title={`${displayLabel(field, t.label)} : ${pct(t.value).toLocaleString("fr-FR")} %`} style={{ width: `${pct(t.value)}%`, background: fills[Math.min(i, 2)] }} />)}
      </div>
      <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
        {ordered.map((t, i) => (
          <li key={t.label} className="flex items-center gap-1.5">
            <span className="inline-block w-2.5 h-2.5 rounded-sm border border-border" style={{ background: fills[Math.min(i, 2)] }} />
            {displayLabel(field, t.label)} {pct(t.value).toLocaleString("fr-FR")} % <span className="tabular-nums">({formatValue(t.value)})</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Réactions aux avertissements : avertis, puis renoncent, poursuivent, contournent. */
function Funnel({ top }: { readonly top: TopEntry[] }) {
  const get = (l: string) => top.find((t) => t.label.toLowerCase() === l)?.value ?? 0;
  const warned = get("useralert");
  if (warned === 0) return <p className="text-sm text-muted-foreground">Aucun avertissement sur la période.</p>;
  const went = get("proceed") + get("bypass");
  const steps = [
    { label: "Avertis", value: warned },
    { label: "Ont renoncé", value: Math.max(0, warned - went), strong: true },
    { label: "Ont poursuivi", value: get("proceed") },
    { label: "Ont contourné (justification)", value: get("bypass") },
  ];
  return (
    <ul className="space-y-2">
      {steps.map((s, i) => (
        <li key={s.label} className="grid grid-cols-[1fr_minmax(0,11rem)] items-center gap-3">
          <span className="flex justify-center">
            <span className="h-7 rounded" style={{ width: `${Math.max(2, (s.value / warned) * 100)}%`, background: s.strong ? "var(--viz-strong)" : "var(--viz-soft)" }} />
          </span>
          <span className="text-sm leading-tight">
            {s.label}
            <span className="block text-xs text-muted-foreground tabular-nums">{formatValue(s.value)}{i > 0 ? ` · ${(Math.round((s.value / warned) * 1000) / 10).toLocaleString("fr-FR")} %` : ""}</span>
          </span>
        </li>
      ))}
    </ul>
  );
}

// ---------------------------------------------------------------------------
// Carte d'un indicateur (forme selon l'indicateur)
// ---------------------------------------------------------------------------

function CardTitle({ title, help, sub }: { readonly title: string; readonly help?: string; readonly sub?: React.ReactNode }) {
  return (
    <div className="mb-3">
      <p className="font-semibold text-foreground flex items-center gap-1.5">{title} <Help text={help} title={title} /></p>
      {sub && <p className="text-xs text-muted-foreground mt-0.5">{sub}</p>}
    </div>
  );
}

function QueryCard({ query, results, month, scope, className }: {
  readonly query: NsQuery; readonly results: NsResult[]; readonly month: string; readonly scope: Scope; readonly className?: string;
}) {
  const ind = scopedIndicator(query, results, month, scope);
  const form = formOf(query.key);
  let fresh: string[] | null = null;
  if (query.key === "shadow_risky_apps" && ind.state === "ok") {
    const before = scope.domain === "all"
      ? monthFigure(query, results, previousMonth(month))?.top ?? null
      : scope.data?.figures[scope.data.previous]?.[query.key]?.[scope.domain]?.top ?? null;
    fresh = before ? newLabels(ind.top, before) : null;
  }
  let sub: React.ReactNode = null;
  if (ind.state === "ok" && form === "bars") sub = <>Total du mois : {formatValue(ind.value, query.display.unit)}</>;
  if (fresh && fresh.length > 0) sub = <>{sub} · <span style={{ color: "var(--status-warn)" }}>{fresh.length} nouvelle{fresh.length > 1 ? "s" : ""} ce mois</span></>;
  return (
    <Card className={className}>
      <CardContent className="p-5">
        <CardTitle title={query.label} help={QUERY_HELP[query.key]} sub={sub} />
        {ind.state !== "ok" && <Unavailable ind={ind} scoped={scope.domain !== "all"} />}
        {ind.state === "ok" && (!ind.top || ind.top.length === 0) && (
          ind.top ? <p className="text-sm text-muted-foreground">Aucun élément sur la période.</p> : <p className="text-3xl font-bold">{formatValue(ind.value, query.display.unit)}</p>
        )}
        {ind.state === "ok" && ind.top && ind.top.length > 0 && form === "bars" && <RankBars top={ind.top} field={query.display.label} unit={query.display.unit} fresh={fresh ? new Set(fresh) : undefined} />}
        {ind.state === "ok" && ind.top && ind.top.length > 0 && form === "stack" && <StackBar top={ind.top} pattern={STACKS[query.key]} field={query.display.label} />}
        {ind.state === "ok" && ind.top && ind.top.length > 0 && form === "funnel" && <Funnel top={ind.top} />}
      </CardContent>
    </Card>
  );
}

/** Graphique principal d'un thème : l'indicateur jour par jour (sur tous les domaines). */
function HeroCard({ query, results, month, scope }: { readonly query: NsQuery; readonly results: NsResult[]; readonly month: string; readonly scope: Scope }) {
  const form = formOf(query.key);
  const days = scope.domain === "all" ? dailySeries(query, results, month) : [];
  const points = days.flatMap((d) => { const v = heroValue(query.key, d); return v === null ? [] : [{ day: d.day, value: v }]; });
  if (points.length < 2) return <QueryCard query={query} results={results} month={month} scope={scope} className="lg:col-span-2" />;
  const pct = form !== "bars";
  const format = pct ? (n: number) => `${n.toLocaleString("fr-FR", { maximumFractionDigits: 1 })} %` : (n: number) => formatValue(n, query.display.unit);
  let title = `${query.label}, jour par jour`;
  if (form === "funnel") title = "Taux d'abandon après avertissement, jour par jour";
  if (form === "stack" && query.key === "clients_status") title = "Part des postes protégés, jour par jour";
  const ind = scopedIndicator(query, results, month, scope);
  return (
    <Card className="lg:col-span-2">
      <CardContent className="p-5">
        <CardTitle title={title} help={QUERY_HELP[query.key]}
          sub={<>Le jour le plus haut est mis en avant{!pct && ind.state === "ok" ? <> · total du mois : {formatValue(ind.value, query.display.unit)}</> : null}</>} />
        <DayColumns points={points} format={format} title={title} />
      </CardContent>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Onglet Synthèse
// ---------------------------------------------------------------------------

function comexFormat(def: ComexDef, unit?: string) {
  return def.kind === "value" ? (n: number) => formatValue(n, unit) : (n: number) => `${n.toLocaleString("fr-FR", { maximumFractionDigits: 1 })} %`;
}

export function SummaryTab({ byKey, results, month, scope }: { readonly byKey: Map<string, NsQuery>; readonly results: NsResult[]; readonly month: string; readonly scope: Scope }) {
  const partial = month === new Date().toISOString().slice(0, 7);
  const cards = COMEX.map((def) => {
    const query = byKey.get(def.key);
    const ind: Indicator = query ? scopedIndicator(query, results, month, scope) : { state: "missing" };
    const { now, prev } = query ? figures(query, results, month, scope) : { now: null, prev: null };
    const v = comexValue(def, now);
    const p = comexValue(def, prev);
    const format = comexFormat(def, query?.display.unit);
    const history = query
      ? (scope.domain === "all" ? lastMonths(month) : [previousMonth(month), month]).map((m) => ({
        month: m,
        value: comexValue(def, scope.domain === "all" ? monthFigure(query, results, m) : scope.data?.figures[m]?.[query.key]?.[scope.domain]),
      }))
      : [];
    let detail = "";
    if (def.kind === "share" && now) detail = `sur ${formatValue(now.value)} au total`;
    else if (def.kind === "abandon" && now) detail = `sur ${formatValue(now.top?.find((t) => t.label === "useralert")?.value ?? 0)} avertissements`;
    return { def, query, ind, v, p, format, history, detail, status: comexStatus(def, v, p), evolution: evolutionText(def, v, p), shown: v === null ? "—" : format(v) };
  });
  const risky = byKey.get("shadow_risky_apps");
  const creds = byKey.get("compromised_credentials");
  let newApps: string[] | null = null;
  if (risky) {
    const { now, prev } = figures(risky, results, month, scope);
    const before = scope.domain === "all" ? monthFigure(risky, results, previousMonth(month)) : prev;
    newApps = now && before ? newLabels(now.top, before.top) : null;
  }
  const points = attentionPoints(cards, { newApps, credentialsTop: creds ? figures(creds, results, month, scope).now?.top ?? null : null });

  return (
    <div className="space-y-4">
      {partial && <p className="text-xs text-muted-foreground">Mois en cours : la dernière colonne, en transparence, ne porte que sur les jours déjà calculés. Les évolutions sont comparées aux mêmes jours du mois précédent.</p>}
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {cards.map((c) => (
          <Card key={c.def.key}>
            <CardContent className="p-5">
              <p className="text-sm text-muted-foreground flex items-center gap-1.5">{c.def.title} <Help text={COMEX_HELP[c.def.key]} title={c.def.title} /></p>
              <div className="flex items-end justify-between gap-3 mt-1">
                <div className="space-y-1 min-w-0">
                  <p className="text-3xl font-bold">{c.shown}</p>
                  {c.ind.state !== "ok" && c.ind.state !== "missing" && <Unavailable ind={c.ind} />}
                  {c.evolution && <p className="text-xs text-muted-foreground" title="Comparé aux mêmes jours du mois précédent">{c.evolution} vs mois précédent</p>}
                  {c.detail && <p className="text-xs text-muted-foreground">{c.detail}</p>}
                  <div className="pt-1 flex flex-wrap gap-1">
                    {c.status && <StatusPill status={c.status} />}
                    <span className="text-[11px] text-muted-foreground self-center">cible : {c.def.target}</span>
                  </div>
                </div>
                <MonthColumns points={c.history} format={c.format} title={c.def.title} partial={partial} />
              </div>
            </CardContent>
          </Card>
        ))}
      </div>
      <Card>
        <CardContent className="p-5">
          <CardTitle title="Points d'attention du mois" help={ATTENTION_HELP} sub="Ce qui s'écarte de la cible ou change fortement, du plus grave au plus rassurant" />
          {points.length === 0 ? <p className="text-sm text-muted-foreground">Rien à signaler ce mois-ci.</p> : (
            <ul className="divide-y divide-border">
              {points.map((pt) => (
                <li key={pt.title} className="flex flex-col sm:flex-row sm:items-baseline gap-1 sm:gap-3 py-2.5 text-sm">
                  <StatusPill status={{ level: pt.level, text: "" }} label={{ crit: "Alerte", warn: "À surveiller", good: "Bon", info: "Info" }[pt.level]} />
                  <span><span className="font-semibold">{pt.title}</span>{pt.text && <> — {pt.text}</>}</span>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Onglet d'un thème
// ---------------------------------------------------------------------------

export function ThemeTab({ axis, question, queries, results, month, scope }: {
  readonly axis: NsAxis; readonly question: string; readonly queries: NsQuery[]; readonly results: NsResult[]; readonly month: string; readonly scope: Scope;
}) {
  const own = queries.filter((q) => q.axis === axis);
  if (own.length === 0) return <p className="text-sm text-muted-foreground">Aucun indicateur actif pour ce thème.</p>;
  const hero = own.find((q) => q.key === HERO[axis].main) ?? own[0];
  const side = own.find((q) => q.key === (HERO[axis].side ?? hero.key));
  const rest = own.filter((q) => q !== hero && q !== side);
  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">{question}</p>
      <div className="grid gap-4 lg:grid-cols-3">
        <HeroCard query={hero} results={results} month={month} scope={scope} />
        {side && <QueryCard query={side} results={results} month={month} scope={scope} />}
        {rest.map((q) => <QueryCard key={q.key} query={q} results={results} month={month} scope={scope} />)}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Onglet Domaines : carte de chaleur
// ---------------------------------------------------------------------------

const HEAT_COLUMNS = [
  { key: "shadow_risky_volume", title: "Shadow IT à risque", per100: true },
  { key: "dlp_alerts", title: "Alertes DLP", per100: true },
  { key: "compromised_credentials", title: "Identifiants compromis", per100: false },
  { key: "genai_users", title: "Activités IA générative", per100: true },
  { key: "coaching_decisions", title: "Poursuivent après avertissement", per100: false, abandon: true },
] as const;

export function DomainHeatmap({ data, byKey, onPick }: { readonly data: DomainData; readonly byKey: Map<string, NsQuery>; readonly onPick: (d: string) => void }) {
  const domains = domainList(data);
  const cols = HEAT_COLUMNS.filter((c) => byKey.has(c.key));
  const fig = (key: string, d: string) => data.figures[data.month]?.[key]?.[d];
  // Exposition d'une case : pour 100 utilisateurs, total, ou part de ceux qui poursuivent après un avertissement
  const exposure = (c: (typeof HEAT_COLUMNS)[number], d: string): number | null => {
    const f = fig(c.key, d);
    if (!f) return null;
    if ("abandon" in c) { const a = abandonRate(f.top); return a === null ? null : Math.round((100 - a) * 10) / 10; }
    return c.per100 ? perHundred(f.value, domainUsers(data, d)) : f.value;
  };
  const max = new Map<string, number>(cols.map((c) => [c.key, Math.max(0, ...domains.map((d) => exposure(c, d) ?? 0))]));
  const score = (d: string) => perHundred(fig("shadow_risky_volume", d)?.value ?? 0, domainUsers(data, d)) ?? -1;
  const sorted = [...domains].sort((a, b) => (a === UNMATCHED ? 1 : b === UNMATCHED ? -1 : score(b) - score(a)));

  return (
    <Card>
      <CardContent className="p-5">
        <CardTitle title="Comparaison des domaines" help={DOMAIN_HELP}
          sub={<>{data.matchRate !== null && <>{Math.round(data.matchRate * 100)} % de l'activité est rattachée à un domaine de la base RH · </>}cliquez sur un domaine pour afficher tout l'écran sur ce périmètre</>} />
        <div className="overflow-x-auto">
          <table className="w-full border-separate" style={{ borderSpacing: 4 }}>
            <thead>
              <tr className="text-xs text-muted-foreground">
                <th className="text-left font-medium px-2">Domaine</th>
                <th className="text-right font-medium px-2"><Users className="w-3.5 h-3.5 inline mr-1" />Utilisateurs actifs</th>
                {cols.map((c) => (
                  <th key={c.key} className="text-right font-medium px-2">
                    {c.title}
                    <span className="block text-[10px] font-normal">{"abandon" in c ? "% des avertis" : c.per100 ? "pour 100 utilisateurs" : "total"}</span>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {sorted.map((d) => (
                <tr key={d} className="cursor-pointer group" onClick={() => onPick(d)}>
                  <td className={`px-2 py-2 text-sm font-medium group-hover:underline ${d === UNMATCHED ? "text-muted-foreground italic" : ""}`}>{d}</td>
                  <td className="px-2 py-2 text-sm text-right tabular-nums text-muted-foreground">{domainUsers(data, d).toLocaleString("fr-FR")}</td>
                  {cols.map((c) => {
                    const v = exposure(c, d);
                    if (v === null) return <td key={c.key} className="px-2 py-2 text-right text-sm text-muted-foreground">—</td>;
                    const m = max.get(c.key) ?? 0;
                    const step = m > 0 ? Math.min(4, Math.floor((v / m) * 4.999)) : 0;
                    const unit = "abandon" in c ? undefined : byKey.get(c.key)?.display.unit;
                    const text = "abandon" in c ? `${v.toLocaleString("fr-FR")} %` : formatValue(v, unit);
                    return (
                      <td key={c.key} className="px-3 py-2 text-right text-sm tabular-nums rounded-md" title={`${d} · ${c.title} : ${text}`}
                        style={{ background: `var(--viz-heat-${step})`, color: step >= 3 ? "var(--viz-heat-ink)" : "hsl(var(--foreground))" }}>
                        {text}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="flex items-center gap-2 mt-3 text-xs text-muted-foreground">
          <span>Moins exposé</span>
          {[0, 1, 2, 3, 4].map((i) => <span key={i} className="inline-block w-6 h-3 rounded-sm" style={{ background: `var(--viz-heat-${i})` }} />)}
          <span>Plus exposé (comparaison dans chaque colonne)</span>
        </div>
      </CardContent>
    </Card>
  );
}
