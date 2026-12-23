// The dose passage of the diagnosis's own catalogue entry reaches the gate when the therapy search missed it (beta, 2026-12-19:
// metformin 3x500 mg was blanked although the catalogue states "Metformin 500-2000mg/hari"). Synthetic passages.
import { beforeAll, describe, expect, it } from "vitest";
import { analysisView } from "../src/lib/aadi/analysis-view";
import { requestAadiAnalysis } from "../src/lib/aadi/client";
import { emptyCase } from "../src/lib/aadi/contract";
import { createAadiGateway } from "../src/lib/aadi/gateway";
import { selectedAadiModel } from "../src/lib/aadi/model-profile";
import { aadiMessage, theOracleSourceLinks } from "../src/lib/aadi/presentation";
import { setCatalogueIndex } from "../src/lib/theoracle";
import { catalogueGrounding, gateEvidence, gateTherapy } from "../src/lib/theoracle-evidence-gate";
import { THEORACLE_GROUNDING_CAPABILITY, validTheOracleGrounding, type TheOracleGroundingBundle } from "../src/lib/theoracle-grounding-types";

const ENTRY = "Diabetes Melitus Tipe 2";
const type2 = { icd10: "E11.9", label: "Type 2 Diabetes Mellitus" };
const bundle = (...items: [id: string, text: string][]): TheOracleGroundingBundle => ({
  version: THEORACLE_GROUNDING_CAPABILITY,
  corpus: { name: "TheOracle", indexSha256: "a".repeat(64), embeddingModel: { id: "fixture/model", revision: "e".repeat(40), dtype: "fp32", dims: 3 }, retrievedAt: "2026-12-19T12:00:00.000Z", reviewProvenance: "fixture" },
  queryDigest: "b".repeat(64),
  evidence: items.map(([evidenceId, text], i) => ({ evidenceId, text, retrievalRank: i + 1, similarity: 0.5, source: { title: ENTRY, docSource: "fixture", origin: "ssot", textSha256: "c".repeat(64) } })),
});
const therapy = (...regimen: [drug: string, dose: string][]) => therapyFor(type2, ...regimen);
const therapyFor = (forDiagnosis: { icd10: string; label: string }, ...regimen: [drug: string, dose: string][]) => ({ forDiagnosis, regimen: regimen.map(([drug, dose]) => ({ drug, dose, route: "PO", duration: "", note: "" })), interactions: [], contraindications: [] });
const searched = bundle(["T1", "Metformin diberikan sesudah makan."]);
const DOSE = "Metformin 500-2000mg/hari (lini pertama).";
// A second, invented entry whose passages tie a tablet count to a body weight (review, 2026-12-23).
const FEVER = "Malaria";
const fever = { icd10: "B54", label: "Malaria" };
const feverEntry = (...items: [id: string, text: string][]): TheOracleGroundingBundle => { const made = bundle(...items); return { ...made, evidence: made.evidence.map(item => ({ ...item, source: { ...item.source, title: FEVER } })) }; };
const BANDS: [string, string] = ["W", "Primakuin 2 tablet untuk BB 10-20 kg, 3 tablet untuk BB 41-59 kg."];
const BOTH: [string, string] = ["P", "Primakuin 3 tablet sekali sehari. Kina 10 mg/kgBB tiap 8 jam."];
const KINA: [string, string] = ["Q", "Kina 10 mg/kgBB tiap 8 jam selama 7 hari."];
const drafted = therapyFor(fever, ["Primakuin", "1 x 3 tablet"], ["Kina", "10 mg/kgBB"]);
// Two passages that are harmless alone and state the withheld count together: the count in one, the strength per tablet in the other.
const COUNT: [string, string] = ["C1", "Kina 10 mg/kgBB tiap 8 jam. Diberikan bersama 3 tablet primakuin sekali sehari."];
const STRENGTH: [string, string] = ["C2", "Artesunat 4 mg/kgBB sekali sehari. Tiap tablet mengandung 15 mg primakuin."];

beforeAll(() => setCatalogueIndex([{ id: 1, nama: ENTRY, kode: "E11", kategori: "Uji" }, { id: 2, nama: "Hipertensi", kode: "I10", kategori: "Uji" }, { id: 3, nama: FEVER, kode: "B54", kategori: "Uji" }], { version: "test", sample: true, declaredCategories: 1 }));

describe("catalogue dose passages", () => {
  const version = `aadi-service/test+contract=1+provider=openai+data=synthetic-only+plan=${selectedAadiModel}+assess=${selectedAadiModel}+experimental`;
  const meta = { version, model: `${selectedAadiModel}+${selectedAadiModel}`, costUsd: 0.01 };
  const caseData = { ...emptyCase(), chiefComplaint: "Sering haus, kasus sintetis" };
  const engineFor = (diagnosis: { icd10: string; label: string }, step: ReturnType<typeof therapyFor>): typeof fetch => async url => {
    const path = new URL(String(url)).pathname;
    if (path === "/healthz") return Response.json({ status: "ok", contractVersion: "1", version, capabilities: [THEORACLE_GROUNDING_CAPABILITY, "theoracle-targeted-therapy-v1"] });
    if (path === "/v1/therapy/step") return Response.json({ contractVersion: "1", status: "ok", therapy: step, meta });
    return Response.json({ contractVersion: "1", status: "ok", differential: { likely: [{ ...diagnosis, confidenceTier: "high" }], alternatives: [], cannotMiss: [] }, evidence: [], missingInformation: [], nextBestActions: [], disposition: null, unfilled: [], meta });
  };
  const report = async (retrieveCatalogueGrounding?: () => Promise<TheOracleGroundingBundle>, engine = engineFor(type2, therapy(["Metformin", "3x500mg"]))) => {
    const gateway = createAadiGateway({ model: selectedAadiModel, maxCostUsd: 0.1, token: "test-only", fetchFn: engine, targetedTherapy: true, log: () => undefined, retrieveGrounding: async () => bundle(["D1", "Poliuria dan polidipsia."]), retrieveTherapyGrounding: async () => searched, retrieveCatalogueGrounding });
    const analysis = await requestAadiAnalysis(caseData, { fetchFn: async (_url, init) => gateway.step(new Request("http://127.0.0.1:3104/api/aadi", { method: "POST", headers: { Origin: "http://127.0.0.1:3104", "Content-Type": "application/json" }, body: String(init?.body) })) });
    return aadiMessage(analysis);
  };

  it("shows the catalogue's dose in the stored report, with its passage among the sources", async () => {
    const message = await report(async () => bundle(["K1", "Edukasi diet."], ["K2", DOSE]));
    expect(analysisView(message)!.therapy!.lines).toEqual([{ text: expect.stringContaining("500 mg"), status: "verified" }]);
    expect(message.content).toContain(DOSE);
    expect(theOracleSourceLinks(message).map(link => link.id)).toEqual(["D1", "T1", "K2"]);
  });
  it("keeps the report, with the dose blank, when the catalogue lookup fails", async () => {
    const message = await report(async () => { throw new Error("index"); });
    expect(analysisView(message)!.therapy!.lines.map(line => line.status)).toEqual(["doseRemoved"]);
  });
  it.each([["as listed", [BANDS, BOTH, KINA]], ["reversed", [KINA, BOTH, BANDS]], ["no other passage for the second drug", [BANDS, BOTH]]])("never shows a count the entry ties to a body weight, whichever passage ranks first (%s)", async (_order, items) => {
    const message = await report(async () => feverEntry(...items), engineFor(fever, drafted));
    const lines = analysisView(message)!.therapy!.lines;
    expect(lines.filter(line => line.status === "verified").map(line => line.text)).toEqual([expect.stringContaining("Kina")]);
    expect(lines.some(line => /3 tablet/i.test(line.text))).toBe(false);
  });
});

describe("catalogueGrounding", () => {
  it("adds nothing for a dose the search already verified, or one the catalogue does not state", () => {
    expect(catalogueGrounding(therapy(["Metformin", "3x500mg"]), bundle(["T2", DOSE]), bundle(["K2", DOSE]), type2)).toBeUndefined();
    expect(catalogueGrounding(therapy(["Metformin", "3x1000mg"]), searched, bundle(["K2", DOSE]), type2)).toBeUndefined();
  });
  it("picks one passage per drug and stays a valid bundle of at most six", () => {
    const drugs = ["Metformin", "Glimepirid", "Sitagliptin", "Akarbosa", "Gliklazid", "Pioglitazon", "Linagliptin", "Glikuidon"];
    const entry = bundle(...drugs.flatMap((drug, i): [string, string][] => [[`A${i}`, `${drug} 10 mg sekali sehari.`], [`B${i}`, `Dosis ${drug} 10 mg sekali sehari.`]]));
    const picked = catalogueGrounding(therapy(...drugs.map((drug): [string, string] => [drug, "1x10mg"])), searched, entry, type2)!;
    expect(validTheOracleGrounding(picked)).toBe(true);
    expect(picked.evidence.map(item => item.evidenceId)).toEqual(["A0", "A1", "A2", "A3", "A4", "A5"]);
  });
  it("decides on the whole entry: a tablet count another passage ties to a body weight is not picked", () => {
    const entry = bundle(["K1", "Metformin 3 tablet sekali sehari."], ["K2", "Metformin 2 tablet untuk BB 10-20 kg, 3 tablet untuk BB 41-59 kg."]);
    expect(catalogueGrounding(therapy(["Metformin", "1 x 3 tablet"]), searched, entry, type2)).toBeUndefined();
  });
  // What the final gate sees is the searches plus the picked passages, never the whole entry (review, 2026-12-23).
  const final = (entry: TheOracleGroundingBundle) => {
    const picked = catalogueGrounding(drafted, searched, entry, fever);
    const gated = gateTherapy(drafted, gateEvidence(searched, picked), fever);
    return { picked: picked?.evidence.map(item => item.evidenceId) ?? [], whole: gateTherapy(drafted, gateEvidence(searched, entry), fever).report.drugs.map(drug => drug.status), drugs: gated.report.drugs.map(drug => drug.status), doses: gated.therapy?.regimen.map(r => r.dose) ?? [] };
  };
  it.each([["as listed", [BANDS, BOTH, KINA]], ["reversed", [KINA, BOTH, BANDS]]])("picks for one drug a passage that verifies no count the whole entry withholds (%s)", (_order, items) => {
    const { picked, whole, drugs, doses } = final(feverEntry(...items));
    expect(whole).toEqual(["doseRemoved", "verified"]);
    expect(picked).toEqual(["Q"]);
    expect(drugs[0]).not.toBe("verified");
    expect(drugs[1]).toBe("verified");
    expect(doses.some(dose => /tablet/i.test(dose))).toBe(false);
  });
  // Review of that fix (2026-12-23): dropping the drug's only passage also dropped a dose the whole entry verifies.
  const finalOf = (regimen: ReturnType<typeof therapyFor>, entry: TheOracleGroundingBundle) => {
    const picked = catalogueGrounding(regimen, searched, entry, fever);
    const gated = gateTherapy(regimen, gateEvidence(searched, picked), fever);
    return { picked: picked?.evidence.map(item => item.evidenceId) ?? [], valid: !picked || validTheOracleGrounding(picked), whole: gateTherapy(regimen, gateEvidence(searched, entry), fever).report.drugs.map(drug => drug.status), drugs: gated.report.drugs.map(drug => drug.status), doses: gated.therapy?.regimen.map(r => r.dose) ?? [] };
  };
  it.each([["as listed", [BANDS, BOTH], ["W", "P"]], ["reversed", [BOTH, BANDS], ["P", "W"]]])("keeps the passage that withholds a count beside the only passage that doses the other drug (%s)", (_order, items, kept) => {
    const { picked, drugs, doses } = final(feverEntry(...items));
    expect(picked).toEqual(kept);
    expect(drugs).toEqual(["doseRemoved", "verified"]);
    expect(doses).toEqual(["", "10 mg/kgBB"]);
  });
  it("checks the kept passages together: two that are harmless alone must not state the withheld count jointly", () => {
    const three = therapyFor(fever, ["Primakuin", "1 x 3 tablet"], ["Kina", "10 mg/kgBB"], ["Artesunat", "4 mg/kgBB"]);
    const alone = (item: [string, string]) => gateTherapy(three, gateEvidence(searched, feverEntry(item)), fever).report.drugs[0].status;
    expect([alone(COUNT), alone(STRENGTH)]).toEqual(["doseRemoved", "doseRemoved"]);
    expect(gateTherapy(three, gateEvidence(searched, feverEntry(COUNT, STRENGTH)), fever).report.drugs[0].status).toBe("verified");
    const { picked, whole, drugs, doses } = finalOf(three, feverEntry(BANDS, COUNT, STRENGTH));
    expect(whole).toEqual(["doseRemoved", "verified", "verified"]);
    expect(picked).toEqual(["W", "C1", "C2"]);
    expect(drugs).toEqual(["doseRemoved", "verified", "verified"]);
    expect(doses).toEqual(["", "10 mg/kgBB", "4 mg/kgBB"]);
  });
  it("checks the kept passages again after each added one: two withheld counts need two withholding passages", () => {
    const two = therapyFor(fever, ["Primakuin", "1 x 3 tablet"], ["Klorokuin", "1 x 3 tablet"], ["Kina", "10 mg/kgBB"]);
    const entry = feverEntry(["A", "Primakuin 3 tablet sekali sehari. Klorokuin 3 tablet sekali sehari. Kina 10 mg/kgBB tiap 8 jam."], BANDS, ["WK", "Klorokuin 2 tablet untuk BB 10-20 kg, 3 tablet untuk BB 41-59 kg."]);
    const { picked, whole, drugs, doses } = finalOf(two, entry);
    expect(whole).toEqual(["doseRemoved", "doseRemoved", "verified"]);
    expect(picked).toEqual(["A", "W", "WK"]);
    expect(drugs).toEqual(["doseRemoved", "doseRemoved", "verified"]);
    expect(doses).toEqual(["", "", "10 mg/kgBB"]);
  });
  it("keeps every passage of a dose that no single passage verifies", () => {
    const count = therapyFor(fever, ["Artesunat", "1 x 2 tablet"]);
    const { picked, drugs } = finalOf(count, feverEntry(["D1", "Diberikan 2 tablet artesunat sekali sehari."], ["D2", "Tiap tablet mengandung 50 mg artesunat."]));
    expect(picked).toEqual(["D1", "D2"]);
    expect(drugs).toEqual(["verified"]);
  });
  it("keeps nothing for a drug when the passage that withholds the count no longer fits in six", () => {
    const fillers = ["Metformin", "Glimepirid", "Sitagliptin", "Akarbosa", "Gliklazid"];
    const many = therapyFor(fever, ...fillers.map((drug): [string, string] => [drug, "1x10mg"]), ["Primakuin", "1 x 3 tablet"], ["Kina", "10 mg/kgBB"]);
    const { picked, valid, drugs, doses } = finalOf(many, feverEntry(...fillers.map((drug, i): [string, string] => [`A${i}`, `${drug} 10 mg sekali sehari.`]), BANDS, BOTH));
    expect(valid).toBe(true);
    expect(picked).toEqual(["A0", "A1", "A2", "A3", "A4"]);
    expect(drugs.slice(5)).not.toContain("verified");
    expect(doses.some(dose => /tablet/i.test(dose))).toBe(false);
  });
});
