"use client";

import type { ReactNode } from "react";
import type { Message } from "../lib/workspace";
import { analysisView, type AnalysisView } from "../lib/aadi/analysis-view";
import { actionVerb, therapyCheckTitle } from "../lib/aadi/presentation";
import { GuidelineCitations } from "./guideline-citations";

const focusTitle = { workup: "Pemeriksaan penunjang", icd10: "Kode ICD-10", refer: "Rujukan" } as const;

function Section({ title, number, children }: { title: string; number?: string; children: ReactNode }) {
  return <section className="analysis-section" aria-label={title}><h3>{number && `${number}. `}{title}</h3>{children}</section>;
}

function ReportTable({ label, columns, rows }: { label: string; columns: string[]; rows: string[][] }) {
  return <div className="analysis-table-wrap"><table aria-label={label}>
    <thead><tr>{columns.map((column) => <th key={column} scope="col">{column}</th>)}</tr></thead>
    <tbody>{rows.map(([label, ...cells], index) => <tr key={index}>
      <th scope="row">{label}</th>
      {cells.map((cell, column) => <td key={column}>{cell}</td>)}
    </tr>)}</tbody>
  </table></div>;
}

const unavailable = "Belum tersedia";
// Gaffer's authored mapping for the exact synthetic preview case and its two cited excerpts.
const demoComplaint = "Keluhan utama: Kasus sintetis untuk demo laporan inline. Laki-laki 52 tahun dengan poliuria dan polidipsia selama 2 bulan. Glukosa puasa 162 dan 158 mg/dL pada hari berbeda, HbA1c 7,6%. Bagaimana menilai kemungkinan diabetes melitus tipe 2 di layanan primer berdasarkan pedoman Indonesia?";
const demoReferenceIds = ["c8e3c3ee-51df-4592-aed3-d39a42a69381", "1379a92e-9b3e-76cc-fa9f-b518c199b111"];
const demoEvidenceRows = [
  ["Poliuria & polidipsia", "Mendukung gejala klasik"],
  ["GDP 162 mg/dL", "Memenuhi kriteria diabetes"],
  ["GDP 158 mg/dL", "Memenuhi kriteria diabetes"],
  ["HbA1c 7,6%", "Perlu referensi tambahan untuk validasi ambang diagnostik"],
];
const reviewLabels = { draft: "Asesmen Awal", reviewed: "Ditinjau", final: "Final" } as const;
const Lines = ({ items }: { items: string[] }) => items.length > 0 ? <ul>{items.map((item, index) => <li key={index}>{item}</li>)}</ul> : null;

function Focus({ view }: { view: AnalysisView }) {
  if (view.focus === "workup") {
    const tests = view.nextSteps.filter((s) => s.kind === "test");
    return <Section title={focusTitle.workup}>{tests.length ? <ul>{tests.map((s, index) => <li key={index}><strong>{s.item}</strong> · {s.indication ?? "indikasi belum dituliskan"} · {s.reason}</li>)}</ul> : <p>AADI belum mengusulkan pemeriksaan penunjang.</p>}</Section>;
  }
  if (view.focus === "icd10") return <Section title={focusTitle.icd10}>{view.tiers.map((tier) => tier.items.length > 0 && <div key={tier.key}><h4>{tier.title}</h4><ul>{tier.items.map((d, index) => <li key={index}><code>{d.icd10}</code> {d.label}</li>)}</ul></div>)}</Section>;
  if (view.focus === "refer") return <Section title={focusTitle.refer}>{view.therapy?.disposition ? <p><strong>Keputusan:</strong> {view.therapy.disposition}</p> : <p>Disposisi belum dapat ditetapkan dari data yang ada.</p>}<Lines items={view.tiers[0].items.map((d) => `Diagnosis kerja: ${d.label} (${d.icd10})`)}/></Section>;
  return null;
}

/** Browser presentation of the stored analysis and its existing evidence gate. */
export function AnalysisDocument({ message, citePrefix }: { message: Message; citePrefix: string }) {
  const view = analysisView(message);
  if (!view) return null;
  const { discussion, nextSteps, therapy, education, citations } = view;
  const likely = view.tiers.find((tier) => tier.key === "likely")?.items ?? [];
  const priorities = view.tiers.find((tier) => tier.key === "cannotMiss")?.items ?? [];
  const lead = likely[0];
  const hasDemoEvidence = discussion.facts.includes(demoComplaint)
    && demoReferenceIds.every((id) => citations.some((citation) => citation.id === id));
  const diagnosis = lead ? `${lead.label} (${lead.icd10})` : unavailable;
  const facts = discussion.facts.map((fact) => {
    const separator = fact.indexOf(": ");
    return [fact.slice(0, separator), fact.slice(separator + 2)];
  });
  const patient = facts.find(([label]) => label === "Pasien")?.[1] ?? unavailable;
  return <div className="analysis-document clinical-report">
    <header className="clinical-report-header">
      <p>SENTRAPEDIA</p>
      <h2>Laporan Analisis Kasus Klinis</h2>
      <p>Sistem Pendukung Keputusan Klinis · Sentraverse Intelligence</p>
    </header>
    <ReportTable label="Metadata laporan" columns={["Metadata", "Informasi"]} rows={[
      ["ID Laporan", message.id],
      ["Kasus", diagnosis],
      ["Profil Pasien", patient],
      ["Tingkat Layanan dan Prioritas Klinis", therapy?.disposition || unavailable],
      ["Status Laporan", reviewLabels[message.reviewStatus ?? "draft"]],
    ]}/>

    <Section number="01" title="Ringkasan Klinis">
      <p><strong>Diagnosis paling mungkin:</strong> {diagnosis}</p>
      {lead?.supporting.length ? <><h4>Dasar utama</h4><Lines items={lead.supporting}/></> : null}
    </Section>
    <Section number="02" title="Gambaran Klinis">
      {facts.length ? <ReportTable label="Data klinis tersedia" columns={["Parameter", "Temuan"]} rows={facts}/> : <p>{unavailable}</p>}
      <h4>Data yang perlu dilengkapi</h4>
      {discussion.missing.length ? <Lines items={discussion.missing}/> : <p>{unavailable}</p>}
    </Section>
    <Section number="03" title="Asesmen Klinis">
      <p>{discussion.note || unavailable}</p>
    </Section>
    <Section number="04" title="Penalaran Diagnostik">
      {view.focus === "icd10" && <Focus view={view}/>}
      {view.tiers.map((tier) => <section key={tier.key} aria-label={tier.title}>
        <h4>{tier.title}</h4>
        {tier.items.length ? <ul className="analysis-diagnoses">{tier.items.map((item, index) => <li key={index}>
          <p><strong>{item.label}</strong> · {item.icd10} · {item.status}</p>
          {item.supporting.length > 0 && <><h5>Mendukung</h5><Lines items={item.supporting}/></>}
          {item.opposing.length > 0 && <><h5>Menyangkal</h5><Lines items={item.opposing}/></>}
        </li>)}</ul> : <p>Tidak ada kandidat pada tingkat ini.</p>}
      </section>)}
    </Section>
    <Section number="05" title="Tanda Bahaya dan Keselamatan Klinis">
      <h4>Kondisi yang perlu disaring</h4>
      {priorities.length ? <Lines items={priorities.map((item) => `${item.label} (${item.icd10})`)}/> : <p>{unavailable}</p>}
      <p><strong>Disposisi:</strong> {therapy?.disposition || unavailable}</p>
      {view.focus === "refer" && <Focus view={view}/>}
    </Section>
    <Section number="06" title="Rencana Pemeriksaan Diagnostik">
      {view.focus === "workup" && <Focus view={view}/>}
      {nextSteps.length ? <ReportTable label="Langkah diagnostik" columns={["Langkah", "Jenis", "Tujuan", "Indikasi"]} rows={nextSteps.map((step) => [step.item, actionVerb[step.kind], step.reason || unavailable, step.indication || unavailable])}/> : <p>{unavailable}</p>}
    </Section>
    <Section number="07" title="Strategi Tata Laksana">
      <h4>Usulan terapi</h4>
      {therapy?.removed ? <p className="analysis-note">Terapi tidak ditampilkan: {therapy.removed}</p> : therapy?.lines.length ? <>
        <p>Untuk {therapy.forDiagnosis}:</p>
        {therapy.withheld && <p className="analysis-note">{therapy.withheld}</p>}
        <ul className="analysis-regimen">{therapy.lines.map((line, index) => <li key={index} data-gate={line.status}>{line.text}{line.status !== "verified" && <span className="analysis-gate-tag">{therapyCheckTitle}</span>}{line.warning && <p className="analysis-drug-warning"><strong>Peringatan:</strong> {line.warning}</p>}</li>)}</ul>
      </> : <p>Belum ada usulan terapi dari AADI untuk kasus ini.</p>}
    </Section>
    <Section number="08" title="Telaah Obat dan Keamanan Terapi">
      <h4>Interaksi obat</h4>
      {therapy?.interactions.length ? <Lines items={therapy.interactions}/> : <p>{unavailable}</p>}
      <h4>Kontraindikasi</h4>
      {therapy?.contraindications.length ? <Lines items={therapy.contraindications}/> : <p>{unavailable}</p>}
    </Section>
    <Section number="09" title="Komunikasi dan Edukasi Pasien">
      {education.length ? <Lines items={education}/> : <p>{unavailable}</p>}
    </Section>
    <Section number="10" title="Tindak Lanjut dan Pemantauan">
      <ReportTable label="Rencana tindak lanjut" columns={["Parameter", "Rencana"]} rows={[
        ["Arahan tindak lanjut", "Lihat edukasi dan tindak lanjut pada bagian 09."],
        ["Jadwal dan parameter pemantauan", unavailable],
      ]}/>
    </Section>
    <Section number="11" title="BUKTI & RUJUKAN KLINIS">
      {citations.length ? <GuidelineCitations items={citations} idPrefix={citePrefix} nested/> : <p>Belum ada kutipan TheOracle untuk laporan ini.</p>}
      <h4>Pemetaan Temuan terhadap Pedoman</h4>
      {hasDemoEvidence
        ? <ReportTable label="Kesesuaian temuan dengan pedoman" columns={["Temuan Pasien", "Kesesuaian Pedoman"]} rows={demoEvidenceRows}/>
        : <p>Pemetaan temuan terhadap kutipan belum tersedia.</p>}
      <h4>Simpulan Bukti Klinis</h4>
      <p>{hasDemoEvidence ? "Dua hasil GDP memenuhi kriteria diagnostik diabetes berdasarkan pedoman yang dikutip." : "Simpulan berdasarkan kutipan belum tersedia."}</p>
      <p className="analysis-note"><em>Catatan: Status Terverifikasi menunjukkan sumber telah diverifikasi, bukan seluruh kesimpulan klinis otomatis tervalidasi.</em></p>
    </Section>
    <Section number="12" title="Simpulan Klinis">
      <p><strong>Diagnosis kerja:</strong> {diagnosis}</p>
      <p><strong>Disposisi:</strong> {therapy?.disposition || unavailable}</p>
      <p className="analysis-note">Laporan ini mendukung keputusan klinis. Pemeriksaan, penilaian, dan keputusan akhir tetap menjadi tanggung jawab dokter.</p>
    </Section>
  </div>;
}
