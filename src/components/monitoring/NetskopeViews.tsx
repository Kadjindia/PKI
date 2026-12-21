// Netskope : vues de l'écran par thèmes (synthèse, thèmes, domaines) et petits graphiques.
// Les graphiques sont en une seule teinte (--viz-*) ; le vert, l'orange et le rouge ne
// servent qu'à l'état d'un indicateur, toujours avec une icône et un mot.

import { useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useIsMobile } from "@/hooks/use-mobile";
import {
  ResponsiveContainer, BarChart, Bar, Cell, XAxis, YAxis, CartesianGrid, Tooltip as RechartsTooltip, LabelList,
  AreaChart, Area, LineChart, Line, PieChart, Pie, Treemap, ReferenceLine, ReferenceDot,
} from "recharts";
import { AlertOctagon, AlertTriangle, CheckCircle2, Info, Minus, Users } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import {
  ATTENTION_HELP, COMEX, COMEX_HELP, DOMAIN_HELP, VISUAL_HELP, OTHERS, QUERY_HELP, STACKS, UNMATCHED, ACTION_NOTE, treemapItems, COUNT_NOUN, formatCompact, dailyBreakdown, severityRank, share, trend, waffle,
  abandonRate, attentionPoints, comexStatus, comexValue, dailySeries, displayLabel, domainIndicator, domainList, domainUsers,
  evolutionText, formOf, formatValue, heroValue, indicator, monthFigure, namesOf, newLabels, perHundred, periodBuckets, periodLabel, previousPeriod,
  type ComexDef, type DomainData, type Indicator, type NsPeriod, type Level, type NsAxis, type NsQuery, type NsResult, type Status, type TopEntry,
} from "@/lib/netskope";

// ---------------------------------------------------------------------------
// Périmètre et chiffres
// ---------------------------------------------------------------------------

/** Périmètre affiché : tous les domaines (« all ») ou un domaine du référentiel RH. */
export interface Scope { domain: string; data: DomainData | undefined }
type Fig = { value: number; top: TopEntry[] | null };

function scopedIndicator(query: NsQuery, results: NsResult[], period: NsPeriod, scope: Scope): Indicator {
  return scope.domain === "all" ? indicator(query, results, period) : domainIndicator(scope.data, query.key, scope.domain);
}

/** Chiffre de la période et de la période précédente de même durée, sur le périmètre. */
function figures(query: NsQuery, results: NsResult[], period: NsPeriod, scope: Scope): { now: Fig | null; prev: Fig | null } {
  if (scope.domain !== "all") {
    const d = scope.data;
    return { now: d?.figures[d.month]?.[query.key]?.[scope.domain] ?? null, prev: d?.figures[d.previous]?.[query.key]?.[scope.domain] ?? null };
  }
  const own = results.filter((r) => r.query_key === query.key);
  return { now: monthFigure(query, own, period), prev: monthFigure(query, own, previousPeriod(period)) };
}

const formatDay = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString("fr-FR", { day: "numeric", month: "long", timeZone: "UTC" });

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
    return <p className="text-sm text-muted-foreground">{scoped ? "Pas de données pour ce domaine (ou indicateur non découpé par domaine)." : "Pas de données sur la période."}</p>;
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
 * Petites colonnes d'évolution sur la période (jours, semaines ou mois selon sa durée), la
 * dernière valeur écrite. Un intervalle incomplet (semaine ou mois entamé) est dessiné en clair
 * pour ne pas le lire comme une baisse.
 */
function HistoryColumns({ points, format, title }: {
  readonly points: { label: string; value: number | null; partial: boolean; tip: string }[]; readonly format: (n: number) => string; readonly title: string;
}) {
  const data = points.filter((p) => p.value !== null).map((p, i, all) => ({ ...p, value: p.value ?? 0, last: i === all.length - 1 }));
  if (data.length < 2) return null;
  return (
    <div className="h-24 w-full sm:max-w-[220px] sm:shrink-0" role="img" aria-label={`${title} : évolution sur la période`}>
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} margin={{ top: 16, right: 0, left: 0, bottom: 0 }} barCategoryGap={data.length > 12 ? 1 : 3} maxBarSize={28}>
          <XAxis dataKey="label" tick={AXIS_TICK} tickLine={false} axisLine={false} interval="preserveStartEnd" minTickGap={6} />
          <YAxis hide domain={[0, "auto"]} />
          <RechartsTooltip {...TOOLTIP_STYLE} labelFormatter={(_l, items) => items?.[0]?.payload?.tip ?? ""} separator="" formatter={(v, _n, item) => [`${format(Number(v))}${item?.payload?.partial ? " (incomplet)" : ""}`, ""]} />
          <Bar dataKey="value" radius={[3, 3, 0, 0]} isAnimationActive={false}>
            {data.map((d) => <Cell key={d.tip} fill={d.last ? "var(--viz-strong)" : "var(--viz-1)"} fillOpacity={d.partial ? 0.4 : 1} />)}
            {/* Dernière valeur écrite au-dessus des colonnes, alignée à droite, sans chevaucher les barres */}
            <LabelList dataKey="value" position="top" content={({ x, width, index, value }) => (index === data.length - 1 ? (
              <text x={Number(x) + Number(width)} y={11} textAnchor="end" fontSize={11} fontWeight={600} fill="hsl(var(--foreground))">{format(Number(value))}</text>
            ) : null)} />
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

/** Classement en barres horizontales : libellé, barre, valeur. */
function RankBars({ top, field, unit, fresh, limit = 8, title = "Classement complet" }: { readonly top: TopEntry[]; readonly field?: string; readonly unit?: string; readonly fresh?: Set<string>; readonly limit?: number; readonly title?: string }) {
  const [open, setOpen] = useState(false);
  const shown = top.slice(0, limit);
  const max = Math.max(...shown.map((t) => t.value), 1);
  const total = top.reduce((s, t) => s + t.value, 0) || 1;
  const named = top.filter((t) => t.label !== OTHERS);
  const rest = top.find((t) => t.label === OTHERS);
  const pct = (v: number) => (v / total < 0.001 ? "< 0,1 %" : pctText(Math.round((v / total) * 1000) / 10));
  return (
    <ul className="space-y-2.5">
      {shown.map((t) => (
        <li key={t.label} className="grid grid-cols-[minmax(0,11rem)_1fr] items-center gap-3 text-sm">
          <span className="line-clamp-2 break-words leading-tight" title={displayLabel(field, t.label)}>
            {displayLabel(field, t.label)}
            {fresh?.has(t.label) && <span className="ml-1.5 text-[10px] font-semibold uppercase" style={{ color: "var(--status-warn)" }}>nouveau</span>}
          </span>
          <span className="flex items-center gap-2 min-w-0">
            <span className="h-4 rounded" style={{ width: `${Math.max(2, (t.value / max) * 80)}%`, background: "var(--viz-1)" }} />
            <span className="font-semibold tabular-nums whitespace-nowrap">{formatValue(t.value, unit)}</span>
          </span>
        </li>
      ))}
      {top.length > limit && (
        <li>
          <button type="button" onClick={() => setOpen(true)} className="text-xs text-primary underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded">
            Voir les {named.length - Math.min(limit, named.length)} autres
          </button>
          <Dialog open={open} onOpenChange={setOpen}>
            <DialogContent className="max-w-lg">
              <DialogHeader>
                <DialogTitle>{title} ({named.length})</DialogTitle>
                <DialogDescription>Classement complet sur la période. Total : {formatValue(total, unit)}.</DialogDescription>
              </DialogHeader>
              <ol className="max-h-[60vh] overflow-y-auto divide-y divide-border text-sm">
                {named.map((t, i) => (
                  <li key={t.label} className="flex items-center gap-3 py-2">
                    <span className="w-7 text-right text-xs text-muted-foreground tabular-nums">{i + 1}</span>
                    <span className="flex-1 min-w-0 break-words">{displayLabel(field, t.label)}</span>
                    <span className="font-semibold tabular-nums">{formatValue(t.value, unit)}</span>
                    <span className="w-14 text-right text-xs text-muted-foreground tabular-nums">{pct(t.value)}</span>
                  </li>
                ))}
                {rest && rest.value > 0 && (
                  <li className="flex items-center gap-3 py-2 text-muted-foreground">
                    <span className="w-7" />
                    <span className="flex-1 min-w-0 break-words italic">Autres, non détaillés</span>
                    <span className="font-semibold tabular-nums">{formatValue(rest.value, unit)}</span>
                    <span className="w-14 text-right text-xs tabular-nums">{pct(rest.value)}</span>
                  </li>
                )}
              </ol>
            </DialogContent>
          </Dialog>
        </li>
      )}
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
            <span className="block text-xs text-muted-foreground tabular-nums">{formatValue(s.value)}{i > 0 ? ` · ${s.value > 0 && s.value / warned < 0.0001 ? "< 0,01 %" : ratePct(Math.round((s.value / warned) * 10000) / 100)}` : ""}</span>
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

function QueryCard({ query, results, period, scope, className }: {
  readonly query: NsQuery; readonly results: NsResult[]; readonly period: NsPeriod; readonly scope: Scope; readonly className?: string;
}) {
  const ind = scopedIndicator(query, results, period, scope);
  const form = formOf(query.key);
  let fresh: string[] | null = null;
  if (query.key === "shadow_risky_apps" && ind.state === "ok") {
    const now = scope.domain === "all" ? monthFigure(query, results, period) : null;
    const before = scope.domain === "all"
      ? namesOf(monthFigure(query, results, previousPeriod(period)))
      : namesOf(scope.data?.figures[scope.data.previous]?.[query.key]?.[scope.domain]);
    fresh = before ? newLabels(namesOf(now) ?? ind.top, before) : null;
  }
  let sub: React.ReactNode = null;
  if (ind.state === "ok" && form === "bars") sub = <>Total de la période : {formatValue(ind.value, query.display.unit)}{query.display.unit !== "bytes" && COUNT_NOUN[query.key] ? ` ${COUNT_NOUN[query.key]}` : ""}</>;
  if (ind.state === "ok" && form === "stack" && COUNT_NOUN[query.key]) sub = <>Entre parenthèses : nombre d'{COUNT_NOUN[query.key]}</>;
  if (fresh && fresh.length > 0) sub = <>{sub} · <span style={{ color: "var(--status-warn)" }}>{fresh.length} nouvelle{fresh.length > 1 ? "s" : ""} sur la période</span></>;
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

// ---------------------------------------------------------------------------
// Onglet Synthèse
// ---------------------------------------------------------------------------

function comexFormat(def: ComexDef, unit?: string) {
  if (def.kind === "value") return (n: number) => formatValue(n, unit);
  return def.kind === "abandon" ? ratePct : (n: number) => `${n.toLocaleString("fr-FR", { maximumFractionDigits: 1 })} %`;
}

export function SummaryTab({ byKey, results, period, scope }: { readonly byKey: Map<string, NsQuery>; readonly results: NsResult[]; readonly period: NsPeriod; readonly scope: Scope }) {
  const buckets = periodBuckets(period);
  const cards = COMEX.map((def) => {
    const query = byKey.get(def.key);
    const ind: Indicator = query ? scopedIndicator(query, results, period, scope) : { state: "missing" };
    const { now, prev } = query ? figures(query, results, period, scope) : { now: null, prev: null };
    const v = comexValue(def, now);
    const p = comexValue(def, prev);
    const format = comexFormat(def, query?.display.unit);
    const history = !query ? [] : scope.domain === "all"
      ? buckets.map((b) => ({ label: b.label, value: comexValue(def, monthFigure(query, results, b.period)), partial: b.partial, tip: periodLabel(b.period) }))
      : [
        { label: "préc.", value: comexValue(def, prev), partial: false, tip: "Période précédente" },
        { label: "période", value: comexValue(def, now), partial: false, tip: periodLabel(period) },
      ];
    let detail = "";
    if (def.kind === "share" && now) detail = `sur ${formatValue(now.value)} ${COUNT_NOUN[def.key] ?? ""} au total`;
    else if (def.kind === "abandon" && now) detail = `sur ${formatValue(now.top?.find((t) => t.label === "useralert")?.value ?? 0)} avertissements`;
    return { def, query, ind, v, p, format, history, detail, status: comexStatus(def, v, p), evolution: evolutionText(def, v, p), shown: v === null ? "—" : format(v) };
  });
  const risky = byKey.get("shadow_risky_apps");
  const creds = byKey.get("compromised_credentials");
  let newApps: string[] | null = null;
  if (risky) {
    const { now, prev } = figures(risky, results, period, scope);
    newApps = now && prev ? newLabels(namesOf(now), namesOf(prev)) : null;
  }
  const points = attentionPoints(cards, { newApps, credentialsTop: creds ? figures(creds, results, period, scope).now?.top ?? null : null });

  return (
    <div className="space-y-4">
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {cards.map((c) => (
          <Card key={c.def.key}>
            <CardContent className="p-5">
              <p className="text-sm text-muted-foreground flex items-center gap-1.5">{c.def.title} <Help text={COMEX_HELP[c.def.key]} title={c.def.title} /></p>
              <div className="flex flex-col gap-3 mt-1 sm:flex-row sm:items-end sm:justify-between">
                <div className="space-y-1 min-w-0 sm:flex-1">
                  <p className="text-3xl font-bold whitespace-nowrap">{c.shown}</p>
                  {c.def.kind === "value" && c.query?.display.unit !== "bytes" && COUNT_NOUN[c.def.key] && <p className="text-xs text-muted-foreground">{COUNT_NOUN[c.def.key]} sur la période</p>}
                  {c.ind.state !== "ok" && c.ind.state !== "missing" && <Unavailable ind={c.ind} />}
                  {c.evolution && <p className="text-xs text-muted-foreground" title="Comparé à la période précédente de même durée">{c.evolution} vs période précédente</p>}
                  {c.detail && <p className="text-xs text-muted-foreground">{c.detail}</p>}
                  <div className="pt-1 flex flex-wrap gap-1">
                    {c.status && <StatusPill status={c.status} />}
                    <span className="text-[11px] text-muted-foreground self-center">cible : {c.def.target}</span>
                  </div>
                </div>
                <HistoryColumns points={c.history} format={c.format} title={c.def.title} />
              </div>
            </CardContent>
          </Card>
        ))}
      </div>
      <Card>
        <CardContent className="p-5">
          <CardTitle title="Points d'attention de la période" help={ATTENTION_HELP} sub="Ce qui s'écarte de la cible ou change fortement, du plus grave au plus rassurant" />
          {points.length === 0 ? <p className="text-sm text-muted-foreground">Rien à signaler sur la période.</p> : (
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
// Onglets thématiques : un visuel différent par thème
// ---------------------------------------------------------------------------

const CAT = ["var(--viz-cat-1)", "var(--viz-cat-2)", "var(--viz-cat-3)"];
const catColor = (label: string, i: number) => (label === OTHERS ? "var(--viz-other)" : CAT[i] ?? "var(--viz-other)");
const pctText = (n: number) => `${n.toLocaleString("fr-FR", { maximumFractionDigits: 1 })} %`;
/** Taux proche de 100 % (abandon après avertissement) : 2 décimales, pour que 99,97 % ne s'affiche pas « 100 % ». */
const ratePct = (n: number) => `${n.toLocaleString("fr-FR", { maximumFractionDigits: 2 })} %`;

interface ThemeData { readonly q: (key: string) => NsQuery | undefined; readonly results: NsResult[]; readonly period: NsPeriod; readonly scope: Scope }

/** Chiffre de la période d'un indicateur sur le périmètre (null si absent). */
function nowOf(d: ThemeData, key: string): Fig | null {
  const query = d.q(key);
  return query ? figures(query, d.results, d.period, d.scope).now : null;
}

/** Trois premiers libellés et « Autres » : pour les anneaux. */
function topWithOthers(top: TopEntry[], n = 3): TopEntry[] {
  if (top.length <= n + 1) return top;
  return [...top.slice(0, n), { label: OTHERS, value: top.slice(n).reduce((s, t) => s + t.value, 0) }];
}

function Panel({ title, help, sub, className, children }: { readonly title: string; readonly help?: string; readonly sub?: React.ReactNode; readonly className?: string; readonly children: React.ReactNode }) {
  return (
    <Card className={className}>
      <CardContent className="p-5">
        <CardTitle title={title} help={help} sub={sub} />
        {children}
      </CardContent>
    </Card>
  );
}

/** Bandeau de grands chiffres en tête de thème. */
function StatBand({ items }: { readonly items: { label: string; value: string; sub?: React.ReactNode; help?: string }[] }) {
  return (
    <Card>
      <CardContent className="p-0 grid sm:grid-cols-3 divide-y sm:divide-y-0 sm:divide-x divide-border">
        {items.map((it) => (
          <div key={it.label} className="p-5">
            <p className="text-sm text-muted-foreground flex items-center gap-1.5">{it.label} <Help text={it.help} title={it.label} /></p>
            <p className="text-4xl font-bold tracking-tight mt-1">{it.value}</p>
            {it.sub && <p className="text-xs text-muted-foreground mt-1">{it.sub}</p>}
          </div>
        ))}
      </CardContent>
    </Card>
  );
}

/** Pas de courbe : chiffres par domaine (mensuels) ou période d'un seul jour. */
const noDaily = (domain: string) => (
  <p className="text-sm text-muted-foreground">
    {domain === "all"
      ? "La courbe jour par jour s'affiche à partir de 2 jours : élargissez la période."
      : "Pas de détail jour par jour pour un domaine : les chiffres par domaine sont mensuels."}
  </p>
);

/** Aire jour par jour, en dégradé. */
function DailyArea({ points, format, title, className = "h-56" }: { readonly points: { day: string; value: number }[]; readonly format: (n: number) => string; readonly title: string; readonly className?: string }) {
  const peak = points.reduce<{ day: string; value: number } | null>((m, p) => (m === null || p.value > m.value ? p : m), null);
  return (
    <div className={className} role="img" aria-label={`${title} : chiffre de chaque jour de la période`}>
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={points} margin={{ top: 22, right: 8, left: 4, bottom: 0 }}>
          <defs>
            <linearGradient id="ns-area" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="var(--viz-1)" stopOpacity={0.45} />
              <stop offset="100%" stopColor="var(--viz-1)" stopOpacity={0.03} />
            </linearGradient>
          </defs>
          <CartesianGrid vertical={false} stroke="hsl(var(--border))" />
          <XAxis dataKey="day" tick={AXIS_TICK} tickLine={false} axisLine={{ stroke: "hsl(var(--border))" }} tickFormatter={(d) => String(Number(String(d).slice(8, 10)))} minTickGap={12} />
          <YAxis tick={AXIS_TICK} tickLine={false} axisLine={false} width={64} tickFormatter={(v) => (Number(v) === 0 ? "0" : format(Number(v)))} />
          <RechartsTooltip {...TOOLTIP_STYLE} labelFormatter={(d) => formatDay(String(d))} separator="" formatter={(v) => [format(Number(v)), ""]} />
          <Area type="monotone" dataKey="value" stroke="var(--viz-1)" strokeWidth={2} fill="url(#ns-area)" dot={false} activeDot={{ r: 5 }} isAnimationActive={false} />
          {peak && <ReferenceDot x={peak.day} y={peak.value} r={4} fill="var(--viz-strong)" stroke="hsl(var(--card))" label={(props: { viewBox?: { x?: number; y?: number; width?: number } }) => {
            // Près d'un bord, le libellé s'aligne vers l'intérieur pour ne pas sortir du graphique.
            const at = points.findIndex((p) => p.day === peak.day) / Math.max(1, points.length - 1);
            const vb = props.viewBox ?? {};
            const x = (vb.x ?? 0) + (vb.width ?? 0) / 2;
            const anchor = at > 0.75 ? "end" : at < 0.25 ? "start" : "middle";
            return <text x={anchor === "end" ? x + 4 : anchor === "start" ? x - 4 : x} y={(vb.y ?? 0) - 6} textAnchor={anchor} fill="hsl(var(--foreground))" fontSize={11} fontWeight={600}>pic : {format(peak.value)}</text>;
          }} />}
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}

/** Légende avec valeurs (les couleurs claires ont besoin d'étiquettes visibles). */
function Legend({ items, field, unit }: { readonly items: TopEntry[]; readonly field?: string; readonly unit?: string }) {
  const total = items.reduce((s, t) => s + t.value, 0) || 1;
  return (
    <ul className="space-y-1.5 text-sm">
      {items.map((t, i) => (
        <li key={t.label} className="flex items-center gap-2">
          <span className="inline-block w-3 h-3 rounded-sm shrink-0" style={{ background: catColor(t.label, i) }} />
          <span className="flex-1 min-w-[4rem] break-words leading-tight">{t.label === OTHERS ? OTHERS : displayLabel(field, t.label)}</span>
          <span className="font-semibold tabular-nums">{formatValue(t.value, unit)}</span>
          <span className="text-xs text-muted-foreground tabular-nums w-14 text-right whitespace-nowrap">{pctText(Math.round((t.value / total) * 1000) / 10)}</span>
        </li>
      ))}
    </ul>
  );
}

/** Anneau : répartition en 4 parts au plus, total au centre. */
function Donut({ top, field, unit, noun }: { readonly top: TopEntry[]; readonly field?: string; readonly unit?: string; readonly noun?: string }) {
  const items = topWithOthers(top);
  const total = top.reduce((s, t) => s + t.value, 0);
  return (
    <div className="flex flex-col items-center gap-4">
      <div className="relative h-40 w-40 shrink-0">
        <ResponsiveContainer width="100%" height="100%">
          <PieChart>
            <Pie data={items} dataKey="value" nameKey="label" innerRadius="62%" outerRadius="100%" paddingAngle={2} stroke="hsl(var(--card))" strokeWidth={2} isAnimationActive={false}>
              {items.map((t, i) => <Cell key={t.label} fill={catColor(t.label, i)} />)}
            </Pie>
            <RechartsTooltip {...TOOLTIP_STYLE} formatter={(v, n) => [formatValue(Number(v), unit), n === OTHERS ? OTHERS : displayLabel(field, String(n))]} />
          </PieChart>
        </ResponsiveContainer>
        <div className="absolute inset-0 grid place-items-center pointer-events-none text-center">
          <span className="text-xl font-bold leading-tight" title={formatValue(total, unit)}>{formatCompact(total, unit)}<span className="block text-[10px] font-normal text-muted-foreground max-w-[5.5rem] mx-auto leading-tight">{noun ?? "au total"}</span></span>
        </div>
      </div>
      <div className="w-full min-w-0"><Legend items={items} field={field} unit={unit} /></div>
    </div>
  );
}

interface TreemapCellProps { readonly x?: number; readonly y?: number; readonly width?: number; readonly height?: number; readonly index?: number; readonly name?: string; readonly size?: number; readonly fresh?: boolean; readonly other?: boolean; readonly unit?: string; readonly onOpenOthers?: () => void }

let measureCanvas: HTMLCanvasElement | null = null;
/** Largeur moyenne d'un caractère du texte, mesurée avec la police de la page (estimation à défaut). */
function charWidth(text: string, size: number): number {
  try {
    measureCanvas ??= document.createElement("canvas");
    const ctx = measureCanvas.getContext("2d");
    if (ctx && text) {
      ctx.font = `700 ${size}px ${getComputedStyle(document.body).fontFamily || "sans-serif"}`;
      const w = ctx.measureText(text).width;
      if (w > 0) return (w / text.length) * 1.05;
    }
  } catch { /* rendu hors navigateur */ }
  return size * 0.6;
}

/** Coupe un nom en lignes d'au plus `chars` caractères, aux espaces ; abrège en dernier recours. */
function wrapName(name: string, chars: number, maxLines: number, split = false): string[] {
  const max = Math.max(3, chars);
  const lines: string[] = [];
  let line = "";
  // Un mot plus long qu'une ligne est coupé en morceaux égaux plutôt qu'abrégé.
  const words = name.split(/\s+/).flatMap((w) => (split && w.length > max ? w.match(new RegExp(`.{1,${Math.ceil(w.length / Math.ceil(w.length / max))}}`, "g")) ?? [w] : [w]));
  for (const word of words) {
    const next = line ? `${line} ${word}` : word;
    if (next.length <= max) { line = next; continue; }
    if (line) lines.push(line);
    line = word;
  }
  if (line) lines.push(line);
  const kept = lines.slice(0, maxLines);
  const cut = lines.length > maxLines || kept.some((l) => l.length > max);
  if (!cut) return kept;
  const last = kept.length - 1;
  kept[last] = `${kept[last].slice(0, max - 1)}…`;
  return kept.map((l, i) => (i < last && l.length > max ? `${l.slice(0, max - 1)}…` : l));
}

/** Un pavé du treemap : nom et volume écrits dans le pavé, à la taille qu'il permet. */
function TreemapCell({ x = 0, y = 0, width = 0, height = 0, index = 0, name, size, fresh: isNew, other, unit, onOpenOthers }: TreemapCellProps) {
  if (!name) return <g />;
  const cell = TreemapCellBody({ x, y, width, height, index, name, size, fresh: isNew, other, unit });
  if (!other || !onOpenOthers) return cell;
  // Le pavé « Autres » s'ouvre au clic (ou à la touche Entrée) sur le détail des applications regroupées.
  return (
    <g role="button" tabIndex={0} aria-label={`${name} : afficher le détail`} style={{ cursor: "pointer", outline: "none" }}
      onClick={onOpenOthers} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onOpenOthers(); } }}>
      {cell}
      {height >= 64 && width >= 90 && <text x={x + width - 8} y={y + height - 10} textAnchor="end" fill="hsl(var(--foreground))" fontSize={11} fontWeight={600} style={{ textDecoration: "underline" }}>Voir le détail</text>}
    </g>
  );
}

function TreemapCellBody({ x = 0, y = 0, width = 0, height = 0, index = 0, name = "", size, fresh: isNew, other, unit }: TreemapCellProps) {
  const fill = other ? "var(--viz-other)" : index === 0 ? "var(--viz-strong)" : index < 3 ? "var(--viz-1)" : "var(--viz-soft)";
  const ink = other || index >= 3 ? "hsl(var(--foreground))" : index === 0 ? "var(--viz-heat-ink)" : "#ffffff";
  const pad = 8;
  const value = formatValue(size ?? 0, unit);
  const room = width - pad * 2;
  const rect = <rect x={x} y={y} width={width} height={height} rx={6} fill={fill} stroke="hsl(var(--card))" strokeWidth={3} />;
  if (room < 18 || height < 16) return <g>{rect}</g>;
  if (height < 44) {
    // Pavé bas : nom et volume sur une seule ligne.
    const [line] = wrapName(`${name} · ${value}`, Math.floor(room / (11 * 0.6)), 1);
    return <g>{rect}<text x={x + pad} y={y + height / 2 + 4} fill={ink} fontSize={11} fontWeight={600}>{line}</text></g>;
  }
  // Police la plus grande (13 à 10 px) qui laisse le nom entier ; abrégé seulement à 10 px.
  // Sinon, à 10 px, un mot trop long est coupé en deux lignes avant d'être abrégé.
  const fit = (size: number, split = false) => {
    const maxLines = Math.max(1, Math.min(3, Math.floor((height - pad * 2 - 18) / (size * 1.2))));
    return wrapName(name, Math.floor(room / charWidth(name, size)), maxLines, split);
  };
  const whole = (l: string[]) => !l.some((x) => x.endsWith("…"));
  const nameSize = [13, 12, 11, 10].find((size) => whole(fit(size))) ?? 10;
  const lines = whole(fit(nameSize)) ? fit(nameSize) : fit(10, true);
  const valueY = y + pad + nameSize * lines.length * 1.2 + 14;
  const valueSize = room / (value.length * 0.6) >= 12 ? 12 : 10;
  return (
    <g>
      {rect}
      <text x={x + pad} y={y + pad + nameSize} fill={ink} fontSize={nameSize} fontWeight={700}>
        {lines.map((l, i) => <tspan key={i} x={x + pad} dy={i === 0 ? 0 : nameSize * 1.2}>{l}</tspan>)}
      </text>
      <text x={x + pad} y={valueY} fill={ink} fontSize={valueSize} opacity={0.92}>{value}</text>
      {isNew && valueY + 16 < y + height && <text x={x + pad} y={valueY + 15} fill={ink} fontSize={10} fontWeight={700}>NOUVELLE</text>}
    </g>
  );
}

/** Treemap : chaque application est un pavé proportionnel au volume ; les plus petites sont regroupées. */
function AppTreemap({ top, unit, fresh, count }: { readonly top: TopEntry[]; readonly unit?: string; readonly fresh: Set<string>; readonly count?: number }) {
  // Sur téléphone, les pavés sont plus étroits : on regroupe davantage pour garder des noms lisibles.
  const narrow = useIsMobile();
  const share = narrow ? 0.06 : 0.04;
  const { tiles, grouped, rest } = narrow ? treemapItems(top, share, 6) : treemapItems(top, share, 10);
  const [open, setOpen] = useState(false);
  const total = top.reduce((s, t) => s + t.value, 0) || 1;
  const groupedTotal = grouped.reduce((s, t) => s + t.value, 0) + rest;
  // Applications du pavé « Autres » : toutes celles de la période moins celles qui ont leur pavé
  const named = tiles.filter((t) => t.label !== OTHERS).length;
  const othersCount = Math.max(grouped.length, (count ?? 0) - named);
  const undetailed = othersCount - grouped.length;
  const data = tiles.map((t) => t.label === OTHERS
    ? { name: `Autres (${othersCount} applications)`, size: t.value, fresh: false, other: true }
    : { name: t.label, size: t.value, fresh: fresh.has(t.label), other: false });
  return (
    <div>
      <div className="h-[280px] sm:h-[250px]" role="img" aria-label="Applications à risque, taille selon le volume envoyé">
        <ResponsiveContainer width="100%" height="100%">
          <Treemap data={data} dataKey="size" nameKey="name" isAnimationActive={false} content={<TreemapCell unit={unit} onOpenOthers={() => setOpen(true)} />}>
            <RechartsTooltip {...TOOLTIP_STYLE} formatter={(v, _n, item) => [formatValue(Number(v), unit), `${item?.payload?.name ?? ""}${item?.payload?.fresh ? " (nouvelle)" : ""}`]} />
          </Treemap>
        </ResponsiveContainer>
      </div>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Autres applications à risque ({othersCount})</DialogTitle>
            <DialogDescription>Applications pesant chacune moins de {Math.round(share * 100)} % du volume envoyé sur la période. Total : {formatValue(groupedTotal, unit)}.</DialogDescription>
          </DialogHeader>
          <ul className="max-h-[60vh] overflow-y-auto divide-y divide-border text-sm">
            {grouped.map((t) => (
              <li key={t.label} className="flex items-center gap-3 py-2">
                <span className="flex-1 min-w-0 break-words">{t.label}{fresh.has(t.label) && <span className="ml-2 rounded px-1.5 py-0.5 text-[10px] font-bold border border-border">NOUVELLE</span>}</span>
                <span className="font-semibold tabular-nums">{formatValue(t.value, unit)}</span>
                <span className="w-14 text-right text-xs text-muted-foreground tabular-nums">{t.value / total < 0.001 ? "< 0,1 %" : pctText(Math.round((t.value / total) * 1000) / 10)}</span>
              </li>
            ))}
            {rest > 0 && (
              <li className="flex items-center gap-3 py-2 text-muted-foreground">
                <span className="flex-1 min-w-0 break-words italic">{undetailed > 0 ? `${undetailed} petites applications non détaillées` : "Petites applications non détaillées"}</span>
                <span className="font-semibold tabular-nums">{formatValue(rest, unit)}</span>
                <span className="w-14 text-right text-xs tabular-nums">{rest / total < 0.001 ? "< 0,1 %" : pctText(Math.round((rest / total) * 1000) / 10)}</span>
              </li>
            )}
          </ul>
        </DialogContent>
      </Dialog>
    </div>
  );
}

/** Tuiles : une par application, avec le nombre de comptes concernés. */
function Tiles({ top }: { readonly top: TopEntry[] }) {
  if (top.length === 0) return <p className="text-sm text-muted-foreground">Aucun identifiant compromis sur la période.</p>;
  return (
    <div className="grid grid-cols-2 gap-2">
      {top.slice(0, 6).map((t) => (
        <div key={t.label} className="rounded-lg border border-border p-3">
          <p className="text-2xl font-bold tabular-nums" style={{ color: "var(--status-crit)" }}>{formatValue(t.value)}</p>
          <p className="text-xs text-muted-foreground line-clamp-2 break-words leading-tight" title={t.label}>{t.label}</p>
          <p className="text-[11px] text-muted-foreground">{t.value > 1 ? "alertes" : "alerte"}</p>
        </div>
      ))}
    </div>
  );
}

/** Colonnes empilées jour par jour (au plus 3 séries et « Autres »). */
function StackedDays({ series, days, field, title, noun }: { readonly series: string[]; readonly days: Record<string, number | string>[]; readonly field?: string; readonly title: string; readonly noun?: string }) {
  return (
    <div className="space-y-2">
      <div className="h-64" role="img" aria-label={`${title}, jour par jour`}>
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={days} margin={{ top: 10, right: 8, left: 4, bottom: 0 }} barCategoryGap={3}>
            <CartesianGrid vertical={false} stroke="hsl(var(--border))" />
            <XAxis dataKey="day" tick={AXIS_TICK} tickLine={false} axisLine={{ stroke: "hsl(var(--border))" }} tickFormatter={(d) => String(Number(String(d).slice(8, 10)))} minTickGap={8} />
            <YAxis tick={AXIS_TICK} tickLine={false} axisLine={false} width={52} tickFormatter={(v) => formatCompact(Number(v))} />
            <RechartsTooltip {...TOOLTIP_STYLE} labelFormatter={(d) => formatDay(String(d))} formatter={(v, n) => [formatValue(Number(v)), n === OTHERS ? OTHERS : displayLabel(field, String(n))]} />
            {series.map((s, i) => <Bar key={s} dataKey={s} stackId="a" fill={catColor(s, i)} stroke="hsl(var(--card))" strokeWidth={1} radius={i === series.length - 1 ? [4, 4, 0, 0] : 0} isAnimationActive={false} />)}
          </BarChart>
        </ResponsiveContainer>
      </div>
      <SeriesKey series={series} days={days} field={field} noun={noun} />
    </div>
  );
}

function SeriesKey({ series, days, field, noun }: { readonly series: string[]; readonly days: Record<string, number | string>[]; readonly field?: string; readonly noun?: string }) {
  const total = (s: string) => days.reduce((sum, d) => sum + (Number(d[s]) || 0), 0);
  return (
    <div className="space-y-1">
      <ul className="flex flex-wrap gap-x-5 gap-y-1 text-xs">
        {series.map((s, i) => (
          <li key={s} className="flex items-center gap-1.5">
            <span className="inline-block w-3 h-3 rounded-sm" style={{ background: catColor(s, i) }} />
            <span className="text-muted-foreground">{s === OTHERS ? OTHERS : displayLabel(field, s)}</span>
            <span className="font-semibold tabular-nums">{formatValue(total(s))}</span>
          </li>
        ))}
      </ul>
      {noun && <p className="text-[11px] text-muted-foreground">Total de la période en {noun}. Le détail de chaque jour s'affiche au survol.</p>}
    </div>
  );
}

/** Courbes jour par jour (au plus 3 séries et « Autres »), nom au bout de chaque courbe dans la légende. */
function DailyLines({ series, days, field, title, noun }: { readonly series: string[]; readonly days: Record<string, number | string>[]; readonly field?: string; readonly title: string; readonly noun?: string }) {
  return (
    <div className="space-y-2">
      <div className="h-64" role="img" aria-label={`${title}, jour par jour`}>
        <ResponsiveContainer width="100%" height="100%">
          <LineChart data={days} margin={{ top: 10, right: 8, left: 4, bottom: 0 }}>
            <CartesianGrid vertical={false} stroke="hsl(var(--border))" />
            <XAxis dataKey="day" tick={AXIS_TICK} tickLine={false} axisLine={{ stroke: "hsl(var(--border))" }} tickFormatter={(d) => String(Number(String(d).slice(8, 10)))} minTickGap={8} />
            <YAxis tick={AXIS_TICK} tickLine={false} axisLine={false} width={52} tickFormatter={(v) => formatCompact(Number(v))} />
            <RechartsTooltip {...TOOLTIP_STYLE} labelFormatter={(d) => formatDay(String(d))} formatter={(v, n) => [formatValue(Number(v)), n === OTHERS ? OTHERS : displayLabel(field, String(n))]} />
            {series.map((s, i) => <Line key={s} type="monotone" dataKey={s} stroke={catColor(s, i)} strokeWidth={2} strokeDasharray={s === OTHERS ? "4 3" : undefined} dot={false} activeDot={{ r: 5 }} isAnimationActive={false} />)}
          </LineChart>
        </ResponsiveContainer>
      </div>
      <SeriesKey series={series} days={days} field={field} noun={noun} />
    </div>
  );
}

/** Courbe d'un taux jour par jour, avec une ligne de référence en pointillé. */
function RateLine({ points, reference, title, format = pctText }: { readonly points: { day: string; value: number }[]; readonly reference: { value: number; label: string } | null; readonly title: string; readonly format?: (n: number) => string }) {
  return (
    <div className="h-56" role="img" aria-label={`${title}, jour par jour`}>
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={points} margin={{ top: 14, right: 12, left: 4, bottom: 0 }}>
          <CartesianGrid vertical={false} stroke="hsl(var(--border))" />
          <XAxis dataKey="day" tick={AXIS_TICK} tickLine={false} axisLine={{ stroke: "hsl(var(--border))" }} tickFormatter={(d) => String(Number(String(d).slice(8, 10)))} minTickGap={8} />
          <YAxis tick={AXIS_TICK} tickLine={false} axisLine={false} width={44} domain={[(min: number) => Math.max(0, Math.floor(min - 1)), (max: number) => Math.min(100, Math.ceil(max + 1))]} tickFormatter={(v) => pctText(Math.round(Number(v) * 10) / 10)} />
          <RechartsTooltip {...TOOLTIP_STYLE} labelFormatter={(d) => formatDay(String(d))} separator="" formatter={(v) => [format(Number(v)), ""]} />
          {reference && <ReferenceLine y={reference.value} ifOverflow="extendDomain" stroke="hsl(var(--muted-foreground))" strokeDasharray="5 4" />}
          <Line type="monotone" dataKey="value" stroke="var(--viz-1)" strokeWidth={2.5} dot={{ r: 3, fill: "var(--viz-1)" }} activeDot={{ r: 6 }} isAnimationActive={false} />
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}

/** Jauge en demi-cercle (0 à 100 %), avec un repère (période précédente ou cible). */
function Gauge({ value, marker, markerLabel }: { readonly value: number; readonly marker: number | null; readonly markerLabel: string }) {
  const r = 90, cx = 110, cy = 105;
  const pt = (p: number) => { const a = Math.PI * (1 - p / 100); return [cx + r * Math.cos(a), cy - r * Math.sin(a)]; };
  const arc = (p: number) => { const [x, y] = pt(p); return `M ${cx - r} ${cy} A ${r} ${r} 0 0 1 ${x} ${y}`; };
  const m = marker === null ? null : pt(Math.max(0, Math.min(100, marker)));
  const inner = (p: number) => { const a = Math.PI * (1 - p / 100); return [cx + (r - 22) * Math.cos(a), cy - (r - 22) * Math.sin(a)]; };
  return (
    <div className="w-full max-w-sm mx-auto">
    <svg viewBox="0 0 220 118" className="w-full" role="img" aria-label={`Jauge : ${ratePct(value)}, ${markerLabel}`}>
      <path d={arc(100)} fill="none" stroke="hsl(var(--muted))" strokeWidth={20} strokeLinecap="round" />
      <path d={arc(Math.max(0.5, Math.min(100, value)))} fill="none" stroke="var(--viz-strong)" strokeWidth={20} strokeLinecap="round" />
      {m && marker !== null && (
        <>
          <line x1={inner(marker)[0]} y1={inner(marker)[1]} x2={m[0] + (m[0] - cx) * 0.12} y2={m[1] + (m[1] - cy) * 0.12} stroke="hsl(var(--foreground))" strokeWidth={2.5} />
          <title>{markerLabel}</title>
        </>
      )}
      <text x={cx} y={cy - 12} textAnchor="middle" fontSize={30} fontWeight={700} fill="hsl(var(--foreground))">{ratePct(value)}</text>
    </svg>
    <p className="text-xs text-muted-foreground text-center mt-1">{markerLabel}</p>
    </div>
  );
}

/** Anneau d'une part (0 à 100 %) avec un repère de cible. */
function TargetRing({ value, target }: { readonly value: number; readonly target: number }) {
  const r = 70, c = 2 * Math.PI * r;
  const a = (p: number) => (Math.PI * 2 * p) / 100 - Math.PI / 2;
  const tick = (len: number) => [90 + (r + len) * Math.cos(a(target)), 90 + (r + len) * Math.sin(a(target))];
  return (
    <svg viewBox="0 0 180 180" className="w-48 h-48 mx-auto" role="img" aria-label={`${pctText(value)}, cible ${target} %`}>
      <circle cx={90} cy={90} r={r} fill="none" stroke="hsl(var(--muted))" strokeWidth={18} />
      <circle cx={90} cy={90} r={r} fill="none" stroke="var(--viz-strong)" strokeWidth={18} strokeDasharray={`${(c * Math.min(100, value)) / 100} ${c}`} transform="rotate(-90 90 90)" strokeLinecap="butt" />
      <line x1={tick(-14)[0]} y1={tick(-14)[1]} x2={tick(14)[0]} y2={tick(14)[1]} stroke="hsl(var(--foreground))" strokeWidth={3} />
      <text x={90} y={92} textAnchor="middle" fontSize={28} fontWeight={700} fill="hsl(var(--foreground))">{pctText(value)}</text>
      <text x={90} y={112} textAnchor="middle" fontSize={11} fill="hsl(var(--muted-foreground))">cible {target} %</text>
    </svg>
  );
}

/** Gaufre de 100 cases : une case = 1 % de l'activité. */
function Waffle({ top, pattern, field }: { readonly top: TopEntry[]; readonly pattern: RegExp; readonly field?: string }) {
  const ordered = [...top.filter((t) => pattern.test(t.label)), ...top.filter((t) => !pattern.test(t.label))];
  const cells = waffle(ordered);
  const colors = ["var(--viz-cat-1)", "var(--viz-cat-2)", "var(--viz-other)"];
  const flat = cells.flatMap((c, i) => Array.from({ length: c.cells }, () => colors[Math.min(i, 2)]));
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-10 gap-1 w-full max-w-[220px] mx-auto" role="img" aria-label="Répartition sur 100 cases">
        {flat.map((col, i) => <span key={i} className="aspect-square rounded-[3px]" style={{ background: col }} />)}
      </div>
      <ul className="space-y-1 text-sm">
        {cells.map((c, i) => (
          <li key={c.label} className="flex items-center gap-2">
            <span className="inline-block w-3 h-3 rounded-sm" style={{ background: colors[Math.min(i, 2)] }} />
            <span className="flex-1">{displayLabel(field, c.label)}</span>
            <span className="font-semibold tabular-nums">{c.cells} %</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Sévérités : barre segmentée de la plus grave à la moins grave, et compteurs. */
function SeverityStrip({ top, field }: { readonly top: TopEntry[]; readonly field?: string }) {
  const ordered = [...top].sort((a, b) => severityRank(a.label) - severityRank(b.label));
  const total = ordered.reduce((s, t) => s + t.value, 0);
  if (total === 0) return <p className="text-sm text-muted-foreground">Aucun incident sur la période.</p>;
  const ramp = ["var(--viz-heat-4)", "var(--viz-heat-3)", "var(--viz-heat-2)", "var(--viz-heat-1)", "var(--viz-heat-0)"];
  return (
    <div className="space-y-4">
      <div className="flex h-8 w-full gap-0.5 overflow-hidden rounded-md">
        {ordered.map((t, i) => <div key={t.label} title={`${displayLabel(field, t.label)} : ${formatValue(t.value)}`} style={{ width: `${(t.value / total) * 100}%`, background: ramp[Math.min(i, 4)] }} />)}
      </div>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-[repeat(auto-fit,minmax(9rem,1fr))]">
        {ordered.map((t, i) => (
          <div key={t.label} className="rounded-lg border border-border p-3">
            <p className="text-xs text-muted-foreground flex items-center gap-1.5"><span className="inline-block w-2.5 h-2.5 rounded-sm border border-border" style={{ background: ramp[Math.min(i, 4)] }} />{displayLabel(field, t.label)}</p>
            <p className="text-2xl font-bold tabular-nums">{formatValue(t.value)}</p>
          </div>
        ))}
      </div>
    </div>
  );
}

// --- Les cinq thèmes -------------------------------------------------------

function ShadowTheme(d: ThemeData) {
  const vol = d.q("shadow_risky_volume"), apps = d.q("shadow_risky_apps");
  const volNow = nowOf(d, "shadow_risky_volume");
  const volPrev = vol ? figures(vol, d.results, d.period, d.scope).prev : null;
  const appsNow = nowOf(d, "shadow_risky_apps");
  const before = apps ? figures(apps, d.results, d.period, d.scope).prev : null;
  const fresh = appsNow && before ? newLabels(namesOf(appsNow), namesOf(before)) ?? [] : [];
  const t = volNow && volPrev ? trend(volNow.value, volPrev.value) : null;
  const days = vol && d.scope.domain === "all" ? dailySeries(vol, d.results, d.period).map((x) => ({ day: x.day, value: x.value })) : [];
  const threats = nowOf(d, "threats_blocked"), creds = nowOf(d, "compromised_credentials"), uba = nowOf(d, "uba_alerts");
  return (
    <>
      <StatBand items={[
        { label: "Volume vers des applications à risque", value: volNow ? formatValue(volNow.value, vol?.display.unit) : "—", sub: t === null ? undefined : `${t > 0 ? "+" : ""}${t} % vs période précédente`, help: COMEX_HELP.shadow_risky_volume },
        { label: "Applications à risque utilisées", value: appsNow?.top ? formatValue(namesOf(appsNow)?.length ?? 0) : "—", sub: "confiance faible ou basse", help: VISUAL_HELP.shadow_apps_count },
        { label: "Nouvelles sur la période", value: appsNow ? formatValue(fresh.length) : "—", sub: fresh.length ? fresh.slice(0, 3).join(", ") + (fresh.length > 3 ? "…" : "") : "aucune nouvelle application", help: "Applications à risque qui n'apparaissaient pas sur la période précédente : chacune mérite une décision (bloquer, encadrer ou remplacer)." },
      ]} />
      <div className="grid gap-4 lg:grid-cols-2">
        <Panel title="Volume envoyé jour par jour" help={VISUAL_HELP.shadow_daily} sub="Volume envoyé chaque jour vers des applications à confiance faible ou basse">
          {days.length > 1 ? <DailyArea points={days} format={(n) => formatValue(n, vol?.display.unit)} title="Volume à risque" className="h-[220px] sm:h-[250px]" /> : noDaily(d.scope.domain)}
        </Panel>
        <Panel title="Où partent les données" help={VISUAL_HELP.shadow_treemap} sub="Volume reçu sur la période par application à risque (taille du pavé). Cliquez sur « Autres » pour le détail.">
          {appsNow?.top?.length ? <AppTreemap top={appsNow.top} unit={apps?.display.unit} fresh={new Set(fresh)} count={namesOf(appsNow)?.length} /> : <p className="text-sm text-muted-foreground">Aucune donnée sur la période.</p>}
        </Panel>
      </div>
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
        <Panel title="Menaces bloquées" help={QUERY_HELP.threats_blocked} sub="Nombre de menaces bloquées, par type">
          {threats?.top?.length ? <Donut top={threats.top} field={d.q("threats_blocked")?.display.label} noun={COUNT_NOUN.threats_blocked} /> : <p className="text-sm text-muted-foreground">Aucune menace sur la période.</p>}
        </Panel>
        <Panel title="Identifiants compromis" help={VISUAL_HELP.credentials_tiles} sub="Nombre d'alertes par application : comptes à réinitialiser">
          <Tiles top={creds?.top ?? []} />
        </Panel>
        <Panel title="Comportements anormaux (UBA)" help={QUERY_HELP.uba_alerts} sub="Nombre d'alertes, par type de comportement">
          {uba?.top?.length ? <RankBars top={uba.top} field={d.q("uba_alerts")?.display.label} limit={5} title="Comportements anormaux" /> : <p className="text-sm text-muted-foreground">Aucune alerte sur la période.</p>}
        </Panel>
        {d.q("managed_apps_share") && <QueryCard query={d.q("managed_apps_share")!} results={d.results} period={d.period} scope={d.scope} />}
      </div>
    </>
  );
}

function DlpTheme(d: ThemeData) {
  const alerts = d.q("dlp_alerts");
  const now = nowOf(d, "dlp_alerts");
  const prev = alerts ? figures(alerts, d.results, d.period, d.scope).prev : null;
  const sev = nowOf(d, "dlp_incident_severity");
  const blocked = now ? share(now.top, /^block/i) : null;
  const grave = sev?.top ? sev.top.filter((t) => severityRank(t.label) <= 1).reduce((s, t) => s + t.value, 0) : null;
  const t = now && prev ? trend(now.value, prev.value) : null;
  const breakdown = alerts && d.scope.domain === "all" ? dailyBreakdown(alerts, d.results, d.period, 3) : null;
  const byApp = nowOf(d, "dlp_by_app");
  return (
    <>
      <StatBand items={[
        { label: "Alertes DLP", value: now ? formatValue(now.value) : "—", sub: `alertes sur la période${t === null ? "" : ` · ${t > 0 ? "+" : ""}${t} % vs période précédente`}`, help: VISUAL_HELP.dlp_count },
        { label: "Part bloquée", value: blocked === null ? "—" : pctText(blocked), sub: "envois arrêtés par Netskope", help: "Part des alertes DLP dont l'envoi a été bloqué. Le reste a seulement été signalé ou a fait l'objet d'un avertissement." },
        { label: "Incidents graves", value: grave === null ? "—" : formatValue(grave), sub: "incidents de sévérité haute ou critique", help: VISUAL_HELP.dlp_grave },
      ]} />
      <div className="grid gap-4 lg:grid-cols-5">
        <Panel className="lg:col-span-3" title="Alertes jour par jour, selon l'action" help={VISUAL_HELP.dlp_daily} sub="Nombre d'alertes DLP par jour : bloquées, alerte seule ou utilisateur averti">
          {breakdown && breakdown.days.length > 1
            ? <StackedDays series={breakdown.series} days={breakdown.days} field={alerts?.display.label} title="Alertes DLP" noun="alertes DLP" />
            : now?.top?.length ? <Donut top={now.top} field={alerts?.display.label} noun={COUNT_NOUN.dlp_alerts} /> : <p className="text-sm text-muted-foreground">Aucune alerte DLP sur la période.</p>}
        </Panel>
        <Panel className="lg:col-span-2" title="Par où les données tentent de sortir" help={VISUAL_HELP.dlp_apps} sub="Nombre d'alertes DLP par application">
          {byApp?.top?.length ? <RankBars top={byApp.top} field={d.q("dlp_by_app")?.display.label} limit={6} title="Applications par lesquelles des données tentent de sortir" /> : <p className="text-sm text-muted-foreground">Aucune alerte sur la période.</p>}
        </Panel>
      </div>
      <Panel title="Incidents DLP par sévérité" help={VISUAL_HELP.dlp_severity} sub="Nombre d'incidents, du plus grave (foncé) au moins grave (clair)">
        <SeverityStrip top={sev?.top ?? []} field={d.q("dlp_incident_severity")?.display.label} />
      </Panel>
    </>
  );
}

function GenaiTheme(d: ThemeData) {
  const users = d.q("genai_users");
  const now = nowOf(d, "genai_users");
  const prev = users ? figures(users, d.results, d.period, d.scope).prev : null;
  const sensitive = nowOf(d, "genai_dlp");
  const t = now && prev ? trend(now.value, prev.value) : null;
  const breakdown = users && d.scope.domain === "all" ? dailyBreakdown(users, d.results, d.period, 3) : null;
  return (
    <>
      <StatBand items={[
        { label: "Actions dans des outils d'IA", value: now ? formatValue(now.value) : "—", sub: `actions sur la période${t === null ? "" : ` · ${t > 0 ? "+" : ""}${t} % vs période précédente`}`, help: `${QUERY_HELP.genai_users} ${ACTION_NOTE}` },
        { label: "Outils utilisés", value: now?.top ? formatValue(namesOf(now)?.length ?? 0) : "—", sub: now?.top?.[0] ? `le plus utilisé : ${displayLabel(users?.display.label, now.top[0].label)}` : undefined, help: "Nombre d'outils d'IA générative différents utilisés sur la période." },
        { label: "Envois de données sensibles", value: sensitive ? formatValue(sensitive.value) : "—", sub: "alertes DLP vers des outils d'IA", help: QUERY_HELP.genai_dlp },
      ]} />
      <div className="grid gap-4 lg:grid-cols-5">
        <Panel className="lg:col-span-3" title="Actions par jour dans les principaux outils" help={VISUAL_HELP.genai_daily} sub="Nombre d'actions par jour : les trois outils les plus utilisés de la période, les autres regroupés">
          {breakdown && breakdown.days.length > 1 ? <DailyLines series={breakdown.series} days={breakdown.days} field={users?.display.label} title="Actions IA" noun="actions" /> : noDaily(d.scope.domain)}
        </Panel>
        <Panel className="lg:col-span-2" title="Part de chaque outil" help={VISUAL_HELP.genai_share} sub="En nombre d'actions sur la période">
          {now?.top?.length ? <Donut top={now.top} field={users?.display.label} noun={COUNT_NOUN.genai_users} /> : <p className="text-sm text-muted-foreground">Aucune activité sur la période.</p>}
        </Panel>
      </div>
      <Panel title="Données sensibles envoyées vers l'IA, par outil" help={QUERY_HELP.genai_dlp}
        sub={sensitive && sensitive.value > 0 ? <span style={{ color: "var(--status-warn)" }}>Chaque envoi est une donnée de l'entreprise potentiellement réutilisée par un service externe.</span> : undefined}>
        {sensitive?.top?.length ? <RankBars top={sensitive.top} field={d.q("genai_dlp")?.display.label} limit={6} title="Données sensibles envoyées aux IA" /> : <p className="text-sm text-muted-foreground">Aucun envoi détecté sur la période.</p>}
      </Panel>
    </>
  );
}

function CoachingTheme(d: ThemeData) {
  const q = d.q("coaching_decisions");
  const fig = q ? figures(q, d.results, d.period, d.scope) : { now: null, prev: null };
  const rate = abandonRate(fig.now?.top ?? null);
  const prevRate = abandonRate(fig.prev?.top ?? null);
  const get = (l: string) => fig.now?.top?.find((t) => t.label.toLowerCase() === l)?.value ?? 0;
  const days = q && d.scope.domain === "all"
    ? dailySeries(q, d.results, d.period).flatMap((x) => { const v = abandonRate(x.top); return v === null ? [] : [{ day: x.day, value: v }]; })
    : [];
  return (
    <>
      <StatBand items={[
        { label: "Taux d'abandon", value: rate === null ? "—" : ratePct(rate), sub: prevRate === null ? undefined : `période précédente : ${ratePct(prevRate)}`, help: COMEX_HELP.coaching_decisions },
        { label: "Avertissements affichés", value: fig.now ? formatValue(get("useralert")) : "—", sub: "messages d'avertissement vus par les utilisateurs", help: VISUAL_HELP.coaching_warned },
        { label: "Contournements", value: fig.now ? formatValue(get("bypass")) : "—", sub: "avertissements passés outre avec une justification", help: "Avertissements après lesquels l'utilisateur a poursuivi en donnant une justification. Un nombre élevé peut signaler une règle mal comprise ou trop contraignante." },
      ]} />
      <div className="grid gap-4 lg:grid-cols-2">
        <Panel title="Efficacité des avertissements" help={VISUAL_HELP.coaching_gauge} sub="Part des avertissements après lesquels l'utilisateur renonce">
          {rate === null ? <p className="text-sm text-muted-foreground">Aucun avertissement sur la période.</p> : <Gauge value={rate} marker={prevRate} markerLabel={prevRate === null ? "pas de période précédente" : `repère : période précédente (${ratePct(prevRate)})`} />}
        </Panel>
        <Panel title="Ce que font les utilisateurs avertis" help={QUERY_HELP.coaching_decisions} sub="Nombre d'avertissements, puis ce qui a suivi">
          {fig.now?.top?.length ? <Funnel top={fig.now.top} /> : <p className="text-sm text-muted-foreground">Aucun avertissement sur la période.</p>}
        </Panel>
      </div>
      <Panel title="Taux d'abandon jour par jour" help={VISUAL_HELP.coaching_daily} sub={prevRate !== null ? `Le pointillé rappelle le taux de la période précédente (${ratePct(prevRate)})` : undefined}>
        {days.length > 1 ? <RateLine points={days} reference={prevRate === null ? null : { value: prevRate, label: "période précédente" }} title="Taux d'abandon" format={ratePct} /> : noDaily(d.scope.domain)}
      </Panel>
    </>
  );
}

function HygieneTheme(d: ThemeData) {
  const q = d.q("clients_status");
  const now = nowOf(d, "clients_status");
  const protectedPct = now ? share(now.top, STACKS.clients_status) : null;
  const without = now?.top ? now.top.filter((t) => !STACKS.clients_status.test(t.label)).reduce((s, t) => s + t.value, 0) : null;
  const devices = nowOf(d, "unmanaged_devices");
  // Non géré au sens strict, comme la gaufre ; les actions non classées sont signalées à part
  const unmanagedPct = devices ? share(devices.top, /^unmanaged$/i) : null;
  const managedPct = devices ? share(devices.top, STACKS.unmanaged_devices) : null;
  const unclassifiedPct = unmanagedPct === null || managedPct === null ? null : Math.round((100 - managedPct - unmanagedPct) * 10) / 10;
  const days = q && d.scope.domain === "all"
    ? dailySeries(q, d.results, d.period).flatMap((x) => { const v = share(x.top, STACKS.clients_status); return v === null ? [] : [{ day: x.day, value: v }]; })
    : [];
  return (
    <>
      <StatBand items={[
        { label: "Postes protégés", value: protectedPct === null ? "—" : pctText(protectedPct), sub: now ? `sur ${formatValue(now.value)} postes` : undefined, help: COMEX_HELP.clients_status },
        { label: "Postes sans client actif", value: without === null ? "—" : formatValue(without), sub: "postes dont le client Netskope est désactivé", help: VISUAL_HELP.clients_without },
        { label: "Activité depuis des appareils non gérés", value: unmanagedPct === null ? "—" : pctText(unmanagedPct), sub: `des actions cloud viennent d'un appareil non géré${unclassifiedPct ? ` · ${pctText(unclassifiedPct)} sans classement` : ""}`, help: `${QUERY_HELP.unmanaged_devices} ${ACTION_NOTE}` },
      ]} />
      <div className="grid gap-4 lg:grid-cols-3">
        <Panel title="Couverture des postes" help={VISUAL_HELP.clients_ring} sub="Le trait marque la cible de 98 %">
          {protectedPct === null ? <p className="text-sm text-muted-foreground">Pas de données sur la période (droit Client Status à vérifier).</p> : (
            <div className="space-y-3">
              <TargetRing value={protectedPct} target={98} />
              {now?.top && <Legend items={[...now.top].sort((a, b) => b.value - a.value)} field={q?.display.label} />}
              <p className="text-[11px] text-muted-foreground">En nombre de postes.</p>
            </div>
          )}
        </Panel>
        <Panel title="Appareils utilisés" help={QUERY_HELP.unmanaged_devices} sub="Une case = 1 % des actions cloud de la période">
          {devices?.top?.length ? <Waffle top={devices.top} pattern={STACKS.unmanaged_devices} field={d.q("unmanaged_devices")?.display.label} /> : <p className="text-sm text-muted-foreground">Pas de données sur la période.</p>}
        </Panel>
        <Panel title="Postes protégés jour par jour" help={VISUAL_HELP.clients_daily} sub="Le pointillé marque la cible (98 %)">
          {days.length > 1 ? <RateLine points={days} reference={{ value: 98, label: "cible 98 %" }} title="Postes protégés" /> : noDaily(d.scope.domain)}
        </Panel>
      </div>
    </>
  );
}

const THEME_VIEWS: Record<NsAxis, (d: ThemeData) => JSX.Element> = {
  surface: ShadowTheme, dlp: DlpTheme, genai: GenaiTheme, coaching: CoachingTheme, hygiene: HygieneTheme,
};

export function ThemeTab({ axis, question, queries, results, period, scope }: {
  readonly axis: NsAxis; readonly question: string; readonly queries: NsQuery[]; readonly results: NsResult[]; readonly period: NsPeriod; readonly scope: Scope;
}) {
  const own = queries.filter((q) => q.axis === axis);
  if (own.length === 0) return <p className="text-sm text-muted-foreground">Aucun indicateur actif pour ce thème.</p>;
  const View = THEME_VIEWS[axis];
  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">{question}</p>
      <View q={(k) => own.find((x) => x.key === k)} results={results} period={period} scope={scope} />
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
    if ("abandon" in c) {
      // Part des avertis qui poursuivent, sans arrondi : une seule poursuite reste visible
      const a = abandonRate(f.top);
      if (a === null) return null;
      const get = (l: string) => f.top.find((t) => t.label.toLowerCase() === l)?.value ?? 0;
      return ((get("proceed") + get("bypass")) / get("useralert")) * 100;
    }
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
                    const text = "abandon" in c ? (v > 0 && v < 0.01 ? "< 0,01 %" : ratePct(Math.round(v * 100) / 100)) : formatValue(v, unit);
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
