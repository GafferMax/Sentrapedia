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
import { catalogueGrounding } from "../src/lib/theoracle-evidence-gate";
import { THEORACLE_GROUNDING_CAPABILITY, validTheOracleGrounding, type TheOracleGroundingBundle } from "../src/lib/theoracle-grounding-types";

const ENTRY = "Diabetes Melitus Tipe 2";
const type2 = { icd10: "E11.9", label: "Type 2 Diabetes Mellitus" };
const bundle = (...items: [id: string, text: string][]): TheOracleGroundingBundle => ({
  version: THEORACLE_GROUNDING_CAPABILITY,
  corpus: { name: "TheOracle", indexSha256: "a".repeat(64), embeddingModel: { id: "fixture/model", revision: "e".repeat(40), dtype: "fp32", dims: 3 }, retrievedAt: "2026-12-19T12:00:00.000Z", reviewProvenance: "fixture" },
  queryDigest: "b".repeat(64),
  evidence: items.map(([evidenceId, text], i) => ({ evidenceId, text, retrievalRank: i + 1, similarity: 0.5, source: { title: ENTRY, docSource: "fixture", origin: "ssot", textSha256: "c".repeat(64) } })),
});
const therapy = (...regimen: [drug: string, dose: string][]) => ({ forDiagnosis: type2, regimen: regimen.map(([drug, dose]) => ({ drug, dose, route: "PO", duration: "", note: "" })), interactions: [], contraindications: [] });
const searched = bundle(["T1", "Metformin diberikan sesudah makan."]);
const DOSE = "Metformin 500-2000mg/hari (lini pertama).";

beforeAll(() => setCatalogueIndex([{ id: 1, nama: ENTRY, kode: "E11", kategori: "Uji" }, { id: 2, nama: "Hipertensi", kode: "I10", kategori: "Uji" }], { version: "test", sample: true, declaredCategories: 1 }));

describe("catalogue dose passages", () => {
  const version = `aadi-service/test+contract=1+provider=openai+data=synthetic-only+plan=${selectedAadiModel}+assess=${selectedAadiModel}+experimental`;
  const meta = { version, model: `${selectedAadiModel}+${selectedAadiModel}`, costUsd: 0.01 };
  const caseData = { ...emptyCase(), chiefComplaint: "Sering haus, kasus sintetis" };
  const engine: typeof fetch = async url => {
    const path = new URL(String(url)).pathname;
    if (path === "/healthz") return Response.json({ status: "ok", contractVersion: "1", version, capabilities: [THEORACLE_GROUNDING_CAPABILITY, "theoracle-targeted-therapy-v1"] });
    if (path === "/v1/therapy/step") return Response.json({ contractVersion: "1", status: "ok", therapy: therapy(["Metformin", "3x500mg"]), meta });
    return Response.json({ contractVersion: "1", status: "ok", differential: { likely: [{ ...type2, confidenceTier: "high" }], alternatives: [], cannotMiss: [] }, evidence: [], missingInformation: [], nextBestActions: [], disposition: null, unfilled: [], meta });
  };
  const report = async (retrieveCatalogueGrounding?: () => Promise<TheOracleGroundingBundle>) => {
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
});
