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
  result: { rows: Record<string, unknown>[]; total: number } | null;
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
  | { state: "ok"; value: number; previous: number | null; top: TopEntry[] | null; month: string };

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

const monthOf = (d: string) => d.slice(0, 7);

/** Mois précédent, au format AAAA-MM. */
export function previousMonth(month: string): string {
  const [y, m] = month.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 2, 1));
  return d.toISOString().slice(0, 7);
}

/** Valeur (et classement) d'une requête pour un mois, à partir de ses résultats journaliers ou mensuels. */
export function monthFigure(q: NsQuery, results: NsResult[], month: string): { value: number; top: TopEntry[] | null } | null {
  const rows = results
    .filter((r) => r.query_key === q.key && r.status === "done" && r.result && monthOf(r.period_start) === month)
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
  return { value: top.reduce((s, t) => s + t.value, 0), top };
}

/**
 * Résultats du mois précédent ramenés aux mêmes jours que le mois en cours (du 1er au dernier
 * jour calculé) : un mois commencé n'est pas comparé à un mois complet. Sans effet pour les
 * chiffres mensuels ou « dernière valeur ».
 */
export function samePeriodBefore(q: NsQuery, own: NsResult[], month: string): NsResult[] {
  const agg = q.display.agg ?? (q.period === "month" ? "last" : "sum");
  if (q.period !== "day" || agg !== "sum") return own;
  const lastDay = Math.max(0, ...own.filter((r) => r.status === "done" && monthOf(r.period_start) === month).map((r) => Number(r.period_start.slice(8, 10))));
  const before = previousMonth(month);
  return own.filter((r) => monthOf(r.period_start) !== before || Number(r.period_start.slice(8, 10)) <= lastDay);
}

/** Indicateur d'une requête pour un mois : valeur, mois précédent, ou raison de son absence. */
export function indicator(q: NsQuery, results: NsResult[], month: string): Indicator {
  const own = results.filter((r) => r.query_key === q.key);
  const current = monthFigure(q, own, month);
  if (current) {
    return { state: "ok", value: current.value, top: current.top, previous: monthFigure(q, samePeriodBefore(q, own, month), previousMonth(month))?.value ?? null, month };
  }
  const sorted = [...own].sort((a, b) => a.period_start.localeCompare(b.period_start));
  const last = sorted[sorted.length - 1];
  if (last?.status === "error") return { state: "error", httpStatus: last.http_status, error: last.error };
  return { state: "missing" };
}

/** Mois disposant de résultats, du plus récent au plus ancien. */
export function availableMonths(results: NsResult[]): string[] {
  return [...new Set(results.filter((r) => r.status === "done").map((r) => monthOf(r.period_start)))].sort().reverse();
}

/** Part (en %) des entrées dont le libellé correspond, sur le total. */
export function share(top: TopEntry[] | null, pattern: RegExp): number | null {
  if (!top) return null;
  const total = top.reduce((s, t) => s + t.value, 0);
  if (total === 0) return null;
  return Math.round((top.filter((t) => pattern.test(t.label)).reduce((s, t) => s + t.value, 0) / total) * 100);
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
  ccl: { poor: "Faible", low: "Bas", medium: "Moyen", high: "Élevé", excellent: "Excellent", unknown: "Inconnu", "": "Non évalué" },
  user_status: { "1": "Actif", "0": "Inactif", "": "Inconnu" },
  action: { useralert: "Avertis", proceed: "Ont poursuivi", bypass: "Ont contourné (justification)", block: "Bloqué", allow: "Autorisé", alert: "Alerte", "": "Sans action" },
  status: { new: "Nouveau (non traité)" },
  managed_app: { true: "Gérée", false: "Non gérée", yes: "Gérée", no: "Non gérée", "": "Non renseigné" },
  device_classification: { "": "Non classé" },
  dlp_incident_severity: { "": "Non renseignée" },
};

/** Libellé lisible d'une valeur Netskope, selon le champ de regroupement. */
export function displayLabel(field: string | undefined, value: string): string {
  return (field && LABELS[field]?.[value]) ?? (value === "" ? "—" : value);
}

/** Libellés apparus ce mois (absents du mois précédent) ; null sans mois précédent. */
export function newLabels(current: TopEntry[] | null, previous: TopEntry[] | null): string[] | null {
  if (!current || !previous) return null;
  const before = new Set(previous.map((t) => t.label));
  return current.filter((t) => !before.has(t.label)).map((t) => t.label);
}

/** Évolution en % par rapport au mois précédent (null si non calculable). */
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

/** Indicateurs de synthèse pour la direction : chacun tiré d'une requête du catalogue. */
export const COMEX = [
  { key: "clients_status", title: "Postes protégés", hint: "Part des postes dont le client Netskope est actif", kind: "share" as const, pattern: /^1$/, target: "> 98 %", goodWhenUp: true },
  { key: "shadow_risky_volume", title: "Shadow IT à risque", hint: "Volume envoyé vers des applications à confiance faible", kind: "value" as const, target: "En baisse", goodWhenUp: false },
  { key: "managed_apps_share", title: "Applications gérées", hint: "Part de l'activité cloud vers des applications gérées", kind: "share" as const, pattern: /^(true|yes|1|managed)$/i, target: "En hausse", goodWhenUp: true },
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

/** Indicateur d'une requête pour un domaine, avec le mois précédent. */
export function domainIndicator(data: DomainData | null | undefined, key: string, domain: string): Indicator {
  const now = data?.figures[data.month]?.[key]?.[domain];
  if (!data || !now) return { state: "missing" };
  const prev = data.figures[data.previous]?.[key]?.[domain];
  return { state: "ok", value: now.value, top: now.top, previous: prev ? prev.value : null, month: data.month };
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
// Courbes : chiffres jour par jour du mois
// ---------------------------------------------------------------------------

export interface DayPoint { day: string; value: number; top: TopEntry[] | null }

/** Chiffre de chaque jour calculé du mois (requêtes journalières seulement), dans l'ordre des dates. */
export function dailySeries(q: NsQuery, results: NsResult[], month: string): DayPoint[] {
  if (q.period !== "day") return [];
  const days = [...new Set(results
    .filter((r) => r.query_key === q.key && r.status === "done" && r.result && monthOf(r.period_start) === month)
    .map((r) => r.period_start.slice(0, 10)))].sort();
  return days.flatMap((day) => {
    const f = monthFigure({ ...q, display: { ...q.display, agg: "sum" } }, results.filter((r) => r.period_start.slice(0, 10) === day), month);
    return f ? [{ day, value: f.value, top: f.top }] : [];
  });
}
