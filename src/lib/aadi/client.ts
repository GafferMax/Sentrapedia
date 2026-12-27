import { validCase, validPipeline, validResult, type AadiAnalysis } from "./contract";
import type { CaseState } from "./types";
import { validTheOracleGrounding } from "../theoracle-grounding-types";
import { applyTherapyGate, gateEvidence, validGate } from "../theoracle-evidence-gate";
import { addCatalogueRecords, validDisease } from "../theoracle";
import { ensureCatalogueIndex } from "../theoracle-client";
import { readAnalysisStream, stageStreamType, type StageEvent } from "./stage-stream";

/** A failed analysis request; `code` is the gateway's error code when the server sent one. */
export class AadiRequestError extends Error {
  constructor(message: string, readonly code?: string) {
    super(message);
  }
}

// How often the browser asks for its place in line while the analysis request is waiting.
export const QUEUE_POLL_MS = 2000;

/** onQueuePosition receives the caller's place while the request waits: 1 is first in line, 0 means it is running.
 *  onStage receives each pipeline stage as the gateway reports it (stage-stream.ts); a gateway that answers with plain
 *  JSON simply reports none. Either way the answer is validated and gated the same way below. */
export async function requestAadiAnalysis(caseData: CaseState, options: { signal?: AbortSignal; fetchFn?: typeof fetch; onQueuePosition?: (position: number) => void; onStage?: (event: StageEvent) => void } = {}): Promise<AadiAnalysis> {
  if (!validCase(caseData)) throw new Error("Keluhan atau konteks tidak valid atau terlalu panjang.");
  options.signal?.throwIfAborted();
  const snapshot = structuredClone(caseData);
  let status: number;
  let data: unknown;
  const fetchFn = options.fetchFn ?? fetch;
  // The place is informational: a failed or late reading is dropped and never fails the analysis.
  let waiting = true;
  const onPlace = options.onQueuePosition;
  const poll = onPlace ? setInterval(() => {
    void fetchFn("/api/aadi/queue", { cache: "no-store", signal: options.signal }).then(async place => (place.ok ? await place.json() as unknown : null)).then(body => {
      if (waiting && body && typeof body === "object" && "position" in body && typeof body.position === "number" && Number.isInteger(body.position) && body.position >= 0) onPlace(body.position);
    }).catch(() => undefined);
  }, QUEUE_POLL_MS) : undefined;
  const onStage = options.onStage;
  try {
    const response = await fetchFn("/api/aadi", { method: "POST", headers: { "Content-Type": "application/json", ...(onStage ? { Accept: `${stageStreamType}, application/json` } : {}) }, body: JSON.stringify({ case: snapshot }), signal: options.signal });
    if (onStage && response.headers.get("content-type")?.startsWith(stageStreamType)) {
      const final = await readAnalysisStream(response, event => { if (!options.signal?.aborted) onStage(event); });
      status = final.status; data = final.body;
    } else { status = response.status; data = await response.json(); }
  } catch (error) {
    // A cancel stays a cancel; a lost connection or unreadable body gets the same wording as the server's 502.
    if (options.signal?.aborted) throw error;
    throw new Error("Layanan analisis tidak dapat dihubungi atau respons tidak dapat dibaca.");
  } finally { waiting = false; clearInterval(poll); }
  options.signal?.throwIfAborted();
  if (status < 200 || status > 299) {
    const error = data && typeof data === "object" && "error" in data && data.error && typeof data.error === "object" ? data.error : {};
    const message = "message" in error && typeof error.message === "string" ? error.message : "Analisis belum tersedia. Keluhan tetap tersedia.";
    throw new AadiRequestError(message, "code" in error && typeof error.code === "string" ? error.code : undefined);
  }
  if (!data || typeof data !== "object" || !("result" in data) || !validResult(data.result) || data.result.status !== "ok" || !("traceId" in data) || typeof data.traceId !== "string" || !("createdAt" in data) || typeof data.createdAt !== "string" || !Number.isFinite(Date.parse(data.createdAt))) throw new Error("Respons analisis tidak dapat diverifikasi.");
  if (!("grounding" in data) || !validTheOracleGrounding(data.grounding)) throw new Error("Respons analisis tidak dapat diverifikasi.");
  const therapyGrounding = "therapyGrounding" in data ? data.therapyGrounding : undefined;
  if (therapyGrounding !== undefined && !validTheOracleGrounding(therapyGrounding)) throw new Error("Respons analisis tidak dapat diverifikasi.");
  const catalogueGrounding = "catalogueGrounding" in data ? data.catalogueGrounding : undefined;
  if (catalogueGrounding !== undefined && !validTheOracleGrounding(catalogueGrounding)) throw new Error("Respons analisis tidak dapat diverifikasi.");
  const evidenceGate = "evidenceGate" in data ? data.evidenceGate : undefined;
  if (evidenceGate !== undefined && !validGate(evidenceGate)) throw new Error("Respons analisis tidak dapat diverifikasi.");
  // The pipeline trace is optional and informational: a malformed one is dropped, never an error.
  const pipeline = "pipeline" in data && validPipeline(data.pipeline) ? data.pipeline : undefined;
  // The catalogue records the server attached for this result's codes; the gate below needs the catalogue index.
  const catalogue = "catalogue" in data ? data.catalogue : [];
  if (!Array.isArray(catalogue) || catalogue.length > 100 || !catalogue.every(validDisease)) throw new Error("Respons analisis tidak dapat diverifikasi.");
  addCatalogueRecords(catalogue);
  await ensureCatalogueIndex(fetchFn);
  // Therapy is re-checked with the one strict rule, also when the server sent a report, so no unchecked dose reaches a draft.
  const { result, gate } = applyTherapyGate(data.result, gateEvidence(therapyGrounding, data.grounding, catalogueGrounding), evidenceGate, snapshot.demographics.ageYears, snapshot.demographics.weightKg);
  return { case: snapshot, result, traceId: data.traceId, createdAt: data.createdAt, grounding: data.grounding, ...(therapyGrounding ? { therapyGrounding } : {}), ...(catalogueGrounding ? { catalogueGrounding } : {}), ...(gate ? { evidenceGate: gate } : {}), ...(pipeline ? { pipeline } : {}), ...(catalogue.length ? { catalogue } : {}) };
}
