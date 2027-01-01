import { boundedBody, createEnginePost, ServiceFailure } from "./gateway-transport";
import { containsIdentity, validCase, validResult, type AadiResult } from "./contract";
import { applyTherapyGate, catalogEntries, catalogueGrounding, gateEvidence, type EvidenceGateReport } from "../theoracle-evidence-gate";
import { recordsForCodes, type Disease } from "../theoracle";
import { aadiServiceVersion } from "./model-profile";
import { THEORACLE_GROUNDING_CAPABILITY, TheOracleGroundingError, validTheOracleGrounding, type TheOracleGroundingBundle } from "../theoracle-grounding-types";
import type { CaseState } from "./types";
import type { AnalysisQueue, QueueRefusal } from "./queue";
import type { AnalysisLimits } from "./limits";
import { isAnalysisStage, type StageEvent } from "./stage-stream";

type Options = { queue?: AnalysisQueue; limits?: AnalysisLimits; fetchFn?: typeof fetch; baseUrl?: string; token?: string; timeoutMs?: number; model?: string; maxCostUsd?: number; retrieveGrounding?: (caseData: CaseState) => Promise<TheOracleGroundingBundle>; retrieveTherapyGrounding?: (caseData: CaseState, diagnosis: { icd10: string; label: string }) => Promise<TheOracleGroundingBundle>; retrieveCatalogueGrounding?: (titles: readonly string[], caseData: CaseState, diagnosis: { icd10: string; label: string }) => Promise<TheOracleGroundingBundle>; targetedTherapy?: boolean; retrievalTimeoutMs?: number; publicOrigin?: string; maxConcurrent?: number; log?: (entry: StageLog) => void; catalogue?: () => readonly Disease[] };
export interface StageLog { traceId: string; stage: string; ms: number; ok: boolean; code?: string }
// Targeted retrieval limit: a cold start loads the index and hashes the model files (measured 2.5-3 s).
const RETRIEVAL_TIMEOUT_MS = 15000;
// The therapy step ends this long before the overall timer, so a slow therapy loses only the therapy, not the diagnosis.
const THERAPY_RESERVE_MS = 1000;
// Overall request limit when the caller passes none; /api/aadi always passes the profile-derived limit (model-profile.ts).
const DEFAULT_TIMEOUT_MS = 20000;
// One health probe of the engine; health never triggers inference.
const HEALTH_TIMEOUT_MS = 2500;
const reply = (body: unknown, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
const failure = (code: string, message: string, status: number) => reply({ error: { code, message } }, status);
// The engine's per-minute limit (429) reaches the caller as 429 with its Retry-After, so a client can wait and resend.
const rateLimited = (seconds: number) => Response.json({ error: { code: "RATE_LIMITED", message: `Layanan sedang sibuk, coba lagi dalam ${seconds} detik.` } }, { status: 429, headers: { "Cache-Control": "no-store", "Retry-After": String(seconds) } });
// A place in line that was not granted (queue.ts). A full or stalled line is the same "busy" the caller already knows.
const queueRefusals: Record<QueueRefusal, [string, string, number]> = {
  USER_BUSY: ["USER_BUSY", "Analisis Anda sebelumnya masih berjalan. Tunggu sampai selesai sebelum mengirim kasus berikutnya.", 429],
  QUEUE_FULL: ["BUSY", "Antrean analisis sedang penuh. Coba kembali sebentar lagi.", 429],
  QUEUE_TIMEOUT: ["BUSY", "Antrean analisis belum bergerak. Coba kembali sebentar lagi.", 429],
  ABORTED: ["ABORTED", "Analisis dibatalkan.", 499],
};
// Inspect field values separately so JSON syntax does not hide or create identifier patterns.
function caseContainsIdentity(value: unknown): boolean {
  if (typeof value === "string" || typeof value === "number") return containsIdentity(String(value));
  return value !== null && typeof value === "object" && Object.values(value).some(caseContainsIdentity);
}
export function createAadiGateway(options: Options = {}) {
  const fetchFn = options.fetchFn ?? fetch;
  const token = options.token?.trim() ?? "";
  const selectedModel = options.model;
  const maxCostUsd = options.maxCostUsd ?? 0.1;
  const profileMatches = (version: unknown) => !!selectedModel && aadiServiceVersion(version, selectedModel);
  let base = "";
  try { const url = new URL(options.baseUrl ?? "http://127.0.0.1:8787"); if (url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) && !url.username && !url.password && !url.search && !url.hash && url.pathname === "/") base = url.origin; } catch { /* Invalid configuration stays unavailable. */ }
  // Closed beta (Gaffer, 2026-10-19): one public https origin behind a reverse proxy (Caddy since 2026-12-09), and a few analyses at
  // once for 10-20 invited clinicians. Unset or invalid, the gateway stays local-only and runs one analysis at a time.
  let publicOrigin = ""; try { const url = new URL(options.publicOrigin ?? ""); if (url.protocol === "https:" && !url.username && !url.password && url.pathname === "/" && !url.search && !url.hash) publicOrigin = url.origin; } catch { /* Invalid configuration stays local-only. */ }
  const maxConcurrent = Number.isInteger(options.maxConcurrent) && (options.maxConcurrent ?? 0) >= 1 && (options.maxConcurrent ?? 0) <= 8 ? options.maxConcurrent as number : 1;
  const postService = createEnginePost(fetchFn, base, token);
  let running = 0;
  async function serviceHealth(signal: AbortSignal) {
    const response = await fetchFn(`${base}/healthz`, { cache: "no-store", signal, redirect: "error" });
    const body: unknown = JSON.parse(await boundedBody(response, 4096));
    const reachable = response.ok && !!body && typeof body === "object" && "status" in body && body.status === "ok" && "contractVersion" in body && body.contractVersion === "1";
    const modelReady = reachable && (!selectedModel || (!!body && typeof body === "object" && "version" in body && profileMatches(body.version)));
    const capabilities: unknown[] = reachable && !!body && typeof body === "object" && "capabilities" in body && Array.isArray(body.capabilities) ? body.capabilities : [];
    const groundingReady = capabilities.includes(THEORACLE_GROUNDING_CAPABILITY);
    const targetedReady = groundingReady && capabilities.includes("theoracle-targeted-therapy-v1");
    return { reachable, modelReady, groundingReady, targetedReady };
  }
  return {
    async health(): Promise<Response> {
      let status = { reachable: false, modelReady: false, groundingReady: false, targetedReady: false };
      if (base) try { status = await serviceHealth(AbortSignal.timeout(HEALTH_TIMEOUT_MS)); } catch { /* Health never triggers inference. */ }
      return reply({ reachable: status.reachable, modelReady: status.modelReady, groundingReady: status.groundingReady, configured: !!base && !!token, model: selectedModel ?? null, maxCostUsd: selectedModel ? maxCostUsd : null });
    },
    // principal is the verified session's id (src/app/api/aadi/route.ts), never a value from the request body.
    // onStage hears each pipeline stage start and end (stage-stream.ts); the reply is the same with or without it.
    async step(request: Request, principal?: string, onStage?: (event: StageEvent) => void): Promise<Response> {
      const origin = request.headers.get("origin");
      if (publicOrigin && origin === publicOrigin) {
        // The browser's Origin is the guard here; Host is the public name, or loopback when a proxy rewrites it.
        let hostOk = false; try { const host = new URL(`https://${request.headers.get("host") ?? ""}`); hostOk = host.host === new URL(publicOrigin).host || ["localhost", "127.0.0.1", "[::1]"].includes(host.hostname); } catch { /* A missing or invalid Host is refused. */ }
        if (!hostOk) return failure("ORIGIN", "Permintaan harus berasal dari workspace ini.", 403);
      } else {
        const caller = new URL(request.url);
        let expectedOrigin = caller.origin;
        try {
          const host = request.headers.get("host");
          if (host) {
            const publicUrl = new URL(`${caller.protocol}//${host}`);
            if (!["localhost", "127.0.0.1", "[::1]"].includes(publicUrl.hostname) || publicUrl.port !== caller.port || publicUrl.username || publicUrl.password || publicUrl.pathname !== "/" || publicUrl.search || publicUrl.hash) throw new Error("host");
            expectedOrigin = publicUrl.origin;
          }
        } catch { return failure("ORIGIN", "Alamat workspace lokal tidak valid.", 403); }
        if (!["localhost", "127.0.0.1", "[::1]"].includes(caller.hostname) || request.headers.get("origin") !== expectedOrigin) return failure("ORIGIN", "Permintaan harus berasal dari workspace lokal ini.", 403);
      }
      let payload: unknown;
      try { payload = JSON.parse(await boundedBody(request, 32768)); } catch { return failure("INPUT", "Input tidak valid atau terlalu panjang.", 400); }
      if (!payload || typeof payload !== "object" || !("case" in payload) || Object.keys(payload).some(k => k !== "case") || !validCase(payload.case)) return failure("INPUT", "Lengkapi kasus terstruktur.", 400);
      const caseData = payload.case;
      if (caseContainsIdentity(caseData)) return failure("PII_DETECTED", "Hapus pola identitas pasien dari keluhan, catatan, dan konteks sebelum mengirim. Gunakan kode kasus tanpa nama, nomor identitas, kontak, atau alamat.", 400);
      if (!base || !token) return failure("NOT_CONFIGURED", "Layanan analisis belum tersambung. Pertanyaan Anda tetap tersimpan; coba lagi nanti atau hubungi pengelola workspace.", 503);
      // With a queue the caller waits for a slot and can read their place (GET /api/aadi/queue); without one the
      // gateway keeps its one-at-a-time refusal. The quota and the budget are charged only once a slot is held, so
      // a place given up in line costs the person nothing. The request timer below starts after both.
      let release: (() => void) | undefined;
      if (options.queue) {
        const place = await options.queue.enter(principal, request.signal);
        if (!place.ok) return failure(...queueRefusals[place.code]);
        release = place.release;
      } else if (running >= maxConcurrent) return failure("BUSY", "Analisis lain masih berjalan. Coba kembali setelah selesai.", 429);
      if (request.signal.aborted) { release?.(); return failure("ABORTED", "Analisis dibatalkan.", 499); }
      let settle: ((spentUsd: number, completed: boolean) => Promise<void>) | undefined;
      if (options.limits) {
        const admission = await options.limits.admit(principal);
        if (!admission.ok) { release?.(); return failure(admission.code, admission.message, admission.status); }
        settle = admission.settle;
      }
      // What the engine reported as spent so far, and whether an answer went out: the two facts settle needs.
      // unmergedTherapyUsd is the cost of a therapy step whose answer was not used: it is on no result's cost line,
      // but the money was spent. unansweredUsd is the cap of a step this request stopped waiting for (cancel or time
      // limit): the engine never reports its cost, and its own ledger books up to that cap.
      let spentUsd = 0; let unmergedTherapyUsd = 0; let unansweredUsd = 0; let completed = false;
      const paidStep = async (path: string, body: unknown, signal: AbortSignal): Promise<unknown> => {
        unansweredUsd += maxCostUsd;
        let answered = true;
        try { return await postService(path, body, signal); }
        catch (error) { answered = !signal.aborted; throw error; }
        finally { if (answered) unansweredUsd -= maxCostUsd; }
      };
      running++;
      const controller = new AbortController(); let timedOut = false;
      const cancel = () => controller.abort(); request.signal.addEventListener("abort", cancel, { once: true });
      const deadline = performance.now() + (options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
      const timer = setTimeout(() => { timedOut = true; controller.abort(); }, options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
      const traceId = crypto.randomUUID(); const createdAt = new Date().toISOString();
      const stages: StageLog[] = [];
      const log = options.log ?? (entry => console.info(JSON.stringify({ event: "aadi.stage", ...entry })));
      const notify = (stage: string, state: StageEvent["state"]) => { if (onStage && isAnalysisStage(stage)) try { onStage({ stage, state }); } catch { /* progress never fails the analysis */ } };
      const record = (stage: string, started: number, ok: boolean, code?: string) => { const entry = { traceId, stage, ms: Math.round(performance.now() - started), ok, ...(code ? { code } : {}) }; stages.push(entry); log(entry); notify(stage, ok ? "done" : "failed"); };
      const timed = async <T>(stage: string, run: () => Promise<T>, limitMs?: number): Promise<T> => {
        const started = performance.now();
        notify(stage, "running");
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          const value = await (limitMs ? Promise.race([run(), new Promise<never>((_, fail) => { timer = setTimeout(() => fail(stage.startsWith("retrieve") ? new TheOracleGroundingError("THEORACLE_UNAVAILABLE", "Pencarian Oracle melewati batas waktu.") : new ServiceFailure("TIMEOUT")), limitMs); })]) : run());
          record(stage, started, true);
          return value;
        } catch (error) {
          record(stage, started, false, error instanceof TheOracleGroundingError ? error.code : error instanceof ServiceFailure ? error.code : timedOut ? "TIMEOUT" : controller.signal.aborted ? "ABORTED" : "ERROR");
          throw error;
        } finally { clearTimeout(timer); }
      };
      try {
        let targetedReady = false;
        if (selectedModel || options.retrieveGrounding) {
          const health = await serviceHealth(controller.signal);
          if (selectedModel && !health.modelReady) return failure("MODEL_REQUIRED", "Perencanaan dan asesmen harus memakai profil Gemini yang dipilih. Tidak ada analisis dijalankan.", 503);
          if (options.retrieveGrounding && !health.groundingReady) return failure("GROUNDING_REQUIRED", "Layanan analisis belum mendukung referensi Oracle. Muat ulang layanan setelah pembaruan.", 503);
          targetedReady = health.targetedReady;
        }
        const targeted = !!options.targetedTherapy && !!options.retrieveTherapyGrounding && targetedReady;
        if (options.targetedTherapy && !targeted) record("route", performance.now(), false, "TARGETED_UNAVAILABLE");
        const retrievalLimitMs = options.retrievalTimeoutMs ?? RETRIEVAL_TIMEOUT_MS;
        // The flag-off path keeps its original behaviour: no retrieval time limit beyond the overall request timer.
        const grounding = options.retrieveGrounding ? await timed("retrieve_dx", () => options.retrieveGrounding!(caseData), targeted ? retrievalLimitMs : undefined) : undefined;
        if (options.retrieveGrounding && !validTheOracleGrounding(grounding)) throw new TheOracleGroundingError("THEORACLE_UNAVAILABLE", "Referensi Oracle tidak dapat diverifikasi.");
        controller.signal.throwIfAborted();
        let result: unknown;
        try { result = await timed("aadi_dx", () => paidStep("/v1/diagnosis/step", { contractVersion: "1", traceId, case: caseData, ...(grounding ? { grounding } : {}), ...(targeted ? { omitTherapy: true } : {}) }, controller.signal)); }
        catch (error) { if (error instanceof ServiceFailure) return error.code === "RATE_LIMITED" ? rateLimited(error.retryAfter) : error.code === "INPUT" ? failure("INPUT", "Kasus dan referensi melebihi batas layanan.", 413) : error.code === "RESPONSE" ? failure("RESPONSE", "Respons layanan tidak dapat ditampilkan.", 502) : failure("SERVICE", "Layanan analisis menolak permintaan atau belum tersedia.", 502); throw error; }
        if (!validResult(result)) return failure("CONTRACT", "Respons layanan analisis tidak sesuai kontrak. Tidak ada hasil yang digunakan.", 502);
        // A refused or failed step still reports what it cost, and that is charged to the day.
        if (typeof result.meta.costUsd === "number" && Number.isFinite(result.meta.costUsd) && result.meta.costUsd > 0) spentUsd = result.meta.costUsd;
        if (selectedModel && (!profileMatches(result.meta.version) || result.meta.model !== `${selectedModel}+${selectedModel}` || typeof result.meta.costUsd !== "number" || !Number.isFinite(result.meta.costUsd) || result.meta.costUsd < 0 || !Number.isFinite(maxCostUsd) || maxCostUsd < 0 || result.meta.costUsd > maxCostUsd)) return failure("MODEL_RESPONSE", "Profil model atau biaya respons tidak sesuai batas yang dipilih. Hasil tidak digunakan.", 502);
        if (result.status !== "ok") {
          const reasons: Record<string, { status: number; message: string }> = {
            TIMEOUT: { status: 504, message: "Analisis melewati batas waktu layanan. Pertanyaan tetap tersedia; coba kembali beberapa saat lagi." },
            BUDGET_EXHAUSTED: { status: 429, message: "Batas biaya analisis harian tercapai. Analisis belum dijalankan." },
            STEP_BUDGET_EXCEEDED: { status: 429, message: "Analisis melampaui batas biaya per kasus. Tidak ada hasil yang disimpan." },
            PROVIDER_POLICY: { status: 503, message: "Layanan analisis belum tersedia dengan kebijakan privasi yang ditetapkan." },
            ICD10_UNAVAILABLE: { status: 503, message: "Daftar ICD-10 belum terpasang di server ini. Analisis tidak dijalankan." },
            API_ERRORS: { status: 503, message: "Layanan analisis dijeda sementara setelah beberapa kegagalan. Coba kembali beberapa saat lagi." },
            MODEL_ERROR: { status: 502, message: "Penyedia analisis sedang mengalami gangguan. Pertanyaan tetap tersedia." },
            PROVIDER_AUTH: { status: 503, message: "Kunci API ditolak, periksa GEMINI_API_KEY." },
            MODEL_OUTPUT_INVALID: { status: 502, message: "Hasil analisis tidak dapat diverifikasi. Tidak ada hasil yang disimpan." },
            CONTRACT_MISMATCH: { status: 502, message: "Format hasil analisis tidak sesuai. Tidak ada hasil yang disimpan." },
            // Refusals the engine repeats for the same input: the message says what to change, not to retry.
            PII_DETECTED: { status: 400, message: "Layanan analisis menemukan pola identitas. Hapus nama dengan sapaan (Ibu, Bapak, Tn., Ny.), nomor identitas, kontak dan alamat; tanpa perubahan, kasus ini akan ditolak lagi." },
            DATA_POLICY: { status: 503, message: "Kebijakan data layanan analisis belum sesuai untuk kasus klinis. Hubungi pengelola; tidak ada analisis dijalankan." },
            MODEL_NOT_ALLOWED: { status: 503, message: "Model perencanaan yang diminta tidak diizinkan oleh layanan analisis. Tidak ada analisis dijalankan." },
            INTERNAL_ERROR: { status: 502, message: "Terjadi gangguan internal pada layanan analisis. Tidak ada hasil yang disimpan; coba kembali beberapa saat lagi." },
          };
          const code = result.error?.code;
          if (code && Object.hasOwn(reasons, code)) return failure(code, reasons[code].message, reasons[code].status);
          return failure("UNAVAILABLE", "Analisis belum dapat diselesaikan. Pertanyaan tetap tersedia; coba kembali beberapa saat lagi.", 503);
        }
        let final: AadiResult = result;
        let therapyGrounding: TheOracleGroundingBundle | undefined;
        const diagnosis = result.differential.likely[0];
        const target = diagnosis ? { icd10: diagnosis.icd10, label: diagnosis.label } : undefined;
        // A targeted therapy that is skipped or lost still says why; a gate run below replaces this report.
        const absent = (reason: string): EvidenceGateReport => ({ forDiagnosis: target ?? { icd10: "", label: "" }, therapyRemoved: true, reason, drugs: [] });
        let evidenceGate: EvidenceGateReport | undefined = targeted && !target ? absent("Diagnosis kerja belum ada; terapi tidak disusun.") : undefined;
        if (targeted && target) {
          // A therapy stage that runs out of time is cancelled, not left running: the lock below is released at return.
          const stage = new AbortController();
          try {
            therapyGrounding = await timed("retrieve_tx", () => options.retrieveTherapyGrounding!(caseData, target), retrievalLimitMs);
            if (!validTheOracleGrounding(therapyGrounding)) throw new TheOracleGroundingError("THEORACLE_UNAVAILABLE", "Referensi terapi tidak dapat diverifikasi.");
            const bundle = therapyGrounding;
            const base = final;
            final = await timed("aadi_tx", async () => {
              const value = await paidStep("/v1/therapy/step", { contractVersion: "1", traceId, case: caseData, diagnosis: target, grounding: bundle }, AbortSignal.any([controller.signal, stage.signal]));
              const stepCost = value && typeof value === "object" && "meta" in value && value.meta && typeof value.meta === "object" && "costUsd" in value.meta ? value.meta.costUsd : null;
              if (typeof stepCost === "number" && Number.isFinite(stepCost) && stepCost > 0) unmergedTherapyUsd = stepCost;
              if (!value || typeof value !== "object" || !("status" in value) || value.status !== "ok") throw new ServiceFailure(value && typeof value === "object" && "error" in value && value.error && typeof value.error === "object" && "code" in value.error && typeof value.error.code === "string" ? value.error.code : "UNAVAILABLE");
              if (!("therapy" in value)) throw new ServiceFailure("CONTRACT");
              const cost = "meta" in value && value.meta && typeof value.meta === "object" && "costUsd" in value.meta ? value.meta.costUsd : null;
              if (typeof cost !== "number" || !Number.isFinite(cost) || cost < 0 || cost > maxCostUsd) throw new ServiceFailure("CONTRACT");
              // The draft's cost line covers the whole trace: diagnosis plus therapy step.
              const merged = { ...base, therapy: value.therapy, meta: { ...base.meta, costUsd: typeof base.meta.costUsd === "number" ? Math.round((base.meta.costUsd + cost) * 1e6) / 1e6 : base.meta.costUsd } };
              if (!validResult(merged)) throw new ServiceFailure("CONTRACT");
              unmergedTherapyUsd = 0;
              return merged;
            }, Math.max(1, deadline - performance.now() - THERAPY_RESERVE_MS));
          } catch (error) {
            // A stage failure leaves the diagnosis without therapy; an overall timeout or cancel still ends the request.
            if (controller.signal.aborted) throw error;
            if (error instanceof ServiceFailure && error.code === "RATE_LIMITED") return rateLimited(error.retryAfter);
            therapyGrounding = undefined;
            // No passage cleared the relevance floor: say so, rather than suggesting the service failed.
            evidenceGate = absent(error instanceof TheOracleGroundingError && error.code === "THEORACLE_NO_MATCH"
              ? "Oracle tidak menemukan referensi terapi yang cukup relevan untuk diagnosis ini; terapi dan dosis tidak ditampilkan."
              : "Referensi atau langkah terapi Oracle tidak tersedia; terapi dan dosis tidak ditampilkan.");
          } finally { stage.abort(); }
        }
        let catalogueDoses: TheOracleGroundingBundle | undefined;
        if (final.therapy) {
          const drafted = final.therapy;
          const entries = target && options.retrieveCatalogueGrounding ? catalogEntries(target) : [];
          // A failed lookup is logged and costs only the extra passages: the gate then runs on the searches alone, as before.
          if (target && entries.length) catalogueDoses = await timed("retrieve_catalogue", async () => catalogueGrounding(drafted, gateEvidence(therapyGrounding, grounding), await options.retrieveCatalogueGrounding!(entries, caseData, target), target, caseData.demographics.ageYears, caseData.demographics.weightKg), THERAPY_RESERVE_MS / 2).catch(() => undefined);
          const gated = await timed("gate", async () => applyTherapyGate(final, gateEvidence(therapyGrounding, grounding, catalogueDoses), undefined, caseData.demographics.ageYears, caseData.demographics.weightKg));
          evidenceGate = gated.gate;
          final = gated.result;
        }
        if (typeof final.meta.costUsd === "number" && Number.isFinite(final.meta.costUsd) && final.meta.costUsd > 0) spentUsd = final.meta.costUsd;
        completed = true;
        // Only the catalogue records this result cites travel to the browser (Gaffer, 2026-11-18), for the draft's narratives.
        const catalogue = recordsForCodes(options.catalogue?.() ?? [], Object.values(final.differential).flat().map(d => d.icd10));
        return reply({ result: final, traceId, createdAt, ...(catalogue.length ? { catalogue } : {}), ...(grounding ? { grounding } : {}), ...(therapyGrounding ? { therapyGrounding } : {}), ...(catalogueDoses ? { catalogueGrounding: catalogueDoses } : {}), ...(evidenceGate ? { evidenceGate } : {}), pipeline: { path: targeted ? "targeted" : "legacy", stages } });
      } catch (error) {
        if (!timedOut && !controller.signal.aborted && error instanceof TheOracleGroundingError) return failure(error.code, error.message, error.code === "THEORACLE_UNAVAILABLE" ? 503 : 422);
        return failure(timedOut ? "TIMEOUT" : controller.signal.aborted ? "ABORTED" : "NETWORK", timedOut ? "Analisis melewati batas waktu. Tidak ada hasil yang disimpan." : controller.signal.aborted ? "Analisis dibatalkan." : "Layanan analisis tidak dapat dihubungi atau respons tidak dapat dibaca.", timedOut ? 504 : controller.signal.aborted ? 499 : 502);
      }
      finally { clearTimeout(timer); request.signal.removeEventListener("abort", cancel); running--; release?.(); await settle?.(spentUsd + unmergedTherapyUsd + unansweredUsd, completed); }
    },
  };
}
