import { describe, expect, it } from "vitest";
import { catalogueIndex, catalogueMeta, setCatalogueIndex } from "../src/lib/theoracle";
import { applyTherapyGate, catalogEntries, catalogueGrounding, dosingEntries, gateEvidence, gateTherapy } from "../src/lib/theoracle-evidence-gate";
import { THEORACLE_GROUNDING_CAPABILITY, type TheOracleGroundingBundle } from "../src/lib/theoracle-grounding-types";

// How a dose is given: often, by which route, diluted or not. The drugs, doses and passages are fictional.
const dx = { icd10: "A01.0", label: "Demam tifoid" };
const bundle = (title: string, text: string, origin: string): TheOracleGroundingBundle => ({
  version: THEORACLE_GROUNDING_CAPABILITY,
  corpus: { name: "TheOracle", indexSha256: "a".repeat(64), embeddingModel: { id: "fixture/model", revision: "e".repeat(40), dtype: "fp32", dims: 3 }, retrievedAt: "2026-12-27T00:00:00.000Z", reviewProvenance: "fixture" },
  queryDigest: "b".repeat(64),
  evidence: [{ evidenceId: "E1", text, retrievalRank: 1, similarity: 0.5, source: { title, docSource: "fixture", origin, textSha256: "c".repeat(64) } }],
});
const verified = (text: string, dose: string, route = "", origin = "ssot", diagnosis = dx) => gateTherapy(
  { forDiagnosis: diagnosis, regimen: [{ drug: "Obatuji", dose, route, duration: "", note: "" }], interactions: [], contraindications: [] },
  bundle(origin === "ssot" ? "Demam tifoid uji" : "tifoid.pdf", text, origin), diagnosis, 40).report.drugs[0].status === "verified";
const line = (fields: string) => `Demam tifoid ## Dosis - obat: Obatuji; ${fields}; sumber: uji; halaman: 1; kutipan: uji`;

describe("a dose is given as its line says", () => {
  it.each<[string, string, boolean]>([
    ["dosis: 500 mg; frekuensi: 3x sehari", "3x500 mg", true], ["dosis: 500 mg; frekuensi: 3x sehari", "2x500 mg", true], ["dosis: 500 mg; frekuensi: 3x sehari", "9x500 mg", false],
    ["dosis: 500 mg; frekuensi: setiap 8 jam", "500 mg tiap 8 jam", true], ["dosis: 500 mg; frekuensi: setiap 8 jam", "500 mg tiap 4 jam", false], ["dosis: 500 mg; frekuensi: 3-4 x", "4x500 mg", true], ["dosis: 500 mg; frekuensi: 3x/24 jam", "3x500 mg", true], ["dosis: 500 mg; frekuensi: 3x/24 jam", "4x500 mg", false],
    ["dosis: 500 mg", "3x500 mg", true], ["dosis: 500 mg; frekuensi: dosis awal, dapat diulang", "2x500 mg", true], ["dosis: 500 mg; frekuensi: hari 1-5, diulang setiap 3 minggu", "1x sehari 500 mg", true],
  ])("no more often: %s, drafted %s", (fields, dose, expected) => expect(verified(line(fields), dose)).toBe(expected));
  it.each<[string, string, boolean]>([
    ["dosis: 150 mg/minggu", "150 mg sekali seminggu", true], ["dosis: 150 mg/minggu", "150 mg per minggu", true], ["dosis: 150 mg/minggu", "1x150 mg", false], ["dosis: 150 mg/minggu", "150 mg tiap hari", false],
    ["dosis: 150 mg/minggu", "150 mg", false], ["dosis: 150 mg; frekuensi: setiap minggu", "1x sehari 150 mg", false], ["dosis: 150 mg; frekuensi: 1x sehari", "150 mg sekali seminggu", true],
  ])("not daily what is weekly: %s, drafted %s", (fields, dose, expected) => expect(verified(line(fields), dose)).toBe(expected));
  it("reads a week in a guideline's own text, but not the length of a course", () => {
    expect(["1x150 mg", "150 mg sekali seminggu"].map(dose => verified("Tifoid: obatuji 150 mg/minggu.", dose, "", "pdf"))).toEqual([false, true]);
    expect(verified("Tifoid: obatuji 150 mg sekali seminggu.", "1x150 mg", "", "pdf")).toBe(false);
    expect(verified("Tifoid: obatuji 150 mg selama 2 minggu.", "1x150 mg", "", "pdf")).toBe(true);
  });
  it.each<[string, string, boolean]>([
    ["oral", "PO", true], ["oral", "IV", false], ["intravena", "IV", true], ["intramuskular atau intravena", "IM", true], ["injeksi", "IM", true], ["topikal", "oral", false], ["", "IV", true], ["oral", "", true], ["cara lain", "IV", true],
  ])("by its route: %s, drafted %s", (stated, route, expected) => expect(verified(line(`dosis: 500 mg${stated && `; rute: ${stated}`}`), "500 mg", route)).toBe(expected));
  it("not as a bolus what is diluted or infused", () => {
    expect(["IV", "IV bolus"].map(route => verified(line("dosis: 10 mg; frekuensi: mulai 10 tetes/menit; rute: intravena"), "10 mg", route))).toEqual([true, false]);
    expect(verified(line("dosis: 10 mg; rute: bolus, dilanjutkan infus"), "10 mg", "IV bolus")).toBe(true);
  });
  it("whatever the entry's own prose repeats", () =>
    expect(verified(`Demam tifoid ## Terapi Obatuji 500 mg. ${line("dosis: 500 mg; frekuensi: 3x sehari")}`, "9x500 mg")).toBe(false));
});

describe("the patient's weight", () => {
  const at = (population: string, kg: (number | null | undefined)[], age = 10) => kg.map(weight => gateTherapy({ forDiagnosis: dx, regimen: [{ drug: "Obatuji", dose: "75 mg", route: "", duration: "", note: "" }], interactions: [], contraindications: [] },
    bundle("Demam tifoid uji", `Demam tifoid ## Terapi Obatuji 75 mg. ${line(`dosis: 75 mg; populasi: ${population}`)}`, "ssot"), dx, age, weight).report.drugs[0].status === "verified");
  it("must lie in the line's, where the case has it", () => {
    expect(at("anak, berat > 40 kg", [30, 40, 41, null, undefined])).toEqual([false, false, true, true, true]);
    expect(at("anak, berat > 23-40 kg", [20, 30, 41])).toEqual([false, true, false]);
    expect(at("anak, berat 15 kg atau kurang", [15, 16], 3)).toEqual([true, false]);
    expect(at("BB ≥ 70 kg", [60, 70], 40)).toEqual([false, true]);
  });
  it("is read with both of the line's limits, and replaces the weight for age from five on", () => {
    expect([at("anak, berat > 40 kg, maksimal 50 kg", [undefined], 3), at("anak, berat > 40 kg, maksimal 50 kg", [30, 45, 55])]).toEqual([[false], [false, true, false]]);
    expect(at("anak, berat > 40 kg", [42, 30, undefined], 6)).toEqual([true, false, false]);
    expect(at("anak, berat > 40 kg", [42], 3)).toEqual([false]);
    expect(at("anak > 40 kg (bukan untuk < 20 kg)", [14, undefined], 3)).toEqual([false, false]);
  });
  it("leaves a child only the weight where an adult has the choice", () => {
    expect([at("orang dewasa atau BB > 40 kg", [18, 45], 5), at("anak > 40 kg, atau dewasa", [18, 45], 5)]).toEqual([[false, true], [false, true]]);
    expect(at("berat badan lebih dari 75 kg", [18, 25], 8)).toEqual([false, false]);
  });
  it("is not taken from a fitting line whose quote holds the other weight's dose", () => {
    const quote = "10-15 kg: 200 mg; 22-35 kg: 600 mg";
    const text = `Demam tifoid ## Dosis - obat: Obatuji; dosis: 200 mg; populasi: anak 10-15 kg; sumber: uji; kutipan: obatuji ${quote} - obat: Obatuji; dosis: 600 mg; populasi: anak 22-35 kg; sumber: uji; kutipan: obatuji ${quote}`;
    const gated = (dose: string, kg: number) => gateTherapy({ forDiagnosis: dx, regimen: [{ drug: "Obatuji", dose, route: "", duration: "", note: "" }], interactions: [], contraindications: [] }, bundle("Demam tifoid uji", text, "ssot"), dx, 8, kg).report.drugs[0].status === "verified";
    expect([gated("200 mg", 25), gated("600 mg", 25)]).toEqual([false, true]);
  });
  it("does not decide where the line gives a choice", () => expect(at("orang dewasa atau BB > 40 kg", [35], 40)).toEqual([true]));
});

describe("an entry with the very code goes before its category", () => {
  const entries = (names: [string, string][], icd10: string, label = "") => {
    const before = [...catalogueIndex()], meta = catalogueMeta();
    setCatalogueIndex(names.map(([nama, kode], i) => ({ id: i + 1, nama, kode, kategori: "Uji", skdi: null })) as Parameters<typeof setCatalogueIndex>[0], meta!);
    try { return dosingEntries({ icd10, label }); }
    finally { setCatalogueIndex(before as Parameters<typeof setCatalogueIndex>[0], meta!); }
  };
  it("so another disease of the category gives no dose", () => {
    const names: [string, string][] = [["Epistaksis", "R04, R04.0"], ["Hemoptisis", "R04.2"]];
    expect([entries(names, "R04.2"), entries(names, "R04.0"), entries(names, "R04.8")]).toEqual([["Hemoptisis"], ["Epistaksis"], ["Epistaksis"]]);
  });
  it("but the same disease does, and so do its children's entry and a complication of diabetes", () => {
    expect(entries([["Malaria", "B50"], ["Malaria Serebral", "B50.0"]], "B50.0")).toEqual(["Malaria", "Malaria Serebral"]);
    expect(entries([["Pneumonia pada Anak", "J18"], ["Pneumonia Komuniti", "J18.9"]], "J18.9")).toEqual(["Pneumonia pada Anak", "Pneumonia Komuniti"]);
    expect(entries([["Diabetes Melitus Tipe 2", "E11"], ["Nefropati Diabetik", "E11.2"]], "E11.2")).toEqual(["Diabetes Melitus Tipe 2", "Nefropati Diabetik"]);
  });
  it("and a label that names the whole family keeps every site", () => {
    const names: [string, string][] = [["Dermatofitosis", "B35, B35.0, B35.1, B35.3"], ["Tinea Kapitis", "B35.0"], ["Tinea Pedis", "B35, B35.3"], ["Tinea Uji", "X1"]];
    expect(entries(names, "B35.0", "Dermatofitosis")).toEqual(["Dermatofitosis", "Tinea Kapitis", "Tinea Pedis"]);
    expect(entries(names, "B35.0", "Tinea Kapitis")).toEqual(["Dermatofitosis", "Tinea Kapitis"]);
  });
  it("and everyday words count only as the whole name", () => {
    const before = [...catalogueIndex()], meta = catalogueMeta(), open = { icd10: "T14.2", label: "Fraktur Terbuka" };
    setCatalogueIndex([["Fraktur Terbuka", "T14.2"], ["Fraktur Tertutup", "T14.2"], ["Fraktur Iga", "S22.3"]].map(([nama, kode], i) => ({ id: i + 1, nama, kode, kategori: "Uji", skdi: null })) as Parameters<typeof setCatalogueIndex>[0], meta!);
    try { expect(["Luka terbuka: obatuji 1 g.", "Fraktur terbuka: obatuji 1 g."].map(text => verified(text, "1 g", "", "pdf", open))).toEqual([false, true]); }
    finally { setCatalogueIndex(before as Parameters<typeof setCatalogueIndex>[0], meta!); }
  });
});

describe("a reading never drops a limit another entry of the category has", () => {
  const passage = (evidenceId: string, title: string, text: string) => ({ evidenceId, text, retrievalRank: 1, similarity: 0.5, source: { title, docSource: "fixture", origin: "ssot", textSha256: "c".repeat(64) } });
  const under = <T>(names: [string, string][], run: () => T) => {
    const before = [...catalogueIndex()], meta = catalogueMeta();
    setCatalogueIndex(names.map(([nama, kode], i) => ({ id: i + 1, nama, kode, kategori: "Uji", skdi: null })) as Parameters<typeof setCatalogueIndex>[0], meta!);
    try { return run(); } finally { setCatalogueIndex(before as Parameters<typeof setCatalogueIndex>[0], meta!); }
  };
  it("so a neighbour's adult label still keeps the dose from a child, but not from an adult", () => {
    const skin = { icd10: "B35.3", label: "Tinea Pedis" };
    const both = { ...bundle("Tinea Pedis", "", "ssot"), evidence: [
      passage("E1", "Tinea Pedis", `Tinea pedis ## Dosis - obat: Obatuji; dosis: 250 mg; sumber: uji; kutipan: uji`),
      passage("E2", "Tinea Unguium", `Tinea unguium ## Dosis - obat: Obatuji; dosis: 250 mg; populasi: dewasa; sumber: uji; kutipan: uji - obat: Obatuji; dosis: 62,5 mg; populasi: anak < 20 kg; sumber: uji; kutipan: uji`)] };
    under([["Tinea Pedis", "B35.3"], ["Tinea Unguium", "B35.1, B35"], ["Tinea Kapitis", "B35.0"], ["Tinea Uji", "X1"]], () => {
      expect([dosingEntries(skin), catalogEntries(skin)]).toEqual([["Tinea Pedis"], ["Tinea Pedis", "Tinea Unguium"]]);
      expect([1.5, 40].map(age => gateTherapy({ forDiagnosis: skin, regimen: [{ drug: "Obatuji", dose: "250 mg", route: "", duration: "", note: "" }], interactions: [], contraindications: [] }, both, skin, age, age < 18 ? 10 : null).report.drugs[0].status)).toEqual(["doseRemoved", "verified"]);
    });
  });
});

describe("a second gate", () => {
  const twice = (fields: string, row: { route?: string; duration?: string; note?: string }) => {
    const evidence = bundle("Demam tifoid uji", line(fields), "ssot");
    const result = { differential: { likely: [dx] }, therapy: { forDiagnosis: dx, regimen: [{ drug: "Obatuji", dose: "500 mg", route: "", duration: "", note: "", ...row }], interactions: [], contraindications: [] } } as unknown as Parameters<typeof applyTherapyGate>[0];
    const first = applyTherapyGate(result, evidence, undefined, 40), second = applyTherapyGate(first.result, evidence, first.gate, 40), third = applyTherapyGate(second.result, evidence, second.gate, 40);
    return [first, second, third].map(({ result: { therapy }, gate }) => [gate!.drugs[0].status, therapy!.regimen[0].dose]);
  };
  it("does not verify a dose whose conflicting text the first one cut away", () => {
    const withheld = Array(3).fill(["doseRemoved", ""]);
    expect(twice("dosis: 500 mg; frekuensi: 1x sehari", { duration: "4x sehari 77 mg" })).toEqual(withheld);
    expect(twice("dosis: 500 mg; rute: oral", { route: "IV 77 mg" })).toEqual(withheld);
    expect(twice("dosis: 500 mg; frekuensi: 1x sehari", { duration: "4x sehari" })).toEqual(withheld);
  });
  it("keeps the verified one", () => expect(twice("dosis: 500 mg; frekuensi: 1x sehari", { duration: "1x sehari" })).toEqual(Array(3).fill(["verified", "500 mg"])));
});

describe("a dose the searches alone verify", () => {
  const passage = (evidenceId: string, text: string) => ({ evidenceId, text, retrievalRank: 1, similarity: 0.5, source: { title: "Demam tifoid uji", docSource: "fixture", origin: "ssot", textSha256: "c".repeat(64) } });
  const found = { ...bundle("", "", "ssot"), evidence: [passage("E1", line("dosis: 250 mg"))] };
  const entry = { ...found, evidence: [...found.evidence, passage("E2", line("dosis: 250 mg; populasi: dewasa")), passage("E3", "Demam tifoid ## Definisi Demam.")] };
  const therapy = { forDiagnosis: dx, regimen: [{ drug: "Obatuji", dose: "250 mg", route: "", duration: "", note: "" }], interactions: [], contraindications: [] };
  it("is withheld with the entry's own passage that keeps it from this patient", () => {
    const at = (age: number) => { const own = catalogueGrounding(therapy, found, entry, dx, age); return [own?.evidence.map(e => e.evidenceId), gateTherapy(therapy, gateEvidence(found, own), dx, age).report.drugs[0].status]; };
    expect(gateTherapy(therapy, found, dx, 2).report.drugs[0].status).toBe("verified");
    expect([at(2), at(40)]).toEqual([[["E2"], "doseRemoved"], [undefined, "verified"]]);
  });
  it("is kept for an adult whom only a child's weight table in the entry would withhold it from", () => {
    const tablets = { ...therapy, regimen: [{ ...therapy.regimen[0], dose: "2 tablet 1x" }] };
    const searched = { ...found, evidence: [passage("E1", line("dosis: 2 tablet; frekuensi: 1x"))] };
    const table = { ...found, evidence: [...searched.evidence, passage("E2", "Demam tifoid ## Terapi Anak dengan berat badan 10-15 kg: obatuji 2 tablet.")] };
    expect(catalogueGrounding(tablets, searched, table, dx, 40)).toBeUndefined();
  });
});
