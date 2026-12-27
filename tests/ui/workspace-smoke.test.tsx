// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { workspaceStorageKeys } from "../../src/lib/workspace-storage";
const { storageKey, unreadableKey } = workspaceStorageKeys("user_test");
void storageKey; void unreadableKey;
import { WorkspaceApp } from "../../src/components/workspace";
import { initialWorkspace, type Encounter } from "../../src/lib/workspace";
import { THEORACLE_GROUNDING_CAPABILITY } from "../../src/lib/theoracle-grounding-types";
import type { AadiAnalysis } from "../../src/lib/aadi/contract";
import { headlineFor } from "../../src/lib/studio";

vi.mock("next/image", () => ({
  default: ({ src, alt, unoptimized, ...rest }: { src: unknown; alt?: string; unoptimized?: boolean; [key: string]: unknown }) => {
    void unoptimized;
    const srcStr = typeof src === "string" ? src : ((src as { src?: string })?.src ?? "");
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={srcStr} alt={alt ?? ""} {...rest} />;
  },
}));

const fixtureAnalysis: AadiAnalysis = {
  traceId: "trace-smoke-test-123",
  createdAt: "2026-10-18T10:00:00.000Z",
  case: {
    demographics: { ageYears: 35, sex: "M" },
    chiefComplaint: "Batuk dan demam tinggi sejak 3 hari",
    anamnesis: {},
    vitals: {},
    physicalExam: [],
    results: [],
    currentMedications: [],
    knownConditions: [],
    allergies: [],
    facilityCapabilities: [],
  },
  result: {
    contractVersion: "1",
    status: "ok",
    differential: {
      likely: [{ icd10: "J18.9", label: "Pneumonia", confidenceTier: "high" }],
      alternatives: [],
      cannotMiss: [],
    },
    evidence: [],
    missingInformation: [],
    nextBestActions: [],
    disposition: null,
    unfilled: [],
    meta: { version: "1.0", model: "gemini-3.1-flash-lite", costUsd: 0.01 },
    therapy: {
      forDiagnosis: { icd10: "J18.9", label: "Pneumonia" },
      regimen: [
        { drug: "Amoxicillin", dose: "3x500mg", route: "PO", duration: "5 hari", note: "" },
        { drug: "Azitromisin", dose: "1x1000mg", route: "PO", duration: "3 hari", note: "" },
      ],
      interactions: [],
      contraindications: [],
    },
  },
  grounding: {
    version: THEORACLE_GROUNDING_CAPABILITY,
    corpus: {
      name: "TheOracle",
      indexSha256: "a".repeat(64),
      embeddingModel: { id: "onnx-community/embeddinggemma-300m-ONNX", revision: "e".repeat(40), dtype: "fp32", dims: 768 },
      retrievedAt: "2026-10-18T10:00:00.000Z",
      reviewProvenance: "fixture",
    },
    queryDigest: "b".repeat(64),
    evidence: [
      {
        evidenceId: "E1",
        text: "Pneumonia: amoksisilin 500 mg 3 kali sehari.",
        retrievalRank: 1,
        similarity: 0.85,
        source: { title: "pneumonia-guideline.md", docSource: "pnpk", origin: "theoracle", textSha256: "c".repeat(64) },
      },
    ],
  },
  therapyGrounding: {
    version: THEORACLE_GROUNDING_CAPABILITY,
    corpus: {
      name: "TheOracle",
      indexSha256: "a".repeat(64),
      embeddingModel: { id: "onnx-community/embeddinggemma-300m-ONNX", revision: "e".repeat(40), dtype: "fp32", dims: 768 },
      retrievedAt: "2026-10-18T10:00:00.000Z",
      reviewProvenance: "fixture",
    },
    queryDigest: "b".repeat(64),
    evidence: [
      {
        evidenceId: "E1",
        text: "Pneumonia: amoksisilin 500 mg 3 kali sehari.",
        retrievalRank: 1,
        similarity: 0.85,
        source: { title: "pneumonia-guideline.md", docSource: "pnpk", origin: "theoracle", textSha256: "c".repeat(64) },
      },
    ],
  },
  evidenceGate: {
    forDiagnosis: { icd10: "J18.9", label: "Pneumonia" },
    therapyRemoved: false,
    reason: "Terapi diverifikasi parsial.",
    drugs: [
      { drug: "Amoxicillin", dose: "3x500mg", status: "verified", evidenceIds: ["E1"] },
      { drug: "Azitromisin", dose: "1x1000mg", status: "doseRemoved", evidenceIds: [] },
    ],
  },
};

describe("workspace UI smoke tests", () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    vi.useFakeTimers();

    Object.defineProperty(window, "matchMedia", {
      writable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    });

    global.ResizeObserver = class ResizeObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    };

    Element.prototype.scrollIntoView = vi.fn();
    HTMLDialogElement.prototype.showModal = vi.fn(function (this: HTMLDialogElement) {
      this.setAttribute("open", "");
    });
    HTMLDialogElement.prototype.close = vi.fn(function (this: HTMLDialogElement) {
      this.removeAttribute("open");
    });

    global.fetch = vi.fn().mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = init?.method ?? (typeof input === "object" && "method" in input ? input.method : "GET");
      if (url.includes("/api/aadi") && method === "GET") {
        return new Response(JSON.stringify({ configured: true, modelReady: true, groundingReady: true, ready: true }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.includes("/api/aadi") && method === "POST") {
        return new Response(JSON.stringify(fixtureAnalysis), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response("Not found", { status: 404 });
    });
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("submits an analysis case, applies therapy dose gate, and restores encounter on remount", async () => {
    const seedEncounter: Encounter = {
      id: "enc-smoke-1",
      title: "Encounter Uji Smoke",
      patientId: "demo-patient",
      messages: [],
      context: "Batuk pilek 3 hari",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    const seed = {
      ...initialWorkspace,
      encounters: [seedEncounter],
      activeEncounterId: "enc-smoke-1",
    };
    localStorage.setItem(storageKey, JSON.stringify(seed));

    const { unmount } = render(<WorkspaceApp principalId="user_test"/>);

    // Flush initial workspace restoration from localStorage
    await act(async () => {
      await Promise.resolve();
    });

    const textarea = screen.getByLabelText("Pertanyaan atau catatan klinis");
    // Age, sex and a vital sign meet the minimum data an analysis needs.
    fireEvent.change(textarea, { target: { value: "Laki-laki 35 tahun, batuk dan demam tinggi sejak 3 hari, S 38,5" } });

    // Confirm fictional-data prompt if present
    const fictionalCheckbox = screen.queryByRole("checkbox", { name: /fiktif/i });
    if (fictionalCheckbox && !(fictionalCheckbox as HTMLInputElement).checked) {
      fireEvent.click(fictionalCheckbox);
    }

    // Submit via the form / send button
    const submitBtn = screen.getByRole("button", { name: /Analisis kasus/i });
    await act(async () => {
      fireEvent.click(submitBtn);
    });

    // Resolve fetch promise
    await act(async () => {
      await Promise.resolve();
    });

    // Advance fake timers to complete the line-by-line reveal animation
    await act(async () => {
      vi.advanceTimersByTime(12000);
    });

    // The inline report carries the gated analysis and citations; its document pane opens on demand.
    expect(screen.getAllByText(/Pneumonia/i).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/Amoxicillin/i).length).toBeGreaterThan(0);
    const conversation = within(screen.getByLabelText("Percakapan Encounter"));
    expect(conversation.getByRole("heading", { name: "Laporan Analisis Kasus Klinis" })).toBeTruthy();
    expect(conversation.getByRole("region", { name: "Kutipan pedoman" })).toBeTruthy();
    expect(screen.queryByRole("tabpanel")).toBeNull();
    fireEvent.click(conversation.getByRole("button", { name: /Analisis kasus/ }));
    const pane = within(screen.getByRole("region", { name: "LAPORAN ANALISIS KASUS KLINIS" }));
    expect(screen.queryByRole("tab", { name: /Analisis kasus/ })).toBeNull();
    expect(screen.queryByRole("navigation", { name: "Bagian analisis kasus" })).toBeNull();
    expect(pane.getAllByRole("heading", { level: 3 }).map(h => h.textContent)).toEqual(["01. Ringkasan Klinis", "02. Gambaran Klinis", "03. Asesmen Klinis", "04. Penalaran Diagnostik", "05. Tanda Bahaya dan Keselamatan Klinis", "06. Rencana Pemeriksaan Diagnostik", "07. Strategi Tata Laksana", "08. Telaah Obat dan Keamanan Terapi", "09. Komunikasi dan Edukasi Pasien", "10. Tindak Lanjut dan Pemantauan", "11. BUKTI & RUJUKAN KLINIS", "12. Simpulan Klinis"]);
    // The unsupported dose (1x1000mg) is not shown; its line is marked by the gate and carries the dose check.
    expect(screen.queryByText(/1x1000mg/i)).toBeNull();
    const gated = [...document.querySelectorAll<HTMLElement>(".analysis-regimen li[data-gate]")];
    expect(gated.length).toBeGreaterThan(0);
    expect(gated.some(li => li.dataset.gate !== "verified" && li.textContent?.includes("Cek dosis obat"))).toBe(true);
    expect(pane.getByRole("region", { name: "Kutipan pedoman" })).toBeTruthy();
    expect(pane.getByText(/Laki-laki 35 tahun, batuk dan demam tinggi sejak 3 hari, S 38,5/)).toBeTruthy();
    // One draft marker only: the Status field; no "Draf analisis" badge or subtitle.
    expect(screen.queryByText(/Draf analisis/)).toBeNull();
    expect(screen.queryByText(/\| --- \|/)).toBeNull();

    // Unmount and remount to verify persistence & restoration
    unmount();

    render(<WorkspaceApp principalId="user_test"/>);
    await act(async () => {
      await Promise.resolve();
    });

    // The full report is restored inside the conversation.
    expect(screen.getAllByText(/Pneumonia/i).length).toBeGreaterThan(0);
    expect(screen.queryByText(/1x1000mg/i)).toBeNull();
    expect(within(screen.getByLabelText("Percakapan Encounter")).getByRole("heading", { name: "Laporan Analisis Kasus Klinis" })).toBeTruthy();
    expect(screen.queryByRole("tabpanel")).toBeNull();
  });

  it("a SOAP draft made after a chip does not carry the chip sentence", async () => {
    render(<WorkspaceApp principalId="user_test"/>);
    await act(async () => { await Promise.resolve(); });
    fireEvent.click(screen.getByRole("button", { name: /Catatan Klinis \(SOAP\)/ }));
    const textarea = screen.getByLabelText("Pertanyaan atau catatan klinis") as HTMLTextAreaElement;
    expect(textarea.value).toContain("Susun catatan SOAP dari kasus berikut:");
    fireEvent.change(textarea, { target: { value: `${textarea.value}demam 3 hari` } });
    await act(async () => { fireEvent.keyDown(textarea, { key: "Enter" }); });
    const pane = screen.getByRole("tabpanel");
    expect(pane.textContent).toMatch(/demam (sejak )?3 hari/i);
    expect(pane.textContent).not.toContain("Susun catatan SOAP dari kasus berikut:");
  });
  it("writes the SOAP note from the encounter's case when the mode is sent without new text, and says so when there is none", async () => {
    render(<WorkspaceApp principalId="user_test"/>);
    await act(async () => { await Promise.resolve(); });
    const box = () => screen.getByLabelText("Pertanyaan atau catatan klinis") as HTMLTextAreaElement;
    const soap = () => fireEvent.click(screen.getByRole("button", { name: /Catatan Klinis \(SOAP\)/ }));
    soap();
    await act(async () => { fireEvent.keyDown(box(), { key: "Enter" }); });
    expect(screen.getByRole("alert").textContent).toContain("Tulis kasusnya terlebih dahulu");
    expect(document.querySelector(".user-message")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Diagnosis Banding/ }));
    fireEvent.change(box(), { target: { value: "Laki-laki 45 tahun, demam 3 hari" } });
    await act(async () => { fireEvent.keyDown(box(), { key: "Enter" }); await vi.advanceTimersByTimeAsync(50); });
    soap();
    expect(screen.getByText(/Kirim langsung untuk memakai kasus di encounter ini/)).toBeTruthy();
    await act(async () => { fireEvent.keyDown(box(), { key: "Enter" }); });
    expect([...document.querySelectorAll(".user-message div")].map((node) => node.textContent)).toEqual(["Laki-laki 45 tahun, demam 3 hari", "Laki-laki 45 tahun, demam 3 hari"]);
    expect(document.querySelector("#pane-body")?.textContent).toMatch(/Demam sejak 3 hari/);
  });
  it("asks before filing a different patient in the same encounter", async () => {
    render(<WorkspaceApp principalId="user_test"/>);
    await act(async () => { await Promise.resolve(); });
    fireEvent.click(screen.getByRole("button", { name: /Catatan Klinis \(SOAP\)/ }));
    const box = () => screen.getByLabelText("Pertanyaan atau catatan klinis") as HTMLTextAreaElement;
    fireEvent.change(box(), { target: { value: "Laki-laki 45 tahun, demam 3 hari" } });
    await act(async () => { fireEvent.keyDown(box(), { key: "Enter" }); });
    fireEvent.change(box(), { target: { value: "Perempuan 30 tahun, nyeri perut" } });
    await act(async () => { fireEvent.keyDown(box(), { key: "Enter" }); });
    expect(screen.getByText("Data usia/jenis kelamin berbeda dari encounter ini.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Tetap di encounter ini" })).toBeTruthy();
    expect(screen.queryByText("Perempuan 30 tahun, nyeri perut", { selector: ".user-message div" })).toBeNull();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Kasus baru" })); });
    const user = [...document.querySelectorAll(".user-message div")].map((node) => node.textContent);
    expect(user).toEqual(["Perempuan 30 tahun, nyeri perut"]);
    expect(screen.getAllByRole("button", { name: /Opsi untuk/ })).toHaveLength(2);
  });
  const twoPatients = () => {
    const at = "2026-11-26T10:00:00.000Z";
    const msg = (id: string, content: string) => [{ id: `${id}-u`, role: "user" as const, content, mode: "clinic" as const, createdAt: at }, { id: `${id}-a`, role: "assistant" as const, content: "# Catatan Klinis\n\n## S\nx", mode: "clinic" as const, createdAt: at }];
    localStorage.setItem(storageKey, JSON.stringify({ ...initialWorkspace,
      patients: [{ id: "pA", name: "Budi", age: "45", sex: "Male", notes: "" }, { id: "pC", name: "Citra", age: "70", sex: "Female", notes: "" }],
      encounters: [{ id: "eA", patientId: "pA", title: "Kasus Budi", createdAt: at, context: "", messages: msg("a", "Laki-laki 45 tahun, demam") }, { id: "eC", patientId: "pC", title: "Kasus Citra", createdAt: at, context: "", messages: msg("c", "Perempuan 70 tahun, sesak") }],
      activeEncounterId: "eA" }));
  };
  const saved = () => JSON.parse(localStorage.getItem(storageKey) ?? "{}") as { encounters: Encounter[] };

  it("Kasus baru stays a new encounter when AADI fails and the local SOAP fallback is used", async () => {
    twoPatients();
    vi.mocked(global.fetch).mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/api/aadi") && init?.method === "POST") return new Response(JSON.stringify({ error: { code: "UPSTREAM", message: "Layanan analisis gagal." } }), { status: 502, headers: { "Content-Type": "application/json" } });
      return new Response(JSON.stringify({ configured: true, ready: true }), { status: 200, headers: { "Content-Type": "application/json" } });
    });
    render(<WorkspaceApp principalId="user_test"/>);
    await act(async () => { await Promise.resolve(); });
    const box = () => screen.getAllByLabelText("Pertanyaan atau catatan klinis")[0] as HTMLTextAreaElement;
    fireEvent.change(box(), { target: { value: "Perempuan 30 tahun, nyeri perut kanan bawah" } });
    await act(async () => { fireEvent.keyDown(box(), { key: "Enter" }); });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Kasus baru" })); });
    for (let i = 0; i < 10; i++) await act(async () => { await vi.advanceTimersByTimeAsync(500); });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Susun draf SOAP lokal" })); });
    const budi = saved().encounters.find((e) => e.id === "eA")!;
    expect(budi.messages.map((m) => m.content).filter((c) => c.includes("Perempuan 30"))).toEqual([]);
    expect(saved().encounters).toHaveLength(3);
  });

  it("a held case is dropped from view when another encounter is opened", async () => {
    twoPatients();
    render(<WorkspaceApp principalId="user_test"/>);
    await act(async () => { await Promise.resolve(); });
    fireEvent.click(screen.getByRole("button", { name: /Catatan Klinis \(SOAP\)/ }));
    const box = () => screen.getAllByLabelText("Pertanyaan atau catatan klinis")[0] as HTMLTextAreaElement;
    fireEvent.change(box(), { target: { value: "Perempuan 30 tahun, nyeri perut" } });
    await act(async () => { fireEvent.keyDown(box(), { key: "Enter" }); });
    expect(screen.getByRole("button", { name: "Tetap di encounter ini" })).toBeTruthy();
    await act(async () => { fireEvent.click(screen.getByText("Kasus Citra", { selector: "span" })); });
    expect(screen.queryByRole("button", { name: "Tetap di encounter ini" })).toBeNull();
    expect(saved().encounters.find((e) => e.id === "eC")!.messages).toHaveLength(2);
  });

  it("a held scribe transcript stays in the composer instead of vanishing", async () => {
    twoPatients();
    render(<WorkspaceApp principalId="user_test"/>);
    await act(async () => { await Promise.resolve(); });
    await act(async () => { fireEvent.click(screen.getAllByRole("button", { name: /Mulai Scribe/ })[0]); });
    fireEvent.change(screen.getByPlaceholderText(/Tempel atau ketik percakapan/), { target: { value: "Pasien perempuan 30 tahun, nyeri perut" } });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: /Buat Scribe Note/ })); });
    expect(screen.getByRole("button", { name: "Tetap di encounter ini" })).toBeTruthy();
    const box = screen.getAllByLabelText("Pertanyaan atau catatan klinis")[0] as HTMLTextAreaElement;
    expect(box.value).toBe("Pasien perempuan 30 tahun, nyeri perut");
  });

  it("shows 'tidak dapat dibaca' notice for corrupt saved workspace and preserves raw text in backup", async () => {
    const corruptData = "{ corrupt invalid json content";
    localStorage.setItem(storageKey, corruptData);

    render(<WorkspaceApp principalId="user_test"/>);

    await act(async () => {
      await Promise.resolve();
    });

    // Assert that notice is displayed
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("tidak dapat dibaca");

    // Assert that raw text is kept under unreadableKey backup
    expect(localStorage.getItem(unreadableKey)).toBe(corruptData);
  });
  it("toggles focus mode button aria-pressed and label between Aktifkan and Keluar", async () => {
    render(<WorkspaceApp principalId="user_test"/>);
    await act(async () => {
      await Promise.resolve();
    });

    const activateBtn = screen.getByRole("button", { name: "Aktifkan Focus Mode" });
    expect(activateBtn.getAttribute("aria-pressed")).toBe("false");

    fireEvent.click(activateBtn);

    const exitBtn = screen.getByRole("button", { name: "Keluar Focus Mode" });
    expect(exitBtn.getAttribute("aria-pressed")).toBe("true");

    fireEvent.click(exitBtn);

    const restoredBtn = screen.getByRole("button", { name: "Aktifkan Focus Mode" });
    expect(restoredBtn.getAttribute("aria-pressed")).toBe("false");
  });

  it("opens the command palette dialog from header button and removes it on close", async () => {
    render(<WorkspaceApp principalId="user_test"/>);
    await act(async () => {
      await Promise.resolve();
    });

    const openCommandsBtn = screen.getByRole("button", { name: "Buka pusat perintah" });
    fireEvent.click(openCommandsBtn);

    expect(screen.getByRole("dialog")).toBeDefined();
    expect(screen.getByRole("heading", { name: "Pusat perintah" })).toBeDefined();

    const closeBtn = screen.getByRole("button", { name: "Tutup dialog" });
    fireEvent.click(closeBtn);

    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("matches command categories and labels with a trimmed, case-insensitive query", async () => {
    render(<WorkspaceApp principalId="user_test"/>);
    await act(async () => {
      await Promise.resolve();
    });

    fireEvent.click(screen.getByRole("button", { name: "Buka pusat perintah" }));
    const query = screen.getByRole("combobox", { name: "Cari perintah" });
    const results = within(screen.getByRole("listbox", { name: "Hasil perintah" }));

    fireEvent.change(query, { target: { value: "  aKsi  " } });
    expect(results.getAllByRole("option")).toEqual([
      results.getByRole("option", { name: /Antrean kerja$/ }),
      results.getByRole("option", { name: /Templat dan favorit$/ }),
      results.getByRole("option", { name: /Encounter baru$/ }),
      results.getByRole("option", { name: /Ubah Focus Mode$/ }),
      results.getByRole("option", { name: /Edit konteks Encounter$/ }),
    ]);

    fireEvent.change(query, { target: { value: "  pUsTaKa kLiNiS cARi  " } });
    expect(results.getAllByRole("option")).toEqual([
      results.getByRole("option", { name: /Cari penyakit$/ }),
    ]);
  });

  it("opens command palette on Ctrl+J and ignores Ctrl+J while dialog is open", async () => {
    render(<WorkspaceApp principalId="user_test"/>);
    await act(async () => {
      await Promise.resolve();
    });

    expect(screen.queryByRole("dialog")).toBeNull();

    // Ctrl+J opens the command palette
    fireEvent.keyDown(window, { key: "j", ctrlKey: true });

    expect(screen.getByRole("dialog")).toBeDefined();
    expect(screen.getByRole("heading", { name: "Pusat perintah" })).toBeDefined();

    // While another dialog is open, Ctrl+J does not switch to the command palette
    fireEvent.click(screen.getByRole("button", { name: "Tutup dialog" }));
    fireEvent.click(screen.getByRole("button", { name: "Buat Pasien" }));
    fireEvent.keyDown(window, { key: "j", ctrlKey: true });

    expect(screen.getAllByRole("dialog").length).toBe(1);
    expect(screen.queryByRole("heading", { name: "Pusat perintah" })).toBeNull();
  });

  it("links Pengaturan Agent to the /agent page from the sidebar and the account menu, with no settings dialog", async () => {
    render(<WorkspaceApp principalId="user_test"/>);
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.getByLabelText("Pertanyaan atau catatan klinis")).toBeDefined();
    expect(screen.getByRole("link", { name: "Pengaturan Agent" }).getAttribute("href")).toBe("/agent");
    fireEvent.click(screen.getByRole("button", { name: /Sentrapedia/ }));
    expect(screen.getByRole("menuitem", { name: "Pengaturan Agent" }).getAttribute("href")).toBe("/agent");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("shows a status toast when an action calls notify", async () => {
    render(<WorkspaceApp principalId="user_test"/>);
    await act(async () => {
      await Promise.resolve();
    });

    // Open create patient dialog through the UI
    const createPatientBtn = screen.getByRole("button", { name: "Buat Pasien" });
    fireEvent.click(createPatientBtn);

    const dialog = screen.getByRole("dialog");
    expect(screen.getByRole("heading", { name: "Buat Pasien" })).toBeDefined();

    // Fill in patient name
    const nameInput = screen.getByLabelText(/Nama Pasien/i);
    fireEvent.change(nameInput, { target: { value: "Pasien Uji Coba" } });

    // Submit patient form
    const submitBtn = within(dialog).getByRole("button", { name: "Buat Pasien" });
    fireEvent.click(submitBtn);

    // Assert that role="status" toast appears with notify text
    expect(screen.queryByRole("dialog")).toBeNull();
    const statusElements = screen.getAllByRole("status");
    const toast = statusElements.find((el) => el.textContent?.includes("Pasien dibuat. Encounter pertama siap digunakan."));
    expect(toast).toBeDefined();
    expect(toast?.getAttribute("role")).toBe("status");
  });

  it("the home shows a rotating headline, the Layanan primer pill, the composer and the chip row, with no tabs", async () => {
    render(<WorkspaceApp principalId="local-development"/>);
    await act(async () => { await Promise.resolve(); });
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(headlineFor(0));
    expect(screen.getByText("Layanan primer")).toBeDefined();
    expect(screen.getByRole("group", { name: "Mode" })).toBeDefined();
    expect(screen.queryByRole("group", { name: "Tujuan kerja" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Tentang workspace ini" })).toBeNull();
    // Gaffer, 2026-11-22: no subscription is offered until a payment flow exists.
    expect(screen.queryByRole("button", { name: "Berlangganan" })).toBeNull();
  });

  it("counts a visit per tab session and rotates the headline on the next one", async () => {
    render(<WorkspaceApp principalId="local-development"/>);
    await act(async () => { await Promise.resolve(); });
    expect(sessionStorage.getItem("sentrapedia-visit")).toBe("1");
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(headlineFor(0));
    cleanup();
    render(<WorkspaceApp principalId="local-development"/>);
    await act(async () => { await Promise.resolve(); });
    expect(sessionStorage.getItem("sentrapedia-visit")).toBe("2");
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(headlineFor(1));
  });
});
