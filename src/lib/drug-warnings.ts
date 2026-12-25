import type { AadiTherapy } from "./aadi/contract";
import { rowsOfReport, type EvidenceGateReport } from "./theoracle-evidence-gate";

// Fixed safety warnings the app puts beside a proposed drug, whatever the engine or the retrieved passages say.
// Each entry is clinical content: add or change one only with Gaffer's approval.
type Row = { drug: string; dose: string; route: string };

const ORAL = /\b(?:p\.?o|per\s*os|oral|tablets?|tab|kaplet|kapsul|diminum|makan)\b|\d\s*(?:mg|miligram)\b(?!\s*\/\s*(?:g|gram|ml)\b)/i;
const TOPICAL = /%|\b(?:krim|cream|salep|ointment|gel|losio|lotion|foam|busa|sampo|shampo|shampoo|sabun|topikal|topical|scalp|oles|oleskan|dioles|dioleskan)\b/i;

const warnings: { drug: RegExp; text: string }[] = [
  // Approved 2026-12-26. Sources of the liver risk: BPOM Buletin Berita MESO June 2015; EMA and FDA, both 26 July 2013.
  { drug: /keto[ck]ona[zs]ol|\b(?:tokasid|nizoral)\b/i, text: "Ketokonazol tablet berisiko merusak hati secara berat. Pilihan terakhir: hanya bila obat oles gagal atau tidak mungkin dan obat minum lain tidak dapat dipakai. Sumber risiko: BPOM (2015), EMA dan FDA (2013)." },
];

/** The warning for a drug taken by mouth. A form the row does not make clear counts as oral, and so does a plain amount in mg
 *  ("200 mg untuk infeksi kulit"). Words about something else are not read as the form: the note ("bila krim gagal") and a gel in
 *  the dose ("beri jeda dengan gel antasida"). */
export function drugWarning({ drug, dose, route }: Row): string | undefined {
  const form = [drug, dose.replace(/\bgel\b/gi, ""), route].join(" ");
  return !ORAL.test(form) && TOPICAL.test(form) ? undefined : warnings.find(warning => warning.drug.test(drug))?.text;
}

/** The warning of each regimen row. A row whose dose was withheld may have lost the words that make it a cream ("2%"), so the
 *  name and dose come from its entry in the gate report, which keeps them as drafted. */
export function regimenWarnings(regimen: AadiTherapy["regimen"], gate: EvidenceGateReport | undefined): (string | undefined)[] {
  const rows = gate ? rowsOfReport(gate.drugs, regimen) : [];
  return regimen.map((row, i) => drugWarning({ ...(gate?.drugs[rows.indexOf(i)] ?? row), route: row.route }));
}
