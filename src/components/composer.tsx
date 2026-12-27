"use client";

import { ArrowUp, AudioLines, Check, ChevronDown, Mic, Paperclip, Square } from "lucide-react";
import { PixelLoader } from "./pixel-loader";
import { ChipRow } from "./chip-row";
import { useId, useRef, useState, type KeyboardEvent } from "react";
import { modes, type ModeId } from "../lib/drafts";
import { composerPlaceholder, withOpening } from "../lib/studio";
import { modeCategories } from "../lib/clinical-templates";
import { modelLabel } from "../lib/ui-labels";
import { modeKind, modeKindLabel } from "../lib/aadi/composer";
import type { PersonalTemplate } from "../lib/workflow";
import type { Encounter, Settings } from "../lib/workspace";
import { useDictation } from "./use-dictation";

interface Props { prompt: string; onPrompt: (value: string) => void; mode: ModeId; onMode: (mode: ModeId) => void; settings: Settings; onModel: (model: Settings["model"]) => void; context: string; onContext: () => void; onScribe: () => void; encounter?: Pick<Encounter, "messages">; patientName?: string; templates: PersonalTemplate[]; favorites: string[]; templateKey: string | null; onTemplate: (key: string) => void; onSubmit: () => void; /** Only the mode's opening is written and the encounter has a case: sending uses that case. */ reusesCase?: boolean; /** The typed text names no patient, so an analysis reads it with the encounter's case. */ addsToCase?: boolean; busy: boolean; aadiEnabled?: boolean; analysisError?: string; analysisNoMatch?: boolean; onCancelAnalysis?: () => void; onFallback?: () => void; mismatch?: { onNew: () => void; onKeep: () => void } | null }

const builtInSlashOptions = [...new Set(modeCategories.flatMap((group) => group.modes))].map((id) => {
  const label = modes.find((item) => item.id === id)!.label;
  return { key: `mode:${id}`, label, hint: `/${id} · ${modeKindLabel[modeKind(id)]}`, search: `${id} ${label}` };
});

/** The `/` picker's rows for what follows the slash: favourites first when any exist, then every mode (in the order of Chief's template pack), then personal templates. */
function slashGroups(query: string, templates: PersonalTemplate[], favorites: string[]) {
  const needle = query.toLowerCase();
  const all = [
    ...builtInSlashOptions,
    ...templates.map((item) => ({ key: `template:${item.id}`, label: item.name, hint: "", search: item.name })),
  ].filter((option) => option.search.toLowerCase().includes(needle));
  return [
    { label: "Favorit", options: favorites.flatMap((key) => all.filter((option) => option.key === key)) },
    { label: "Mode", options: all.filter((option) => option.key.startsWith("mode:")) },
    { label: "Templat pribadi", options: all.filter((option) => option.key.startsWith("template:")) },
  ].filter((group) => group.options.length);
}

export function Composer(props: Props) {
  const [slashClosed, setSlashClosed] = useState(false);
  const [slashIndex, setSlashIndex] = useState(0);
  const pickerId = useId();
  const command = props.prompt.match(/^\/([^\s]*)$/);
  const groups = command ? slashGroups(command[1], props.templates, props.favorites) : [];
  const options = groups.flatMap((group) => group.options);
  const slashOpen = Boolean(command && !slashClosed);
  const current = props.templateKey ?? `mode:${props.mode}`;
  // Dictation adds each phrase to what is already written; switching mode never clears the text.
  const dictation = useDictation(props.settings.language, (text) => props.onPrompt(`${props.prompt}${props.prompt && !/\s$/.test(props.prompt) ? " " : ""}${text}`));
  function choose(key: string) { if (key.startsWith("mode:")) props.onMode(key.slice(5) as ModeId); else props.onTemplate(key); props.onPrompt(props.prompt.replace(/^\/[^\s]*\s?/, "")); setSlashClosed(true); }
  function chooseActiveOption() {
    const option = options[slashIndex];
    if (option) choose(option.key);
  }
  // A guide chip or a mode chip changes the text and leaves the caret after it.
  const box = useRef<HTMLTextAreaElement>(null);
  const place = (caret: number) => requestAnimationFrame(() => { box.current?.focus(); box.current?.setSelectionRange(caret, caret); });
  // A mode chip puts the mode's sentence in front of the text and waits, keeping what is written; only Enter or the send button ever submits.
  const chip = (id: ModeId) => { const next = withOpening(props.prompt, id); props.onMode(id); props.onPrompt(next); place(next.length); };
  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.nativeEvent.isComposing) return;
    if (slashOpen) {
      if (e.key === "Escape") { e.preventDefault(); setSlashClosed(true); return; }
      if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); const next = Math.max(0, Math.min(options.length - 1, slashIndex + (e.key === "ArrowDown" ? 1 : -1))); setSlashIndex(next); document.getElementById(`${pickerId}-${next}`)?.scrollIntoView({ block: "nearest" }); return; }
      if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); chooseActiveOption(); return; }
    }
    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); if (props.prompt.trim()) props.onSubmit(); }
  }

  return <div className="composer-area"><form className={`composer ${props.busy ? "is-busy" : ""}`} aria-busy={props.busy} onSubmit={(event) => { event.preventDefault(); if (slashOpen) chooseActiveOption(); else props.onSubmit(); }}>
    <textarea ref={box} aria-label="Pertanyaan atau catatan klinis" placeholder={composerPlaceholder(props.mode)} value={props.prompt} onChange={(e) => { props.onPrompt(e.target.value); setSlashClosed(false); setSlashIndex(0); }} aria-controls={slashOpen ? pickerId : undefined} aria-activedescendant={slashOpen && options[slashIndex] ? `${pickerId}-${slashIndex}` : undefined} rows={2} maxLength={30000} onKeyDown={onKeyDown}/>
    <div className="composer-toolbar"><div className="composer-tools-left">
      <button type="button" className="button" title="Mulai Scribe" disabled={props.busy} onClick={props.onScribe}><AudioLines size={15}/><span className="button-label">Mulai Scribe</span></button>
      <button type="button" className={`button ${props.context ? "has-context" : ""}`} title={props.context ? "Ubah Konteks" : "Tambah Konteks"} onClick={props.onContext}><Paperclip size={15}/><span className="button-label">{props.context ? "Ubah Konteks" : "Tambah Konteks"}</span></button>
      <span className="context-status" role="status">{dictation.recording ? <span key="listening" className="listening">Mendengarkan…</span> : <span key="summary">{props.patientName ?? "Tanpa pasien"} · {props.context ? "konteks terisi" : "belum ada konteks"}</span>}</span>
    </div><div className="composer-tools-right">
      {/* Standar/Extended shapes local templates only; an AADI analysis ignores it (UI audit #9). */}
      {!props.aadiEnabled && <div className="model-select"><select aria-label="Format keluaran" value={props.settings.model} onChange={(e) => props.onModel(e.target.value as Settings["model"])}><option value="Standard">{modelLabel("Standard")}</option><option value="Extended">{modelLabel("Extended")}</option></select><ChevronDown size={11}/></div>}
      <button type="button" className="icon-tool mic-button" data-state={dictation.recording ? "listening" : "idle"} aria-pressed={dictation.recording} disabled={dictation.starting} aria-label={dictation.recording ? "Hentikan dikte" : "Dikte ke kolom teks"} title={dictation.recording ? "Mendengarkan · klik untuk berhenti" : "Dikte ke kolom teks (layanan speech browser)"} onClick={dictation.toggle}><Mic size={16}/></button>
      {props.busy && props.aadiEnabled ? <button type="button" className="button square send-button" aria-label="Hentikan analisis" title="Hentikan analisis" onClick={props.onCancelAnalysis}><Square size={13} fill="currentColor"/></button> : <button className="button square send-button" aria-label={props.aadiEnabled ? "Analisis kasus" : "Buat draf"} title={props.aadiEnabled ? "Analisis langsung · Enter" : "Buat draf · Enter"} disabled={!props.prompt.trim() || props.busy}>{props.busy ? <PixelLoader label="Sedang menyusun draf…"/> : <ArrowUp size={18}/>}</button>}
    </div></div>
  </form>
    <ChipRow encounter={props.encounter} mode={props.mode} templateKey={props.templateKey} templates={props.templates} busy={props.busy} onChip={chip}/>
    {dictation.error &&<div className="composer-analysis"><p className="form-warning" role="alert">{dictation.error}</p></div>}
    {props.reusesCase && <p className="form-hint" role="status">Kirim langsung untuk memakai kasus di encounter ini, atau tulis kasus lain.</p>}
    {props.aadiEnabled && props.addsToCase && <p className="form-hint" role="status">Dianalisis bersama kasus di encounter ini. Untuk pasien lain, pilih Baru.</p>}
    {props.aadiEnabled && <p className="form-hint">Sebelum mengirim ke layanan AI, hapus identitas pasien dari pertanyaan, catatan, dan konteks.</p>}
    {props.mismatch && <div className="composer-analysis"><p className="form-warning" role="alert">Data usia/jenis kelamin berbeda dari encounter ini. <button type="button" className="text-button" onClick={props.mismatch.onNew}>Kasus baru</button> <button type="button" className="text-button" onClick={props.mismatch.onKeep}>Tetap di encounter ini</button></p></div>}
    {/* No relevant guideline passage: retrying the same text gives the same answer, so the doctor is asked to add findings instead. */}
    {props.aadiEnabled && props.analysisError && props.analysisNoMatch && <div className="composer-analysis"><div className="form-warning no-evidence" role="alert"><strong>Tidak ada bukti di Oracle</strong><p>{props.analysisError}</p><p>Tanpa kutipan pedoman yang relevan, Sentrapedia tidak menyusun diagnosis atau terapi. Perjelas keluhan utama atau tambahkan temuan klinis, lalu analisis lagi.</p>{props.prompt.trim() && !props.busy && props.onFallback && <div className="form-warning-actions"><button type="button" className="button" onClick={props.onFallback}>Susun draf SOAP lokal</button></div>}</div></div>}
    {props.aadiEnabled && props.analysisError && !props.analysisNoMatch && <div className="composer-analysis"><div className="form-warning" role="alert"><p className="form-warning-message">{props.analysisError}</p>{props.prompt.trim() && !props.busy && <div className="form-warning-actions"><button type="button" className="button" onClick={props.onSubmit}>Coba lagi</button>{props.onFallback && <button type="button" className="button" onClick={props.onFallback}>Susun draf SOAP lokal</button>}</div>}</div></div>}
    {/* Options are the rows themselves: focus stays in the textarea, which points at the active row. */}
    {slashOpen && <div className="slash-picker" id={pickerId} role="listbox" aria-label="Pilih templat">
      {groups.map((group, groupIndex) => {
        const groupStart = groups.slice(0, groupIndex).reduce((total, earlier) => total + earlier.options.length, 0);
        return <div key={group.label} role="group" aria-label={group.label}>
          <span className="slash-label" aria-hidden="true">{group.label}</span>
          {group.options.map((item, i) => {
            const at = groupStart + i;
            return <div role="option" aria-selected={slashIndex === at} id={`${pickerId}-${at}`} key={`${group.label}-${item.key}`} onPointerDown={(event) => event.preventDefault()} onClick={() => choose(item.key)}>
              <strong>{item.label}</strong>{item.key === current ? <Check size={14} aria-label="dipakai"/> : item.hint && <span>{item.hint}</span>}
            </div>;
          })}
        </div>;
      })}
      {!options.length && <p>Tidak ada templat yang cocok.</p>}
    </div>}
  </div>;
}
