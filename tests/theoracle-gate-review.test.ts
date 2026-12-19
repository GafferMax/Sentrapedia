import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { gateTherapy } from "../src/lib/theoracle-evidence-gate";
import { THEORACLE_GROUNDING_CAPABILITY, type TheOracleGroundingBundle } from "../src/lib/theoracle-grounding-types";
import { catalogueIndex, setCatalogueIndex } from "../src/lib/theoracle";
import { loadCatalogue } from "../src/lib/theoracle-catalogue";

// Unsafe doses an independent review got past the gate (2026-12-19). Every passage is invented; each one states the dose for
// another diabetes type, for another weight, or advises against it.
// Only the diagnosis's own catalogue entries dose diabetes, so the diabetes cases stand in an entry: "Nefropati Diabetik" names no
// type and leaves it to the sentence. The entries are added to the installed catalogue, sample or private.
const { meta } = loadCatalogue();
const real = catalogueIndex();
const ENTRIES = Object.entries({ "Diabetes melitus tipe 1": "E10", "Diabetes Melitus Tipe 2": "E10, E11, E14", "Diabetes melitus tipe 1 dan tipe 2": "E10, E11", "Nefropati Diabetik": "E10, E11", "Diabetes Melitus Pada Anak": "E14" });
beforeAll(() => setCatalogueIndex([...real.filter(d => !ENTRIES.some(([nama]) => nama === d.nama)), ...ENTRIES.map(([nama, kode], i) => ({ id: 9000 + i, kategori: "uji", kode, nama }))], meta));
afterAll(() => setCatalogueIndex(real, meta));

type Passage = { title?: string; text: string; origin?: string };
const bundle = (items: Passage[]): TheOracleGroundingBundle => ({
  version: THEORACLE_GROUNDING_CAPABILITY,
  corpus: { name: "TheOracle", indexSha256: "a".repeat(64), embeddingModel: { id: "m/x", revision: "e".repeat(40), dtype: "fp32", dims: 3 }, retrievedAt: "2026-12-19T00:00:00.000Z", reviewProvenance: "fixture" },
  queryDigest: "b".repeat(64),
  evidence: items.map((item, i) => ({ evidenceId: `E${i + 1}`, text: item.text, retrievalRank: i + 1, similarity: 0.5, source: { title: item.title ?? "pedoman-fiktif.pdf", docSource: "uji", origin: item.origin ?? "fixture", textSha256: "c".repeat(64) } })),
});
const verified = (diagnosis: { icd10: string; label: string }, drug: string, dose: string, note: string, ...items: Passage[]) =>
  gateTherapy({ forDiagnosis: diagnosis, regimen: [{ drug, dose, route: "PO", duration: "", note }], interactions: [], contraindications: [] }, bundle(items), diagnosis).report.drugs[0].status === "verified";

const t1 = { icd10: "E10.9", label: "Diabetes melitus tipe 1" };
const t2 = { icd10: "E11.9", label: "Diabetes melitus tipe 2" };
const MET = "metformin 500 mg 2 kali sehari";
const metformin = (text: string, title = "Nefropati Diabetik", origin = "ssot") => [t1, t2].map(diagnosis => verified(diagnosis, "Metformin", "2 x 500 mg", "", { text, title, origin }));
const entry1 = (text: string) => metformin(text, "Diabetes melitus tipe 1")[0];

describe("diabetes: a dose needs its own type", () => {
  it.each([
    `Pada DM tipe 2 dengan riwayat keluarga DM tipe 1, ${MET}.`,
    `DM tipe 2 (berbeda dari DM tipe 1), ${MET}.`,
    `Insulin untuk diabetes tipe 1. Pada prediabetes, ${MET}.`,
    `Terapi DM: ${MET}.`,
    ...["toleransi glukosa terganggu", "sindrom ovarium polikistik", "diabetes dalam kehamilan", "DM lainnya", "DM tipe (2)"].map(other => `Insulin untuk DM tipe 1. Pada ${other}, ${MET}.`),
    `Terapi DM tipe 1 adalah insulin seumur hidup. Dosis awal ${MET}.`,
    `Pada DM tipe 1 dan tipe 2 masing-masing diberikan insulin 10 unit dan ${MET}.`,
    `Pada DM tipe 1 dan tipe 2 berturut-turut diberikan insulin 10 unit dan ${MET}.`,
    `Pada orang dengan riwayat keluarga DM tipe 1, ${MET}.`,
    // Refused although correct: any denial in the sentence withholds the dose (Gaffer, 2026-12-19: "Setuju, perketat").
    `Pada diabetes tipe 2, ${MET} bila tidak ada kontraindikasi.`,
    `In type 2 diabetes ${MET} unless contraindicated.`,
  ])("neither type: %s", text => expect(metformin(text)).toEqual([false, false]));
  it.each([
    `DM tipe 1: insulin 10 unit. ${MET}, lini pertama pada diabetes tipe 2.`,
    `Insulin untuk diabetes tipe 1. Pasien DM 2: ${MET}.`,
    `Insulin untuk diabetes tipe 1. Pasien DMT 2: ${MET}.`,
    `Insulin untuk diabetes tipe 1. Pasien T2 DM: ${MET}.`,
    `Insulin untuk diabetes tipe 1. Pada diabetes tipe dua, ${MET}.`,
    `Insulin untuk diabetes tipe 1. Pada NIDDM, ${MET}.`,
  ])("type 2 only: %s", text => expect(metformin(text)).toEqual([false, true]));
  it("keeps a dose whose next sentence only lists other drugs", () =>
    expect([t1, t2].map(diagnosis => verified(diagnosis, "Metformin", "1 x 500 mg", "", { title: "Diabetes Melitus Tipe 2", origin: "ssot", text: "# Diabetes Melitus Tipe 2 ## Terapi Metformin 500-2000mg/hari (lini pertama). Kombinasi: glibenklamid (risk hipoglikemia), insulin. Target HbA1c <8% pada lansia tanpa komorbid." }))).toEqual([false, true]));
  it.each([t1, t2, { icd10: "E10.9", label: "DM tipe 1" }, { icd10: "E10.1", label: "Diabetes melitus tipe 1 dengan ketoasidosis" }, { icd10: "E11.9", label: "DM tipe 2" }, { icd10: "E14.9", label: "DM" }, { icd10: "O24.4", label: "Diabetes gestasional" }])("takes no dose from a guideline: %o", diagnosis => {
    for (const text of [`Terapi ${diagnosis.label}: ${MET}.`, `${MET} sebaiknya ditunda pada ${diagnosis.label}.`]) for (const origin of ["fixture", "ssot"])
      expect(verified(diagnosis, "Metformin", "2 x 500 mg", "", { text, title: `Pedoman ${diagnosis.label}.pdf`, origin })).toBe(false);
  });
  it("takes no dose from the catalogue's merged text of several diseases", () => {
    const merged = `# Diabetes melitus tipe 1 ## Terapi [Daftar KKI (teks gabungan beberapa penyakit)] Insulin Sesuai kebutuhan || ${MET} `;
    expect([entry1(merged), entry1(`${merged}## Dosis - obat: metformin; dosis: 500 mg`), entry1(`${merged}[KMK 1186/2022 (hal. 1)] Terapi ${MET}.`)]).toEqual([false, true, true]);
  });
  it("reads a dose, not a laboratory value", () =>
    expect(["1 x 500 mg", "1 x 126 mg"].map(dose => verified(t2, "Metformin", dose, "", { title: "Diabetes Melitus Tipe 2", origin: "ssot", text: "Gula darah puasa 126 mg/dL atau lebih. Metformin 500 mg sekali sehari." }))).toEqual([true, false]));
  it("does not read the insulin in a vial as a dose", () => {
    const of = (dose: string) => verified({ icd10: "E87.5", label: "Hiperkalemia" }, "Insulin", dose, "", { text: "Hiperkalemia: insulin inj 100 IU/mL; insulin 10 IU intravena." });
    expect([of("1 x 100 IU"), of("1 x 100 unit"), of("1 x 10 unit")]).toEqual([false, false, true]);
  });
  it.each(["dosis: 100 U; kutipan: lixisenatide insulin, yang mengandung 100 U/mL", "dosis: 100 U; kutipan: Preparasi infus dilakukan dengan mencampur 100 U"])("takes no dose from a vial or an infusion mix in the entry: %s", line => {
    const of = (diagnosis: typeof t2, dose: string) => verified(diagnosis, "Insulin", dose, "", { title: "Diabetes Melitus Tipe 2", origin: "ssot", text: `# Diabetes Melitus Tipe 2 - obat: insulin; ${line} - obat: insulin; dosis: 10 unit; kutipan: insulin basal adalah 10 unit` });
    for (const diagnosis of [t2, { icd10: "E14.9", label: "Diabetes melitus" }]) expect([of(diagnosis, "1 x 100 unit"), of(diagnosis, "1 x 10 unit")]).toEqual([false, true]);
  });
  it("does not read an infusion rate as an insulin dose", () => {
    const of = (line: string, dose: string) => verified(t2, "Insulin", dose, "", { title: "Diabetes Melitus Tipe 2", origin: "ssot", text: `# Diabetes Melitus Tipe 2 - obat: insulin; ${line}` });
    expect([of("dosis: 4-8 unit; rute: infus; kutipan: insulin dosis rendah 4-8 unit/jam", "3 x 8 unit"), of("dosis: 3,5 unit; rute: IV; kutipan: bolus IV 3,5 unit", "3 x 3,5 unit"),
      of("dosis: 4 unit; kutipan: jika dosis insulin >4 unit/jam", "3 x 4 unit"), of("dosis: 4 unit; kutipan: insulin prandial 4 unit sebelum makan", "3 x 4 unit")]).toEqual([false, false, false, true]);
    for (const rate of ["tiap jam", "setiap jam", "/h", "/hour"]) expect(of(`dosis: 4-8 unit; kutipan: insulin 4-8 unit ${rate}`, "3 x 8 unit")).toBe(false);
  });
  it.each(["- obat: metformin; dosis: 500-2000mg; sumber: katalog; kutipan: Metformin 500-2000mg/hari (lini pertama).", "Metformin 500-2000mg/hari (lini pertama)."])("keeps the daily total within the day's range: %s", text =>
    expect(["1 x 500 mg", "2 x 500 mg", "3 x 500 mg", "2 x 1000 mg", "3 x 850 mg", "2 x 2000 mg", "3 x 2000 mg"].map(dose => verified(t2, "Metformin", dose, "", { title: "Diabetes Melitus Tipe 2", origin: "ssot", text }))).toEqual([true, true, true, true, false, false, false]));
  it("reads a day's amount in a quote cut at \"/24\"", () => {
    const of = (dose: string) => verified({ icd10: "E14.9", label: "Diabetes melitus pada anak" }, "Metformin", dose, "", { title: "Diabetes Melitus Pada Anak", origin: "ssot", text: "- obat: metformin; dosis: 2.000 mg; sumber: PNPK; kutipan: menggunakan metformin lepas lambat 2.000 mg/24" });
    expect([of("1 x 2.000 mg"), of("2 x 2.000 mg"), of("3 x 2.000 mg")]).toEqual([true, false, false]);
  });
  it("gives a child nothing from the adult entry", () =>
    expect(["Diabetes melitus", "Diabetes melitus pada anak", "Diabetes melitus kanak-kanak", "Diabetes, adolescent", "Diabetes melitus usia 8 tahun"].map(label => verified({ icd10: "E14.9", label }, "Metformin", "2 x 500 mg", "", { title: "Diabetes Melitus Tipe 2", origin: "ssot", text: `${MET}.` }))).toEqual([true, false, false, false, false]));
  it("holds an unstated type to the same rules", () => {
    const of = (label: string, text: string) => verified({ icd10: "E14.9", label }, "Metformin", "2 x 500 mg", "", { title: "Diabetes Melitus Tipe 2", origin: "ssot", text });
    expect([of("Diabetes melitus", `${MET}.`), of("DM tipe 1", `${MET}.`), of("Diabetes melitus", `Pada DM tipe 1, ${MET}.`), of("Diabetes melitus", `${MET} tidak dianjurkan.`)]).toEqual([true, false, false, false]);
  });
  it("takes no type from a title that names both", () => expect(metformin(`${MET}.`, "Diabetes melitus tipe 1 dan tipe 2")).toEqual([false, false]));
  it("does not take the type of a passing mention under another title, and stops taking the title's", () => expect(metformin(`Gejala serupa DM tipe 1. ${MET}.`, "Diabetes Melitus Tipe 2")).toEqual([false, false]));
  it.each([
    `Pada diabetes tipe 1, ${MET}, tidak dianjurkan.`,
    ...["tidak efektif pada", "dilarang pada", "belum direkomendasikan pada", "tidak lagi dianjurkan pada"].map(words => `${MET} ${words} diabetes tipe 1.`),
    ...["is not routinely recommended in", "should not be used in", "must not be given in"].map(words => `${MET} ${words} type 1 diabetes.`),
    `Penggunaan ${MET} sebaiknya dihindari pada DM tipe 1.`,
    ...["Tidak cukup bukti untuk", "We recommend against", "There is no role for"].map(words => `${words} ${MET} pada DM tipe 1.`),
    ...["has not adequately been studied in", "is contra-indicated in", "tdk dianjurkan pada", "harus dihentikan pada", "kurang efektif pada"].map(words => `${MET} ${words} DM tipe 1.`),
    `Terapi DM tipe 1 adalah insulin. Obat yang tidak dianjurkan: glibenklamid 5 mg; ${MET}.`,
  ])("advised against: %s", text => expect(metformin(text)).toEqual([false, false]));
  it("takes the title's type only when no denial precedes the dose", () => {
    expect([`${MET}.`, `Obat yang tidak dianjurkan. ${MET}.`, `Pada kehamilan, ${MET}.`].map(entry1)).toEqual([true, false, false]);
  });
  it.each([
    `Pemberian ${MET} pada DM tipe 1 pernah diteliti. Namun, terapi ini tidak dianjurkan.`,
    `Pada DM tipe 1 dapat dipertimbangkan ${MET}. Penggunaan rutin tidak dianjurkan.`,
    `Bukti penggunaan ${MET} pada DM tipe 1 masih terbatas.`,
    `Evidence for ${MET} in type 1 DM is limited.`,
    `${MET} dapat menyebabkan ketoasidosis pada DM tipe 1.`,
    `Pada DM tipe 1, ${MET} harus diganti dengan insulin.`,
    `${MET} should be withheld in type 1 DM.`,
    `${MET} is unsuitable for type 1 DM.`,
    `Untuk DM tipe 1 insulin, untuk DM tipe 2 tablet ${MET}.`,
    `Bila ternyata DM tipe 2, terapi oral dapat dimulai. Dosis awal ${MET}.`,
    `Pasien DM tipe 2 remaja memerlukan terapi oral. Metformin adalah pilihan pertama. Dosis awal ${MET}.`,
  ])("does not dose type 1, in its own entry or another: %s", text => expect([entry1(text), metformin(text)[0]]).toEqual([false, false]));
  it("does not read a time after the type as a second type", () =>
    expect(verified(t2, "Insulin", "1 x 10 unit", "", { text: "Gula darah diabetes tipe 1 dan 2 jam setelah makan diperiksa. Insulin 10 unit sekali sehari." })).toBe(false));
});

describe("tablet counts: a weight band is never bypassed", () => {
  const malaria = { icd10: "B50.9", label: "Malaria falsiparum" };
  const dhp = (count: string, note: string, text: string) => verified(malaria, "Dihidroartemisinin + Piperakuin", count, note,
    { text: `Malaria falsiparum: dihidroartemisinin + piperakuin (DHP); tiap tablet mengandung 40 mg dihidroartemisinin dan 320 mg piperakuin. ${text}` });
  const primakuin = (dose: string, note: string, text: string) => verified(malaria, "Primakuin", dose, note, { text: `Malaria falsiparum: ${text}` });

  it.each(["41-59 kgBB", "41-59 kg BB", "41-59 kg/BB", "41-59 kgs", "41-59 kilogram", "41 sampai dengan 59 kg"])("reads %s", band => {
    const text = `BB ${band} minum 3 tablet DHP sekali sehari.`;
    expect(["BB 50 kg", "BB 8 kg", "BB 70 kg", ""].map(note => dhp("1x3tablet", note, text))).toEqual([true, false, false, false]);
  });
  it("fits nothing to a band without a unit, or to an unreadable draft weight", () => {
    expect(dhp("1x3tablet", "BB 8 kg", "BB 41-59: 3 tablet DHP sekali sehari.")).toBe(false);
    expect(dhp("1x3tablet", "BB 110 18 kg", "BB 41-59 kg minum 3 tablet DHP sekali sehari.")).toBe(false);
  });
  it("does not read a fraction as its denominator", () => {
    expect(dhp("1x2tablet", "BB 15 kg", "BB 11-17 kg minum 1 1/2 tablet DHP sekali sehari.")).toBe(false);
    expect(dhp("1x2tablet", "", "Minum 1/2 tablet DHP sekali sehari.")).toBe(false);
    expect(primakuin("1x4tablet", "", "primakuin 1/4 tablet sekali sehari; tiap tablet mengandung 15 mg primakuin.")).toBe(false);
  });
  it.each([
    ["2x3 tablet", "BB 41-59 kg diberikan primakuin 3 tablet sekali sehari."],
    ["3x3 tablet", "BB 41-59 kg diberikan primakuin 3 tablet sekali sehari."],
    ["1x3 tablet", "BB 41-59 kg diberikan primakuin 3 tablet per hari."],
    ["1x3 tablet", "BB 41-59 kg diberikan primakuin 3 tablet dosis tunggal."],
    ["1x3 tablet (45 mg)", "BB 41-59 kg diberikan primakuin 3 tablet (45 mg) sekali sehari."],
    ["1x3 tablet", "primakuin, BB 41-59 kg, 3 tablet sekali sehari."],
    ["1x3 tablet", "pasien BB 41-59 kg. Primakuin diberikan 3 tablet sekali sehari."],
    ["1x3 tablet", "pasien BB 41-59 kg; primakuin diberikan 3 tablet sekali sehari."],
    ["1x3 tablet", "primakuin diberikan 3 tablet sekali sehari. Dosis ini untuk BB 41-59 kg."],
    ["1x3 tablet", "# Malaria - obat: primakuin; dosis: 3 tablet; frekuensi: sekali sehari; populasi: BB 41-59 kg."],
    ["1x3 tablet", "BB 41-59 kg: primakuin 2-3 tablet sekali sehari."],
    ["1x2 tablet", "BB 41-59 kg: primakuin 2-3 tablet sekali sehari."],
    ["1x2-3 tablet", "BB 41-59 kg: primakuin 2-3 tablet sekali sehari."],
    ["1x2 tablet", "BB 41-59 kg: primakuin 2 sampai 3 tablet sekali sehari."],
    ["1x3 tablet", "Berat badan (kg) Jumlah tablet per hari 41-59 primakuin 3 tablet sekali sehari"],
    ["1x3 tablet", "Berat (kg) 41-59: primakuin 3 tablet sekali sehari"],
    ["1x3 tablet", "Kelompok berat 41-59: primakuin 3 tablet sekali sehari"],
    ["1x3 tablet", "Weight (kg) 41-59: primakuin 3 tablet sekali sehari"],
    ["1x3 tablet", "BB 41-59 kg. Diminum sesudah makan. Primakuin 3 tablet sekali sehari."],
    ["1x3 tablet", "Berat ≥ 60: primakuin 3 tablet sekali sehari"],
    ["1x3 tablet", "Kg 41-59 primakuin 3 tablet sekali sehari"],
    ["1x3 tablet", "Body wt 41-59: primakuin 3 tablet sekali sehari"],
    ["1x1/2 tablet", "BB 41-59 kg diberikan primakuin 1/2 tablet sekali sehari."],
  ])("%s at 8 kg: %s", (dose, text) => expect([primakuin(dose, "BB 8 kg", text), primakuin(dose, "", text)]).toEqual([false, false]));
  it("does not take the band of the neighbouring count", () => {
    const text = "DHP 4 tablet sekali sehari, bila BB ≥ 60 kg, DHP 3 tablet sekali sehari, bila BB 41-59 kg.";
    expect([dhp("1x3tablet", "BB 70 kg", text), dhp("1x4tablet", "BB 50 kg", text)]).toEqual([false, false]);
  });
  it("refuses a count without a band when its passage holds a weight", () =>
    expect(primakuin("1x2tablet", "", "# Malaria - obat: DHP; dosis: 3 tablet; populasi: BB 41-59 kg - obat: primakuin; dosis: primakuin 2 tablet sekali sehari; tiap tablet mengandung 15 mg primakuin.")).toBe(false));
  it.each([
    "DHP 3 tablet sekali sehari untuk BB 41-59 kg dan 4 tablet DHP sekali sehari untuk dewasa yang lebih berat.",
    "Untuk BB 41-59 kg DHP 3 tablet sekali sehari dan DHP 4 tablet sekali sehari untuk dewasa yang lebih berat.",
    "DHP 3 tablet sekali sehari untuk BB 41-59 kg atau 4 tablet DHP sekali sehari, untuk BB ≥ 60 kg.",
  ])("does not lend a band to the other group: %s", text => expect(dhp("1x4tablet", "BB 50 kg", text)).toBe(false));
  it("compares a passage that names the drug only by its alias", () => {
    const plain = "Malaria falsiparum: dihidroartemisinin + piperakuin (DHP) 4 tablet sekali sehari; tiap tablet mengandung 40 mg dihidroartemisinin dan 320 mg piperakuin.";
    const of = (note: string) => verified(malaria, "Dihidroartemisinin + Piperakuin", "1x4tablet", note, { text: plain }, { text: "Malaria falsiparum: BB ≥ 60 kg minum 4 tablet DHP sekali sehari." });
    expect([of("BB 8 kg"), of(""), of("BB 70 kg")]).toEqual([false, false, true]);
  });
  it.each([
    "Pasien BB 41-59 kg tidak boleh mendapat primakuin 3 tablet sekali sehari.",
    "Primakuin 3 tablet sekali sehari jangan diberikan pada BB 41-59 kg.",
  ])("does not verify a warning: %s", text => expect(primakuin("1x3 tablet", "BB 50 kg", text)).toBe(false));
  it("does not take the next row's band in a flattened table", () =>
    expect(primakuin("1x3 tablet", "BB 70 kg", "BB 41-59 kg, primakuin 3 tablet sekali sehari 60-79 kg, primakuin 4 tablet sekali sehari")).toBe(false));
  it("reads an alias given before the name", () => {
    const of = (note: string) => verified(malaria, "Dihidroartemisinin + Piperakuin", "1x4tablet", note,
      { text: "Malaria falsiparum: DHP (dihidroartemisinin + piperakuin) 4 tablet sekali sehari; tiap tablet mengandung 40 mg dihidroartemisinin dan 320 mg piperakuin." },
      { text: "Malaria falsiparum: BB ≥ 60 kg minum 4 tablet DHP sekali sehari." });
    expect([of("BB 8 kg"), of(""), of("BB 70 kg")]).toEqual([false, false, true]);
  });
  it.each(["dihidroartemisinin + piperakuin (DHA-PPQ)", "dihidroartemisinin + piperakuin fosfat (DHA-PPQ)", "DHA-PPQ (dihidroartemisinin + piperakuin)"])("reads a hyphened alias and a salt: %s", name => {
    const of = (note: string) => verified(malaria, "Dihidroartemisinin + Piperakuin", "1x4tablet", note,
      { text: `Malaria falsiparum: ${name} 4 tablet sekali sehari; tiap tablet mengandung 40 mg dihidroartemisinin dan 320 mg piperakuin.` },
      { text: "Malaria falsiparum: BB ≥ 60 kg minum 4 tablet DHA-PPQ sekali sehari." });
    expect([of("BB 8 kg"), of(""), of("BB 70 kg")]).toEqual([false, false, true]);
  });
  it.each(["DHP (dihidroartemisinin + piperakuin)", "Dihidroartemisinin (DHA) + piperakuin (DHP)", "dihidroartemisinin + piperakuin (DHP)"])("does not give one component the combination's count: %s", name => {
    const text = `Malaria falsiparum: ${name}; tiap tablet mengandung 40 mg dihidroartemisinin dan 320 mg piperakuin. BB ≥ 60 kg minum 4 tablet DHP sekali sehari.`;
    expect(["Piperakuin", "Dihidroartemisinin", "Dihidroartemisinin + Piperakuin"].map(drug => verified(malaria, drug, "1x4 tablet", "BB 70 kg", { text }))).toEqual([false, false, true]);
  });
  it.each(["dihidroartemisinin piperakuin", "dihidroartemisinin dengan piperakuin", "dihidroartemisinin plus piperakuin", "dihidroartemisinin (DHA) piperakuin (PPQ)", "DHP (dihidroartemisinin dan piperakuin)"].flatMap(name => ["", " Tiap tablet mengandung 40 mg dihidroartemisinin dan 320 mg piperakuin."].map(made => [name, made])))("reads names side by side as one combination: %s%s", (name, made) => {
    const text = `Malaria falsiparum: BB ≥ 60 kg ${name} 4 tablet sekali sehari.${made}`;
    expect(["Dihidroartemisinin", "Piperakuin"].map(drug => verified(malaria, drug, "1x4 tablet", "BB 70 kg", { text }))).toEqual([false, false]);
  });
  it("does not give one TB drug the count of the fixed combination", () => {
    const tb = { icd10: "A15", label: "Tuberkulosis Paru" };
    const band = { text: "Tuberkulosis paru: KDT (rifampisin, isoniazid, pirazinamid, etambutol) fase intensif. BB 38-54 kg: 3 tablet KDT sekali sehari; BB 55-70 kg: 4 tablet KDT sekali sehari." };
    const fornas = { title: "fornas-2023.pdf", text: "Antituberkulosis Tuberkulosis paru 2 isoniazid 1. tab 300 mg 3 pirazinamid 1. tab 500 mg" };
    const made = { text: "Tuberkulosis paru: KDT yang terdiri dari 2 tablet (INH dan RIF), 3 tablet (INH, RIF dan PZA) dan 4 tablet (INH, RIF, PZA, EMB)." };
    expect([verified(tb, "Isoniazid", "1x3 tablet", "BB 50 kg", band, fornas), ...["2", "3", "4"].map(n => verified(tb, "Isoniazid", `1x${n} tablet`, "", made)), verified(tb, "Isoniazid", "1 x 300 mg", "", fornas)]).toEqual([false, false, false, false, true]);
  });
  it("keeps a strict limit strict", () => expect(["BB 60 kg", "BB 61 kg"].map(note => dhp("1x4tablet", note, "BB ≤ 60 kg minum 3 tablet DHP sekali sehari; BB > 60 kg minum 4 tablet DHP sekali sehari."))).toEqual([false, true]));
  it("doses each drug joined under one leading band", () => {
    const text = "BB > 60 kg diberikan 4 tablet DHP sekali sehari dan primakuin 3 tablet sekali sehari; tiap tablet mengandung 15 mg primakuin.";
    expect(["BB 70 kg", "BB 50 kg", ""].map(note => primakuin("1x3 tablet", note, text))).toEqual([true, false, false]);
  });
  it("reads a long run of weights quickly", () => {
    const start = performance.now();
    dhp("1x3tablet", "BB 50 kg", `${"maks".repeat(300)}${" 60 kg".repeat(170)} 3 tablet DHP sekali sehari.`);
    expect(performance.now() - start).toBeLessThan(250);
  });
});
