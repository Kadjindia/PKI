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
    const value = used.reduce((s, r) => s + (r.result!.rows[0] ? rowValue(r.result!.rows[0], q.display.value) : 0), 0);
    return { value, top: null };
  }
  const byLabel = new Map<string, number>();
  for (const r of used) {
    for (const row of r.result!.rows) {
      const label = String(row[q.display.label ?? ""] ?? "—");
      byLabel.set(label, (byLabel.get(label) ?? 0) + rowValue(row, q.display.value, q.display.label));
    }
  }
  const top = [...byLabel.entries()].map(([label, value]) => ({ label, value })).sort((a, b) => b.value - a.value);
  return { value: top.reduce((s, t) => s + t.value, 0), top };
}

/** Indicateur d'une requête pour un mois : valeur, mois précédent, ou raison de son absence. */
export function indicator(q: NsQuery, results: NsResult[], month: string): Indicator {
  const own = results.filter((r) => r.query_key === q.key);
  const current = monthFigure(q, own, month);
  if (current) {
    return { state: "ok", value: current.value, top: current.top, previous: monthFigure(q, own, previousMonth(month))?.value ?? null, month };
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
  { key: "clients_status", title: "Postes protégés", hint: "Part des postes dont le client Netskope est actif", kind: "share" as const, pattern: /enabled|active|connected|up/i, target: "> 98 %", goodWhenUp: true },
  { key: "shadow_risky_volume", title: "Shadow IT à risque", hint: "Volume envoyé vers des applications à confiance faible", kind: "value" as const, target: "En baisse", goodWhenUp: false },
  { key: "genai_users", title: "IA générative", hint: "Utilisateurs, cumulés par application", kind: "value" as const, target: "Sur l'outil validé", goodWhenUp: null },
  { key: "dlp_by_channel", title: "Fuites bloquées", hint: "Envois de données sensibles bloqués", kind: "value" as const, target: "Suivi", goodWhenUp: null },
  { key: "threats_blocked", title: "Menaces arrêtées", hint: "Malwares et sites malveillants bloqués", kind: "value" as const, target: "Suivi", goodWhenUp: null },
  { key: "coaching_decisions", title: "Abandon après avertissement", hint: "Part des utilisateurs qui renoncent à l'action risquée", kind: "share" as const, pattern: /cancel|abort|stop|block/i, target: "En hausse", goodWhenUp: true },
];
