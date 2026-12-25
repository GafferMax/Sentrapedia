// Amounts the gate cannot read, and drug components it used to drop (design of 2026-12-25, approved by Gaffer the same day).
// Every passage and case is invented, except in the last block, which reads the private catalogue where it is installed.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { analysisView } from "../src/lib/aadi/analysis-view";
import { emptyCase, type AadiResult, type AadiTherapy } from "../src/lib/aadi/contract";
import { aadiMessage, diagnosisContent, theOracleCitations } from "../src/lib/aadi/presentation";
import { applyTherapyGate, gateTherapy, rowsOfReport, type EvidenceGateReport } from "../src/lib/theoracle-evidence-gate";
import { THEORACLE_GROUNDING_CAPABILITY, type TheOracleGroundingBundle } from "../src/lib/theoracle-grounding-types";
import { withSsot } from "./private-data";

type Row = AadiTherapy["regimen"][number];
type Passage = { title: string; text: string; origin: string };
const bundle = (...items: (string | Passage)[]): TheOracleGroundingBundle => ({
  version: THEORACLE_GROUNDING_CAPABILITY,
  corpus: { name: "TheOracle", indexSha256: "a".repeat(64), embeddingModel: { id: "m/x", revision: "e".repeat(40), dtype: "fp32", dims: 3 }, retrievedAt: "2026-12-25T00:00:00.000Z", reviewProvenance: "fixture" },
  queryDigest: "b".repeat(64),
  evidence: items.map((item, i) => ({ evidenceId: `E${i + 1}`, text: typeof item === "string" ? item : item.text, retrievalRank: i + 1, similarity: 0.5, source: { title: typeof item === "string" ? "pedoman-fiktif.pdf" : item.title, docSource: "uji", origin: typeof item === "string" ? "fixture" : item.origin, textSha256: "c".repeat(64) } })),
});
const vivax = { icd10: "B51", label: "Malaria vivaks" }, pressure = { icd10: "I10", label: "Hipertensi esensial" };
const PRIMA = "Malaria vivaks: primakuin 40 mg sekali sehari.";
const KAPTO = "Hipertensi esensial: kaptopril 25 mg sekali sehari.";
const TABLET = "Hipertensi esensial: kaptopril 2 tablet sekali sehari. Tiap tablet mengandung 25 mg kaptopril.";
const row = (drug: string, dose: string, extra: Partial<Row> = {}): Row => ({ drug, dose, route: "", duration: "", note: "", ...extra });
const gate = (diagnosis: { icd10: string; label: string }, regimen: Row[], texts: string[], extra: Partial<AadiTherapy> = {}) => gateTherapy({ forDiagnosis: diagnosis, regimen, interactions: [], contraindications: [], ...extra }, bundle(...texts), diagnosis);
/** The status and what the clinician sees of one row. */
const prima = (dose: string, extra: Partial<Row> = {}, text = PRIMA) => { const { therapy, report } = gate(vivax, [row("Primakuin", dose, extra)], [text]); return { status: report.drugs[0].status, ...therapy?.regimen[0] }; };
const kapto = (drug: string, dose = "25 mg", ...texts: string[]) => { const { therapy, report } = gate(pressure, [row(drug, dose)], texts.length ? texts : [KAPTO]); return { status: report.drugs[0].status, drug: therapy?.regimen[0].drug, dose: therapy?.regimen[0].dose }; };

describe("an amount the gate cannot read withholds the dose", () => {
  it.each(["40 mg, maks 999 mgs", "40 mg atau 999 mgs", "40 mg (maks 999)", "40 mg, 999 milligram", "40 mg × 999", "40 mg, sembilan ratus mg", "40 mg, setengah tablet", "40 mg ½ tab", "40 mg, 3 gr", "40 mg, 2 ampul", "40 mg + 999", "40 mg, 999 kali", "40 mg 1-0-999", "40 mg 999 dd", "999 dd 40 mg", "40 mg 1-1-1-1-1", "40 mg 4-0-0", "40 mg 1-0-1 cc", "40 mg, 1-0-1 ampul", "40 mg dd 3"])("in the dose: %s", dose => {
    expect(prima(dose)).toMatchObject({ status: "doseRemoved", drug: "Primakuin", dose: "" });
  });
  it.each(["999 mgs", "999", "40 mg 1/2 tab", "40 mg, 9 99mg", "3 dd 1", "1-1-1", "3 x 1", "1 dd", "1-0-0"])("as today: %s", dose => expect(prima(dose)).toMatchObject({ status: "doseRemoved", dose: "" }));
  it.each(["Primakuin 999", "Primakuin 999 mgs", "Primakuin (999)"])("in the drug name, which is shown without it: %s", drug => {
    const { therapy, report } = gate(vivax, [row(drug, "40 mg")], [PRIMA]);
    expect(report.drugs[0]).toMatchObject({ drug, status: "doseRemoved" });
    expect(therapy?.regimen[0]).toMatchObject({ drug: "Primakuin", dose: "" });
  });
  it("spelled out in the drug name, which then names no drug of the passage", () => expect(gate(vivax, [row("Primakuin sembilan ratus mg", "40 mg")], [PRIMA]).report.drugs[0].status).toBe("removed"));
  // A daily maximum is not a day number, and a unit may stand behind a bracket, a comma or an "@", or after a spelled number.
  it.each(["maks per hari 999", "maks/hari 999", "per hari 80", "total per minggu 999", "tiap jam 80", "hari 999", "3 x 1 (cc)", "1-1-1 (cc)", "1-1-1, cc", "x 20 @ampul", "3 x 1 oral ampul",
    "dua ampul", "dua sendok teh", "dua gr", "sembilan ratus mgs", "sembilan ratus (mg)",
    // Also after a word that may follow a frequency.
    "x 20 malam (ampul)", "x 20 untuk ampul", "x 20 dan ampul", "3x1 pc (cc)", "3x1 oral (ampul)", "3x1 p.o. sachet", "3x1 p.c. (cc)"])("in an amount written another way: %s", amount => {
    expect(prima(`40 mg ${amount}`)).toMatchObject({ status: "doseRemoved", dose: "" });
    expect(prima("40 mg", { note: amount })).toMatchObject({ status: "verified", note: "" });
  });
  it("reads a long field of number words and spaces quickly", () => {
    const long = `${"satu ".repeat(400)}${" ".repeat(2000)}z`, start = performance.now();
    prima(`40 mg ${long}`, { note: long });
    expect(performance.now() - start).toBeLessThan(2000);
  });
  it("even when the passage holds the same number", () => expect(prima("40 mg, maks 999 mgs", {}, "Malaria vivaks: primakuin 40 mg, maks 999 mgs.").status).toBe("doseRemoved"));
});

describe("numbers that are not amounts survive", () => {
  it.each(["1 x 40 mg", "40 mg 1x1", "3-4x40mg", "40 mg 3 x 1", "40 mg 2-3 kali sehari", "40 mg 3x1/hari", "40 mg tiap 24 jam", "40 mg/4-6 jam", "40 mg selama 14 hari", "40 mg hari ke-1", "40 mg minggu 2", "40 mg pukul 20.00", "40 mg, usia > 12 tahun", "40 mg, BB 10-20 kg", "40 mg dibagi 3 dosis", "40 mg, 6 siklus",
    // The Indonesian short forms of a frequency: "3 dd 1" (de die) and the morning, noon and night count.
    "1 dd 40 mg", "40 mg 3 dd 1", "40 mg 3dd1", "1-0-0 40 mg", "0-0-1, 40 mg", "40 mg 1-1-1", "40 mg 1-0-1/2", "40 mg 1-1-1-1", "40 mg 1 - 0 - 1 sesudah makan",
    // A route, a time of day or a condition after the frequency is not a unit.
    "40 mg 3x1 pc", "40 mg 3x1 p.c.", "40 mg 3x1 ac", "40 mg 3x1 PO", "40 mg 3x1 IV", "40 mg 3x1, PO", "40 mg 3x1 prn", "40 mg 1x1 malam", "40 mg 1x1 pagi", "40 mg 1-0-1 pc", "40 mg 0-0-1 malam", "40 mg 3x1 untuk 5 hari",
    "40 mg pukul 08.00 dan 20.00", "40 mg jam 8 malam", "40 mg selama 2 pekan"])("in the dose: %s", dose => {
    expect(prima(dose)).toMatchObject({ status: "verified", dose });
  });
  it.each(["selama 7 hari", "usia > 12 tahun, BB > 50 kg", "25-12-2026", "2-3 kali sehari", "vitamin B6", "3 x 1", "tiap 24 jam", "hari ke-1", "minggu 2", "pukul 20.00", "dibagi 3 dosis", "6 siklus", "bila suhu 38,5°C", "tekanan darah 140/90 mmHg", "eGFR < 30", "SpO2 > 94", "trimester 2", "derajat 2", "periksa G6PD", "3 dd 1", "1-0-1"])("in the note: %s", note => {
    expect(prima("40 mg", { note })).toMatchObject({ status: "verified", note });
  });
});

describe("a frequency the check recognises verifies nothing by itself", () => {
  // Today's gate does not read "3 dd" and "1-1-1" as several doses a day, so a daily total does not withhold them; that gap is
  // recorded, not closed here. No strength taken from the schedule may add to it.
  it.each(["1-1-1 tablet", "1-0-1 tab", "3 dd 1 tablet", "1-1-1", "3 dd 1"])("no strength, no verdict: %s", dose => expect(kapto("Kaptopril", dose).status).toBe("doseRemoved"));
  it.each(["3 dd 40 mg", "1-1-1 40 mg", "3 x 40 mg"])("another amount stays withheld: %s", dose => expect(prima(dose, {}, "Malaria vivaks: primakuin 30 mg/hari.").status).toBe("doseRemoved"));
});

describe("an unread amount beside the dose", () => {
  it.each([["note", "berikan 999 mgs"], ["note", "berikan 999"], ["duration", "999"], ["route", "PO 999 mgs"], ["note", "hari ke-8, 11, 15, dan 18"], ["note", "sesudah makan, beri setengah tablet"], ["note", "dosis < 999"]] as const)("blanks the whole %s and keeps the dose: %s", (field, value) => {
    expect(prima("40 mg", { [field]: value })).toMatchObject({ status: "verified", dose: "40 mg", [field]: "" });
  });
  it("marks an interaction or contraindication as not verified", () => {
    const text = `${PRIMA} Kontraindikasi primakuin: defisiensi enzim eritrosit. Interaksi primakuin: mefloquin.`;
    const items = { contraindications: ["Primakuin pada defisiensi enzim eritrosit", "Primakuin pada defisiensi enzim eritrosit, beri 999"], interactions: ["Primakuin dengan mefloquin", "Primakuin dengan mefloquin 999 mgs"] };
    const out = gate(vivax, [row("Primakuin", "40 mg")], [text], items).therapy!;
    expect(out.contraindications).toEqual([items.contraindications[0], `${items.contraindications[1]} (belum terverifikasi)`]);
    expect(out.interactions).toEqual([items.interactions[0], `${items.interactions[1]} (belum terverifikasi)`]);
  });
});

describe("every component of a combination must be in the source", () => {
  it.each(["Kaptopril + HCT", "Kaptopril + Zzz", "Kaptopril/HCT", "Kaptopril dan HCT", "Kaptopril (HCT)", "HCT + Kaptopril", "HCT/Kaptopril"])("withholds the dose and keeps the full name: %s", drug => {
    expect(kapto(drug)).toEqual({ status: "doseRemoved", drug, dose: "" });
  });
  it.each([["HCT", "kaptopril 25 mg + HCT sekali sehari."], ["HCT", "HCT + kaptopril 25 mg sekali sehari."], ["amlodipin", "kaptopril + amlodipin 25 mg sekali sehari."]])("keeps it when one sentence names both (%s): %s", (other, text) => {
    expect(kapto(`Kaptopril + ${other}`, "25 mg", `Hipertensi esensial: ${text}`).status).toBe("verified");
  });
  it.each(["HCT", "amlodipin"])("does not count a component of another sentence or passage: %s", other => {
    expect(kapto(`Kaptopril + ${other}`, "25 mg", `${KAPTO} ${other} dihindari pada gout.`).status).toBe("doseRemoved");
    expect(kapto(`Kaptopril + ${other}`, "25 mg", `Hipertensi esensial: kaptopril 25 mg sekali sehari; ${other} dihindari.`).status).toBe("doseRemoved");
    expect(kapto(`Kaptopril + ${other}`, "25 mg", KAPTO, `Hipertensi esensial: ${other} dihindari pada gout.`).status).not.toBe("verified");
  });
  it.each([["Insulin 50/50", "insulin 70/30 25 mg", "doseRemoved"], ["Insulin 70/30", "insulin 70/30 25 mg", "verified"], ["Penisilin V", "penisilin G 25 mg", "doseRemoved"], ["Penisilin G", "penisilin G 25 mg", "verified"], ["Vitamin B6", "vitamin B6 25 mg", "verified"], ["Kaptopril HCl", "kaptopril 25 mg", "verified"], ["INH", "isoniazid 25 mg", "verified"]])("reads %s against \"%s\": %s", (drug, text, status) => {
    expect(kapto(drug, "25 mg", `Hipertensi esensial: ${text} sekali sehari.`).status).toBe(status);
  });
  it.each(["HCT", "Kaptopril forte", "Asam kaptopril"])("still removes %s", drug => expect(kapto(drug).status).toBe("removed"));
  it("calculates no tablet count for a component it would drop", () => {
    expect(kapto("Kaptopril + HCT", "1 x 2 tablet", TABLET)).toEqual({ status: "doseRemoved", drug: "Kaptopril + HCT", dose: "" });
    expect(kapto("Kaptopril", "1 x 2 tablet", TABLET)).toEqual({ status: "verified", drug: "Kaptopril 25 mg", dose: "2 tablet sekali sehari" });
  });
});

describe("a unit is not a component", () => {
  it.each([["penisilin V 1 g", "doseRemoved"], ["penisilin G 1 g", "verified"]])("Penisilin G 1 g from %s", (text, status) => {
    expect(kapto("Penisilin G", "1 g", `Hipertensi esensial: ${text}`).status).toBe(status);
  });
});

// The passages that name every component as written must give the strength that all passages on the drug give.
describe("a tablet strength that depends on how the name is written", () => {
  const tablets = (name: string, strength: string, held: string) => `Hipertensi esensial: ${name} 2 tablet sekali sehari. Tiap tablet mengandung ${strength} ${held}.`;
  it("is withheld when the two differ", () => {
    for (const strength of ["1 g", "250 mg"]) expect(kapto("Penisilin G", "1 x 2 tablet", tablets("penisilin", strength, "penisilin"), tablets("penisilin G", "500 mg", "penisilin V"))).toMatchObject({ status: "doseRemoved", dose: "" });
  });
  it("is shown when they agree", () => {
    expect(kapto("Penisilin G", "1 x 2 tablet", tablets("penisilin", "500 mg", "penisilin"), tablets("penisilin G", "500 mg", "penisilin G"))).toMatchObject({ status: "verified", drug: "Penisilin G 500 mg", dose: "2 tablet sekali sehari" });
  });
});

// The passage on "vitamin B 6" no longer counts for "vitamin B6", so the second half of the field loses its source. Showing the first
// half alone would hide a limit.
describe("a field is not cut short because a passage writes the name another way", () => {
  const texts = ["Hipertensi esensial: vitamin B6 10 mg/kgBB, dosis awal 50 mg", "Hipertensi esensial: vitamin B 6 maksimal 100 mg/hari pada gangguan ginjal"];
  const shown = (extra: Partial<Row>, passages = texts) => gate(pressure, [row("vitamin B6", "10 mg/kgBB", extra)], passages);
  it.each(["dosis awal 50 mg, maksimal 100 mg/hari", "dosis awal 50 mg, jangan melebihi 100 mg/hari", "dosis awal 50 mg; hentikan jika total 100 mg/hari"])("%s", text => {
    for (const field of ["note", "route", "duration"] as const) {
      const { therapy, report } = shown({ [field]: text });
      expect(report.drugs[0].status).toBe("verified");
      expect(therapy!.regimen[0][field]).toBe("");
    }
    expect(shown({ note: text }, [texts[0], `${texts[1]}, dosis awal 50 mg`]).therapy!.regimen[0].note).toBe("");
  });
  it("still shows the supported half when no passage has the rest", () => {
    expect(shown({ note: "dosis awal 50 mg, 75 mg malam" }).therapy!.regimen[0].note).toBe("dosis awal 50 mg (sebagian belum terverifikasi)");
  });
});

describe("a tablet count tied to a body weight", () => {
  // The passage with the weight writes the name another way; it still withholds a count given without a weight.
  it.each([
    [vivax, "DHP (dihidroartemisinin + piperakuin)", "1x4tablet", ["Malaria vivaks: DHP (dihidroartemisinin + piperakuin) 4 tablet sekali sehari. Tiap tablet mengandung 40 mg dihidroartemisinin dan 320 mg piperakuin.", "Malaria vivaks: dihidroartemisinin + piperakuin, BB > 60 kg: 4 tablet sekali sehari."]],
    [pressure, "Vitamin B6", "2 tablet sekali sehari", ["Hipertensi esensial: vitamin B6 2 tablet sekali sehari.", "Hipertensi esensial: vitamin B 6 1-3 tablet, BB 41-59 kg."]],
    [pressure, "Kaptopril (KPT)", "1 x 2 tablet", ["Hipertensi esensial: kaptopril (KPT) 2 tablet sekali sehari.", "Hipertensi esensial: kaptopril 2 tablet sekali sehari untuk BB > 60 kg."]],
  ])("stays withheld: %o %s", (diagnosis, drug, dose, texts) => expect(gate(diagnosis, [row(drug, dose)], texts).report.drugs[0].status).toBe("doseRemoved"));
});

describe("a saved draft", () => {
  const result = (regimen: Row[], diagnosis = pressure): AadiResult => ({ contractVersion: "1", status: "ok", differential: { likely: [{ ...diagnosis, confidenceTier: "low" }], alternatives: [], cannotMiss: [] }, evidence: [], missingInformation: [], nextBestActions: [], disposition: null, unfilled: [], meta: { version: "uji", model: "uji", costUsd: null }, therapy: { forDiagnosis: diagnosis, regimen, interactions: [], contraindications: [] } });
  const report = (drugs: EvidenceGateReport["drugs"], diagnosis = pressure): EvidenceGateReport => ({ forDiagnosis: diagnosis, therapyRemoved: false, reason: "", drugs });
  const saved = (value: AadiResult, evidenceGate: EvidenceGateReport, grounding: TheOracleGroundingBundle) => aadiMessage({ case: { ...emptyCase(), chiefComplaint: "Kasus sintetis" }, result: value, traceId: "trace-uji", createdAt: "2026-12-24T00:00:00.000Z", grounding, evidenceGate });
  it("withholds a tablet count that was verified without a component", () => {
    const old = result([row("Kaptopril 25 mg", "2 tablet sekali sehari")]);
    const out = applyTherapyGate(old, bundle(TABLET), report([{ drug: "Kaptopril + HCT", dose: "1 x 2 tablet", status: "verified", evidenceIds: ["E1"] }]));
    expect(out.gate?.drugs[0].status).toBe("doseRemoved");
    expect(out.result.therapy?.regimen[0]).toMatchObject({ drug: "Kaptopril + HCT", dose: "" });
  });
  it("is recognised as unedited, gated again and shown the same in every view; an edited one stays as written", () => {
    const grounding = bundle(PRIMA), drafted = [row("Primakuin", "40 mg, maks 999 mgs")];
    const message = saved(result(drafted, vivax), report([{ drug: "Primakuin", dose: drafted[0].dose, status: "verified", evidenceIds: ["E1"] }], vivax), grounding);
    expect(message.content).toContain("999");
    expect(diagnosisContent(message)).not.toContain("999");
    expect(diagnosisContent(message)).toContain("- Primakuin: dosis tidak ditemukan di Oracle, cek pedoman");
    expect(analysisView(message)?.therapy?.lines).toEqual([{ text: expect.not.stringContaining("999"), status: "doseRemoved" }]);
    const edited = { ...message, content: `${message.content}\nCatatan dokter` };
    expect(diagnosisContent(edited)).toBe(edited.content);
    expect(analysisView(edited)).toBeNull();
  });
  it("marks a saved interaction or contraindication with an unread amount, once, and keeps the others", () => {
    const grounding = bundle(`${PRIMA} Kontraindikasi primakuin: defisiensi enzim eritrosit.`), good = "Primakuin pada defisiensi enzim eritrosit", bad = `${good}, beri 999 mgs`;
    const old = result([row("Primakuin", "40 mg")], vivax), verdict = report([{ drug: "Primakuin", dose: "40 mg", status: "verified", evidenceIds: ["E1"] }], vivax);
    old.therapy = { ...old.therapy!, interactions: [bad], contraindications: [good, bad, `${bad} (belum terverifikasi)`] };
    const marked = `${bad} (belum terverifikasi)`, out = applyTherapyGate(old, grounding, verdict);
    expect(out.result.therapy).toMatchObject({ interactions: [marked], contraindications: [good, marked, marked] });
    expect(applyTherapyGate(out.result, grounding, out.gate).result.therapy).toEqual(out.result.therapy);
    const message = saved(old, verdict, grounding);
    expect(diagnosisContent(message)).toContain(marked);
    expect(diagnosisContent(message)).not.toMatch(/999 mgs(?! \(belum)/);
  });
  it("still pairs the two rows of one drug", () => {
    const { therapy, report: fresh } = gate(vivax, [row("Primakuin 999", "40 mg"), row("Primakuin", "40 mg")], [PRIMA]);
    expect(fresh.drugs.map(d => d.status)).toEqual(["doseRemoved", "verified"]);
    expect(rowsOfReport(fresh.drugs, therapy!.regimen)).toEqual([0, 1]);
    expect(theOracleCitations(bundle(PRIMA), undefined, fresh, undefined, therapy!.regimen)).toContain("Primakuin 40 mg: dosis terverifikasi");
  });
});

it("reads long hostile text quickly", () => {
  for (const text of ["se ", "seratus ", "1-1-1-", "1 - ", "9", "9 ", "1.", "1,000", "x 1 ", "< 9", "a1", "1 sampai ", "maks", "3 dd ", "hari ke-1, ", "1/", "Zz9-", " + HCT"].map(piece => piece.repeat(Math.ceil(2000 / piece.length)))) {
    const start = performance.now();
    prima(`40 mg ${text}`, { note: text });
    kapto(`Kaptopril ${text}`);
    expect(performance.now() - start, text.slice(0, 12)).toBeLessThan(1000);
  }
});

describe.runIf(withSsot)("doses of the private catalogue", () => {
  it("verifies none of them once an unread amount or an unknown component is added", () => {
    const { penyakit } = JSON.parse(readFileSync("theoracle/ssot/sentrapedia-knowledge-ssot.json", "utf8")) as { penyakit: { nama: string; icd10: string[]; dosis: { obat: string; dosis: string; kutipan: string }[] }[] };
    let verified = 0;
    const wrong: string[] = [];
    for (const { nama, icd10, dosis } of penyakit) for (const [i, d] of dosis.entries()) {
      if (i % 9 || !icd10[0] || !d.obat || !d.dosis) continue;
      const diagnosis = { icd10: icd10[0], label: nama }, passage: Passage = { title: nama, text: `${nama}\n${d.obat} ${d.dosis}`, origin: "ssot" };
      const status = (drug: string, dose: string) => gateTherapy({ forDiagnosis: diagnosis, regimen: [row(drug, dose)], interactions: [], contraindications: [] }, bundle(passage), diagnosis).report.drugs[0].status;
      if (status(d.obat, d.dosis) !== "verified") continue;
      verified++;
      for (const [drug, dose] of [[d.obat, `${d.dosis}, 999`], [d.obat, `${d.dosis}, maks 999 mgs`], [d.obat, `${d.dosis}, sembilan ratus mg`], [`${d.obat} 999`, d.dosis], [`${d.obat} + Zzq`, d.dosis], [`${d.obat}/Zzq`, d.dosis], [`${d.obat} dan Zzq`, d.dosis]]) if (status(drug, dose) === "verified") wrong.push(`${drug} | ${dose}`);
    }
    expect(verified).toBeGreaterThan(150);
    expect(wrong).toEqual([]);
  }, 30_000);
});
