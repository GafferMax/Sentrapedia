import type { AadiResult, AadiTherapy } from "./contract";
import type { CaseState, DifferentialStatus } from "./types";
import type { ModeId } from "../drafts";
import { furtherExams, headacheWords, physicalExamText, table } from "../physical-exam";
import { skdiLines } from "../skdi";
import { regimenWarnings } from "../drug-warnings";
import { catalogueIndex, catalogueRecords, recordsForCodes, referenceIncludes, theOracleSource, type Disease } from "../theoracle";
import { unstrength, type EvidenceGateReport } from "../theoracle-evidence-gate";

export const therapyCheckTitle = "Cek dosis obat";

export type AadiFocus = "workup" | "refer" | "icd10";
export const referralSectionTitle = "Draft Rujukan";
export const icd10SectionTitle = "Kode ICD-10";
export function aadiFocus(mode: ModeId): AadiFocus | undefined { return mode === "workup" || mode === "refer" || mode === "icd10" ? mode : undefined; }

// The nine parts of the clinical report (Gaffer, 2026-10-20: "ini sangat penting"); answers drafted before it used the legacy titles.
export const diagnosisSectionTitles = ["1. Ringkasan kasus", "2. Skrining kegawatan", "3. Anamnesis", "4. Pemeriksaan fisik", "5. Asesmen dan diagnosis banding", "6. Rencana pemeriksaan penunjang", "7. Rencana tata laksana", "8. Edukasi dan tindak lanjut", "9. Referensi dan status verifikasi"];
// The doctor's five answers above part 1 (Gaffer, 2026-10-20, design C1 "Setuju semua"); every line comes from fields
// the report already shows below, in the same wording.
export const doctorSummaryTitle = "Ringkasan untuk dokter";
export const legacyDiagnosisSectionTitles = ["Ringkasan Kasus", "Ringkasan Gejala", "Differential Diagnosis", "Diagnosis", "Penunjang", "Terapi Farmakologi", "Edukasi"];
export const reportTitle = "# LAPORAN ANALISIS KASUS KLINIS";
// Field labels inside the sections, rendered as small headings by the clinical document view.
export const diagnosisFieldLabels = new Set(["Keluhan utama", "Pasien", "Anamnesis", "Tanda vital", "Pemeriksaan fisik", "Hasil pemeriksaan", "Kondisi yang diketahui", "Alergi", "Obat yang sedang digunakan", "Data yang perlu dilengkapi", "Pertanyaan lanjutan", "Alternatif", "Jangan terlewat", "Kemungkinan utama", "Temuan terkait", "Rencana awal", "Definisi", "Gejala khas", "Kriteria diagnosis", "Pemeriksaan penunjang", "Pemeriksaan fisik yang disarankan", "Kemampuan fasilitas", "Terapi", "Segera kembali atau dirujuk bila", "Rujukan", "Kandidat lain", "Terapi referensi", "DDI", "Kontraindikasi", "Bidang belum terisi", "Jejak analisis", "Keputusan", "Diagnosis kerja", "Ringkasan klinis", "Pemeriksaan yang disarankan"]);
export const diagnosisReferenceMarker = "Referensi penyakit terkait";

const recorded = (text: string) => text.split(/\r?\n/).map(line => `  ${line}`).join("\n");
export const vitalLabels: Record<string, string> = { systolic: "Sistolik (mmHg)", diastolic: "Diastolik (mmHg)", heartRate: "Nadi (/menit)", respiratoryRate: "Napas (/menit)", temperature: "Suhu (°C)", spo2: "SpO₂ (%)", gcs: "GCS" };
// Plain words, no "belum terkonfirmasi" (Gaffer, 2026-10-21: "kebanyakan jargon").
const statusLabels: Record<DifferentialStatus, string> = { unconfirmed: "Kandidat", supported: "Didukung data", unlikely: "Kurang mungkin", screenNow: "Perlu disaring segera", screenIfIndicated: "Perlu disaring sesuai temuan" };
const groupStatus = { likely: "Kandidat utama", alternatives: "Alternatif", cannotMiss: "Perlu disaring segera" } as const;
/** The status word for a diagnosis: AADI's own status when it gave one, else its tier's. */
export function differentialStatus(d: { status?: DifferentialStatus }, tier: keyof AadiResult["differential"]): string { return d.status ? statusLabels[d.status] : groupStatus[tier]; }
/** "Rujuk · segera" / "Tangani di FKTP · rutin", or "" without a disposition. */
export function dispositionText(result: AadiResult): string {
  return result.disposition ? `${result.disposition.decision === "refer" ? "Rujuk" : "Tangani di FKTP"} · ${{ routine: "rutin", urgent: "segera", emergency: "gawat darurat" }[result.disposition.urgency]}` : "";
}
/** The first symptom of a typed case: its first clause that is not only who the patient is or a measurement. */
function leadingSymptom(text: string): string {
  const about = /^(?:(?:pasien|seorang|laki[- ]laki|lelaki|pria|perempuan|wanita|anak|bayi|usia|umur|\d{1,3}\s*(?:tahun|thn|th|bulan|bln)|(?:BB|TB|berat badan|tinggi badan)\s*[:=]?\s*\d+(?:[.,]\d+)?\s*(?:kg|cm)?)\s*)+/i;
  return text.split(/[,;.\n]|\bdisertai\b/i).map(part => part.trim().replace(about, "").trim()).find(Boolean) ?? "";
}
/** Part 8's advice lines, shared by the nine-part draft and the structured view. */
export function educationLines(result: AadiResult, caseData?: CaseState): string[] {
  // This advice names the complaint, so headache must be the complaint itself: a likely headache diagnosis, or the first
  // symptom typed. A fever case that also mentions a headache gets the general advice (beta check, 2026-12-28).
  const pack = headacheWords.test(leadingSymptom(caseData?.chiefComplaint ?? "")) || result.differential.likely.some(d => headacheCodes.test(d.icd10.toUpperCase())) ? headachePack : generalPack;
  return [`Jelaskan bahwa penyebab ${pack.complaint} masih dalam evaluasi.`, "Berikan instruksi tanda bahaya dan tempat mencari pertolongan.", pack.diary, "Tentukan jadwal kontrol serta kriteria kembali lebih cepat berdasarkan hasil asesmen."];
}
const links = {
  cg150: "[NICE CG150](https://www.nice.org.uk/guidance/cg150/chapter/recommendations)",
  ng228: "[NICE NG228](https://www.nice.org.uk/guidance/ng228/chapter/Recommendations)",
  ichd3: "[ICHD-3](https://ichd-3.org/wp-content/uploads/2018/01/The-International-Classification-of-Headache-Disorders-3rd-Edition-2018)",
};

// The template lists of a headache case (Gaffer's 2026-10-20 example) and of any other complaint.
const headachePack = {
  complaint: "nyeri kepala",
  redFlags: ["Nyeri mendadak yang mencapai intensitas maksimal dalam 1–5 menit (*thunderclap headache*).", "Demam, kaku kuduk, atau penurunan kesadaran.", "Defisit neurologis baru, kejang, atau gangguan penglihatan.", "Trauma kepala, perubahan bermakna pola nyeri, atau nyeri yang dipicu aktivitas/mengejan."],
  emergency: `**Jika dicurigai perdarahan subaraknoid, rujuk segera ke IGD.**`,
  history: [["Onset", "Kapan mulai? Mendadak atau bertahap? Berapa lama hingga nyeri maksimal?"], ["Pola", "Serangan pertama atau berulang; durasi setiap episode; frekuensi per bulan"], ["Karakteristik", "Berdenyut, menekan/mengikat, terbakar, atau seperti tersengat"], ["Intensitas dan dampak", "Skala nyeri 0–10; gangguan aktivitas dan tidur"], ["Lokasi dan penjalaran", "Unilateral/bilateral; menjalar dari leher atau ke area lain"], ["Gejala penyerta", "Mual, muntah, fotofobia, fonofobia, demam, kaku kuduk, atau kelainan neurologis"], ["Pencetus", "Aktivitas fisik, batuk/mengejan, perubahan posisi, atau gerakan leher"], ["Riwayat relevan", "Trauma, penyakit penyerta, kehamilan/pascapersalinan, serta riwayat nyeri kepala"], ["Obat dan alergi", "Analgesik beserta frekuensi penggunaan, antikoagulan, obat lain, dan alergi"]],
  exam: furtherExams.headache,
  workup: [`Bila dicurigai perdarahan subaraknoid, evaluasi rumah sakit mencakup pertimbangan CT kepala nonkontras segera sesuai penilaian klinis.`],
  diary: "Bila keluhan berulang, gunakan catatan nyeri kepala untuk mendokumentasikan pola, pencetus, obat, dan respons.",
};
const generalPack: typeof headachePack = {
  complaint: "keluhan",
  redFlags: ["Gangguan jalan napas, sesak berat, atau saturasi oksigen rendah.", "Tanda syok atau tanda vital yang tidak stabil.", "Penurunan kesadaran, kejang, atau defisit neurologis baru.", "Nyeri dada, nyeri hebat yang mendadak, atau perdarahan aktif.", "Demam tinggi dengan tanda sepsis, atau perburukan yang cepat."],
  emergency: "**Bila ada tanda kegawatan, stabilkan dan rujuk segera ke IGD.**",
  history: [["Onset", "Kapan mulai? Mendadak atau bertahap?"], ["Perjalanan dan pola", "Pertama kali atau berulang; durasi; frekuensi; memberat atau membaik"], ["Karakteristik", "Sifat, lokasi, penjalaran, dan intensitas keluhan"], ["Gejala penyerta", "Demam, gejala sistemik, dan keluhan organ terkait"], ["Pencetus dan pereda", "Aktivitas, posisi, makanan, obat, atau faktor lain"], ["Riwayat relevan", "Penyakit penyerta, trauma, kehamilan/pascapersalinan, dan riwayat keluhan serupa"], ["Obat dan alergi", "Obat yang digunakan beserta frekuensinya, antikoagulan, dan alergi"]],
  exam: furtherExams.general,
  workup: [],
  diary: "Bila keluhan berulang, catat pola, pencetus, obat, dan respons terhadap pengobatan.",
};
const headacheCodes = /^(?:R51|G43|G44|I60|G03|G00)/;

/** The report's red flags and history questions for typed text, so the composer can ask them before the analysis
 *  (Gaffer, 2026-10-21). Red flags as plain text: no emphasis marks, no closing full stop. */
export function symptomQuestions(text: string): { complaint: string; redFlags: string[]; questions: string[][] } {
  const headache = headacheWords.test(text), pack = headache ? headachePack : generalPack;
  const plain = (flag: string) => flag.replace(/\*/g, "").replace(/\.$/, "");
  return { complaint: pack.complaint, redFlags: [...generalPack.redFlags, ...(headache ? headachePack.redFlags : [])].map(plain), questions: pack.history };
}

const bullets = (items: string[]) => items.map(item => `- ${item}`).join("\n");

// One therapy line (Gaffer, 2026-10-21: "Amoxicillin 500 mg, diminum tiga kali sehari", "Dihidroartemisinin 40 mg + piperakuin
// 320 mg, 4 tablet sekali sehari selama 3 hari"): a capital first letter, the strength after the name, then how often a day;
// a dose the gate removed reads "dosis: cek pedoman". The route is named only when it is not oral.
export const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
const timesWords = ["", "sekali", "dua kali", "tiga kali", "empat kali"];
export function regimenLine(r: AadiTherapy["regimen"][number], withNote = true): string {
  const oral = /^(?:po|oral|per\s*oral)$/i.test(r.route.trim());
  const before = /^\s*(\d+)\s*[x×]\s*(\S.*?)\s*$/.exec(r.dose), after = /^\s*(\S.*?)\s*[x×]\s*(\d+)\s*$/.exec(r.dose);
  const [times, amount] = before ? [Number(before[1]), before[2]] : after ? [Number(after[2]), after[1]] : [0, ""];
  // "1x500mg" for a single dose ("dosis tunggal") is that dose, not once a day.
  const often = times && !(times === 1 && /tunggal|satu kali pemberian/i.test(r.duration)) ? `${oral ? "diminum " : ""}${timesWords[times] ?? `${times} kali`} sehari` : "";
  const dose = !r.dose ? "dosis: cek pedoman" : times ? [amount.replace(/(\d)\s*([a-zµμ%])/gi, "$1 $2"), often].filter(Boolean).join(", ") : r.dose;
  // A name that already carries its strength per tablet, or a removed dose, is followed by a comma.
  // A removed dose drops its note too: a weight or condition adjustment is a dose the gate did not verify.
  const comma = !r.dose || /\d\s*(?:mg|mcg|g)\b/i.test(r.drug);
  const duration = r.duration ? (/^\d/.test(r.duration.trim()) ? ` selama ${r.duration.trim()}` : `, ${r.duration.trim()}`) : "";
  return `${capital(r.drug.trim())}${comma ? ", " : " "}${dose}${!oral && r.route ? `, ${r.route}` : ""}${duration}${withNote && r.dose && r.note ? ` (${r.note})` : ""}`;
}

/** `warnings: false` writes the text as it was before 2026-12-26, without the drug warnings. Only to recognise a saved answer that nobody edited; never shown. */
export function aadiDraft(result: AadiResult, traceId: string, createdAt: string, caseData?: CaseState, focus?: AadiFocus, gate?: EvidenceGateReport, warnings = true): string {
  // Bullets only where there are several points; a single point stays a plain line.
  const points = (items: string[], indent = "") => items.length > 1 ? items.map(item => `${indent}- ${item}`).join("\n") : items.length ? `${indent}${items[0]}` : "";
  const list = (items: string[] | undefined) => points((items ?? []).map(item => recorded(item).trimStart()));
  const field = (label: string, body: string) => body ? `${label}\n${body}` : "";
  const bold = (label: string, body: string) => body ? `**${label}**\n${body}` : "";
  const join = (parts: string[]) => parts.filter(Boolean).join("\n\n");
  const actionsOf = (kind: string) => result.nextBestActions.filter(a => a.kind === kind);
  const actions = (kinds: string[]) => list(result.nextBestActions.filter(a => kinds.includes(a.kind)).map(a => `${a.item} — ${a.reason}`));
  const reasons = (label: string, items: string[]) => items.length > 1 ? [`  ${label}:`, points(items, "  ")] : items.length ? [`  ${label}: ${items[0]}`] : [];
  const evidenceOf = (code: string) => result.evidence.filter(e => e.icd10.toUpperCase() === code.toUpperCase());
  const diagnoses = (key: keyof AadiResult["differential"]) => result.differential[key].map((d, _, group) => {
    const evidence = evidenceOf(d.icd10);
    return [`${group.length > 1 ? "- " : ""}${d.label} (${d.icd10})`, ...reasons("Mendukung", evidence.flatMap(e => e.supporting)), ...reasons("Menyangkal", evidence.flatMap(e => e.opposing))].join("\n");
  }).join("\n\n");
  const therapy = result.therapy?.regimen.length ? result.therapy : undefined;
  // The drug lines straight under the label; the diagnosis already stands in part 5 (Gaffer, 2026-10-21).
  const warned = therapy && warnings ? regimenWarnings(therapy.regimen, gate) : [];
  const regimen = therapy && join([
    points(therapy.regimen.map((r, i) => regimenLine(r) + (warned[i] ? `${therapy.regimen.length > 1 ? "\n  " : "\n\n"}**Peringatan:** ${warned[i]}` : ""))),
    field("DDI", points(therapy.interactions.map(capital))),
    field("Kontraindikasi", points(therapy.contraindications.map(capital))),
  ]);

  const listedCodes = new Set(Object.values(result.differential).flat().map(d => d.icd10.toUpperCase()));
  const extra = result.evidence.filter(e => !listedCodes.has(e.icd10.toUpperCase()));
  // The records /api/aadi attached for these codes (src/lib/theoracle.ts); a draft saved before 2026-11-18 has none.
  const references = recordsForCodes(catalogueRecords(), listedCodes);
  // Narratives follow the most likely group that has database records: likely, then alternatives, then cannotMiss.
  const primaryGroup = (["likely", "alternatives", "cannotMiss"] as const).map(key => ({ key, records: references.filter(d => result.differential[key].some(item => referenceIncludes(d.kode, item.icd10.toUpperCase()))) })).find(group => group.records.length);
  const primary = primaryGroup?.records ?? [];
  const others = references.filter(d => !primary.includes(d));
  const narrative = (diseases: Disease[], fields: [label: string, name: "definisi" | "gejala" | "diagnosis" | "terapi" | "rujukan"][]) => diseases.map(d => [`### ${d.nama} (${d.kode})`, ...fields.map(([label, name]) => field(label, name === "gejala" ? d.gejala.map(item => `- ${item}`).join("\n") : d[name]))].join("\n\n")).join("\n\n");
  const tests = actions(["test"]);
  // Oracle's Indonesian name where a record has exactly this code (a "G44" record never renames G44.2); else AADI's label.
  const named = (d: { icd10: string; label: string }) => `${catalogueIndex().find(r => r.kode.toUpperCase() === d.icd10.toUpperCase())?.nama ?? d.label} (${d.icd10})`;
  const demographics = [caseData?.demographics.ageYears == null ? "" : `${caseData.demographics.ageYears} tahun`, caseData?.demographics.sex === "M" ? "Laki-laki" : caseData?.demographics.sex === "F" ? "Perempuan" : "", caseData?.demographics.pregnant === undefined ? "" : `Hamil: ${caseData.demographics.pregnant ? "Ya" : "Tidak"}`, caseData?.demographics.weightKg === undefined ? "" : `Berat badan ${caseData.demographics.weightKg} kg`].filter(Boolean).join(" · ");
  const disposition = dispositionText(result);
  // The catalogue's SKDI level for the primary records, beside the disposition and never in its place (src/lib/skdi.ts).
  // Part 2 only: "Draft Rujukan" goes to the receiving facility, where a level could read as a reason to refuse.
  // Never for a cannotMiss record: a diagnosis to rule out is not the working one, so its level is not the case's.
  const skdi = primaryGroup?.key === "cannotMiss" ? "" : join(skdiLines(primary));

  const vitalItems = caseData ? Object.entries(caseData.vitals).map(([key, value]) => `${vitalLabels[key] ?? key}: ${value}`) : [];
  const resultItems = caseData?.results.map(r => `${r.name}: ${r.value}${r.unit ? ` ${r.unit}` : ""}${r.flag ? ` (${r.flag})` : ""}`) ?? [];
  const vitals = list(vitalItems), exam = list(caseData?.physicalExam), results = list(resultItems);
  const referral: [string, string] = [referralSectionTitle, join([
    field("Keputusan", disposition),
    field("Diagnosis kerja", diagnoses("likely")),
    field("Ringkasan klinis", join([field("Keluhan utama", caseData ? recorded(caseData.chiefComplaint) : ""), field("Pasien", demographics), field("Tanda vital", vitals), field("Pemeriksaan fisik", exam), field("Hasil pemeriksaan", results)])),
    field("Pemeriksaan yang disarankan", tests),
    narrative(primary, [["Segera kembali atau dirujuk bila", "rujukan"]]),
  ])];
  const codes = (key: keyof AadiResult["differential"]) => points(result.differential[key].map(d => `${d.icd10} — ${d.label}`));
  const coding: [string, string] = [icd10SectionTitle, listedCodes.size ? join([field("Diagnosis kerja", codes("likely")), field("Alternatif", codes("alternatives")), field("Jangan terlewat", codes("cannotMiss"))]) : "Belum ada kode diagnosis dari data yang ada."];

  // Headache cases get the headache lists; any other complaint gets the general ones.
  const complaintText = [caseData?.chiefComplaint ?? "", caseData?.anamnesis.freeText ?? ""].join(" ");
  const headache = headacheWords.test(complaintText) || [...listedCodes].some(code => headacheCodes.test(code));
  const pack = headache ? headachePack : generalPack;
  const likely = result.differential.likely;
  const candidates = likely.map(named).join("; ");
  // The composer labels the patient's saved notes "Catatan kasus" inside the history; they show as their own row.
  const [historyText, patientNotes = ""] = (caseData?.anamnesis.freeText ?? "").split(/(?:^|\n\n)Catatan kasus\n/);
  const anamnesis = [historyText.replace(/^Konteks Encounter\n/, "").trim(), ...(caseData?.anamnesis.qa ?? []).map(qa => `${qa.question.trim()}: ${qa.answer.trim()}`)].filter(Boolean).join("; ");
  const findings = [vitalItems.length ? `Tanda vital: ${vitalItems.join("; ")}` : "", ...(caseData?.physicalExam ?? [])].filter(Boolean);
  const incomplete = result.missingInformation.length > 0;
  const questionRows = actionsOf("question").map(a => [a.item, a.reason]);
  // Part 4 in Gaffer's format (physical-exam.ts, shared with the SOAP note): AADI's exam actions, else the pack's list.
  const physical = physicalExamText({
    vitals: caseData?.vitals ?? {}, adult: (caseData?.demographics.ageYears ?? 18) >= 18, findings: bullets(caseData?.physicalExam ?? []),
    exams: actionsOf("exam").length ? actionsOf("exam").map(a => [capital(a.item), capital(a.reason)]) : pack.exam, examined: !!caseData?.physicalExam.length,
  });
  const icdLines = likely.map(d => { const why = evidenceOf(d.icd10).flatMap(e => e.supporting).join("; "); return `${d.icd10} (kandidat)${why ? `: ${why}` : ""}`; });
  const discriminators = (code: string) => {
    const evidence = evidenceOf(code), supporting = evidence.flatMap(e => e.supporting), opposing = evidence.flatMap(e => e.opposing);
    return [supporting.length ? `Mendukung: ${supporting.join("; ")}` : "", opposing.length ? `Menyangkal: ${opposing.join("; ")}` : ""].filter(Boolean).join(". ") || "Belum tersedia";
  };
  // AADI's discriminators are what to look for, not recorded findings (Gaffer, 2026-10-20: "Ya, awali 'cari:'").
  const toSeek = (text: string) => /^cari:/i.test(text) ? text : `cari: ${text}`;
  const differentialRows = (["likely", "alternatives", "cannotMiss"] as const).flatMap(key => result.differential[key].map(d => [named(d), d.discriminators?.trim() ? toSeek(d.discriminators.trim()) : discriminators(d.icd10), differentialStatus(d, key)]));
  const extraRows = extra.map(e => [`Temuan terkait (${e.icd10})`, discriminators(e.icd10), "Di luar diagnosis banding"]);
  const verified = gate?.drugs.filter(d => d.status === "verified").length ?? 0;
  const gateStatus = !gate ? "Belum dapat dinilai" : gate.therapyRemoved ? "Terapi tidak ditampilkan" : `${verified} dari ${gate.drugs.length} obat dosisnya terverifikasi`;
  const headacheUse = headache ? "" : " (relevan bila keluhan berupa nyeri kepala)";

  const parts: [string, string][] = [
    [diagnosisSectionTitles[0], table(["Komponen", "Keterangan"], [
      ["Keluhan utama", caseData?.chiefComplaint.trim() || "Belum tersedia"],
      ["Identitas klinis", demographics || "Usia, jenis kelamin, dan status kehamilan/pascapersalinan belum tersedia"],
      ["Riwayat penyakit sekarang", anamnesis || `Onset, durasi, frekuensi, karakter ${pack.complaint}, dan gejala penyerta belum tersedia`],
      ...(patientNotes.trim() ? [["Catatan pasien", patientNotes.trim()]] : []),
      ["Pemeriksaan fisik", findings.join("; ") || "Belum tersedia"],
      ...(resultItems.length ? [["Hasil pemeriksaan", resultItems.join("; ")]] : []),
      ...(caseData?.knownConditions.length ? [["Kondisi yang diketahui", caseData.knownConditions.join("; ")]] : []),
      ...(caseData?.allergies.length ? [["Alergi", caseData.allergies.join("; ")]] : []),
      ...(caseData?.currentMedications.length ? [["Obat yang sedang digunakan", caseData.currentMedications.join("; ")]] : []),
      ["Asesmen awal", candidates ? `Kandidat AADI: ${candidates}` : `${headache ? "Nyeri kepala" : "Keluhan"} dengan penyebab belum ditentukan`],
      ["Keterbatasan", incomplete ? "Data belum memadai untuk menetapkan diagnosis spesifik dan terapi individual" : "Draf dari data yang dimasukkan; memerlukan asesmen dokter"],
    ])],
    [diagnosisSectionTitles[1], join([
      "**Status tanda bahaya: belum dinilai.** Data yang belum tersedia tidak boleh dicatat sebagai temuan negatif.",
      `Prioritaskan penilaian terhadap:\n${bullets(generalPack.redFlags)}`,
      headache ? `Khusus nyeri kepala:\n${bullets(headachePack.redFlags)}` : "",
      `Tanda tersebut memerlukan evaluasi segera dan pertimbangan pemeriksaan lanjutan atau rujukan. ${generalPack.emergency}${headache ? ` ${headachePack.emergency}` : ""}`,
      bold("Diagnosis yang tidak boleh terlewat menurut AADI:", bullets(result.differential.cannotMiss.map(d => `${d.label} (${d.icd10})`))),
      disposition ? `**Saran disposisi AADI:** ${disposition}` : "",
      skdi,
    ])],
    // Parts 3 and 4 come from what AADI asks for in this case; the template list stands in only when it asks for nothing.
    [diagnosisSectionTitles[2], questionRows.length || result.missingInformation.length
      ? join([questionRows.length ? table(["Pertanyaan", "Alasan"], questionRows) : "", bold("Data yang perlu dilengkapi:", bullets(result.missingInformation))])
      : `Aspek yang perlu dilengkapi (AADI belum memberi data untuk kasus ini):\n\n${table(["Aspek", "Data yang perlu dilengkapi"], pack.history)}`],
    [diagnosisSectionTitles[3], physical],
    [diagnosisSectionTitles[4], join([
      `**Diagnosis kerja sementara:** ${candidates ? `kandidat AADI ${candidates}.` : "belum dapat ditetapkan dari data yang ada."}`,
      differentialRows.length || extraRows.length ? table(["Diagnosis banding", "Data pembeda yang perlu dicari", "Keterangan"], [...differentialRows, ...extraRows]) : "",
      `**Catatan penalaran:** ${result.reasoningNote?.trim() || "belum tersedia untuk analisis ini."}`,
      // "B50.9 (kandidat): <reason>" (Gaffer, 2026-10-21); the reason is AADI's supporting evidence for that code.
      `**Kode ICD-10:**${icdLines.length > 1 ? `\n${bullets(icdLines)}` : ` ${icdLines[0] ?? "belum ada kandidat dari data yang ada."}`}`,
      primary.length ? diagnosisReferenceMarker : "",
      narrative(primary, [["Definisi", "definisi"], ["Gejala khas", "gejala"], ["Kriteria diagnosis", "diagnosis"]]),
    ])],
    [diagnosisSectionTitles[5], join([
      `**Keputusan: berdasarkan hasil anamnesis, pemeriksaan fisik, dan skrining tanda bahaya.**${tests ? "" : " AADI belum mengusulkan pemeriksaan penunjang."}`,
      tests ? table(["Pemeriksaan", "Indikasi klinis", "Pertimbangan AADI"], actionsOf("test").map(a => [a.item, a.indication?.trim() || "Belum tersedia; tuliskan indikasi klinisnya", a.reason])) : "",
      bullets(["Pemeriksaan darah rutin tidak otomatis ditetapkan sebagai pemeriksaan wajib; tuliskan indikasi klinisnya.", ...pack.workup, "Dokumentasikan alasan pemeriksaan, hasil, dan implikasinya terhadap keputusan klinis."]),
      caseData?.facilityCapabilities.length ? `**Kemampuan fasilitas:** ${caseData.facilityCapabilities.join(", ")}` : "",
    ])],
    [diagnosisSectionTitles[6], join([
      regimen ? "**Usulan terapi dari AADI:**" : primary.length ? "**Terapi referensi Oracle:**" : "",
      gate?.therapyRemoved ? join([`Terapi tidak ditampilkan: ${gate.reason}`, regimen || narrative(primary, [["Terapi", "terapi"]])]) : regimen || narrative(primary, [["Terapi", "terapi"]]) || "Belum ada data terapi untuk diagnosis ini.",
      `**Catatan terapi draf awal:** ${therapy ? `${therapy.regimen.map(r => unstrength(r.drug)).join(", ")} tercantum sebagai usulan. ` : ""}Dosis individual, interval, batas harian, interaksi obat, dan kontraindikasi perlu diverifikasi sebelum dijadikan instruksi pengobatan. Kutipan dosis tunggal tidak memverifikasi keseluruhan regimen.`,
      table(["Komponen", "Dokumentasi"], [["Penanganan awal", "Ditentukan berdasarkan kondisi pasien dan hasil skrining kegawatan"], ["Terapi farmakologis", "Nama obat, indikasi, dosis, rute, interval, durasi, dan batas dosis"], ["Pemeriksaan keamanan", "Usia/berat badan, alergi, fungsi hati/ginjal, kehamilan, obat penyerta"], ["Interaksi dan kontraindikasi", "Cantumkan sumber verifikasi dan relevansinya pada pasien"], ["Evaluasi respons", "Skala keluhan, fungsi, efek samping, dan waktu evaluasi ulang"]]),
      regimen && primary.length ? diagnosisReferenceMarker : "",
      regimen ? field("Terapi referensi", narrative(primary, [["Terapi", "terapi"]])) : "",
    ])],
    [diagnosisSectionTitles[7], join([
      bullets(educationLines(result, caseData)),
      narrative(primary, [["Segera kembali atau dirujuk bila", "rujukan"]]),
    ])],
    [diagnosisSectionTitles[8], join([
      table(["Sumber", "Penggunaan", "Status"], [
        [links.cg150, `Asesmen nyeri kepala dan tanda bahaya${headacheUse}`, "Rujukan tetap laporan"],
        [links.ng228, `Kecurigaan perdarahan subaraknoid dan rujukan${headacheUse}`, "Rujukan tetap laporan"],
        [links.ichd3, `Klasifikasi dan karakteristik nyeri kepala${headacheUse}`, "Rujukan tetap laporan"],
        [`Kutipan pedoman Oracle, bila ada (di "Referensi dan jejak analisis")`, "Bahan pendukung dari draf awal", "Dokumen lengkap belum diperiksa"],
        ["Database penyakit Oracle", "Definisi, kriteria, terapi, dan rujukan kandidat", references.length ? `${references.length} catatan cocok dengan kode hasil analisis` : "Tidak ada catatan yang cocok"],
        [`${therapyCheckTitle} (Oracle)`, "Dosis dan indikasi usulan terapi", gateStatus],
      ]),
      // Gaffer's wording, 2026-10-20; it replaces the audit note and the reviewer block.
      "Penelusuran referensi dan penalaran diagnostik disusun secara sistematis dengan mengintegrasikan bukti ilmiah, pedoman praktik klinis, dan temuan pasien. Alur analisis mencakup identifikasi tanda bahaya, evaluasi diagnosis banding, serta penilaian kesesuaian pemeriksaan dan terapi untuk mendukung pengambilan keputusan klinis yang terarah dan dapat ditelusuri.",
      diagnosisReferenceMarker,
      field("Kandidat lain", narrative(others, [["Definisi", "definisi"], ["Gejala khas", "gejala"], ["Kriteria diagnosis", "diagnosis"], ["Terapi", "terapi"], ["Rujukan", "rujukan"]])),
      references.map(d => `- ${d.nama} (${d.kode}) · kode hasil analisis: ${[...listedCodes].filter(code => referenceIncludes(d.kode, code)).join(", ")} · ${theOracleSource.file} record ${d.id}`).join("\n"),
      `SHA-256 sumber: ${theOracleSource.hash}`,
      field("Bidang belum terisi", list(result.unfilled.map(u => `${u.field}: ${u.reason}`))),
      field("Jejak analisis", `Trace: ${traceId}\nWaktu: ${createdAt}\nBiaya (USD): ${result.meta.costUsd ?? "-"}`),
    ])],
  ];
  const gateText = gate?.therapyRemoved ? `Terapi tidak ditampilkan: ${gate.reason}` : "";
  // On the therapy line itself, so it goes along when the doctor copies the therapy.
  const cautions = [...new Set(warned.flatMap(warning => warning ?? []))];
  const therapyLine = therapy && !gate?.therapyRemoved ? `${therapy.regimen.map(r => regimenLine(r, false)).join("; ")} — untuk ${named(therapy.forDiagnosis)}${cautions.length ? `. Peringatan: ${cautions.join(" ")}` : ""}` : "";
  const checks = [...actionsOf("test").slice(0, 2), ...actionsOf("exam").slice(0, 2)].map(a => a.item);
  const summary: [string, string] = [doctorSummaryTitle, [
    `**Perlu disaring segera:** ${result.differential.cannotMiss.length ? `${result.differential.cannotMiss.map(named).join("; ")}. ` : ""}Status tanda bahaya: belum dinilai (bagian 2).`,
    `**Diagnosis kerja (kandidat):** ${candidates || "belum dapat ditetapkan dari data yang ada."}`,
    `**Periksa:** ${checks.length ? checks.join("; ") : "lihat bagian 3 dan 4."}`,
    `**Terapi usulan:** ${gateText || therapyLine || "lihat bagian 7."}`,
    `**Rujuk:** ${disposition || "belum dinilai."}`,
  ].join("\n\n")];
  // The doctor's summary comes first, then the mode's focus; every part keeps its number.
  const ordered = focus === "workup" ? [parts[5], ...parts.filter((_, i) => i !== 5)] : focus === "refer" ? [referral, ...parts] : focus === "icd10" ? [coding, ...parts] : parts;
  return [reportTitle, "**Analisis AADI (Augmented Artificial Intelligence Diagnosis Integration)**", ...(listedCodes.size ? [] : ["Belum ada kandidat diagnosis dari keluhan ini. Tambahkan anamnesis atau pemeriksaan untuk analisis yang lebih tajam."]), [summary, ...ordered].map(([title, body]) => `## ${title}\n\n${body}`).join("\n\n---\n\n")].join("\n\n");
}
