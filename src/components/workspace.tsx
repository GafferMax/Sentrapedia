"use client";

import { Check, CircleAlert, X } from "lucide-react";
import { useCallback, useEffect, useReducer, useRef, useState, useSyncExternalStore, type ComponentProps, type ReactNode } from "react";
import { createDraft, type ModeId } from "../lib/drafts";
import { initialWorkspace, newEncounter, workspaceReducer, type Encounter, type Message, type Patient } from "../lib/workspace";
import { localDraftMessages, shortcutFor } from "../lib/workspace-session";
import { downloadName, headlineFor, stripOpening } from "../lib/studio";
import { insertTemplate } from "../lib/clinical-templates";
import { reviewedText } from "../lib/normal-exam";
import { compactQuery, mobileQuery } from "../lib/layout";
import { Composer } from "./composer";
import { Dialog } from "./dialog";
import { downloadText } from "./message-card";
import { Sidebar, type DialogName } from "./sidebar";
import { PixelLoader } from "./pixel-loader";
import { DocumentPane, type PaneTools } from "./document-pane";
import { EncounterOverview } from "./encounter-overview";
import { CommandPalette } from "./command-palette";
import { TemplateLibrary } from "./template-library";
import { WorkQueue } from "./work-queue";
import { createPersonalDraft } from "../lib/workflow";
import { KnowledgeDialog } from "./knowledge-dialog";
import { diagnosisContent, aadiMessage, hasAadiSource, pcareCopies } from "../lib/aadi/presentation";
import { copyPaneText, paneDocuments } from "../lib/document-pane";
import type { AadiAnalysis } from "../lib/aadi/contract";
import { addsToCase, analysisCase, caseMismatch, composerCase, composerUsesAadi, composerAadiMessages, encounterCase, knownCaseFields, readCaseFields } from "../lib/aadi/composer";
import { AadiRequestError, requestAadiAnalysis } from "../lib/aadi/client";
import type { StageEvent } from "../lib/aadi/stage-stream";
import { smooth } from "./smooth";
import { useAnalysisRequest } from "./use-analysis-request";
import { useMediaQuery, useToast, useWorkspacePersistence } from "./workspace-hooks";
import { WorkspaceUnlock } from "./workspace-unlock";
import { ChatComposer, Conversation, HomeFooter, HomeView, WorkspaceHeader } from "./workspace-views";
import { WorkspaceDialogs } from "./workspace-forms";
import { workspaceStorageKeys } from "../lib/workspace-storage";
import { printDocument } from "../lib/print";

const visitKey = "sentrapedia-visit";
const noSubscription = () => () => {};
interface PaneState { open: boolean; activeId: string | "overview"; seen: number }
function readVisit(): number { try { return Number(sessionStorage.getItem(visitKey)) || 0; } catch { return 0; } }

export function WorkspaceApp({ principalId, onSignOut, userButton }: { principalId: string; onSignOut?: () => void; userButton?: ReactNode }) {
  return <WorkspaceState key={principalId} principalId={principalId} onSignOut={onSignOut} userButton={userButton}/>;
}

function WorkspaceState({ principalId, onSignOut, userButton }: { principalId: string; onSignOut?: () => void; userButton?: ReactNode }) {
  const storageKeys = workspaceStorageKeys(principalId);
  const [state, dispatch] = useReducer(workspaceReducer, initialWorkspace);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const mobile = useMediaQuery(mobileQuery);
  const [focusMode, setFocusMode] = useState(false);
  // The headline rotates once per tab session: read once on the client, counted in an effect; the server shows the first.
  const [seen] = useState<{ visit: number | null }>({ visit: null });
  const visit = useSyncExternalStore(noSubscription, () => seen.visit ??= readVisit(), () => 0);
  useEffect(() => { try { sessionStorage.setItem(visitKey, String(visit + 1)); } catch { /* storage unavailable: the first headline stays */ } }, [visit]);
  const compact = useMediaQuery(compactQuery);
  const navigationOpen = !focusMode && (mobile ? mobileNavOpen : sidebarOpen);
  const toggleNavigation = useCallback(() => { if (mobile) setMobileNavOpen((v) => !v); else smooth(() => setSidebarOpen((v) => !v)); }, [mobile]);
  const [dialog, setDialog] = useState<DialogName>(null);
  const [dialogId, setDialogId] = useState<string | undefined>();
  // The sheet renders only below 1200 px: widening past it must not leave the flag set (shortcuts stay off while a dialog is "open").
  if (!compact && dialog === "document") { setDialog(null); setDialogId(undefined); }
  const [prompt, setPrompt] = useState("");
  const [mode, setMode] = useState<ModeId>("question");
  const [templateKey, setTemplateKey] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [analysisError, setAnalysisError] = useState("");
  // TheOracle found no passage relevant enough to the case: shown as "no evidence", not as a service failure.
  const [analysisNoMatch, setAnalysisNoMatch] = useState(false);
  // A case whose age or sex differs from the open encounter waits here until the doctor picks where it goes (P0 #3).
  // It belongs to the encounter it was held in; opening another encounter voids it (the text stays in the composer).
  const [held, setHeld] = useState<{ encounterId: string; text: string; mode: ModeId; useTemplate: boolean; local: boolean; fallback?: string } | null>(null);
  const heldHere = held && held.encounterId === state.activeEncounterId ? held : null;
  // Whether the analysis that just failed was meant for a new encounter, so its local SOAP fallback goes there too.
  const failedIntoNew = useRef(false);
  // The question being analysed: shown at once as the user's message, saved only with its answer.
  const [pendingQuestion, setPendingQuestion] = useState<string | null>(null);
  // The pipeline stages the gateway has reported for the running analysis, oldest first.
  const [stages, setStages] = useState<StageEvent[]>([]);
  const { abortRequest, clearRequest, hasRequest, isCurrentRequest, queuePosition, requestOptions, setQueuePosition, startRequest } = useAnalysisRequest();
  const pendingText = useRef<string | null>(null);
  const { toast, toastError, notify, dismiss: dismissToast } = useToast();
  const { storageError, unreadable, setUnreadable, restoring, allowSave, locked, unlock, forget, encryption } = useWorkspacePersistence(state, dispatch, notify, storageKeys);
  const encounter = state.encounters.find((e) => e.id === state.activeEncounterId);
  const patient = state.patients.find((p) => p.id === encounter?.patientId);
  const hasTasks = Boolean(encounter?.tasks?.length);
  const hasMessages = Boolean(encounter?.messages.length) || hasTasks || pendingQuestion !== null;
  const context = encounter?.context ?? "";
  const selectedTemplate = state.templates?.find((item) => `template:${item.id}` === templateKey);
  const [panes, setPanes] = useState(() => new Map<string, PaneState>());
  const encounterId = encounter?.id;
  const [report, setReport] = useState<{ encounterId: string | undefined; messageId: string | null }>({ encounterId, messageId: null });
  if (report.encounterId !== encounterId) setReport({ encounterId, messageId: null });
  const reportId = report.encounterId === encounterId ? report.messageId : null;
  const documents = paneDocuments(encounter);
  const tabs = documents.filter((message) => !hasAadiSource(message));
  const latestDocument = tabs.at(-1);
  const storedPane = encounter && panes.get(encounter.id);
  // Unsaved edits by message id; a document that arrives while the open one has one gets its tab but not the pane.
  const [drafts, setDrafts] = useState(() => new Map<string, string>());
  const pane: PaneState = storedPane && (tabs.length <= storedPane.seen || drafts.has(storedPane.activeId)) ? storedPane : { open: Boolean(latestDocument) || hasTasks, activeId: latestDocument?.id ?? "overview", seen: tabs.length };
  const hasPane = documents.length > 0 || hasTasks;
  const split = !compact && hasPane && (Boolean(reportId) || pane.open);
  const setPane = (change: Partial<Omit<PaneState, "seen">>) => { if (encounterId) setPanes((map) => new Map(map).set(encounterId, { ...pane, ...change, seen: tabs.length })); };
  // Recording the pane with each draft change pins the open document while it is edited.
  const setDraft = (id: string, text: string | null) => { setDrafts((map) => { const next = new Map(map); if (text === null) next.delete(id); else next.set(id, text); return next; }); setPane({}); };
  const cancelAnalysis = useCallback(() => {
    abortRequest();
    clearRequest();
    setQueuePosition(null);
    // A cancelled question goes back into the composer, whatever cancelled it.
    if (pendingText.current) setPrompt(pendingText.current);
    pendingText.current = null;
    setBusy(false); setAnalysisError(""); setPendingQuestion(null); setStages([]);
  }, [abortRequest, clearRequest, setQueuePosition]);
  // A mode or template picked while an analysis runs leaves it running: the request carries the mode it was sent with,
  // and the chips are disabled while busy; the / picker and the Command Center must behave the same (review, 2026-11-04).
  const changeMode = useCallback((next: ModeId) => { setMode(next); setTemplateKey(null); }, []);
  function chooseTemplate(key: string) { if (key.startsWith("mode:")) changeMode(key.slice(5) as ModeId); else { const item = state.templates?.find((t) => `template:${t.id}` === key); if (!item) return; setMode(item.mode); setTemplateKey(key); } closeDialog(); }

  useEffect(() => { const handler = (e: KeyboardEvent) => { const shortcut = shortcutFor(e, Boolean(dialog) || (mobile && mobileNavOpen)); if (!shortcut) return; e.preventDefault(); if (shortcut === "new") { dispatch({ type: "encounter.select", id: null }); setPrompt(""); changeMode("question"); } else setDialog(shortcut); }; window.addEventListener("keydown", handler); return () => window.removeEventListener("keydown", handler); }, [dialog, mobile, mobileNavOpen, changeMode]);

  // One dialog replacing another cross-fades; a first dialog fades in through CSS.
  // A dialog no longer cancels a running analysis (UI audit #5): the request already carries its case, so editing the
  // context or a patient meanwhile cannot change it. Scribe is the exception: it starts a new draft, which needs the composer free.
  function openDialog(name: DialogName, id?: string) { if (name === "scribe" && hasRequest()) cancelAnalysis(); const open = () => { setDialog(name); setDialogId(id); }; if (dialog) smooth(open); else open(); }
  function hideDialog() { setDialog(null); setDialogId(undefined); }
  function closeDialog() { if (dialog) smooth(hideDialog); else hideDialog(); }
  // Below 1200 px the pane is a sheet; opening it leaves a running analysis alone.
  function openDocument(id?: string) {
    const document = id && documents.find((message) => message.id === id);
    const isReport = document && hasAadiSource(document);
    setReport({ encounterId, messageId: isReport ? document.id : null });
    setPane({ open: true, ...(isReport ? { activeId: "overview" } : id && { activeId: id }) });
    if (compact) { const open = () => { setDialog("document"); setDialogId(undefined); }; if (dialog) smooth(open); else open(); }
  }
  function closePane() {
    setReport({ encounterId, messageId: null });
    if (compact) closeDialog();
    else smooth(() => setPane({ open: false }));
  }
  function selectEncounter(id: string) { dispatch({ type: "encounter.select", id }); setPrompt(""); changeMode("question"); if (mobile) setMobileNavOpen(false); closeDialog(); }
  function startNew(patientId?: string) {
    if (patientId) dispatch({ type: "encounter.add", encounter: newEncounter(patientId) }); else dispatch({ type: "encounter.select", id: null });
    setPrompt(""); changeMode("question"); if (mobile) setMobileNavOpen(false);
  }
  function savePatient(p: Patient) { const exists = state.patients.some((item) => item.id === p.id); dispatch({ type: exists ? "patient.edit" : "patient.add", patient: p }); if (!exists) { dispatch({ type: "encounter.add", encounter: newEncounter(p.id) }); setPrompt(""); } closeDialog(); notify(exists ? "Detail Pasien tersimpan." : "Pasien dibuat. Encounter pertama siap digunakan."); }
  function updatePrompt(value: string) {
    setPrompt(value); setAnalysisError(""); setHeld(null);
  }
  // A failed analysis can still become the local SOAP note (Puskesmas flow, decision 3): offered next to "Coba lagi",
  // never automatic; the draft's source records why AADI did not answer.
  function fallbackDraft() {
    if (!prompt.trim() || busy) return;
    const reason = analysisError; setAnalysisError(""); setAnalysisNoMatch(false);
    generate(prompt, "clinic", false, true, reason, { confirmed: true, fresh: failedIntoNew.current });
    notify("Draf SOAP lokal disusun tanpa analisis AADI. Lengkapi dan verifikasi oleh klinisi.");
  }
  async function analyzeMain(text: string, selectedMode: ModeId, current: Encounter, isNew: boolean, casePatient?: Patient) {
    if (hasRequest()) return;
    const controller = startRequest();
    setBusy(true); setAnalysisError(""); setAnalysisNoMatch(false); pendingText.current = text.trim(); setPendingQuestion(text.trim()); setStages([]); setPrompt("");
    // The home composer gives way to the chat composer; keep typing where the reader is.
    requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>(".chat-composer textarea")?.focus());
    const finish = () => { if (isCurrentRequest(controller)) { clearRequest(); setBusy(false); setPendingQuestion(null); setQueuePosition(null); setStages([]); pendingText.current = null; } };
    let arriving = false;
    try {
      // The composer is one text box (Gaffer, 2026-11-04): age, sex and vitals are read from the text that is sent.
      // Findings added to an open encounter are analysed with the case they belong to.
      const input = analysisCase(text, current);
      const analysis = await requestAadiAnalysis(composerCase(input.text, current.context, casePatient, input.fields, input.weightKg), { ...requestOptions(controller), onStage: event => { if (isCurrentRequest(controller)) setStages(list => [...list, event]); } });
      if (controller.signal.aborted || !isCurrentRequest(controller)) return;
      // The wait card leaves and the answer (with its document pane) arrives in one cross-fade, so the chat column's
      // change of width reads as one soft step instead of a jump. A cancel in the frame before the fade still wins.
      arriving = true;
      smooth(() => {
        if (controller.signal.aborted || !isCurrentRequest(controller)) return;
        if (isNew) dispatch({ type: "encounter.add", encounter: { ...current, title: text.trim().slice(0, 48) } });
        dispatch({ type: "message.add", encounterId: current.id, messages: composerAadiMessages(analysis, text, selectedMode, state.reviewDefaults) });
        dispatch({ type: "encounter.select", id: current.id });
        finish();
      }, "arrive");
    } catch (error) {
      if (!controller.signal.aborted) { failedIntoNew.current = isNew; setAnalysisError(error instanceof Error ? error.message : "Analisis belum tersedia. Keluhan tetap tersedia."); setAnalysisNoMatch(error instanceof AadiRequestError && error.code === "THEORACLE_NO_MATCH"); setPrompt(text); }
    } finally {
      if (!arriving) finish();
    }
  }
  // confirmed: the doctor already chose where a mismatching case goes; fresh: it starts its own encounter, without a patient.
  function generate(typed = prompt, selectedMode = mode, useTemplate = true, local = false, fallback?: string, { confirmed = false, fresh = false } = {}) {
    if (busy || hasRequest()) return;
    // A mode chosen without new text works on the case this encounter already holds; without one the doctor is told so.
    const text = stripOpening(typed) || encounterCase(encounter);
    if (!text) { notify("Tulis kasusnya terlebih dahulu, lalu kirim.", "error"); return; }
    const target = fresh ? undefined : encounter, targetPatient = fresh ? undefined : patient;
    if (!confirmed && target?.messages.length && caseMismatch(readCaseFields(text), knownCaseFields(target, targetPatient))) { setHeld({ encounterId: target.id, text, mode: selectedMode, useTemplate, local, fallback }); setPrompt(text); return; }
    setHeld(null);
    const current: Encounter = target ?? newEncounter();
    let content: string;
    const personal = useTemplate && selectedTemplate?.mode === selectedMode ? selectedTemplate : undefined;
    if (!local && composerUsesAadi(selectedMode, !!personal)) {
      // No minimum-data gate (Gaffer, 2026-11-04, like Glass): the case goes as typed; the report names what is missing.
      void analyzeMain(text, selectedMode, current, !target, targetPatient); return;
    }
    try { content = personal ? createPersonalDraft(personal, text, current.context) : createDraft({ mode: selectedMode, prompt: text, context: current.context, ...state.settings, patient: targetPatient, caseFields: readCaseFields(text) }); } catch (error) { notify(error instanceof Error ? error.message : "Draf tidak dapat diformat.", "error"); return; }
    setBusy(true);
    if (!target) dispatch({ type: "encounter.add", encounter: { ...current, title: text.trim().slice(0, 48) } });
    const messages = localDraftMessages({ text, content, mode: selectedMode, context: current.context, patient: targetPatient, settings: state.settings, reviewDefaults: state.reviewDefaults, personal, fallback });
    dispatch({ type: "message.add", encounterId: current.id, messages });
    setPrompt(""); setBusy(false);
  }

  function saveAadiAnalysis(analysis: AadiAnalysis) {
    const current = encounter ?? newEncounter();
    if (!encounter) dispatch({ type: "encounter.add", encounter: { ...current, title: `Analisis kasus · ${analysis.case.chiefComplaint.slice(0, 40)}` } });
    dispatch({ type: "message.add", encounterId: current.id, messages: [aadiMessage(analysis, state.reviewDefaults)] });
    changeMode("ddx"); closeDialog(); notify("Analisis ditambahkan sebagai draf untuk ditinjau.");
  }

  const output = (m: Message) => reviewedText(diagnosisContent(m), m.reviewStatus);
  const paneTools: PaneTools = {
    onCopy: (m) => copyPaneText(() => output(m), "Dokumen disalin.", notify),
    onDownload: (m) => downloadText(output(m), downloadName(encounter?.title ?? "dokumen", m.createdAt)),
    onPrint: (m) => printDocument(document.getElementById("pane-body"), m.reviewStatus),
    pcare: (m) => pcareCopies(m, output(m)),
  };
  const overviewActions = {
    onContext: () => openDialog("context"),
    onPatient: () => patient ? openDialog("patient", patient.id) : openDialog("encounter", encounter?.id),
    onSelect: (id: string) => { if (id !== encounter?.id) selectEncounter(id); },
    onTasksChange: (tasks: NonNullable<Encounter["tasks"]>) => {
      if (encounterId) dispatch({ type: "queue.update", encounterId, updates: { tasks }, at: new Date().toISOString() });
    },
  };
  const paneContent = encounter && <DocumentPane encounter={encounter} activeId={reportId ?? pane.activeId} onActive={(activeId) => {
    setReport({ encounterId, messageId: null });
    setPane({ activeId });
  }} overview={<EncounterOverview state={state} encounter={encounter} patient={patient} {...overviewActions}/>} tools={paneTools} onClose={closePane} dispatch={dispatch} onToast={notify} drafts={drafts} onDraft={setDraft}/>;
  const composerProps: ComponentProps<typeof Composer> = { prompt, onPrompt: updatePrompt, mode, onMode: changeMode, settings: state.settings, onModel: (model) => dispatch({ type: "settings.save", settings: { ...state.settings, model } }), context, onContext: () => openDialog("context"), onScribe: () => openDialog("scribe"), encounter, patientName: patient?.name, templates: state.templates ?? [], favorites: state.favorites ?? [], templateKey, onTemplate: chooseTemplate, onSubmit: () => generate(), addsToCase: !busy && addsToCase(stripOpening(prompt), encounter), reusesCase: !busy && !!prompt.trim() && !stripOpening(prompt) && !!encounterCase(encounter), busy, aadiEnabled: composerUsesAadi(mode, !!selectedTemplate), analysisError, analysisNoMatch, onCancelAnalysis: cancelAnalysis, onFallback: fallbackDraft,
    mismatch: heldHere && { onNew: () => generate(heldHere.text, heldHere.mode, heldHere.useTemplate, heldHere.local, heldHere.fallback, { confirmed: true, fresh: true }), onKeep: () => generate(heldHere.text, heldHere.mode, heldHere.useTemplate, heldHere.local, heldHere.fallback, { confirmed: true }) } };

  if (restoring) return <main className="system-loading" aria-busy="true"><PixelLoader label="Sedang membuka workspace…"/><p>Membuka workspace…</p></main>;
  if (locked) return <WorkspaceUnlock onUnlock={unlock} onForget={forget}/>;

  return <div className={`app-shell ${sidebarOpen ? "" : "sidebar-collapsed"} ${focusMode ? "focus-mode" : ""}`}>
    {dialog === "knowledge" && <KnowledgeDialog initialTab={dialogId} onClose={closeDialog} onSave={saveAadiAnalysis}/>}
    {dialog === "templates" && <TemplateLibrary state={state} dispatch={dispatch} onChoose={chooseTemplate} onInsert={(next, text) => { chooseTemplate(`mode:${next}`); updatePrompt(insertTemplate(prompt, text)); }} onClose={closeDialog}/>}
    {dialog === "queue" && <WorkQueue state={state} dispatch={dispatch} onClose={closeDialog} onSelect={(id) => { selectEncounter(id); requestAnimationFrame(() => document.querySelectorAll(".assistant-message").item(document.querySelectorAll(".assistant-message").length - 1)?.scrollIntoView({ block: "nearest" })); }}/ >}
    <Sidebar state={state} open={navigationOpen} mobile={mobile} onToggle={toggleNavigation} onDialog={openDialog} onNew={startNew} onSelect={selectEncounter} onToast={notify} onSignOut={onSignOut} userButton={userButton} beforeLeave={() => (!busy && !prompt.trim() && drafts.size === 0) || window.confirm("Analisis yang sedang berjalan, teks yang belum dikirim, dan suntingan dokumen yang belum disimpan akan hilang. Tetap buka Pengaturan Agent?")}/>
    <main className={`main-canvas ${hasMessages ? "chat-view" : "home-view"}`} inert={mobile && navigationOpen} aria-hidden={mobile && navigationOpen}>
      {storageError && <div className="storage-warning" role="alert">{storageError}</div>}
      <WorkspaceHeader hasMessages={hasMessages} name={state.settings.name ?? ""} patientName={patient?.name} encounterTitle={encounter?.title} focusMode={focusMode}
        onExpand={() => { const expand = () => { setFocusMode(false); setSidebarOpen(true); setMobileNavOpen(true); }; if (mobile) expand(); else smooth(expand); }}
        onEncounter={() => openDialog("encounter", encounter?.id)}
        onCommands={() => openDialog("commands")}
        onFocus={() => smooth(() => { setMobileNavOpen(false); setFocusMode((value) => !value); })}
        onExport={() => downloadText(encounter?.messages.map((m) => reviewedText(diagnosisContent(m), m.reviewStatus)).join("\n\n---\n\n") ?? "", downloadName(encounter?.title ?? "encounter"))}
        hasPane={hasPane} paneOpen={compact ? dialog === "document" : split} onPane={() => split ? closePane() : openDocument()}/>
      <div className="workspace-body" data-split={split || undefined}>
        {!hasMessages ? <HomeView name={state.settings.name ?? ""} headline={headlineFor(visit)} pill={state.settings.environment ?? "Layanan primer"} composer={composerProps}/> : <>
          <div className="chat-column">
            <Conversation encounter={encounter} pendingQuestion={pendingQuestion} queuePosition={queuePosition} stages={stages} dispatch={dispatch} onToast={notify} onReuse={updatePrompt} onCancel={cancelAnalysis} onOpenDocument={openDocument}/>
            <ChatComposer composer={composerProps}/>
          </div>
          {split && paneContent}
        </>}
      </div>
      {!hasMessages && <HomeFooter onLegal={(label) => { setDialogId(label); setDialog("legal"); }}/>}
    </main>
    {compact && dialog === "document" && <Dialog title={reportId ? "Laporan analisis kasus" : "Encounter aktif"} className="document-sheet" onClose={closePane}>{paneContent}</Dialog>}
    {dialog === "commands" && <CommandPalette onKnowledge={(tab) => openDialog("knowledge", tab)} onQueue={() => openDialog("queue")} onTemplates={() => openDialog("templates")} state={state} onClose={closeDialog} onEncounter={selectEncounter} onPatient={(id) => openDialog("patient", id)} onMode={(next) => { changeMode(next); closeDialog(); requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>('.composer textarea')?.focus()); }} onNew={() => { startNew(); closeDialog(); }} onFocus={() => smooth(() => { setFocusMode((value) => !value); setMobileNavOpen(false); hideDialog(); })} onContext={() => openDialog("context")}/>}
    {toast && <div className={`toast ${toastError ? "is-error" : ""}`} role={toastError ? "alert" : "status"}>{toastError ? <CircleAlert size={15}/> : <Check size={15}/>}<span>{toast}</span><button aria-label="Tutup notifikasi" onClick={dismissToast}><X size={14}/></button></div>}

    <WorkspaceDialogs storageKeys={storageKeys} encryption={encryption} onStorageReset={allowSave} dialog={dialog} dialogId={dialogId} state={state} dispatch={dispatch} context={context} encounter={encounter} unreadable={unreadable} onClose={closeDialog} notify={notify} onSavePatient={savePatient} onOpen={openDialog} onSelect={selectEncounter}
      onScribe={(transcript) => { setMode("scribe"); generate(transcript, "scribe", false); closeDialog(); }} onPromptReset={() => setPrompt("")} onUnreadableCleared={() => setUnreadable(null)}/>
  </div>;
}
