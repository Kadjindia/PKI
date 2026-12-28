import { describe, expect, it } from "vitest";
import { treemapItems, newLabels, namesOf, formatCompact, COUNT_NOUN, dailyBreakdown, waffle, severityRank, COMEX, COMEX_HELP, QUERY_HELP, VISUAL_HELP, attentionPoints, comexStatus, evolutionText, heroValue, abandonRate, dailySeries, displayLabel, flattenRow, dataCoverage, indicator, monthFigure, nsPeriod, periodBuckets, periodDays, periodLabel, previousPeriod, previousMonth, rowValue, share, trend, formatBytes, type NsQuery, type NsResult } from "@/lib/netskope";

const day = (key: string, d: string, rows: Record<string, unknown>[], status: "done" | "error" = "done"): NsResult => ({
  query_key: key, period: "day", period_start: d, status, http_status: status === "done" ? 200 : 403,
  result: status === "done" ? { rows, total: rows.length } : null, error: status === "done" ? null : "Forbidden",
});

const valueQ: NsQuery = { key: "v", axis: "surface", label: "", period: "day", display: { shape: "value", agg: "sum" }, enabled: true };
const topQ: NsQuery = { key: "t", axis: "dlp", label: "", period: "day", display: { shape: "top", label: "app", agg: "sum" }, enabled: true };
const lastQ: NsQuery = { key: "c", axis: "hygiene", label: "", period: "day", display: { shape: "top", label: "status", agg: "last" }, enabled: true };

describe("netskope", () => {
  it("lit le premier champ numérique, chaînes comprises", () => {
    expect(rowValue({ app: "X", "count(*)": "12" }, undefined, "app")).toBe(12);
    expect(rowValue({ a: 1, b: 2 }, "b")).toBe(2);
  });

  it("additionne les jours d'un mois", () => {
    const res = [day("v", "2026-11-01", [{ n: 3 }]), day("v", "2026-11-02", [{ n: 4 }]), day("v", "2026-10-31", [{ n: 9 }])];
    expect(monthFigure(valueQ, res, "2026-11")?.value).toBe(7);
  });

  it("cumule un classement par libellé", () => {
    const res = [day("t", "2026-11-01", [{ app: "A", n: 2 }, { app: "B", n: 5 }]), day("t", "2026-11-02", [{ app: "A", n: 4 }])];
    expect(monthFigure(topQ, res, "2026-11")?.top).toEqual([{ label: "A", value: 6 }, { label: "B", value: 5 }]);
  });

  it("garde le dernier jour pour un état (agg last)", () => {
    const res = [day("c", "2026-11-01", [{ status: "enabled", n: 10 }]), day("c", "2026-11-30", [{ status: "enabled", n: 90 }, { status: "disabled", n: 10 }])];
    const f = monthFigure(lastQ, res, "2026-11");
    expect(f?.value).toBe(100);
    expect(share(f!.top, /enabled/)).toBe(90);
  });

  it("signale une source en erreur plutôt qu'une valeur", () => {
    expect(indicator(valueQ, [day("v", "2026-11-01", [], "error")], "2026-11")).toMatchObject({ state: "error", httpStatus: 403 });
    expect(indicator(valueQ, [], "2026-11")).toEqual({ state: "missing" });
  });

  it("compare à la période précédente de même durée", () => {
    const res = [day("v", "2026-10-05", [{ n: 10 }]), day("v", "2026-11-05", [{ n: 15 }]), day("v", "2026-10-01", [{ n: 99 }])];
    const ind = indicator(valueQ, res, { from: "2026-11-01", to: "2026-11-30" });
    // 30 jours avant : du 2 au 31 octobre (le 1er octobre n'en fait pas partie)
    expect(ind).toMatchObject({ state: "ok", value: 15, previous: 10 });
    expect(trend(15, 10)).toBe(50);
    expect(trend(5, 0)).toBeNull();
  });

  it("compare une période quelconque aux jours juste avant", () => {
    const res = [day("v", "2026-11-25", [{ n: 10 }]), day("v", "2026-11-20", [{ n: 90 }]), day("v", "2026-12-02", [{ n: 4 }]), day("v", "2026-12-09", [{ n: 8 }])];
    expect(indicator(valueQ, res, { from: "2026-12-01", to: "2026-12-09" })).toMatchObject({ value: 12, previous: 10 });
    // « Dernière valeur » : dernier jour de chaque période
    const last = [day("c", "2026-11-30", [{ status: "a", n: 7 }]), day("c", "2026-12-02", [{ status: "a", n: 5 }])];
    expect(indicator(lastQ, last, { from: "2026-12-01", to: "2026-12-13" })).toMatchObject({ value: 5, previous: 7 });
  });

  it("calcule la période du filtre, jusqu'à la veille (UTC)", () => {
    const now = new Date("2026-12-14T09:00:00Z");
    expect(nsPeriod("last", 30, "days", now)).toEqual({ from: "2026-11-14", to: "2026-12-13" });
    expect(periodDays(nsPeriod("last", 30, "days", now))).toBe(30);
    expect(nsPeriod("last", 1, "days", now)).toEqual({ from: "2026-12-13", to: "2026-12-13" });
    expect(nsPeriod("last", 3, "months", now)).toEqual({ from: "2026-09-14", to: "2026-12-13" });
    expect(nsPeriod("this", 1, "months", now)).toEqual({ from: "2026-12-01", to: "2026-12-13" });
    expect(nsPeriod("this", 1, "years", now)).toEqual({ from: "2026-01-01", to: "2026-12-13" });
    expect(nsPeriod("this", 1, "days", now)).toEqual({ from: "2026-12-14", to: "2026-12-14" });
    // Le 1er du mois, « ce mois » est vide
    expect(periodDays(nsPeriod("this", 1, "months", new Date("2026-12-01T09:00:00Z")))).toBe(0);
    expect(previousPeriod({ from: "2026-12-01", to: "2026-12-13" })).toEqual({ from: "2026-11-18", to: "2026-11-30" });
    expect(periodLabel({ from: "2026-11-14", to: "2026-12-13" })).toBe("du 14 nov. au 13 déc. 2026");
    expect(periodLabel({ from: "2025-12-14", to: "2026-12-13" })).toBe("du 14 déc. 2025 au 13 déc. 2026");
  });

  it("découpe la période en jours, semaines ou mois", () => {
    const d = periodBuckets({ from: "2026-11-14", to: "2026-12-13" });
    expect(d).toHaveLength(30);
    expect(d[0]).toMatchObject({ label: "14", partial: false });
    const w = periodBuckets({ from: "2026-09-14", to: "2026-12-13" });
    expect(w[0].period).toEqual({ from: "2026-09-14", to: "2026-09-20" });
    expect(w.at(-1)).toMatchObject({ period: { from: "2026-12-07", to: "2026-12-13" }, partial: false });
    const m = periodBuckets({ from: "2026-01-01", to: "2026-12-13" });
    expect(m).toHaveLength(12);
    expect(m.at(-1)).toMatchObject({ period: { from: "2026-12-01", to: "2026-12-13" }, partial: true });
    expect(m[0].partial).toBe(false);
    expect(periodBuckets({ from: "2026-12-14", to: "2026-12-13" })).toEqual([]);
  });

  it("donne le chiffre de chaque jour du mois, dans l'ordre", () => {
    const res = [day("t", "2026-11-02", [{ app: "A", n: 4 }]), day("t", "2026-11-01", [{ app: "A", n: 2 }, { app: "B", n: 5 }]), day("t", "2026-10-31", [{ app: "A", n: 9 }])];
    expect(dailySeries(topQ, res, "2026-11")).toEqual([
      { day: "2026-11-01", value: 7, top: [{ label: "B", value: 5 }, { label: "A", value: 2 }] },
      { day: "2026-11-02", value: 4, top: [{ label: "A", value: 4 }] },
    ]);
    expect(dailySeries(lastQ, [day("c", "2026-11-01", [{ status: "x", n: 1 }]), day("c", "2026-11-02", [{ status: "x", n: 3 }])], "2026-11").map((d) => d.value)).toEqual([1, 3]);
    expect(dailySeries({ ...valueQ, period: "month" }, res, "2026-11")).toEqual([]);
  });

  it("mois et formats", () => {
    expect(previousMonth("2026-01")).toBe("2025-12");
    expect(dataCoverage([day("v", "2026-10-05", []), day("v", "2026-11-05", []), day("v", "2026-12-01", [], "error")])).toEqual({ oldest: "2026-10-05", newest: "2026-11-05" });
    expect(formatBytes(1536)).toBe("1,5 Ko");
  });

  it("aplatit le format Netskope {_id, total}", () => {
    expect(flattenRow({ _id: { action: "bypass" }, total: 301 })).toEqual({ action: "bypass", total: 301 });
    const q: NsQuery = { key: "k", axis: "coaching", label: "", period: "day", display: { shape: "top", label: "action", value: "total", agg: "sum" }, enabled: true };
    const res = [
      day("k", "2026-11-01", [{ _id: { action: "useralert" }, total: 1000 }, { _id: { action: "proceed" }, total: 40 }, { _id: { action: "bypass" }, total: 10 }]),
      day("k", "2026-11-02", [{ _id: { action: "useralert" }, total: 1000 }]),
    ];
    const f = monthFigure(q, res, "2026-11");
    expect(f?.top?.[0]).toEqual({ label: "useralert", value: 2000 });
    expect(abandonRate(f!.top)).toBe(97.5);
  });

  it("part des postes actifs (user_status = 1)", () => {
    const q: NsQuery = { key: "c", axis: "hygiene", label: "", period: "day", display: { shape: "top", label: "user_status", value: "total", agg: "last" }, enabled: true };
    const res = [day("c", "2026-11-30", [{ _id: { user_status: 1 }, total: 90 }, { _id: { user_status: 0 }, total: 5 }, { _id: { user_status: "" }, total: 5 }])];
    expect(share(monthFigure(q, res, "2026-11")!.top, /^1$/)).toBe(90);
    expect(displayLabel("user_status", "1")).toBe("Actif");
    expect(displayLabel("app", "Slack")).toBe("Slack");
    expect(displayLabel("app", "")).toBe("Application non identifiée");
  });

  it("taux d'abandon indisponible sans avertissement", () => {
    expect(abandonRate([{ label: "allow", value: 3 }])).toBeNull();
  });
});

import { splitByDomain, rollupMonth, withPeriod, compactTop, snapshotPeriods, UNMATCHED as SPLIT_UNMATCHED } from "../../supabase/functions/netskope-proxy/domains";
import { domainIndicator, domainList, domainUsers, perHundred, type DomainData } from "@/lib/netskope";

describe("netskope par domaine", () => {
  const rows = [
    { _id: { user: "A@corp.fr", app: "X" }, total: 10 },
    { _id: { user: "b@corp.fr", app: "X" }, total: 5 },
    { _id: { user: "b@corp.fr", app: "Y" }, total: 1 },
    { _id: { user: "inconnu@ext.com", app: "X" }, total: 4 },
  ];
  const dir: Record<string, string> = { "a@corp.fr": "Finance", "b@corp.fr": "RH" };

  it("ramène les lignes par utilisateur à des totaux par domaine, sans utilisateur", () => {
    const s = splitByDomain(rows, (u) => dir[u]);
    expect(s.byDomain.Finance).toEqual({ rows: [{ app: "X", total: 10 }], users: 1 });
    expect(s.byDomain.RH.rows).toEqual([{ app: "X", total: 5 }, { app: "Y", total: 1 }]);
    expect(s.byDomain[SPLIT_UNMATCHED].users).toBe(1);
    expect(s.matchRate).toBe(0.8);
    expect(JSON.stringify(s)).not.toContain("@");
  });

  it("additionne les jours d'un mois par domaine", () => {
    const day = (d: string) => ({ period_start: d, match_rate: 1, by_domain: splitByDomain(rows, (u) => dir[u]).byDomain });
    const r = rollupMonth([day("2026-12-01"), day("2026-12-02")], { label: "app", value: "total", agg: "sum" });
    expect(r.RH).toEqual({ value: 12, top: [{ label: "X", value: 10 }, { label: "Y", value: 2 }], users: 1 });
  });

  it("indicateur, liste et ratio par domaine côté écran", () => {
    const data: DomainData = {
      month: "2026-12", previous: "2026-11", matchRate: 0.9,
      figures: {
        "2026-12": { q: { RH: { value: 12, top: [], users: 40 }, [SPLIT_UNMATCHED]: { value: 1, top: [], users: 2 }, Achats: { value: 3, top: [], users: 10 } } },
        "2026-11": { q: { RH: { value: 6, top: [], users: 40 } } },
      },
    };
    expect(domainList(data)).toEqual(["Achats", "RH", SPLIT_UNMATCHED]);
    expect(domainIndicator(data, "q", "RH")).toMatchObject({ state: "ok", value: 12, previous: 6 });
    expect(domainIndicator(data, "q", "Inconnu")).toEqual({ state: "missing" });
    expect(domainUsers(data, "RH")).toBe(40);
    expect(perHundred(12, 40)).toBe(30);
    expect(perHundred(1, 0)).toBeNull();
  });
});

describe("netskope catalogue épuré", () => {
  it("repère les applications apparues ce mois", async () => {
    const { newLabels } = await import("@/lib/netskope");
    expect(newLabels([{ label: "A", value: 3 }, { label: "B", value: 1 }], [{ label: "A", value: 9 }])).toEqual(["B"]);
    expect(newLabels([{ label: "A", value: 3 }], null)).toBeNull();
  });

  it("part des applications gérées", async () => {
    const { COMEX, share } = await import("@/lib/netskope");
    const def = COMEX.find((c) => c.key === "managed_apps_share")!;
    expect("pattern" in def && share([{ label: "true", value: 70 }, { label: "false", value: 30 }], def.pattern)).toBe(70);
  });
});

describe("écran par thèmes", () => {
  const def = (key: string) => COMEX.find((c) => c.key === key)!;
  it("donne l'état des cartes de synthèse", () => {
    expect(comexStatus(def("clients_status"), 99, 97)).toEqual({ level: "good", text: "Cible atteinte" });
    expect(comexStatus(def("clients_status"), 96, null)?.level).toBe("warn");
    expect(comexStatus(def("clients_status"), 90, null)?.level).toBe("crit");
    expect(comexStatus(def("compromised_credentials"), 28, 20)).toEqual({ level: "crit", text: "28 à traiter" });
    expect(comexStatus(def("shadow_risky_volume"), 88, 100)).toEqual({ level: "good", text: "En baisse" });
    expect(comexStatus(def("shadow_risky_volume"), 130, 100)).toEqual({ level: "warn", text: "En hausse" });
    expect(comexStatus(def("shadow_risky_volume"), 115, 100)?.level).toBe("info");
    expect(comexStatus(def("managed_apps_share"), 75, 78)).toEqual({ level: "warn", text: "En baisse" });
    expect(comexStatus(def("threats_blocked"), 5, 1)?.text).toBe("Suivi");
    expect(comexStatus(def("shadow_risky_volume"), 5, null)).toBeNull();
  });
  it("écrit l'évolution en points ou en %", () => {
    expect(evolutionText(def("managed_apps_share"), 78, 75)).toBe("+3 pts");
    expect(evolutionText(def("coaching_decisions"), 99.97, 99.9)).toBe("+0,07 pt");
    expect(evolutionText(def("shadow_risky_volume"), 88, 100)).toBe("−12 %");
  });
  it("classe les points d'attention du plus grave au plus rassurant", () => {
    const cards = [
      { def: def("shadow_risky_volume"), shown: "48 Go", status: { level: "good" as const, text: "En baisse" }, evolution: "−12 %" },
      { def: def("clients_status"), shown: "97 %", status: { level: "warn" as const, text: "Sous la cible" }, evolution: "+1 pt" },
      { def: def("compromised_credentials"), shown: "28", status: { level: "crit" as const, text: "28 à traiter" }, evolution: "+40 %" },
    ];
    const pts = attentionPoints(cards, { newApps: ["iLovePDF"], credentialsTop: [{ label: "LinkedIn", value: 21 }] });
    expect(pts.map((p) => p.level)).toEqual(["crit", "warn", "warn", "good"]);
    expect(pts[0].text).toContain("LinkedIn (21)");
    expect(pts[2].title).toBe("1 nouvelle application à risque");
  });
  it("prépare le graphique principal selon la forme", () => {
    expect(heroValue("coaching_decisions", { value: 0, top: [{ label: "useralert", value: 100 }, { label: "proceed", value: 20 }] })).toBe(80);
    expect(heroValue("clients_status", { value: 0, top: [{ label: "0", value: 97 }, { label: "1", value: 3 }] })).toBe(97);
    expect(displayLabel("last_seen_device_event.status", "0")).toBe("Activé");
    expect(displayLabel("last_seen_device_event.status", "1")).toBe("Désactivé");
    expect(heroValue("dlp_alerts", { value: 12, top: [] })).toBe(12);
  });
  it("a un texte d'aide pour chaque indicateur", () => {
    for (const c of COMEX) expect(COMEX_HELP[c.key]).toBeTruthy();
    for (const k of ["shadow_risky_volume", "shadow_risky_apps", "threats_blocked", "compromised_credentials", "managed_apps_share", "uba_alerts", "dlp_alerts", "dlp_by_app", "dlp_incident_severity", "genai_users", "genai_dlp", "coaching_decisions", "clients_status", "unmanaged_devices"]) expect(QUERY_HELP[k]).toBeTruthy();
    for (const t of Object.values(VISUAL_HELP)) expect(t.length).toBeGreaterThan(40);
  });
});

describe("visuels des thèmes", () => {
  const q: NsQuery = { key: "d", axis: "dlp", label: "", period: "day", display: { shape: "top", label: "action", agg: "sum" }, enabled: true };
  const row = (d: string, pairs: [string, number][]): NsResult => ({ query_key: "d", period: "day", period_start: d, status: "done", http_status: 200, result: { rows: pairs.map(([a, n]) => ({ action: a, n })), total: pairs.length }, error: null });
  it("découpe chaque jour en séries, le reste dans « Autres »", () => {
    const res = [row("2026-11-01", [["block", 5], ["alert", 3], ["x", 1], ["y", 1]]), row("2026-11-02", [["block", 2], ["useralert", 4]])];
    const b = dailyBreakdown(q, res, "2026-11", 3);
    expect(b.series).toEqual(["block", "useralert", "alert", "Autres"]);
    expect(b.days[0]).toEqual({ day: "2026-11-01", block: 5, useralert: 0, alert: 3, Autres: 2 });
    expect(b.days[1]).toMatchObject({ block: 2, useralert: 4, Autres: 0 });
    expect(dailyBreakdown(q, res, "2026-11", 5).series).not.toContain("Autres");
  });
  it("répartit toujours 100 cases", () => {
    const w = waffle([{ label: "a", value: 1 }, { label: "b", value: 1 }, { label: "c", value: 1 }]);
    expect(w.reduce((s, x) => s + x.cells, 0)).toBe(100);
    expect(waffle([{ label: "a", value: 88 }, { label: "b", value: 10 }, { label: "c", value: 2 }]).map((x) => x.cells)).toEqual([88, 10, 2]);
    expect(waffle([])).toEqual([]);
  });
  it("classe les sévérités de la plus grave à la moins grave", () => {
    expect(["low", "HIGH", "x", "medium"].sort((a, b) => severityRank(a) - severityRank(b))).toEqual(["HIGH", "medium", "low", "x"]);
  });
});

describe("libellés de sévérité", () => {
  it("traduit les sévérités quelle que soit la casse", () => {
    expect(displayLabel("dlp_incident_severity", "High")).toBe("Haute");
    expect(displayLabel("dlp_incident_severity", "low")).toBe("Basse");
    expect(displayLabel("dlp_incident_severity", "bizarre")).toBe("bizarre");
  });
});

describe("nombres courts et unités", () => {
  it("raccourcit les grands nombres", () => {
    expect(formatCompact(18_132_874)).toBe("18 M");
    expect(formatCompact(1_250_000)).toBe("1,3 M");
    expect(formatCompact(750_000)).toBe("750 k");
    expect(formatCompact(9_999)).toBe("9 999".replace(" ", " "));
  });
  it("dit ce que compte chaque requête", () => {
    for (const k of Object.keys(QUERY_HELP)) expect(COUNT_NOUN[k]).toBeTruthy();
  });
});

describe("pavés du treemap", () => {
  const apps = (vals: number[]) => vals.map((value, i) => ({ label: `app${i}`, value }));
  it("regroupe les applications sous 2 % dans « Autres »", () => {
    const { tiles, grouped } = treemapItems(apps([500, 300, 150, 30, 10, 10]));
    expect(tiles.map((t) => t.label)).toEqual(["app0", "app1", "app2", "app3", "Autres"]);
    expect(grouped.map((t) => t.label)).toEqual(["app4", "app5"]);
    expect(tiles.at(-1)?.value).toBe(20);
  });
  it("plafonne à 12 pavés et conserve le total", () => {
    const { tiles } = treemapItems(apps(Array.from({ length: 20 }, () => 10)));
    expect(tiles).toHaveLength(13);
    expect(tiles.reduce((s, t) => s + t.value, 0)).toBe(200);
  });
  it("ne crée pas d'« Autres » pour rien", () => {
    expect(treemapItems(apps([60, 40])).grouped).toEqual([]);
    const one = treemapItems(apps([980, 10]));
    expect(one.tiles.map((t) => t.label)).toEqual(["app0", "app1"]);
    expect(one.grouped).toEqual([]);
  });
});

describe("withPeriod (période écrite dans la requête Netskope)", () => {
  const from = new Date("2026-12-12T00:00:00Z");
  const to = new Date("2026-12-13T00:00:00Z");
  it("ajoute la journée UTC à la requête du catalogue", () => {
    expect(withPeriod("events/datasearch/application", "activity eq 'Upload'", from, to))
      .toBe("activity eq 'Upload' and timestamp gte 1797033600 and timestamp lt 1797120000");
  });
  it("requête vide : le filtre de période seul", () => {
    expect(withPeriod("events/datasearch/alert", undefined, from, to)).toBe("timestamp gte 1797033600 and timestamp lt 1797120000");
  });
  it("met la requête entre parenthèses si elle contient « or »", () => {
    expect(withPeriod("events/datasearch/page", "ccl eq 'poor' or ccl eq 'low'", from, to))
      .toBe("(ccl eq 'poor' or ccl eq 'low') and timestamp gte 1797033600 and timestamp lt 1797120000");
  });
  it("état des postes : postes vus depuis le début de la journée, sans borne de fin", () => {
    expect(withPeriod("events/datasearch/clientstatus", "", from, to)).toBe("last_event_timestamp gte 1797033600");
  });
  it("laisse les autres endpoints tels quels", () => {
    expect(withPeriod("infrastructure/publishers", "x eq 1", from, to)).toBe("x eq 1");
  });
});

describe("classement complet (compactTop, noms distincts)", () => {
  const display = { shape: "top", label: "app", value: "octets" };
  const rows = Array.from({ length: 250 }, (_, i) => ({ _id: { app: `App${i}` }, octets: i + 1 }));
  it("trie par valeur, garde 200 lignes et regroupe le reste sans perdre de volume", () => {
    const c = compactTop(rows, display);
    expect(c.rows).toHaveLength(201);
    expect((c.rows[0]._id as Record<string, unknown>).app).toBe("App249");
    const restRow = c.rows[200];
    expect((restRow._id as Record<string, unknown>).app).toBe("Autres");
    const sum = (rs: Record<string, unknown>[]) => rs.reduce((s, r) => s + Number(r.octets), 0);
    expect(sum(c.rows)).toBe(sum(rows));
    expect(c.total).toBe(250);
    expect(c.labels).toHaveLength(250);
  });
  it("ne compte pas un libellé vide et ne regroupe rien sous la limite", () => {
    const c = compactTop([{ _id: { app: "" }, octets: 5 }, { _id: { app: "X" }, octets: 9 }], display);
    expect(c.rows).toHaveLength(2);
    expect(c.labels).toEqual(["X"]);
  });
  it("monthFigure réunit les noms de tous les jours, hors « Autres »", () => {
    const q = { key: "shadow_risky_apps", axis: "surface", label: "", period: "day", enabled: true, display: { shape: "top", label: "app", value: "octets", agg: "sum" } } as NsQuery;
    const day = (d: string, labels: string[], rs: Record<string, unknown>[]): NsResult => ({ query_key: q.key, period: "day", period_start: d, status: "done", http_status: 200, error: null, result: { rows: rs, total: labels.length, labels } });
    const results = [
      day("2026-12-15", ["A", "B", "C"], [{ _id: { app: "A" }, octets: 10 }, { _id: { app: "Autres" }, octets: 3 }]),
      day("2026-12-16", ["A", "D"], [{ _id: { app: "D" }, octets: 20 }, { _id: { app: "A" }, octets: 1 }]),
    ];
    const f = monthFigure(q, results, { from: "2026-12-15", to: "2026-12-16" })!;
    expect(f.value).toBe(34);
    expect(namesOf(f)).toEqual(["D", "A", "B", "C"]);
    expect(newLabels(namesOf(f), ["A", "B"])).toEqual(["D", "C"]);
  });
  it("treemapItems ajoute le reste enregistré au pavé « Autres »", () => {
    const { tiles, grouped, rest } = treemapItems([{ label: "Big", value: 90 }, { label: "Autres", value: 10 }]);
    expect(rest).toBe(10);
    expect(grouped).toEqual([]);
    expect(tiles).toEqual([{ label: "Big", value: 90 }, { label: "Autres", value: 10 }]);
  });
});

describe("snapshotPeriods (état des postes relevé en milieu de journée)", () => {
  it("rien avant 11 h UTC, la journée en cours ensuite", () => {
    expect(snapshotPeriods(new Date("2026-12-28T10:59:00Z"))).toEqual([]);
    expect(snapshotPeriods(new Date("2026-12-28T11:00:00Z"))).toEqual(["2026-12-28"]);
    expect(snapshotPeriods(new Date("2026-12-28T23:30:00Z"))).toEqual(["2026-12-28"]);
  });
});
