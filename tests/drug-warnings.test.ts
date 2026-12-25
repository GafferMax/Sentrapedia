import { describe, expect, it } from "vitest";
import { drugWarning } from "../src/lib/drug-warnings";
import { analysisView } from "../src/lib/aadi/analysis-view";
import { aadiDraft, aadiMessage, diagnosisContent, doctorSummaryTitle, summaryCopies, theOracleCitations } from "../src/lib/aadi/presentation";
import { emptyCase, type AadiAnalysis, type AadiResult, type AadiTherapy } from "../src/lib/aadi/contract";
import { documentSections } from "../src/lib/studio";
import { THEORACLE_GROUNDING_CAPABILITY } from "../src/lib/theoracle-grounding-types";

const row = (drug: string, dose = "", route = "", note = "") => ({ drug, dose, route, duration: "", note });
const tablet = row("Ketokonazol", "200 mg sekali sehari", "PO"), cream = row("Mikonazol", "2% dua kali sehari", "topikal");

describe("drugWarning", () => {
  it.each([
    ["the Indonesian name", tablet], ["the English name", row("Ketoconazole 200 mg", "1x1 tablet", "oral")], ["a withheld dose", row("ketokonazol")],
    ["no form at all", row("Ketokonazol", "200 mg")], ["a cream named only in the note", row("Ketokonazol", "200 mg", "", "bila krim gagal")],
    ["a topical name with an oral route", row("Ketokonazol krim", "", "per oral")], ["both routes", row("Ketokonazol", "", "topikal/oral")], ["a brand name", row("Tokasid", "200 mg", "PO")],
    ["a skin infection named in the dose", row("Ketokonazol", "200 mg/hari untuk infeksi kulit")], ["another drug's gel in the dose", row("Ketokonazol", "1x1, beri jeda dengan gel antasida")],
    ["an mg amount beside a percentage", row("Ketokonazol", "200 mg, kambuh pada 5% pasien")],
  ])("warns for %s", (_, given) => expect(drugWarning(given)).toMatch(/^Ketokonazol tablet berisiko merusak hati secara berat\./));
  it.each([
    ["a cream", row("Ketokonazol krim", "2 kali sehari")], ["a shampoo", row("Shampo ketokonazol")], ["a percentage", row("Ketoconazole 2%", "dua kali sehari")],
    ["a topical route", row("Ketokonazol", "", "topikal")], ["an applied dose", row("ketoconazole", "Dioleskan 1x sehari")], ["a thin layer", row("ketoconazole", "dioles tipis")], ["a cream in mg per gram", row("Ketokonazol krim 20 mg/g", "2 kali sehari")], ["another azole", row("Itrakonazol", "100 mg", "PO")],
  ])("does not warn for %s", (_, given) => expect(drugWarning(given)).toBeUndefined());
});

const diagnosis = { icd10: "B99", label: "Keluaran sintetis" };
const passage = { evidenceId: "P001-001", text: "Keluaran sintetis: ketokonazol 200 mg sekali sehari. Mikonazol 2% dua kali sehari.", retrievalRank: 1, similarity: 0.7, source: { title: "Uji.md", docSource: "Uji", origin: "oracle-ii-knowledge-base", textSha256: "c".repeat(64) } };
const bundle = { version: THEORACLE_GROUNDING_CAPABILITY, corpus: { name: "TheOracle" as const, indexSha256: "a".repeat(64), embeddingModel: { id: "onnx-community/embeddinggemma-300m-ONNX", revision: "e".repeat(40), dtype: "fp32", dims: 768 }, retrievedAt: "2026-10-10T12:00:00.000Z", reviewProvenance: "Synthetic." }, queryDigest: "b".repeat(64), evidence: [passage] } as unknown as NonNullable<AadiAnalysis["grounding"]>;
const analysisOf = (regimen: AadiTherapy["regimen"]): AadiAnalysis => {
  const result: AadiResult = { contractVersion: "1", status: "ok", differential: { likely: [{ ...diagnosis, confidenceTier: "low" }], alternatives: [], cannotMiss: [] }, evidence: [], nextBestActions: [], missingInformation: [], disposition: { decision: "treat", urgency: "routine" }, unfilled: [], meta: { version: "test-only", model: "mock", costUsd: 0 }, therapy: { forDiagnosis: diagnosis, regimen, interactions: [], contraindications: [] } };
  return { case: { ...emptyCase(), chiefComplaint: "Keluhan sintetis" }, result, traceId: "synthetic-trace", createdAt: "2026-12-26T00:00:00Z", grounding: bundle, therapyGrounding: bundle };
};
const warning = drugWarning(tablet)!;

describe("the oral ketoconazole warning in an analysis", () => {
  it("stands with its drug on screen and in the text, with a verified dose", () => {
    const message = aadiMessage(analysisOf([tablet, cream]));
    const lines = analysisView(message)!.therapy!.lines;
    expect(lines.map(line => [line.status, line.warning])).toEqual([["verified", warning], ["verified", undefined]]);
    expect(message.content).toMatch(/- Ketokonazol 200 mg sekali sehari\n {2}\*\*Peringatan:\*\* Ketokonazol tablet/);
    expect(diagnosisContent(message)).toContain(`**Peringatan:** ${warning}`);
  });
  it("stands with a dose the gate withheld", () => {
    const message = aadiMessage(analysisOf([row("Ketokonazol", "350 mg sekali sehari", "PO")]));
    const [line] = analysisView(message)!.therapy!.lines;
    expect(line).toMatchObject({ status: "doseRemoved", warning });
    expect(diagnosisContent(message)).toContain(`**Peringatan:** ${warning}`);
    expect(diagnosisContent(message)).not.toContain("350 mg");
  });
  it("does not warn for a cream whose withheld dose was its only topical word", () => {
    const message = aadiMessage(analysisOf([row("Ketokonazol", "7% dua kali sehari")]));
    const [line] = analysisView(message)!.therapy!.lines;
    expect(line.status).toBe("doseRemoved");
    expect(line.warning).toBeUndefined();
    expect(diagnosisContent(message)).not.toContain("Peringatan:");
  });
  it("goes along when the doctor copies the summary or the therapy, once for two rows", () => {
    const { content } = aadiMessage(analysisOf([tablet, row("Ketoconazole", "200 mg", "oral")]));
    const copies = summaryCopies(content)!;
    for (const text of [copies.summary, copies.therapy]) expect(text.split(warning)).toHaveLength(2);
    expect(documentSections(content).find(s => s.title === doctorSummaryTitle)!.body).toContain(`(B99). Peringatan: ${warning}`);
  });
  it("leaves an analysis without the drug as it was", () => {
    const { content } = aadiMessage(analysisOf([cream]));
    expect(content).not.toContain("Peringatan:");
  });
  it("adds the warning to an unedited answer saved before it existed, and never touches an edited one", () => {
    const analysis = analysisOf([tablet]), now = aadiMessage(analysis);
    const earlier = aadiDraft(analysis.result, analysis.traceId, analysis.createdAt, analysis.case, undefined, undefined, false) + theOracleCitations(analysis.grounding, analysis.therapyGrounding, undefined, undefined, analysis.result.therapy!.regimen);
    expect(earlier).not.toContain("Peringatan:");
    const saved = { ...now, content: earlier, originalContent: earlier };
    expect(diagnosisContent(saved)).toContain(warning);
    expect(analysisView(saved)!.therapy!.lines[0].warning).toBe(warning);
    expect(analysisView({ ...saved, originalContent: undefined })!.therapy!.lines[0].warning).toBe(warning);
    const edited = { ...saved, content: `${earlier}\nCatatan dokter` };
    expect(analysisView(edited)).toBeNull();
    expect(diagnosisContent(edited)).toBe(edited.content);
  });
});
