import { beforeAll, describe, expect, it } from "vitest";
import { emptyCase } from "../src/lib/aadi/contract";
import { requestAadiAnalysis } from "../src/lib/aadi/client";
import { createAadiGateway } from "../src/lib/aadi/gateway";
import { analysisView } from "../src/lib/aadi/analysis-view";
import { aadiMessage, diagnosisContent } from "../src/lib/aadi/presentation";
import { selectedAadiModel } from "../src/lib/aadi/model-profile";
import { setCatalogueIndex } from "../src/lib/theoracle";
import { AGE_MISSING, applyTherapyGate, gateTherapy, type EvidenceGateReport } from "../src/lib/theoracle-evidence-gate";
import { THEORACLE_GROUNDING_CAPABILITY, type TheOracleGroundingBundle } from "../src/lib/theoracle-grounding-types";

// A dose stated for another age group is not evidence for this patient (Gaffer, 2026-12-27). Diseases, drugs and doses are invented.
const ADULT = "Pneumonia Komuniti", CHILD = "Pneumonia pada Anak", NEWBORN = "Meningitis pada Neonatus", GENERAL = "Meningitis Bakteri", ALONE = "Demam Tifoid", GROWN = "Sirosis Hati Pada Dewasa";
beforeAll(() => setCatalogueIndex([ADULT, CHILD, NEWBORN, GENERAL, ALONE, GROWN].map((nama, i) => ({ id: i + 1, nama, kode: ["J18", "J18", "G00", "G00", "A01", "K74"][i], kategori: "Uji" })), { version: "test", sample: true, declaredCategories: 1 }));

type Passage = [title: string, text: string, origin?: string];
const bundle = (...items: Passage[]): TheOracleGroundingBundle => ({
  version: THEORACLE_GROUNDING_CAPABILITY,
  corpus: { name: "TheOracle", indexSha256: "a".repeat(64), embeddingModel: { id: "fixture/model", revision: "e".repeat(40), dtype: "fp32", dims: 3 }, retrievedAt: "2026-12-27T00:00:00.000Z", reviewProvenance: "fixture" },
  queryDigest: "b".repeat(64),
  evidence: items.map(([title, text, origin = "ssot"], i) => ({ evidenceId: `E${i + 1}`, text, retrievalRank: i + 1, similarity: 0.5, source: { title, docSource: "fixture", origin, textSha256: "c".repeat(64) } })),
});
const line = (drug: string, dose: string, population = "", quote = "") => `- obat: ${drug}; dosis: ${dose};${population ? ` populasi: ${population};` : ""} sumber: uji; halaman: 1; kutipan: ${quote || `${drug} ${dose}`}`;
const pneumonia = { icd10: "J18.9", label: "Pneumonia" }, meningitis = { icd10: "G00.9", label: "Meningitis" }, typhoid = { icd10: "A01.0", label: "Demam tifoid" };
const therapy = (dx: { icd10: string; label: string }, drug: string, dose: string) => ({ forDiagnosis: dx, regimen: [{ drug, dose, route: "PO", duration: "", note: "" }], interactions: [] as string[], contraindications: [] as string[] });
const at = (dx: { icd10: string; label: string }, drug: string, dose: string, ages: (number | null | undefined)[], ...items: Passage[]) =>
  ages.map(age => gateTherapy(therapy(dx, drug, dose), bundle(...items), dx, age).report.drugs[0].status === "verified");

describe("the patient's age picks the entry", () => {
  const both: Passage[] = [[ADULT, line("Amoksisilin", "1000 mg")], [CHILD, line("Amoksisilin", "40 mg/kgBB")]];
  it("doses a child from the children's entry and an adult from the other", () => {
    expect(at(pneumonia, "Amoksisilin", "1000 mg", [5, 17, 18, 40], ...both)).toEqual([false, false, true, true]);
    expect(at(pneumonia, "Amoksisilin", "40 mg/kgBB", [5, 17, 18, 40], ...both)).toEqual([true, true, false, false]);
  });
  it("waits for the age with a dose for one age group, and says so", () => {
    for (const age of [undefined, null]) {
      expect(at(pneumonia, "Amoksisilin", "40 mg/kgBB", [age], ...both)).toEqual([false]);
      expect(at(typhoid, "Obatuji", "500 mg", [age], [ALONE, line("Obatuji", "500 mg", "dewasa")])).toEqual([false]);
      expect(at(typhoid, "Obatuji", "500 mg", [age], [ALONE, line("Obatuji", "500 mg")])).toEqual([true]);
    }
    const two = { ...therapy(typhoid, "Obatuji", "500 mg"), regimen: ["Obatuji", "Obatlain"].map(drug => ({ drug, dose: "500 mg", route: "PO", duration: "", note: "" })) };
    const { report } = gateTherapy(two, bundle([ALONE, `${line("Obatuji", "500 mg", "anak")} ${line("Obatlain", "500 mg")}`]), typhoid);
    expect([report.drugs.map(d => d.status), report.reason]).toEqual([["doseRemoved", "verified"], AGE_MISSING]);
  });
  it("takes the group from the diagnosis when that names it", () =>
    expect(at({ ...typhoid, label: "Demam tifoid pada anak" }, "Obatuji", "500 mg", [undefined], [ALONE, line("Obatuji", "500 mg", "anak")], )).toEqual([true]));
  it("still names the drug, so only its dose is withheld", () =>
    expect(gateTherapy(therapy(pneumonia, "Amoksisilin", "1000 mg"), bundle(both[0]), pneumonia, 5).report.drugs[0].status).toBe("doseRemoved"));
  it("gives a child the lines of the other entry that name children, unless they deny it", () => {
    expect(at(pneumonia, "Sefadroksil", "30 mg/kgBB", [5], [ADULT, line("Sefadroksil", "30 mg/kgBB", "anak")])).toEqual([true]);
    expect(at(pneumonia, "Siprofloksasin", "400 mg", [5], [ADULT, line("Siprofloksasin", "400 mg", "", "Siprofloksasin 400 mg, tidak dianjurkan pada anak")])).toEqual([false]);
  });
  it("keeps newborn doses to the first two months, and leaves the general entry to older children", () => {
    const items: Passage[] = [[GENERAL, line("Seftriakson", "100 mg/kgBB")], [NEWBORN, line("Ampisilin", "50 mg/kgBB")]];
    expect(at(meningitis, "Ampisilin", "50 mg/kgBB", [0.05, 0.5, 5, 40], ...items)).toEqual([true, false, false, false]);
    expect(at(meningitis, "Seftriakson", "100 mg/kgBB", [0.05, 0.5, 5, 40], ...items)).toEqual([false, true, true, true]);
  });
  it("reads the age in the title of an entry for adults and of a guideline", () => {
    const cirrhosis = { icd10: "K74.6", label: "Sirosis hati" };
    expect(at(cirrhosis, "Spironolakton", "100 mg", [10, 40], [GROWN, line("Spironolakton", "100 mg")])).toEqual([false, true]);
    expect(at(pneumonia, "Amoksisilin", "1000 mg", [5, 40], ["pneumonia-dewasa-2023.pdf", "Pneumonia: amoksisilin 1000 mg.", "pdf"])).toEqual([false, true]);
    expect(at(pneumonia, "Amoksisilin", "1000 mg", [5, 40], ["pneumonia-2023.pdf", "Pneumonia: amoksisilin 1000 mg.", "pdf"])).toEqual([true, true]);
  });
});

describe("the patient's age picks the line", () => {
  it.each<[string, boolean[]]>([
    ["dewasa", [false, false, false, true]], ["orang dewasa", [false, false, false, true]], ["lansia", [false, false, false, true]],
    ["anak", [true, true, true, false]], ["Remaja", [false, false, true, false]], ["1-3 tahun", [false, true, false, false]], ["Umur < 12 bulan", [true, false, false, false]],
    ["bayi", [true, true, false, false]], ["neonatus", [true, false, false, false]], ["bayi umur minggu pertama", [true, false, false, false]],
    ["anak dan dewasa", [true, true, true, true]], ["dewasa dan remaja dengan HIV", [false, false, true, true]], ["orang dewasa atau BB >40kg", [false, false, true, true]],
    ["> 5 tahun", [false, false, true, true]], ["usia <75 tahun", [true, true, true, true]], ["ibu hamil", [true, true, true, true]], ["", [true, true, true, true]],
  ])("%s", (population, expected) => expect(at(typhoid, "Obatuji", "500 mg", [0.05, 1, 10, 40], [ALONE, line("Obatuji", "500 mg", population)])).toEqual(expected));
  // Ages 6 months, 2, 4, 6, 9, 12 and 15 years, 40 years, and unknown.
  it.each<[string, string]>([
    ["anak umur < 6 tahun", "111000000"], ["anak umur 6 tahun atau lebih", "000111100"], ["anak umur 1-12 tahun", "011111000"], ["anak sampai umur 1 tahun", "100000000"],
    ["anak usia 6 bulan hingga 5 tahun", "111000000"], ["usia 6 bulan-<5 tahun", "111000000"], ["anak 14 hari - < 1 tahun", "100000000"], ["anak di bawah 5 tahun", "111000000"],
    ["anak di atas 10 tahun", "000001100"], ["anak usia 13 tahun ke atas dan dewasa", "000000110"], ["remaja dan dewasa", "000001110"], ["anak dan remaja", "111111100"],
    ["anak, berat > 40 kg", "000011100"], ["anak > 1 tahun, BB 23 – <40 kg", "001111100"], ["anak, berat 15 kg atau kurang", "111100000"],
    ["pasca infark miokardium > 1 tahun", "111111111"], ["tidak untuk pasien di atas 40 tahun", "111111111"],
  ])("reads the limits in '%s'", (population, expected) =>
    expect(at(typhoid, "Obatuji", "500 mg", [0.5, 2, 4, 6, 9, 12, 15, 40, undefined], [ALONE, line("Obatuji", "500 mg", population)]).map(Number).join("")).toBe(expected));
  it("ends a range that stops below an age there", () => expect(at(typhoid, "Obatuji", "500 mg", [4.9, 5], [ALONE, line("Obatuji", "500 mg", "usia 6 bulan-<5 tahun")])).toEqual([true, false]));
  it("withholds a dose labelled for adults when prose or a children's quote repeats it", () => {
    const quote = "Kloramfenikol dewasa 500 mg, anak 100 mg/kgBB/hari";
    const items: Passage[] = [[ALONE, `## Terapi Kloramfenikol 500 mg oral. ## Dosis ${line("Kloramfenikol", "500 mg", "Dewasa", quote)} ${line("Kloramfenikol", "100 mg/kgBB/hari", "Anak", quote)}`]];
    expect(at(typhoid, "Kloramfenikol", "500 mg", [10, 40, undefined], ...items)).toEqual([false, true, false]);
    expect(at(typhoid, "Kloramfenikol", "100 mg/kgBB/hari", [10], ...items)).toEqual([true]);
  });
  it("keeps a dose the source gives to adults and children alike", () => {
    const quote = "Albendazol 400 mg dosis tunggal (dewasa dan anak usia > 2 tahun)";
    expect(at(typhoid, "Albendazol", "400 mg", [10], [ALONE, `Albendazol 400 mg. ${line("Albendazol", "400 mg", "dewasa", quote)}`])).toEqual([true]);
  });
  it("never verifies a dose that stays withheld with the age unknown", () => {
    const items: Passage[] = [[ALONE, `${line("Zinkum", "½ tablet untuk BB 5 kg", "bayi")} ${line("Zinkum", "1 tablet", "anak")}`]];
    const [unknown, child] = at(typhoid, "Zinkum", "1 tablet", [undefined, 5], ...items);
    expect(child && !unknown).toBe(false);
  });
  it("keeps a warning whose amount stands under another age", () => {
    const warning = "Obatuji: hindari bila klirens kreatinin di bawah 30 ml";
    const drafted = { ...therapy(typhoid, "Obatuji", "500 mg"), contraindications: [warning] };
    const text = `${line("Obatuji", "500 mg", "anak")} ${line("Obatuji", "250 mg", "dewasa", warning)}`;
    expect(gateTherapy(drafted, bundle([ALONE, text]), typhoid, 10).therapy!.contraindications).toEqual(gateTherapy(drafted, bundle([ALONE, text]), typhoid).therapy!.contraindications);
    expect(gateTherapy(drafted, bundle([ALONE, text]), typhoid, 10).therapy!.contraindications).toHaveLength(1);
  });
});

describe("the age reaches the gate", () => {
  const version = `aadi-service/test+contract=1+provider=openai+data=synthetic-only+plan=${selectedAadiModel}+assess=${selectedAadiModel}+experimental`;
  const meta = { version, model: `${selectedAadiModel}+${selectedAadiModel}`, costUsd: 0.01 };
  const drafted = therapy(pneumonia, "Amoksisilin", "1000 mg");
  const engine: typeof fetch = async url => {
    const path = new URL(String(url)).pathname;
    if (path === "/healthz") return Response.json({ status: "ok", contractVersion: "1", version, capabilities: [THEORACLE_GROUNDING_CAPABILITY, "theoracle-targeted-therapy-v1"] });
    if (path === "/v1/therapy/step") return Response.json({ contractVersion: "1", status: "ok", therapy: drafted, meta });
    return Response.json({ contractVersion: "1", status: "ok", differential: { likely: [{ ...pneumonia, confidenceTier: "high" }], alternatives: [], cannotMiss: [] }, evidence: [], missingInformation: [], nextBestActions: [], disposition: null, unfilled: [], meta });
  };
  const analyse = async (ageYears: number | null, searched = "Amoksisilin diberikan sesudah makan.", served = ageYears) => {
    let sent: { evidenceGate?: EvidenceGateReport; catalogueGrounding?: unknown } = {};
    const gateway = createAadiGateway({ model: selectedAadiModel, maxCostUsd: 0.1, token: "test-only", fetchFn: engine, targetedTherapy: true, log: () => undefined, retrieveGrounding: async () => bundle([ADULT, "Batuk dan demam."]), retrieveTherapyGrounding: async () => { const found = bundle([ADULT, searched]); return { ...found, evidence: found.evidence.map(e => ({ ...e, evidenceId: "T1" })) }; }, retrieveCatalogueGrounding: async () => { const found = bundle([ADULT, line("Amoksisilin", "1000 mg")]); return { ...found, evidence: found.evidence.map(e => ({ ...e, evidenceId: "K1" })) }; } });
    const analysis = await requestAadiAnalysis({ ...emptyCase(), demographics: { ageYears, sex: "unknown" }, chiefComplaint: "Batuk, kasus sintetis" }, { fetchFn: async (_url, init) => { const response = await gateway.step(new Request("http://127.0.0.1:3104/api/aadi", { method: "POST", headers: { Origin: "http://127.0.0.1:3104", "Content-Type": "application/json" }, body: String(init?.body).replace(`"ageYears":${ageYears}`, `"ageYears":${served}`) })); sent = await response.clone().json(); return response; } });
    return { sent, analysis };
  };
  it("withholds the adult dose from a child in the server's answer, the browser's draft and the view", async () => {
    const child = await analyse(5), adult = await analyse(40);
    expect([child, adult].map(run => run.sent.evidenceGate!.drugs[0].status)).toEqual(["doseRemoved", "verified"]);
    expect([child, adult].map(run => !!run.sent.catalogueGrounding)).toEqual([false, true]);
    expect([child, adult].map(run => run.analysis.evidenceGate!.drugs[0].status)).toEqual(["doseRemoved", "verified"]);
    expect([child, adult].map(run => analysisView(aadiMessage(run.analysis))!.therapy!.lines[0].status)).toEqual(["doseRemoved", "verified"]);
  });
  it("withholds an adult dose the search itself found, on the server and again in the browser", async () => {
    const found = line("Amoksisilin", "1000 mg");
    expect((await analyse(5, found)).sent.evidenceGate!.drugs[0].status).toBe("doseRemoved");
    // The server answered as if for an adult: the browser still reads the age of its own case.
    const { sent, analysis } = await analyse(5, found, 40);
    expect([sent.evidenceGate!.drugs[0].status, analysis.evidenceGate!.drugs[0].status]).toEqual(["verified", "doseRemoved"]);
  });
  it("withholds it again from a draft that was saved before the age was read", async () => {
    const { analysis } = await analyse(40);
    const saved = aadiMessage({ ...analysis, case: { ...analysis.case, demographics: { ageYears: 5, sex: "unknown" } } });
    expect(saved.content).toContain("1000 mg");
    expect(analysisView(saved)!.therapy!.lines[0].status).toBe("doseRemoved");
    expect(diagnosisContent(saved).split("Amoksisilin")[1].split("\n")[0]).not.toContain("1000 mg");
    const { gate } = applyTherapyGate(analysis.result, bundle([ADULT, line("Amoksisilin", "1000 mg")]), analysis.evidenceGate, 5);
    expect(gate!.drugs[0].status).toBe("doseRemoved");
  });
});
