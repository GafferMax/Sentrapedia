import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { gateTherapy } from "../src/lib/theoracle-evidence-gate";
import { THEORACLE_GROUNDING_CAPABILITY, type TheOracleGroundingBundle } from "../src/lib/theoracle-grounding-types";
import { catalogueIndex, setCatalogueIndex, type CatalogueEntry } from "../src/lib/theoracle";
import { loadCatalogue } from "../src/lib/theoracle-catalogue";

// Two ways the dose gate verified a dose the passage does not give (2026-12-19): a passage about another subtype or a sibling
// disease, and a tablet count for another weight band. Every passage is invented. A controlled catalogue stands in for the
// private one, so the rule that depends on how often a word occurs in disease names is also tested in the public repository.
const entry = (kode: string, nama: string): CatalogueEntry => ({ id: 1, kategori: "uji", kode, nama });
const { meta } = loadCatalogue();
const real = catalogueIndex();
beforeAll(() => setCatalogueIndex([
  entry("E10", "Diabetes melitus tipe 1"), entry("E10, E11, E14", "Diabetes Melitus Tipe 2"), entry("E14", "Diabetes Melitus Pada Anak"), entry("E10, E11", "Nefropati Diabetik"),
  entry("B15, B16, B18", "Hepatitis A"), entry("B16, B18, B18.1", "Hepatitis B"), entry("B17.1, B18.2", "Hepatitis C"),
  entry("I60", "Stroke Hemoragik"), entry("I63", "Stroke Iskemik"), entry("I64", "Stroke"),
], meta));
afterAll(() => setCatalogueIndex(real, meta));

type Passage = { title: string; text: string; origin?: string };
const bundle = (...items: Passage[]): TheOracleGroundingBundle => ({
  version: THEORACLE_GROUNDING_CAPABILITY,
  corpus: { name: "TheOracle", indexSha256: "a".repeat(64), embeddingModel: { id: "m/x", revision: "e".repeat(40), dtype: "fp32", dims: 3 }, retrievedAt: "2026-12-19T00:00:00.000Z", reviewProvenance: "fixture" },
  queryDigest: "b".repeat(64),
  evidence: items.map((item, i) => ({ evidenceId: `E${i + 1}`, text: item.text, retrievalRank: i + 1, similarity: 0.5, source: { title: item.title, docSource: "uji", origin: item.origin ?? "fixture", textSha256: "c".repeat(64) } })),
});
const status = (diagnosis: { icd10: string; label: string }, drug: string, dose: string, note: string, ...items: Passage[]) =>
  gateTherapy({ forDiagnosis: diagnosis, regimen: [{ drug, dose, route: "PO", duration: "", note }], interactions: [], contraindications: [] }, bundle(...items), diagnosis).report.drugs[0].status;

const t1 = { icd10: "E10.9", label: "Diabetes melitus tipe 1" };
const t2 = { icd10: "E11.9", label: "Diabetes melitus tipe 2" };
const guide = (text: string, title = "pedoman-fiktif.pdf"): Passage => ({ title, text });
// Only catalogue entries dose diabetes; this one names no type and leaves it to the sentence.
const own = (text: string, title = "Nefropati Diabetik"): Passage => ({ title, text, origin: "ssot" });
const entry1 = (item: Passage): Passage => ({ ...item, title: "Diabetes melitus tipe 1", origin: "ssot" });
const both = (item: Passage) => [status(t2, "Metformin", "2 x 500 mg", "", item), status(t1, "Metformin", "2 x 500 mg", "", item)];

describe("a diabetes passage doses only the type it names", () => {
  it.each([
    "Terapi awal diabetes melitus tipe 2 adalah metformin 500 mg 2-3 kali sehari.",
    "Pada diabetes (DMT2) diberikan metformin 500 mg 2 kali sehari.",
    "Diabetes melitus tipe II: metformin 500 mg 2 kali sehari.",
    "First-line therapy of type 2 diabetes is metformin 500 mg 2 kali sehari.",
  ])("type 2 only: %s", text => expect(both(own(text))).toEqual(["verified", "doseRemoved"]));
  it("reads the type from the document title", () => expect(both(own("Metformin 500 mg 2 kali sehari.", "Diabetes Melitus Tipe 2"))).toEqual(["verified", "doseRemoved"]));
  it("keeps each type's statement in a passage that names both", () => {
    const item = own("DM tipe 1 diterapi insulin 10 unit. Pada diabetes tipe 2, metformin 500 mg 2 kali sehari.");
    expect(both(item)).toEqual(["verified", "doseRemoved"]);
    expect([status(t1, "Insulin", "1 x 10 unit", "", entry1(item)), status(t2, "Insulin", "1 x 10 unit", "", item)]).toEqual(["verified", "doseRemoved"]);
  });
  it("gives no dose from a clause that names both types apart", () => expect(both(own("Diabetes tipe 1 memakai insulin sedangkan diabetes tipe 2 memakai metformin 500 mg 2 kali sehari."))).toEqual(["doseRemoved", "doseRemoved"]));
  it("doses neither type when the passage joins them", () => expect(both(own("Diabetes tipe 1 dan 2: metformin 500 mg 2 kali sehari."))).toEqual(["doseRemoved", "doseRemoved"]));
  it("does not read a frequency after the type as a second type", () => expect(status(t1, "Metformin", "2 x 500 mg", "", entry1(own("Diabetes tipe 1 dan 2 x 500 mg metformin 500 mg 2 kali sehari.")))).toBe("verified"));
  it("does not take type 2's catalogue entry for type 1, though it also lists E10", () =>
    expect(both({ ...own("# Diabetes Melitus Tipe 2 ## Dosis - obat: metformin; dosis: 500 mg", "Diabetes Melitus Tipe 2"), origin: "ssot" })).toEqual(["verified", "doseRemoved"]));
  it.each([
    "Patients with T1DM or an eGFR <30 mL/min were excluded. Therapy with metformin 500 mg reduced the outcome.",
    "Patients with T1DM, low eGFR, or pregnancy were excluded. Therapy with metformin 500 mg reduced the outcome.",
    "Metformin 500 mg 2 kali sehari tidak dianjurkan pada diabetes tipe 1.",
    "Pada diabetes tipe 1, metformin 500 mg tidak dianjurkan.",
  ])("does not dose a type the passage excludes: %s", text => expect(status(t1, "Metformin", "2 x 500 mg", "", own(text))).toBe("doseRemoved"));
  it("still doses type 2 beside an exclusion of type 1", () => expect(both(own("Tidak dianjurkan pada diabetes tipe 1. Pada diabetes tipe 2, metformin 500 mg 2 kali sehari."))).toEqual(["verified", "doseRemoved"]));
  it("does not count another disease's type 2", () => expect(both(guide("Herpes simpleks tipe 2: metformin 500 mg 2 kali sehari."))).toEqual(["doseRemoved", "doseRemoved"]));
});

describe("a name shared by sibling diseases does not dose them", () => {
  it.each([
    [{ icd10: "B18.2", label: "Hepatitis C" }, "Tenofovir", "1 x 300 mg", "Hepatitis B kronik: tenofovir 300 mg sekali sehari."],
    [{ icd10: "I60", label: "Stroke Hemoragik" }, "Aspirin", "1 x 160 mg", "Stroke iskemik: aspirin 160 mg sekali sehari."],
  ])("%o", (diagnosis, drug, dose, text) => expect(status(diagnosis, drug, dose, "", guide(text))).toBe("doseRemoved"));
  it("still doses the disease the passage names", () => expect(status({ icd10: "I63", label: "Stroke Iskemik" }, "Aspirin", "1 x 160 mg", "", guide("Stroke iskemik: aspirin 160 mg sekali sehari."))).toBe("verified"));
});

describe("a tablet count belongs to its own weight band", () => {
  const malaria = { icd10: "B50.9", label: "Malaria falsiparum" };
  const dhp = (bands: string) => guide(`Malaria falsiparum: dihidroartemisinin + piperakuin (DHP); tiap tablet mengandung 40 mg dihidroartemisinin dan 320 mg piperakuin. ${bands}`);
  const dose = (count: number, note: string, bands: string) => status(malaria, "Dihidroartemisinin + Piperakuin", `1x${count}tablet`, note, dhp(bands));
  const split = "Dewasa BB 41-59 kg minum 3 tablet DHP sekali sehari; BB 60 kg atau lebih minum 4 tablet DHP sekali sehari.";
  const joined = "Dewasa BB 41-59 kg minum 3 tablet DHP sekali sehari dan BB 60-79 kg minum 4 tablet DHP sekali sehari.";

  it.each([
    [3, "BB 41-59 kg", "verified"], [3, "BB 50 kg", "verified"], [3, "berat badan 45 sampai 55 kg", "verified"], [3, "BB 41 kg", "verified"],
    [3, "BB 70 kg", "doseRemoved"], [3, "BB 35 kg", "doseRemoved"], [3, "BB 50-65 kg", "doseRemoved"], [3, "BB > 41 kg", "doseRemoved"], [3, "", "doseRemoved"], [3, "41-59 tahun", "doseRemoved"],
    [4, "BB > 60 kg", "verified"], [4, "BB ≥60 kg", "verified"], [4, "BB 70 kg", "verified"], [4, "BB 50 kg", "doseRemoved"], [4, "BB < 60 kg", "doseRemoved"], [4, "", "doseRemoved"],
  ])("bands in separate clauses: %i tablets, %s", (count, note, expected) => expect(dose(count, note, split)).toBe(expected));
  it.each([
    [3, "BB 41-59 kg", "verified"], [3, "BB 50 kg", "verified"], [4, "BB 70 kg", "verified"],
    [4, "BB 50 kg", "doseRemoved"], [3, "BB 70 kg", "doseRemoved"], [4, "BB 41-59 kg", "doseRemoved"],
  ])("bands joined by \"dan\": %i tablets, %s", (count, note, expected) => expect(dose(count, note, joined)).toBe(expected));
  it("reads the count before its band", () => {
    const text = "Diberikan 3 tablet DHP sekali sehari untuk BB 41-59 kg dan 4 tablet DHP sekali sehari untuk BB 60-79 kg.";
    expect([dose(3, "BB 50 kg", text), dose(4, "BB 50 kg", text), dose(4, "BB 70 kg", text)]).toEqual(["verified", "doseRemoved", "verified"]);
  });
  it("does not pair counts and bands listed apart", () => {
    const text = "Diberikan 3 tablet DHP sekali sehari dan 4 tablet DHP sekali sehari untuk BB 41-59 kg dan BB 60-79 kg berturut-turut.";
    expect([dose(4, "BB 50 kg", text), dose(3, "BB 70 kg", text)]).toEqual(["doseRemoved", "doseRemoved"]);
  });
  it("does not lend a neighbour's band to a count without one", () => {
    const text = "Diberikan 3 tablet DHP sekali sehari untuk BB 41-59 kg dan 4 tablet DHP sekali sehari dan primakuin 3 tablet sekali sehari untuk BB 60-79 kg.";
    expect(dose(4, "BB 50 kg", text)).toBe("doseRemoved");
  });
  it.each([
    "Dewasa dengan BB sampai dengan 59 kg\ndiberikan DHP 3 tablet sekali sehari, sedangkan BB > 60 kg\ndiberikan 4 tablet DHP sekali sehari.",
    "Dewasa dengan BB sampai dengan\n59 kg diberikan DHP 3 tablet sekali sehari, sedangkan BB >\n60 kg diberikan 4 tablet DHP sekali sehari.",
    "Dewasa dengan BB sampai dengan 59\nkg diberikan DHP 3 tablet sekali sehari, sedangkan BB > 60\nkg diberikan 4 tablet DHP sekali sehari.",
  ])("keeps the band over a line break: %j", text => {
    expect([dose(3, "BB hingga 59 kg", text), dose(3, "BB 70 kg", text), dose(3, "", text)]).toEqual(["verified", "doseRemoved", "doseRemoved"]);
    expect([dose(4, "BB > 60 kg", text), dose(4, "BB 50 kg", text), dose(4, "", text)]).toEqual(["verified", "doseRemoved", "doseRemoved"]);
  });
  it("does not let a passage cut after its band verify what another passage ties to a band", () => {
    const cut = guide("Malaria falsiparum: diberikan 4 tablet DHP sekali sehari. Dihidroartemisinin dan piperakuin diminum sesudah makan.");
    const of = (note: string, ...items: Passage[]) => status(malaria, "Dihidroartemisinin + Piperakuin", "1x4tablet", note, ...items);
    expect([of("BB 50 kg", dhp(split), cut), of("", cut, dhp(split)), of("BB 70 kg", dhp(split), cut)]).toEqual(["doseRemoved", "doseRemoved", "verified"]);
    expect(of("", dhp("Dosis menurut berat badan."), cut)).toBe("verified");
  });
  it.each(["1x3tablet", "3 tablet"])("does not fall back to the plain count when the weight does not fit: %s", count => {
    const text = guide("Malaria falsiparum: BB 41-59 kg diberikan primakuin 3 tablet sekali sehari. Primakuin, tiap tablet mengandung 15 mg primakuin.");
    expect(["BB 50 kg", "BB 70 kg", ""].map(note => status(malaria, "Primakuin", count, note, text))).toEqual(["verified", "doseRemoved", "doseRemoved"]);
  });
  it("does not read a body mass index as a weight", () => expect(dose(3, "", "Pada IMT 25 kg/m2 minum 3 tablet DHP sekali sehari.")).toBe("verified"));
  it("needs the limit when a band has only an upper one, so a child's weight does not take the adult count", () => {
    const text = "Dewasa BB hingga 59 kg minum 3 tablet DHP sekali sehari.";
    expect([dose(3, "BB hingga 59 kg", text), dose(3, "BB 10 kg", text), dose(3, "BB > 59 kg", text)]).toEqual(["verified", "doseRemoved", "doseRemoved"]);
  });
  it.each(["BB 5-10 kg", "BB 5 sampai 10 kg", "BB 5 kg - 10 kg"])("reads the range %s", band => {
    const text = `Anak ${band} minum 1 tablet DHP sekali sehari.`;
    expect([dose(1, "BB 8 kg", text), dose(1, "BB 50 kg", text), dose(1, "", text)]).toEqual(["verified", "doseRemoved", "doseRemoved"]);
  });
});
