import { parseStoredSource, readAadiSource, readStoredCase } from "./stored-source";
import { validPipeline, type AadiResult, type AadiAnalysis, type AadiTherapy } from "./contract";
import type { CaseState } from "./types";
import { addCatalogueRecords, catalogueMeta, theOracleSource, validDisease } from "../theoracle";
import { newId, type Message } from "../workspace";
import type { ModeId } from "../drafts";
import { freshReview, type ReviewItem } from "../workflow";
import { validTheOracleGrounding, type TheOracleGroundingBundle } from "../theoracle-grounding-types";
import { applyTherapyGate, gateEvidence, doseAmount, shownEntries, unstrength, validGate, type GateDrug, type GateStatus } from "../theoracle-evidence-gate";
import { aadiDraft, aadiFocus, capital, regimenLine, reportTitle, therapyCheckTitle } from "./report-format";

export { caseHistory, doctorSummary, pcareCopies, referralPrompt, summaryCopies, type PcareCopy } from "./clipboard-format";
export {
  aadiDraft, aadiFocus, diagnosisFieldLabels, diagnosisReferenceMarker, diagnosisSectionTitles,
  differentialStatus, dispositionText, doctorSummaryTitle, educationLines, icd10SectionTitle,
  legacyDiagnosisSectionTitles, referralSectionTitle, regimenLine, reportTitle, symptomQuestions,
  therapyCheckTitle, vitalLabels, type AadiFocus,
} from "./report-format";

const gateLine: Record<GateStatus, string> = { verified: "dosis terverifikasi", doseRemoved: "dosis tidak ditemukan di Oracle, cek pedoman", removed: "tidak ditampilkan, indikasi tidak terverifikasi di Oracle" };
const passages = (bundle: TheOracleGroundingBundle) => bundle.evidence.map(item => `- ${item.source.title} [${item.evidenceId}] · kemiripan ${item.similarity}\n  ${item.text}`).join("\n\n");

type CheckedDrug = { name: string; status: GateStatus; evidenceIds: string[] };
const sameText = (a: string, b: string) => a.replace(/\s+/g, "").toLowerCase() === b.replace(/\s+/g, "").toLowerCase();
// The row's name and amount, without the frequency, route, duration and note, which the gate does not check for every drug.
const rowAmount = (row: AadiTherapy["regimen"][number]) => { const amount = doseAmount(row.dose); return amount ? regimenLine({ drug: row.drug, dose: amount.replace(/(\d)\s*([a-zµμ%])/gi, "$1 $2"), route: "", duration: "", note: "" }) : row.drug; };
// A verified line names the drug as its therapy row shows it. The drafted name stands only where it differs from the row's in spacing or in
// leaving the strength out: the gate verifies what the row shows, not a strength ("999 mg" for 40 mg) or component only the draft carried.
// A drug listed twice gets its amount too, so the reader sees which row was verified, and the whole row only where two verified rows share
// that amount; its withheld rows stay generic.
const checkedDrugs = (drugs: GateDrug[], regimen: AadiTherapy["regimen"]): CheckedDrug[] => {
  const amounts = shownEntries(drugs, regimen).map(e => ({ ...e, amount: e.status === "verified" && e.row ? rowAmount(e.row) : "" }));
  return amounts.map(({ entry, row, status, repeated, amount }) => {
    const name = status !== "verified" || !row ? unstrength(entry.drug)
      : repeated ? amounts.filter(other => sameText(other.amount, amount)).length > 1 ? regimenLine(row) : amount
      : [row.drug, unstrength(row.drug)].some(shown => sameText(entry.drug, shown)) ? entry.drug : row.drug;
    return { name, status, evidenceIds: entry.evidenceIds };
  });
};

/** The guideline passages and the dose check list. `regimen` is the gated one the therapy section shows; without it no drug is listed as verified. */
export function theOracleCitations(grounding: unknown, therapyGrounding?: unknown, gate?: unknown, catalogueGrounding?: unknown, regimen: AadiTherapy["regimen"] = []): string {
  return citations(grounding, therapyGrounding, gate, catalogueGrounding, drugs => checkedDrugs(drugs, regimen));
}

/** The same text as written before 2026-12-25, when a verified line carried the drafted name. Only to recognise a saved answer that nobody edited; never shown. */
export function earlierTheOracleCitations(grounding: unknown, therapyGrounding?: unknown, gate?: unknown, catalogueGrounding?: unknown): string {
  return citations(grounding, therapyGrounding, gate, catalogueGrounding, drugs => drugs.map(d => ({ name: d.status === "verified" ? d.drug : unstrength(d.drug), status: d.status, evidenceIds: d.evidenceIds })));
}

function citations(grounding: unknown, therapyGrounding: unknown, gate: unknown, catalogueGrounding: unknown, checked: (drugs: GateDrug[]) => CheckedDrug[]): string {
  if (!validTheOracleGrounding(grounding)) return "";
  const therapy = validTheOracleGrounding(therapyGrounding) ? "\n\nReferensi terapi (dicari memakai diagnosis):\n\n" + passages(therapyGrounding) : "";
  const doses = validTheOracleGrounding(catalogueGrounding) ? "\n\nReferensi dosis (dari katalog diagnosis kerja):\n\n" + passages(catalogueGrounding) : "";
  // A verified dose names the guideline it matched; the evidence IDs stay in the stored source.
  const evidence = [grounding, therapyGrounding, catalogueGrounding].filter(validTheOracleGrounding).flatMap(bundle => bundle.evidence);
  const sources = (ids: string[]) => [...new Set(evidence.filter(item => ids.includes(item.evidenceId)).map(item => readableSource(item.source.title)))].join(", ");
  const verification = validGate(gate) ? `\n\n### ${therapyCheckTitle}\n\n` + [gate.reason, ...checked(gate.drugs).map(d => `- ${capital(d.name)}: ${gateLine[d.status]}${d.status === "verified" && sources(d.evidenceIds) ? ` (${sources(d.evidenceIds)})` : ""}`)].filter(Boolean).join("\n") : "";
  // Appended to part 9, which always comes last and ends after the marker, so both sit in its
  // "Referensi dan jejak analisis" fold rather than in parts of their own (Gaffer, 2026-10-20).
  return `\n\n### ${theOracleReferencesTitle}\n\nReferensi yang dipilih sebelum analisis:\n\n` + passages(grounding) + therapy + doses + verification;
}

// The fold text split around the guideline passages, which show as compact titles; null when it has none.
export function splitQuotes(text: string): [string, string, string] | null {
  const start = text.search(new RegExp(`^### ${theOracleReferencesTitle}$`, "m"));
  if (start < 0) return null;
  const body = text.indexOf("\n", start) + 1, end = text.indexOf(`\n\n### ${therapyCheckTitle}\n`, body);
  return [text.slice(0, body), text.slice(body, end < 0 ? undefined : end), end < 0 ? "" : text.slice(end)];
}

// Plain names for the two folds after the report (Gaffer, 2026-10-20: "carikan terms lain").
export const theOracleReferencesTitle = "Kutipan pedoman";
// Answers edited before 2026-10-20 keep the passages as a part of their own under this title.
export const legacyTheOracleReferencesTitle = "Referensi TheOracle";
// "infeksi-dengue-pada-dewasa.md" reads as "Infeksi dengue pada dewasa".
export const readableSource = (file: string) => { const name = file.replace(/\.(md|pdf)$/i, "").replace(/[-_]+/g, " ").trim(); return name.charAt(0).toUpperCase() + name.slice(1); };
export interface TheOracleReferenceItem { id: string; title: string; similarity: string; text: string }
// The passages of the "Kutipan pedoman" section, diagnosis then therapy, each passage once; the document text stays as written.
export function theOracleReferenceItems(body: string): TheOracleReferenceItem[] {
  const items = [...body.matchAll(/^- (.+) \[([^\]\n]+)\] · kemiripan ([\d.]+)\r?\n {2}(.*)$/gm)].map(([, title, id, similarity, text]) => ({ id, title, similarity, text: text.trim() }));
  return items.filter((item, index) => items.findIndex(other => other.id === item.id) === index);
}

export function theOracleSourceLinks(message: Pick<Message, "sourceText">) {
  try {
    const source = parseStoredSource(message.sourceText);
    if (!source || !validTheOracleGrounding(source.grounding)) return [];
    const bundles = [source.grounding, source.therapyGrounding, source.catalogueGrounding].filter(validTheOracleGrounding);
    // Diagnosis and therapy retrieval can return the same passage; it is listed once.
    const links = bundles.flatMap(bundle => bundle.evidence.map(item => ({ id: item.evidenceId, label: item.source.title, text: item.text })));
    return links.filter((link, index) => links.findIndex(other => other.id === link.id) === index);
  } catch { return []; }
}

export function hasAadiSource(message: Pick<Message, "sourceText">): boolean {
  return readAadiSource(message.sourceText) !== null;
}

/** The trace id of a stored AADI answer, edited or not, so a report can name the analysis; null for anything else. */
export function aadiTraceId(message: Pick<Message, "sourceText">): string | null {
  const traceId = readAadiSource(message.sourceText)?.traceId;
  return typeof traceId === "string" && traceId ? traceId : null;
}

// The clinician sees the case as entered, with trace and time; engine metadata stays in the stored source.
export function sourceForDisplay(message: Pick<Message, "sourceText">): string | undefined {
  const source = readAadiSource(message.sourceText);
  if (!source) return message.sourceText;
  return JSON.stringify({ case: source.case, traceId: source.traceId, createdAt: source.createdAt, ...(validTheOracleGrounding(source.grounding) ? { grounding: source.grounding } : {}), ...(validTheOracleGrounding(source.therapyGrounding) ? { therapyGrounding: source.therapyGrounding } : {}), ...(validTheOracleGrounding(source.catalogueGrounding) ? { catalogueGrounding: source.catalogueGrounding } : {}) }, null, 2);
}

// The case and result stored with an AADI answer; a local draft or an unreadable source has none.
/** The stages the gateway recorded for a stored answer; `[]` for a legacy answer or one without a trace. */
export function pipelineTrace(message: Pick<Message, "sourceText">): { stage: string; ms: number; ok: boolean }[] {
  const pipeline = parseStoredSource(message.sourceText)?.pipeline;
  return validPipeline(pipeline) ? pipeline.stages.map(({ stage, ms, ok }) => ({ stage, ms, ok })) : [];
}

export function storedCase(message: Pick<Message, "sourceText">): { data: CaseState; result: AadiResult } | null {
  return readStoredCase(readAadiSource(message.sourceText));
}
export const actionVerb = { question: "Tanyakan", exam: "Periksa", test: "Pemeriksaan penunjang" } as const;
// Each engine action stays a single suggestion, including when the item spans multiple lines.
export const taskSuggestionsFrom = (result: AadiResult): string[] => result.nextBestActions.map(action => `${actionVerb[action.kind]}: ${action.item.trim()}`);

type ContentSource = Pick<Message, "content" | "originalContent" | "sourceText"> & Partial<Pick<Message, "mode">>;
// Every render asks for each card's view; parsing the source and re-running the gate once per unchanged message is enough.
const derived = new WeakMap<ContentSource, { content: string; originalContent?: string; sourceText?: string; mode?: string; view: string }>();

export function diagnosisContent(message: ContentSource): string {
  const hit = derived.get(message);
  if (hit && hit.content === message.content && hit.originalContent === message.originalContent && hit.sourceText === message.sourceText && hit.mode === message.mode) return hit.view;
  const view = deriveContent(message);
  derived.set(message, { content: message.content, originalContent: message.originalContent, sourceText: message.sourceText, mode: message.mode, view });
  return view;
}

function deriveContent(message: ContentSource): string {
  // Untouched analysis drafts always show in the current format; edited drafts stay as written.
  if (message.content !== message.originalContent || ![`${reportTitle}\n`, "# Analisis kasus\n"].some(title => message.content.startsWith(title))) return message.content;
  try {
    const source = readAadiSource(message.sourceText);
    const analysis = readStoredCase(source);
    if (!source || !analysis || typeof source.traceId !== "string" || typeof source.createdAt !== "string") return message.content;
    const { grounding, therapyGrounding, catalogueGrounding } = source;
    const stored = validGate(source.evidenceGate) ? source.evidenceGate : undefined;
    if (Array.isArray(source.catalogue)) addCatalogueRecords(source.catalogue.filter(validDisease));
    // Saved therapy is gated again with the current gate against its stored bundle, as the gateway does: a draft saved before
    // the gate holds the model's doses unchecked, and an earlier gate may have verified a dose a later one rejects.
    const { result, gate } = applyTherapyGate(analysis.result, gateEvidence(therapyGrounding, grounding, catalogueGrounding), stored, analysis.data.demographics.ageYears, analysis.data.demographics.weightKg);
    return aadiDraft(result, source.traceId, source.createdAt, analysis.data, message.mode ? aadiFocus(message.mode) : undefined, gate) + theOracleCitations(grounding, therapyGrounding, gate, catalogueGrounding, result.therapy?.regimen);
  } catch { return message.content; }
}

export function aadiMessage(analysis: AadiAnalysis, reviewDefaults?: ReviewItem[], mode: ModeId = "ddx"): Message {
  const content = aadiDraft(analysis.result, analysis.traceId, analysis.createdAt, analysis.case, aadiFocus(mode), analysis.evidenceGate) + theOracleCitations(analysis.grounding, analysis.therapyGrounding, analysis.evidenceGate, analysis.catalogueGrounding, analysis.result.therapy?.regimen);
  return { id: newId(), role: "assistant", mode, content, originalContent: content, createdAt: analysis.createdAt, reviewStatus: "draft", reviewItems: freshReview(reviewDefaults), sourceText: JSON.stringify({ kind: "AADI", contractVersion: "1", ...analysis, theOracleSource: { ...theOracleSource, version: catalogueMeta()?.version, declaredCategories: catalogueMeta()?.declaredCategories }, review: "belum ditinjau" }) };
}
