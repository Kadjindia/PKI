// Netskope : regroupement par domaine (logique pure, sans accès réseau ni base).
//
// Les lignes Netskope regroupées par utilisateur ({"_id": {"user": "...", "app": "X"}, "total": 3})
// sont ramenées à des totaux par domaine. L'identifiant de l'utilisateur ne sort jamais de ces
// fonctions : seules les autres clés de regroupement et les valeurs numériques sont conservées.

export type Row = Record<string, unknown>;
export interface DomainBucket { rows: Row[]; users: number }
export interface Split { byDomain: Record<string, DomainBucket>; matchRate: number | null }

export const UNMATCHED = "Non rattaché";
/** Lignes gardées par domaine et par jour (les plus fortes valeurs). */
export const MAX_DOMAIN_ROWS = 50;

const num = (v: unknown): number | null => {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v))) return Number(v);
  return null;
};

/** Première valeur numérique d'une ligne (hors clés de regroupement). */
const firstNumber = (row: Row): number => {
  for (const v of Object.values(row)) {
    const n = num(v);
    if (n !== null) return n;
  }
  return 0;
};

/** Utilisateur d'une ligne regroupée par utilisateur, ou null. */
export function userOf(row: Row): string | null {
  const id = row._id;
  if (!id || typeof id !== "object") return null;
  const u = (id as Row).user;
  return typeof u === "string" && u.trim() !== "" ? u.trim().toLowerCase() : null;
}

/**
 * Répartit des lignes regroupées par utilisateur entre les domaines.
 * domainOf renvoie le domaine d'un utilisateur (adresse en minuscules) ou undefined.
 */
export function splitByDomain(rows: Row[], domainOf: (user: string) => string | undefined): Split {
  const acc = new Map<string, { rows: Map<string, Row>; users: Set<string> }>();
  let matched = 0;
  let all = 0;

  for (const row of rows) {
    const user = userOf(row);
    const domain = (user && domainOf(user)) || UNMATCHED;
    const id = { ...((row._id ?? {}) as Row) };
    delete id.user;

    const values: Row = {};
    for (const [k, v] of Object.entries(row)) {
      if (k === "_id") continue;
      const n = num(v);
      if (n !== null) values[k] = n;
    }
    const weight = firstNumber(values);
    all += weight;
    if (domain !== UNMATCHED) matched += weight;

    let bucket = acc.get(domain);
    if (!bucket) { bucket = { rows: new Map(), users: new Set() }; acc.set(domain, bucket); }
    if (user) bucket.users.add(user);

    const key = JSON.stringify(Object.entries(id).sort(([a], [b]) => a.localeCompare(b)));
    const current = bucket.rows.get(key) ?? { ...id };
    for (const [k, v] of Object.entries(values)) current[k] = ((current[k] as number) ?? 0) + (v as number);
    bucket.rows.set(key, current);
  }

  const byDomain: Record<string, DomainBucket> = {};
  for (const [domain, b] of acc) {
    const sorted = [...b.rows.values()].sort((x, y) => firstNumber(y) - firstNumber(x)).slice(0, MAX_DOMAIN_ROWS);
    byDomain[domain] = { rows: sorted, users: b.users.size };
  }
  return { byDomain, matchRate: all > 0 ? matched / all : null };
}

// ---------------------------------------------------------------------------
// Synthèse d'un mois par domaine (renvoyée à l'écran)
// ---------------------------------------------------------------------------

export interface Display { shape?: string; agg?: "sum" | "last"; label?: string; value?: string }
export interface DayResult { period_start: string; by_domain: Record<string, DomainBucket> | null; match_rate: number | null }
export interface DomainFigure { value: number; top: { label: string; value: number }[]; users: number }

/** Totaux d'un mois, par domaine, pour une requête : somme des jours (ou dernier jour). */
export function rollupMonth(days: DayResult[], display: Display): Record<string, DomainFigure> {
  const usable = days.filter((d) => d.by_domain).sort((a, b) => a.period_start.localeCompare(b.period_start));
  if (usable.length === 0) return {};
  const agg = display.agg ?? "sum";
  const used = agg === "last" ? [usable[usable.length - 1]] : usable;

  const out = new Map<string, { labels: Map<string, number>; users: number }>();
  for (const day of used) {
    for (const [domain, bucket] of Object.entries(day.by_domain!)) {
      let o = out.get(domain);
      if (!o) { o = { labels: new Map(), users: 0 }; out.set(domain, o); }
      // Utilisateurs actifs : le plus haut niveau journalier du mois
      o.users = Math.max(o.users, bucket.users);
      for (const row of bucket.rows) {
        const label = display.label ? String(row[display.label] ?? "—") : "—";
        const value = display.value && display.value in row ? (num(row[display.value]) ?? 0) : firstNumber(row);
        o.labels.set(label, (o.labels.get(label) ?? 0) + value);
      }
    }
  }

  const result: Record<string, DomainFigure> = {};
  for (const [domain, o] of out) {
    const top = [...o.labels.entries()].map(([label, value]) => ({ label, value })).sort((a, b) => b.value - a.value);
    result[domain] = { value: top.reduce((s, t) => s + t.value, 0), top: top.slice(0, MAX_DOMAIN_ROWS), users: o.users };
  }
  return result;
}

/** Taux de rattachement moyen d'un ensemble de jours (null si inconnu). */
export function averageMatchRate(days: DayResult[]): number | null {
  const rates = days.map((d) => d.match_rate).filter((r): r is number => typeof r === "number");
  return rates.length ? rates.reduce((s, r) => s + r, 0) / rates.length : null;
}

/**
 * Filtre de période ajouté à la requête. Netskope ignore start_time et end_time sur la
 * recherche d'événements et renvoie alors tout l'historique conservé (vérifié en décembre 2026
 * contre Advanced Analytics).
 * État des postes (clientstatus) : une fiche par poste, dont `timestamp` est la date de mise à
 * jour. On garde les postes vus depuis le début de la journée (`last_event_timestamp`, sans
 * borne de fin, pour ne pas écarter un poste revu le lendemain avant le calcul) : c'est le parc
 * actif, comme « Last 1 day » dans la console (vérifié le 21/12/2026 : 2 438 contre 2 394).
 */
export function withPeriod(endpoint: string, query: unknown, from: Date, to: Date): string | undefined {
  const q = typeof query === "string" ? query.trim() : "";
  if (!endpoint.startsWith("events/datasearch/")) return q || undefined;
  const clause = endpoint === "events/datasearch/clientstatus"
    ? `last_event_timestamp gte ${Math.floor(from.getTime() / 1000)}`
    : `timestamp gte ${Math.floor(from.getTime() / 1000)} and timestamp lt ${Math.floor(to.getTime() / 1000)}`;
  if (!q) return clause;
  return /\bor\b/i.test(q) ? `(${q}) and ${clause}` : `${q} and ${clause}`;
}

/**
 * Journée à photographier pour l'état des postes (clientstatus). Netskope ne donne que l'état du
 * moment (client connecté ou non) et pas son historique : mesuré la nuit, il compte les postes
 * éteints comme désactivés (recette du 28/12/2026). On prend donc une photo par jour, à partir
 * de `hourUtc` (11 h UTC = midi ou 13 h à Paris), rangée sous la date du jour, sans rattrapage.
 */
export function snapshotPeriods(now: Date, hourUtc = 11): string[] {
  return now.getUTCHours() >= hourUtc ? [now.toISOString().slice(0, 10)] : [];
}

/** Libellé de la ligne qui regroupe le reste d'un classement (même valeur que OTHERS à l'écran). */
export const REST_LABEL = "Autres";
/** Lignes gardées par jour pour un classement ; le reste est regroupé en une ligne. */
export const KEEP_TOP_ROWS = 200;

/**
 * Classement d'une journée : toutes les lignes reçues sont triées par valeur décroissante, les
 * `keep` premières sont gardées et le reste est additionné dans une ligne « Autres », pour que le
 * total reste exact. `labels` liste tous les libellés non vides (nombre exact d'éléments distincts).
 */
export function compactTop(rows: Row[], display: Display, keep = KEEP_TOP_ROWS): { rows: Row[]; total: number; labels: string[] } {
  const labelOf = (row: Row): string => {
    const id = row._id && typeof row._id === "object" && !Array.isArray(row._id) ? (row._id as Row) : row;
    const v = display.label ? id[display.label] ?? row[display.label] : undefined;
    return v === undefined || v === null ? "" : String(v);
  };
  const valueOf = (row: Row): number => (display.value && display.value in row ? (num(row[display.value]) ?? 0) : firstNumber(row));
  const sorted = [...rows].sort((a, b) => valueOf(b) - valueOf(a));
  const labels = [...new Set(sorted.map(labelOf).filter((l) => l !== "" && l !== REST_LABEL))];
  if (sorted.length <= keep || !display.label) return { rows: sorted, total: labels.length, labels };
  const rest = sorted.slice(keep).reduce((s, r) => s + valueOf(r), 0);
  const restRow: Row = { _id: { [display.label]: REST_LABEL }, [display.value ?? "total"]: rest };
  return { rows: [...sorted.slice(0, keep), restRow], total: labels.length, labels };
}
