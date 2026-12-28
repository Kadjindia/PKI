// Netskope : indicateurs de pilotage calculés à partir des résultats agrégés enregistrés
// chaque jour par netskope-proxy (catalogue de requêtes réglable depuis le Studio).

export type NsAxis = "surface" | "dlp" | "genai" | "coaching" | "hygiene";

export interface NsDisplay { shape: "value" | "top" | "count"; agg?: "sum" | "last"; label?: string; value?: string; unit?: string }
export interface NsQuery { key: string; axis: NsAxis; label: string; period: "day" | "month"; display: NsDisplay; enabled: boolean }
export interface NsResult {
  query_key: string;
  period: "day" | "month";
  period_start: string;
  status: "done" | "error";
  http_status: number | null;
  /** labels : tous les libellés du jour pour un classement (le détail est limité aux plus forts). */
  result: { rows: Record<string, unknown>[]; total: number; labels?: string[] } | null;
  error: string | null;
}

export const AXES: { key: NsAxis; title: string; question: string }[] = [
  { key: "surface", title: "Surface d'attaque et Shadow IT", question: "Utilise-t-on des outils dangereux sans que je le sache ?" },
  { key: "dlp", title: "Patrimoine et conformité (DLP)", question: "Des données sensibles sortent-elles ?" },
  { key: "genai", title: "IA générative", question: "Nos données partent-elles dans des IA ?" },
  { key: "coaching", title: "Culture cyber", question: "Les utilisateurs apprennent-ils de leurs erreurs ?" },
  { key: "hygiene", title: "Hygiène et Zero Trust", question: "Tous les postes sont-ils protégés ?" },
];

export type TopEntry = { label: string; value: number };

export type Indicator =
  | { state: "missing" }
  | { state: "error"; httpStatus: number | null; error: string | null }
  | { state: "ok"; value: number; previous: number | null; top: TopEntry[] | null };

const toNumber = (v: unknown): number | null => {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v))) return Number(v);
  return null;
};

/** Remonte les clés de regroupement ({"_id": {"app": "X"}, "total": 3}) au premier niveau. */
export function flattenRow(row: Record<string, unknown>): Record<string, unknown> {
  const id = row._id;
  if (!id || typeof id !== "object" || Array.isArray(id)) return row;
  const { _id: _ignored, ...rest } = row;
  return { ...(id as Record<string, unknown>), ...rest };
}

/** Valeur numérique d'une ligne : le champ demandé, sinon le premier champ numérique hors libellé. */
export function rowValue(row: Record<string, unknown>, field?: string, labelField?: string): number {
  if (field && field in row) return toNumber(row[field]) ?? 0;
  for (const [k, v] of Object.entries(row)) {
    if (k === labelField) continue;
    const n = toNumber(v);
    if (n !== null) return n;
  }
  return 0;
}

/** Mois précédent, au format AAAA-MM. */
export function previousMonth(month: string): string {
  const [y, m] = month.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 2, 1));
  return d.toISOString().slice(0, 7);
}

// ---------------------------------------------------------------------------
// Périodes : jours UTC entiers, bornes incluses (les calculs Netskope sont journaliers, en UTC)
// ---------------------------------------------------------------------------

export type TimePrefix = "last" | "this";
export type TimeUnit = "days" | "months" | "years";
/** Période de jours UTC, bornes incluses, au format AAAA-MM-JJ. */
export interface NsPeriod { from: string; to: string }

const DAY_MS = 24 * 3600 * 1000;
const isoDay = (t: number) => new Date(t).toISOString().slice(0, 10);
const dayMs = (d: string) => Date.parse(`${d}T00:00:00Z`);

/** Un mois AAAA-MM devient la période du 1er au dernier jour. */
export function monthPeriod(month: string): NsPeriod {
  const [y, m] = month.split("-").map(Number);
  return { from: `${month}-01`, to: isoDay(Date.UTC(y, m, 0)) };
}
const toPeriod = (p: NsPeriod | string): NsPeriod => (typeof p === "string" ? monthPeriod(p) : p);

/** Nombre de jours de la période (0 si elle est vide). */
export const periodDays = (p: NsPeriod): number => Math.max(0, Math.round((dayMs(p.to) - dayMs(p.from)) / DAY_MS) + 1);
const inPeriod = (day: string, p: NsPeriod) => day >= p.from && day <= p.to;

/**
 * Période choisie avec le filtre « Dernier(s) / Ce-Cette », comme sur Cortex et Varonis.
 * Le dernier jour calculé est la veille : la journée en cours n'est calculée que le lendemain.
 */
export function nsPeriod(prefix: TimePrefix, value: number, unit: TimeUnit, now = new Date()): NsPeriod {
  const y = now.getUTCFullYear(), m = now.getUTCMonth(), d = now.getUTCDate();
  const today = Date.UTC(y, m, d);
  const yesterday = isoDay(today - DAY_MS);
  if (prefix === "this") {
    if (unit === "days") return { from: isoDay(today), to: isoDay(today) };
    if (unit === "months") return { from: isoDay(Date.UTC(y, m, 1)), to: yesterday };
    return { from: isoDay(Date.UTC(y, 0, 1)), to: yesterday };
  }
  const n = Math.max(1, Math.floor(value) || 1);
  if (unit === "days") return { from: isoDay(today - n * DAY_MS), to: yesterday };
  if (unit === "months") return { from: isoDay(Date.UTC(y, m - n, d)), to: yesterday };
  return { from: isoDay(Date.UTC(y - n, m, d)), to: yesterday };
}

/** Période de même durée juste avant, pour les comparaisons. */
export function previousPeriod(p: NsPeriod): NsPeriod {
  const n = Math.max(1, periodDays(p));
  return { from: isoDay(dayMs(p.from) - n * DAY_MS), to: isoDay(dayMs(p.from) - DAY_MS) };
}

const fmtDay = (d: string, withYear: boolean) => new Date(`${d}T00:00:00Z`).toLocaleDateString("fr-FR", { day: "numeric", month: "short", ...(withYear ? { year: "numeric" } : {}), timeZone: "UTC" });
/** « du 14 nov. au 13 déc. 2026 » (heure UTC). */
export function periodLabel(p: NsPeriod): string {
  if (periodDays(p) === 0) return "période vide";
  if (p.from === p.to) return `le ${fmtDay(p.from, true)}`;
  return `du ${fmtDay(p.from, p.from.slice(0, 4) !== p.to.slice(0, 4))} au ${fmtDay(p.to, true)}`;
}

/** Premier et dernier jour calculés avec succès. */
export function dataCoverage(results: NsResult[]): { oldest: string; newest: string } | null {
  const days = results.filter((r) => r.status === "done").map((r) => r.period_start.slice(0, 10)).sort();
  return days.length ? { oldest: days[0], newest: days[days.length - 1] } : null;
}

/** Valeur (et classement) d'une requête sur une période (ou un mois AAAA-MM). */
export function monthFigure(q: NsQuery, results: NsResult[], period: NsPeriod | string): { value: number; top: TopEntry[] | null; names?: string[] } | null {
  const p = toPeriod(period);
  const rows = results
    .filter((r) => r.query_key === q.key && r.status === "done" && r.result && inPeriod(r.period_start.slice(0, 10), p))
    .sort((a, b) => a.period_start.localeCompare(b.period_start));
  if (rows.length === 0) return null;
  const agg = q.display.agg ?? (q.period === "month" ? "last" : "sum");
  const used = agg === "last" ? [rows[rows.length - 1]] : rows;

  if (q.display.shape === "count") {
    return { value: used.reduce((s, r) => s + (r.result?.total ?? 0), 0), top: null };
  }
  if (q.display.shape === "value") {
    const value = used.reduce((s, r) => s + (r.result!.rows[0] ? rowValue(flattenRow(r.result!.rows[0]), q.display.value) : 0), 0);
    return { value, top: null };
  }
  const byLabel = new Map<string, number>();
  for (const r of used) {
    for (const raw of r.result!.rows) {
      const row = flattenRow(raw);
      const label = String(row[q.display.label ?? ""] ?? "—");
      byLabel.set(label, (byLabel.get(label) ?? 0) + rowValue(row, q.display.value, q.display.label));
    }
  }
  const top = [...byLabel.entries()].map(([label, value]) => ({ label, value })).sort((a, b) => b.value - a.value);
  // Éléments distincts de la période : liste complète de chaque jour, sinon les lignes gardées
  const names = new Set(top.map((t) => t.label).filter((l) => l !== OTHERS && l !== "" && l !== "—"));
  for (const r of used) for (const l of r.result!.labels ?? []) if (l !== OTHERS) names.add(l);
  return { value: top.reduce((s, t) => s + t.value, 0), top, names: [...names] };
}
export const periodFigure = monthFigure;

/**
 * Indicateur d'une requête sur une période : valeur, valeur de la période précédente de même
 * durée, ou raison de son absence.
 */
export function indicator(q: NsQuery, results: NsResult[], period: NsPeriod | string): Indicator {
  const p = toPeriod(period);
  const own = results.filter((r) => r.query_key === q.key);
  const current = monthFigure(q, own, p);
  if (current) return { state: "ok", value: current.value, top: current.top, previous: monthFigure(q, own, previousPeriod(p))?.value ?? null };
  const sorted = [...own].sort((a, b) => a.period_start.localeCompare(b.period_start));
  const last = sorted[sorted.length - 1];
  if (last?.status === "error") return { state: "error", httpStatus: last.http_status, error: last.error };
  return { state: "missing" };
}

/** Intervalles des petites colonnes : jours, semaines (lundi) ou mois selon la durée. */
export interface Bucket { key: string; label: string; period: NsPeriod; partial: boolean }
export function periodBuckets(p: NsPeriod): Bucket[] {
  const n = periodDays(p);
  if (n === 0) return [];
  const g = n <= 45 ? "day" : n <= 180 ? "week" : "month";
  const out: Bucket[] = [];
  let t = dayMs(p.from);
  const end = dayMs(p.to);
  while (t <= end) {
    const d = new Date(t);
    let start = t, next: number, label: string;
    if (g === "day") { next = t + DAY_MS; label = String(d.getUTCDate()); }
    else if (g === "week") {
      start = t - ((d.getUTCDay() + 6) % 7) * DAY_MS;
      next = start + 7 * DAY_MS;
      label = new Date(start).toLocaleDateString("fr-FR", { day: "numeric", month: "numeric", timeZone: "UTC" });
    } else {
      start = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
      next = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1);
      label = d.toLocaleDateString("fr-FR", { month: "short", timeZone: "UTC" });
    }
    const from = Math.max(start, dayMs(p.from)), to = Math.min(next - DAY_MS, end);
    out.push({ key: isoDay(from), label, period: { from: isoDay(from), to: isoDay(to) }, partial: from !== start || to !== next - DAY_MS });
    t = next;
  }
  return out;
}

/** Part (en %) des entrées dont le libellé correspond, sur le total. */
export function share(top: TopEntry[] | null, pattern: RegExp): number | null {
  if (!top) return null;
  const total = top.reduce((s, t) => s + t.value, 0);
  if (total === 0) return null;
  return Math.round((top.filter((t) => pattern.test(t.label)).reduce((s, t) => s + t.value, 0) / total) * 1000) / 10;
}

/** Taux d'abandon (en %) après avertissement : 1 − (proceed + bypass) / useralert. */
export function abandonRate(top: TopEntry[] | null): number | null {
  if (!top) return null;
  const get = (l: string) => top.find((t) => t.label.toLowerCase() === l)?.value ?? 0;
  const warned = get("useralert");
  if (warned === 0) return null;
  const went = get("proceed") + get("bypass");
  return Math.max(0, Math.round((1 - went / warned) * 10000) / 100);
}

const LABELS: Record<string, Record<string, string>> = {
  app: { "": "Application non identifiée" },
  ccl: { poor: "Faible", low: "Bas", medium: "Moyen", high: "Élevé", excellent: "Excellent", unknown: "Inconnu", "": "Non évalué" },
  user_status: { "1": "Actif", "0": "Inactif", "": "Inconnu" },
  // Statut du client Netskope (dernier événement du poste) : 0 = activé, 1 = désactivé
  "last_seen_device_event.status": { "0": "Activé", "1": "Désactivé", "": "Inconnu" },
  action: { useralert: "Avertis", proceed: "Ont poursuivi", bypass: "Ont contourné (justification)", block: "Bloqué", allow: "Autorisé", alert: "Alerte", "": "Sans action" },
  status: { new: "Nouveau (non traité)" },
  alert_type: { malsite: "Site malveillant", malware: "Logiciel malveillant", ips: "Intrusion (IPS)", "compromised credential": "Identifiant compromis", dlp: "DLP", uba: "Comportement anormal" },
  managed_app: { true: "Gérée", false: "Non gérée", yes: "Gérée", no: "Non gérée", "": "Non renseigné" },
  device_classification: { managed: "Géré", unmanaged: "Non géré", "not configured": "Non configuré", unknown: "Inconnu", "": "Non classé" },
  dlp_incident_severity: { critical: "Critique", high: "Haute", medium: "Moyenne", low: "Basse", info: "Information", informational: "Information", "": "Non renseignée" },
};

/** Libellé lisible d'une valeur Netskope, selon le champ de regroupement. */
export function displayLabel(field: string | undefined, value: string): string {
  return (field && (LABELS[field]?.[value] ?? LABELS[field]?.[value.toLowerCase()])) || (value === "" ? "—" : value);
}

/** Libellés apparus sur la période (absents de la période précédente) ; null sans période précédente. */
export function newLabels(current: TopEntry[] | string[] | null, previous: TopEntry[] | string[] | null): string[] | null {
  if (!current || !previous) return null;
  const name = (t: TopEntry | string) => (typeof t === "string" ? t : t.label);
  const before = new Set(previous.map(name));
  return current.map(name).filter((l) => l !== OTHERS && !before.has(l));
}

/** Noms distincts d'une figure : liste complète si connue, sinon le classement. */
export const namesOf = (f: { top: TopEntry[] | null; names?: string[] } | null | undefined): string[] | null =>
  f ? f.names ?? f.top?.map((t) => t.label).filter((l) => l !== OTHERS) ?? null : null;

/** Évolution en % par rapport à la période précédente (null si non calculable). */
export function trend(value: number, previous: number | null): number | null {
  if (previous === null || previous === 0) return null;
  return Math.round(((value - previous) / previous) * 100);
}

export function formatBytes(n: number): string {
  const units = ["o", "Ko", "Mo", "Go", "To"];
  let v = n;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${v.toLocaleString("fr-FR", { maximumFractionDigits: v < 10 && i > 0 ? 1 : 0 })} ${units[i]}`;
}

export const formatValue = (n: number, unit?: string) => (unit === "bytes" ? formatBytes(n) : n.toLocaleString("fr-FR"));

/** Nombre court pour les axes et le centre des anneaux : 18,1 M, 750 k. */
export function formatCompact(n: number, unit?: string): string {
  if (unit === "bytes") return formatBytes(n);
  const a = Math.abs(n);
  const f = (v: number) => v.toLocaleString("fr-FR", { maximumFractionDigits: v < 10 ? 1 : 0 });
  if (a >= 1_000_000) return `${f(n / 1_000_000)} M`;
  if (a >= 10_000) return `${f(n / 1_000)} k`;
  return n.toLocaleString("fr-FR");
}

/** Ce que compte chaque requête (pour écrire « 18 132 874 actions » et non un nombre nu). */
export const COUNT_NOUN: Record<string, string> = {
  shadow_risky_volume: "données envoyées",
  shadow_risky_apps: "données envoyées",
  threats_blocked: "menaces bloquées",
  compromised_credentials: "alertes d'identifiant compromis",
  uba_alerts: "alertes",
  managed_apps_share: "actions cloud",
  dlp_alerts: "alertes DLP",
  dlp_by_app: "alertes DLP",
  dlp_incident_severity: "incidents",
  genai_users: "actions",
  genai_dlp: "alertes DLP",
  coaching_decisions: "événements",
  clients_status: "postes",
  unmanaged_devices: "actions cloud",
};

/** Définition d'une « action » Netskope, rappelée dans les infobulles. */
export const ACTION_NOTE = "Une action est une opération enregistrée par Netskope dans une application cloud : connexion, page consultée, question posée à une IA, envoi ou téléchargement de fichier… Une même personne en génère des centaines par jour.";

/** Indicateurs de synthèse pour la direction : chacun tiré d'une requête du catalogue. */
export const COMEX = [
  { key: "clients_status", title: "Postes protégés", hint: "Part des postes dont le client Netskope est actif", kind: "share" as const, pattern: /^0$/, target: "> 98 %", goodWhenUp: true },
  { key: "shadow_risky_volume", title: "Shadow IT à risque", hint: "Volume envoyé vers des applications à confiance faible", kind: "value" as const, target: "En baisse", goodWhenUp: false },
  { key: "managed_apps_share", title: "Applications gérées", hint: "Part de l'activité cloud via les instances de l'entreprise", kind: "share" as const, pattern: /^(true|yes|1|managed)$/i, target: "En hausse", goodWhenUp: true },
  { key: "compromised_credentials", title: "Identifiants compromis", hint: "Comptes dont les identifiants ont fuité (mot de passe à réinitialiser)", kind: "value" as const, target: "0 non traité", goodWhenUp: false },
  { key: "threats_blocked", title: "Menaces arrêtées", hint: "Malwares, sites malveillants et intrusions bloqués", kind: "value" as const, target: "Suivi", goodWhenUp: null },
  { key: "coaching_decisions", title: "Abandon après avertissement", hint: "Part des avertissements après lesquels l'utilisateur renonce", kind: "abandon" as const, target: "En hausse", goodWhenUp: true },
];

// ---------------------------------------------------------------------------
// Découpage par domaine (totaux calculés par netskope-proxy, action « domains »)
// ---------------------------------------------------------------------------

export const UNMATCHED = "Non rattaché";

export interface DomainFigure { value: number; top: TopEntry[]; users: number }
/** figures[mois][requête][domaine] */
export interface DomainData {
  month: string;
  previous: string;
  figures: Record<string, Record<string, Record<string, DomainFigure>>>;
  matchRate: number | null;
}

/** Domaines présents sur le mois, par ordre alphabétique, « Non rattaché » en dernier. */
export function domainList(data: DomainData | null | undefined): string[] {
  if (!data) return [];
  const set = new Set<string>();
  for (const byDomain of Object.values(data.figures[data.month] ?? {})) for (const d of Object.keys(byDomain)) set.add(d);
  return [...set].sort((a, b) => (a === UNMATCHED ? 1 : b === UNMATCHED ? -1 : a.localeCompare(b, "fr")));
}

/** Indicateur d'une requête pour un domaine, avec la période précédente. */
export function domainIndicator(data: DomainData | null | undefined, key: string, domain: string): Indicator {
  const now = data?.figures[data.month]?.[key]?.[domain];
  if (!data || !now) return { state: "missing" };
  const prev = data.figures[data.previous]?.[key]?.[domain];
  return { state: "ok", value: now.value, top: now.top, previous: prev ? prev.value : null };
}

/** Utilisateurs actifs d'un domaine sur le mois (plus haut niveau journalier, toutes requêtes). */
export function domainUsers(data: DomainData | null | undefined, domain: string): number {
  if (!data) return 0;
  let users = 0;
  for (const byDomain of Object.values(data.figures[data.month] ?? {})) users = Math.max(users, byDomain[domain]?.users ?? 0);
  return users;
}

/** Valeur ramenée à 100 utilisateurs (null sans utilisateur). */
export const perHundred = (value: number, users: number): number | null => (users > 0 ? Math.round((value / users) * 1000) / 10 : null);

// ---------------------------------------------------------------------------
// Courbes : chiffres jour par jour de la période
// ---------------------------------------------------------------------------

export interface DayPoint { day: string; value: number; top: TopEntry[] | null }

/** Chiffre de chaque jour calculé de la période (requêtes journalières seulement), dans l'ordre des dates. */
export function dailySeries(q: NsQuery, results: NsResult[], period: NsPeriod | string): DayPoint[] {
  if (q.period !== "day") return [];
  const p = toPeriod(period);
  const days = [...new Set(results
    .filter((r) => r.query_key === q.key && r.status === "done" && r.result && inPeriod(r.period_start.slice(0, 10), p))
    .map((r) => r.period_start.slice(0, 10)))].sort();
  return days.flatMap((day) => {
    const f = monthFigure({ ...q, display: { ...q.display, agg: "sum" } }, results.filter((r) => r.period_start.slice(0, 10) === day), { from: day, to: day });
    return f ? [{ day, value: f.value, top: f.top }] : [];
  });
}

// ---------------------------------------------------------------------------
// Écran par thèmes : forme de chaque indicateur, état des chiffres clés, points d'attention
// ---------------------------------------------------------------------------

/** Onglets thématiques, dans l'ordre d'affichage. */
export const THEMES: { axis: NsAxis; tab: string }[] = [
  { axis: "surface", tab: "Shadow IT" },
  { axis: "dlp", tab: "Fuites de données" },
  { axis: "genai", tab: "IA générative" },
  { axis: "coaching", tab: "Culture cyber" },
  { axis: "hygiene", tab: "Postes" },
];

/** Indicateur principal de chaque thème (graphique jour par jour) et classement affiché à côté. */
export const HERO: Record<NsAxis, { main: string; side?: string }> = {
  surface: { main: "shadow_risky_volume", side: "shadow_risky_apps" },
  dlp: { main: "dlp_alerts", side: "dlp_by_app" },
  genai: { main: "genai_users" },
  coaching: { main: "coaching_decisions" },
  hygiene: { main: "clients_status", side: "unmanaged_devices" },
};

/** Répartitions affichées en barre 100 % : motif de la part « bonne », affichée en premier. */
export const STACKS: Record<string, RegExp> = {
  clients_status: /^0$/,
  managed_apps_share: /^(true|yes|1|managed)$/i,
  unmanaged_devices: /^managed/i,
};

export type ChartForm = "bars" | "stack" | "funnel";
export const formOf = (key: string): ChartForm => (key === "coaching_decisions" ? "funnel" : key in STACKS ? "stack" : "bars");

/** Chiffre d'un jour ou d'un mois pour le graphique principal : volume, part « bonne » ou taux d'abandon. */
export function heroValue(key: string, fig: { value: number; top: TopEntry[] | null }): number | null {
  if (formOf(key) === "funnel") return abandonRate(fig.top);
  if (formOf(key) === "stack") return share(fig.top, STACKS[key]);
  return fig.value;
}

export type ComexDef = (typeof COMEX)[number];

/** Chiffre d'une carte de synthèse à partir du chiffre du mois (ou du jour). */
export function comexValue(def: ComexDef, fig: { value: number; top: TopEntry[] | null } | null | undefined): number | null {
  if (!fig) return null;
  if (def.kind === "share") return share(fig.top, def.pattern);
  if (def.kind === "abandon") return abandonRate(fig.top);
  return fig.value;
}

export type Level = "good" | "warn" | "crit" | "info";
export interface Status { level: Level; text: string }

/**
 * État d'une carte de synthèse :
 * - seuils pour les postes protégés (cible 98 %) et les identifiants compromis (cible 0) ;
 * - sens de l'évolution pour les autres : part en points, volume en %.
 */
export function comexStatus(def: ComexDef, now: number | null, previous: number | null): Status | null {
  if (now === null) return null;
  if (def.key === "clients_status") {
    if (now >= 98) return { level: "good", text: "Cible atteinte" };
    return { level: now >= 95 ? "warn" : "crit", text: "Sous la cible de 98 %" };
  }
  if (def.key === "compromised_credentials") return now === 0 ? { level: "good", text: "Aucun" } : { level: "crit", text: `${formatValue(now)} à traiter` };
  if (def.goodWhenUp == null) return { level: "info", text: "Suivi" };
  if (previous === null) return null;
  if (def.kind !== "value") {
    const delta = now - previous;
    if (Math.abs(delta) < 1) return { level: "info", text: "Stable" };
    const good = (delta > 0) === def.goodWhenUp;
    return { level: good ? "good" : "warn", text: delta > 0 ? "En hausse" : "En baisse" };
  }
  const t = trend(now, previous);
  if (t === null || Math.abs(t) < 10) return { level: "info", text: "Stable" };
  const good = (t > 0) === def.goodWhenUp;
  if (!good && Math.abs(t) < 20) return { level: "info", text: t > 0 ? "En hausse" : "En baisse" };
  return { level: good ? "good" : "warn", text: t > 0 ? "En hausse" : "En baisse" };
}

/** Évolution lisible : « +3 pts » pour une part, « −12 % » pour un volume. */
export function evolutionText(def: ComexDef, now: number | null, previous: number | null): string | null {
  if (now === null || previous === null) return null;
  if (def.kind !== "value") {
    const k = def.kind === "abandon" ? 100 : 10;
    const d = Math.round((now - previous) * k) / k;
    return `${d > 0 ? "+" : d < 0 ? "−" : ""}${Math.abs(d).toLocaleString("fr-FR")} pt${Math.abs(d) >= 2 ? "s" : ""}`;
  }
  const t = trend(now, previous);
  return t === null ? null : `${t > 0 ? "+" : t < 0 ? "−" : ""}${Math.abs(t)} %`;
}

export interface Attention { level: Level; title: string; text: string }

/**
 * Points d'attention de la période, du plus grave au plus rassurant : cartes en alerte ou à
 * surveiller, nouvelles applications à risque, puis au plus deux bonnes tendances.
 */
export function attentionPoints(cards: { def: ComexDef; shown: string; status: Status | null; evolution: string | null }[], extra: { newApps: string[] | null; credentialsTop: TopEntry[] | null }): Attention[] {
  const out: Attention[] = [];
  for (const c of cards) {
    if (!c.status || (c.status.level !== "crit" && c.status.level !== "warn")) continue;
    let text = c.evolution ? `${c.evolution} par rapport à la période précédente de même durée.` : "";
    if (c.def.key === "compromised_credentials") {
      const first = extra.credentialsTop?.[0];
      text = `Réinitialisation des mots de passe à lancer${first ? `, surtout sur ${first.label} (${formatValue(first.value)})` : ""}.`;
    } else if (c.def.key === "clients_status") {
      text = "Des postes échappent au filtrage web et cloud : client absent, arrêté ou non déclaré.";
    }
    out.push({ level: c.status.level, title: `${c.def.title} : ${c.shown}`, text });
  }
  if (extra.newApps?.length) {
    const n = extra.newApps.length;
    out.push({
      level: "warn",
      title: `${n} nouvelle${n > 1 ? "s" : ""} application${n > 1 ? "s" : ""} à risque`,
      text: `${extra.newApps.slice(0, 3).join(", ")}${n > 3 ? "…" : ""} : à bloquer, encadrer ou remplacer par un outil validé.`,
    });
  }
  const goods = cards.filter((c) => c.status?.level === "good" && c.evolution).slice(0, 2);
  for (const c of goods) out.push({ level: "good", title: `${c.def.title} : ${c.shown}`, text: `${c.evolution} par rapport à la période précédente de même durée.` });
  const rank: Record<Level, number> = { crit: 0, warn: 1, info: 2, good: 3 };
  return out.sort((a, b) => rank[a.level] - rank[b.level]);
}

// ---------------------------------------------------------------------------
// Aide : ce que mesure chaque indicateur, d'où vient le chiffre, comment le lire
// ---------------------------------------------------------------------------

export const COMEX_HELP: Record<string, string> = {
  clients_status: "Part des postes dont le client Netskope est activé, relevée chaque jour vers midi parmi les postes vus depuis minuit (comme « Last 1 day » dans la console en journée). Un poste dont le client est désactivé échappe au filtrage web et cloud. Cible : plus de 98 %.",
  shadow_risky_volume: "Volume de données envoyé vers des applications cloud que Netskope note « faible » ou « bas » en confiance (indice CCI inférieur à 50). Ces services n'offrent pas de garanties suffisantes sur les données confiées : à faire baisser.",
  managed_apps_share: "Part de l'activité cloud qui passe par les instances de l'entreprise (par exemple le tenant Microsoft 365 de l'entreprise plutôt qu'un compte personnel). À ne pas confondre avec les applications approuvées du catalogue Netskope. Plus elle est haute, moins les données partent vers des comptes non maîtrisés.",
  compromised_credentials: "Comptes de l'entreprise dont l'identifiant et le mot de passe ont été vus dans une fuite publique (alertes « identifiant compromis » de Netskope). Chaque cas demande une réinitialisation du mot de passe. Cible : aucun non traité.",
  threats_blocked: "Malwares, sites malveillants et tentatives d'intrusion bloqués par Netskope sur la période. C'est un indicateur de suivi : il montre ce que la protection a évité, pas un niveau de risque.",
  coaching_decisions: "Part des messages d'avertissement Netskope après lesquels l'utilisateur renonce à son action. Calcul : 1 − (a poursuivi + a contourné) ÷ avertis. Plus elle est haute, plus les messages changent les comportements.",
};

export const QUERY_HELP: Record<string, string> = {
  shadow_risky_volume: "Données envoyées chaque jour vers des applications à confiance faible ou basse (indice CCI de Netskope inférieur à 50). Un pic isolé signale souvent un envoi massif ponctuel : à rapprocher du classement des applications.",
  shadow_risky_apps: "Applications à confiance faible ou basse qui reçoivent le plus de données sur la période. Une application qui apparaît pour la première fois mérite une décision : bloquer, encadrer ou proposer une alternative validée.",
  threats_blocked: "Menaces arrêtées par Netskope, par type : sites malveillants, malwares, tentatives d'intrusion. Une hausse forte peut signaler une campagne en cours.",
  compromised_credentials: "Identifiants de l'entreprise retrouvés dans des fuites publiques, par application concernée. Chaque compte doit voir son mot de passe réinitialisé, et l'authentification forte vérifiée.",
  managed_apps_share: "Répartition de l'activité cloud entre les instances de l'entreprise (tenant d'entreprise) et les autres comptes, personnels ou d'autres organisations. À ne pas confondre avec les applications approuvées du catalogue Netskope. L'objectif est de faire grandir la part gérée.",
  uba_alerts: "Comportements inhabituels détectés par l'analyse comportementale de Netskope (UBA) : téléchargements massifs, connexions depuis des lieux inhabituels, etc. Chaque alerte est à qualifier par l'équipe sécurité.",
  dlp_alerts: "Alertes de prévention des fuites de données (DLP) chaque jour, et leur répartition par action : bloqué, alerte seule, avertissement. Une hausse des alertes non bloquées peut justifier de durcir une règle.",
  dlp_by_app: "Applications par lesquelles des données sensibles ont tenté de sortir (messagerie, stockage, transfert de fichiers). Elle montre les canaux à encadrer en priorité.",
  dlp_incident_severity: "Incidents DLP de la période selon leur sévérité. Les incidents de sévérité haute sont à traiter en premier.",
  genai_users: "Nombre d'actions dans des outils d'IA générative, chaque jour et par outil (une action = une connexion, une question posée, un fichier envoyé…). Il montre quels outils sont réellement utilisés, pour orienter vers ceux qui sont validés.",
  genai_dlp: "Envois de données sensibles détectés vers des outils d'IA générative, par outil. Chaque cas est une donnée de l'entreprise potentiellement réutilisée par un service externe.",
  coaching_decisions: "Réactions des utilisateurs aux messages d'avertissement Netskope : renoncer, poursuivre quand même, ou contourner avec une justification. Le graphique jour par jour montre le taux d'abandon.",
  clients_status: "Postes vus par Netskope selon l'état de leur client (activé ou désactivé), relevé chaque jour vers midi, et part de postes protégés jour par jour. Les postes au client désactivé sont à faire vérifier par l'équipe poste de travail.",
  unmanaged_devices: "Activité cloud selon que l'appareil est géré par l'entreprise ou non. Une part importante d'appareils non gérés signifie des données de l'entreprise sur des équipements non maîtrisés.",
};

/** Infobulle de chaque visuel des onglets, quand le texte de l'indicateur ne le décrit pas exactement. */
export const VISUAL_HELP: Record<string, string> = {
  shadow_apps_count: "Nombre d'applications différentes à confiance faible ou basse (indice CCI inférieur à 50) qui ont reçu des données sur la période.",
  shadow_daily: "Données envoyées chaque jour vers des applications à confiance faible ou basse. Le point « pic » marque le jour le plus haut : un pic isolé signale souvent un envoi massif ponctuel, à rapprocher des applications ci-contre.",
  shadow_treemap: "Chaque pavé est une application à risque, de taille proportionnelle au volume reçu sur la période. Les plus petites sont regroupées dans « Autres » ; « NOUVELLE » signale une application absente de la période précédente.",
  credentials_tiles: "Alertes « identifiant compromis » par application concernée. Chaque compte touché doit voir son mot de passe réinitialisé et son authentification forte vérifiée.",
  dlp_count: "Alertes de prévention des fuites de données (DLP) sur la période : chaque fois qu'une donnée sensible a été détectée dans un envoi.",
  dlp_grave: "Incidents DLP de sévérité critique ou haute sur la période : ce sont les premiers à traiter.",
  dlp_daily: "Alertes DLP de chaque jour, selon ce que Netskope a fait : bloqué, alerte seule ou utilisateur averti. Une hausse des alertes non bloquées peut justifier de durcir une règle.",
  dlp_apps: "Applications par lesquelles des données sensibles ont tenté de sortir, avec leur nombre d'alertes DLP. « Application non identifiée » regroupe les alertes pour lesquelles Netskope n'a pas reconnu d'application.",
  dlp_severity: "Incidents DLP de la période par sévérité, de critique à basse. Les critiques et hauts sont à traiter en premier.",
  genai_daily: `Actions de chaque jour dans les trois outils d'IA les plus utilisés de la période, les autres regroupés dans « Autres ». ${ACTION_NOTE}`,
  genai_share: `Répartition des actions de la période entre les outils d'IA générative. ${ACTION_NOTE}`,
  coaching_warned: "Messages d'avertissement Netskope vus par les utilisateurs sur la période, par exemple avant un envoi vers une application à risque.",
  coaching_gauge: "Taux d'abandon de la période sur une jauge de 0 à 100 %. Le trait marque le taux de la période précédente.",
  coaching_daily: "Taux d'abandon de chaque jour. Le pointillé rappelle le taux de la période précédente : une baisse durable signale des messages moins efficaces.",
  clients_without: "Postes dont le client Netskope était désactivé au relevé de midi du dernier jour de la période. Ils échappent au filtrage : à faire vérifier par l'équipe poste de travail.",
  clients_ring: "Répartition des postes selon l'état du client Netskope au relevé de midi du dernier jour de la période : activé ou désactivé. Le trait sur l'anneau marque la cible de 98 % de postes au client activé.",
  clients_daily: "Part des postes au client activé, relevée chaque jour vers midi. Le pointillé marque la cible de 98 %. L'état des postes n'a pas d'historique chez Netskope : la courbe commence au premier relevé.",
};

export const DOMAIN_HELP = "Chiffres de la période par domaine de la base RH, rapportés à 100 utilisateurs actifs quand c'est indiqué, pour comparer des domaines de tailles différentes. Dans chaque colonne, plus la case est foncée, plus le domaine est exposé. Cliquez sur un domaine pour afficher tout l'écran sur ce périmètre.";
export const ATTENTION_HELP = "Sélection automatique : cartes de synthèse sous leur cible ou qui évoluent dans le mauvais sens (au moins 20 % pour un volume), nouvelles applications à risque, puis les bonnes tendances.";

// ---------------------------------------------------------------------------
// Séries par libellé et gaufre (visuels des thèmes)
// ---------------------------------------------------------------------------

export const OTHERS = "Autres";

/**
 * Chiffres jour par jour découpés par libellé : les `maxSeries` libellés les plus forts du
 * mois, le reste regroupé dans « Autres ». Chaque jour porte une valeur pour chaque série.
 */
export function dailyBreakdown(q: NsQuery, results: NsResult[], period: NsPeriod | string, maxSeries = 3): { series: string[]; days: Record<string, number | string>[] } {
  const days = dailySeries(q, results, period);
  const totals = new Map<string, number>();
  for (const d of days) for (const t of d.top ?? []) totals.set(t.label, (totals.get(t.label) ?? 0) + t.value);
  const ranked = [...totals.entries()].sort((a, b) => b[1] - a[1]).map(([l]) => l);
  const kept = ranked.slice(0, maxSeries);
  const series = ranked.length > maxSeries ? [...kept, OTHERS] : kept;
  return {
    series,
    days: days.map((d) => {
      const row: Record<string, number | string> = { day: d.day };
      for (const s of series) row[s] = 0;
      for (const t of d.top ?? []) {
        const key = kept.includes(t.label) ? t.label : OTHERS;
        row[key] = Number(row[key]) + t.value;
      }
      return row;
    }),
  };
}

/**
 * Pavés du treemap : les applications sous `minShare` du total, ou au-delà des `max`
 * premières, sont regroupées dans un pavé « Autres » pour que chaque pavé reste lisible.
 */
export function treemapItems(top: TopEntry[], minShare = 0.02, max = 12): { tiles: TopEntry[]; grouped: TopEntry[]; rest: number } {
  // « Autres » déjà présent : reste non détaillé enregistré par le calcul (au-delà des plus fortes)
  const rest = top.filter((t) => t.label === OTHERS).reduce((s, t) => s + t.value, 0);
  const sorted = top.filter((t) => t.value > 0 && t.label !== OTHERS).sort((a, b) => b.value - a.value);
  const total = sorted.reduce((s, t) => s + t.value, 0) + rest;
  const tiles: TopEntry[] = [];
  const grouped: TopEntry[] = [];
  for (const t of sorted) (tiles.length < max && t.value >= total * minShare ? tiles : grouped).push(t);
  if (grouped.length === 1 && rest === 0 && tiles.length < max) return { tiles: [...tiles, grouped[0]], grouped: [], rest };
  if (grouped.length > 0 || rest > 0) tiles.push({ label: OTHERS, value: grouped.reduce((s, t) => s + t.value, 0) + rest });
  return { tiles, grouped, rest };
}

/** Répartition sur 100 cases (plus forts restes) : la somme fait toujours 100. */
export function waffle(top: TopEntry[]): { label: string; cells: number }[] {
  const total = top.reduce((s, t) => s + t.value, 0);
  if (total === 0) return [];
  const raw = top.map((t) => ({ label: t.label, exact: (t.value / total) * 100 }));
  const out = raw.map((r) => ({ label: r.label, cells: Math.floor(r.exact) }));
  let left = 100 - out.reduce((s, o) => s + o.cells, 0);
  const order = raw.map((r, i) => ({ i, rest: r.exact - Math.floor(r.exact) })).sort((a, b) => b.rest - a.rest);
  for (const o of order) { if (left <= 0) break; out[o.i].cells++; left--; }
  return out;
}

/** Rang d'une sévérité (la plus grave d'abord) ; valeurs inconnues à la fin. */
export function severityRank(label: string): number {
  const order = ["critical", "high", "medium", "low", "info", "informational"];
  const i = order.indexOf(label.toLowerCase());
  return i === -1 ? order.length : i;
}
