import { describe, expect, it } from "vitest";
import { availableMonths, indicator, monthFigure, previousMonth, rowValue, share, trend, formatBytes, type NsQuery, type NsResult } from "@/lib/netskope";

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

  it("compare au mois précédent", () => {
    const res = [day("v", "2026-10-05", [{ n: 10 }]), day("v", "2026-11-05", [{ n: 15 }])];
    const ind = indicator(valueQ, res, "2026-11");
    expect(ind).toMatchObject({ state: "ok", value: 15, previous: 10 });
    expect(trend(15, 10)).toBe(50);
    expect(trend(5, 0)).toBeNull();
  });

  it("mois et formats", () => {
    expect(previousMonth("2026-01")).toBe("2025-12");
    expect(availableMonths([day("v", "2026-10-05", []), day("v", "2026-11-05", []), day("v", "2026-12-01", [], "error")])).toEqual(["2026-11", "2026-10"]);
    expect(formatBytes(1536)).toBe("1,5 Ko");
  });
});
