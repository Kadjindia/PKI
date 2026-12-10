import { describe, expect, it } from "vitest";
import * as XLSX from "xlsx";
import { decodeText, detectDelimiter, parseRhFile } from "@/lib/rhFile";

// Encodage Windows-1252 des caractères utilisés ici (é = 0xE9)
const cp1252 = (s: string) => Uint8Array.from([...s].map((c) => (c === "é" ? 0xe9 : c.charCodeAt(0))));
const utf8 = (s: string) => new TextEncoder().encode(s);

describe("fichier RH", () => {
  it("CSV Excel français : point-virgule et Windows-1252", () => {
    const bytes = cp1252("MATRICULE;E_MAIL;DOMAINE\r\n1;a@corp.fr;Sécurité\r\n2;b@corp.fr;Finance\r\n");
    const rows = parseRhFile("rh.csv", bytes);
    expect(rows).toEqual([
      { MATRICULE: "1", E_MAIL: "a@corp.fr", DOMAINE: "Sécurité" },
      { MATRICULE: "2", E_MAIL: "b@corp.fr", DOMAINE: "Finance" },
    ]);
  });

  it("CSV UTF-8 avec BOM et virgule", () => {
    const rows = parseRhFile("rh.CSV", utf8("﻿E_MAIL,DOMAINE\na@corp.fr,Sécurité\n\n"));
    expect(rows).toEqual([{ E_MAIL: "a@corp.fr", DOMAINE: "Sécurité" }]);
  });

  it("CSV avec tabulation et en-têtes à nettoyer", () => {
    expect(detectDelimiter(" E_MAIL \tDOMAINE\n")).toBe("\t");
    expect(parseRhFile("rh.txt", utf8(" E_MAIL \tDOMAINE\na@corp.fr\tRH\n"))).toEqual([{ E_MAIL: "a@corp.fr", DOMAINE: "RH" }]);
  });

  it("classeur Excel", () => {
    const ws = XLSX.utils.json_to_sheet([{ E_MAIL: "a@corp.fr", DOMAINE: "Sécurité", MATRICULE: 12 }]);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "RH");
    const bytes = new Uint8Array(XLSX.write(wb, { type: "array", bookType: "xlsx" }) as ArrayBuffer);
    expect(parseRhFile("rh.xlsx", bytes)).toEqual([{ E_MAIL: "a@corp.fr", DOMAINE: "Sécurité", MATRICULE: "12" }]);
  });

  it("décodage UTF-8 conservé quand il est valide", () => {
    expect(decodeText(utf8("Sécurité"))).toBe("Sécurité");
    expect(decodeText(cp1252("Sécurité"))).toBe("Sécurité");
  });
});
