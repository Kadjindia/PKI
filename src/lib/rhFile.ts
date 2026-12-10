// Lecture du fichier RH (référentiel e-mail -> domaine) dans le navigateur.
// Formats acceptés : Excel (.xlsx, .xls) et CSV (séparateur ; , ou tabulation, UTF-8 ou Windows-1252).
import Papa from "papaparse";
import * as XLSX from "xlsx";

export type SheetRow = Record<string, string>;

/** Décode un CSV : UTF-8 si le contenu est valide, sinon Windows-1252 (export Excel français). */
export function decodeText(bytes: Uint8Array): string {
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    text = new TextDecoder("windows-1252").decode(bytes);
  }
  return text.replace(/^\uFEFF/, "");
}

/** Séparateur le plus fréquent sur la ligne d'en-tête. */
export function detectDelimiter(text: string): string {
  const header = text.split(/\r?\n/, 1)[0] ?? "";
  const counts = [";", ",", "\t"].map((d) => ({ d, n: header.split(d).length - 1 }));
  counts.sort((a, b) => b.n - a.n);
  return counts[0].n > 0 ? counts[0].d : ";";
}

const clean = (rows: Record<string, unknown>[]): SheetRow[] =>
  rows.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k.trim(), String(v ?? "").trim()])));

/** Lit un fichier RH et renvoie ses lignes, indexées par les noms de colonnes. */
export function parseRhFile(name: string, bytes: Uint8Array): SheetRow[] {
  if (/\.(csv|txt)$/i.test(name)) {
    const text = decodeText(bytes);
    const parsed = Papa.parse<Record<string, unknown>>(text, {
      header: true,
      delimiter: detectDelimiter(text),
      skipEmptyLines: "greedy",
      transformHeader: (h) => h.trim(),
    });
    return clean(parsed.data);
  }
  const wb = XLSX.read(bytes, { type: "array" });
  return clean(XLSX.utils.sheet_to_json<Record<string, unknown>>(wb.Sheets[wb.SheetNames[0]], { defval: "" }));
}
