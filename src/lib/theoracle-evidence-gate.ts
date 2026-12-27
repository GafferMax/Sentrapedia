import type { AadiResult, AadiTherapy } from "./aadi/contract";
import { MAX_GROUNDING_EVIDENCE, validTheOracleGrounding, type TheOracleGroundingBundle } from "./theoracle-grounding-types";
import { catalogueIndex, referenceIncludes, type CatalogueEntry } from "./theoracle";
import { objectLike } from "./guards";

export type GateStatus = "verified" | "doseRemoved" | "removed";
// `dose` (and `drug`) are the raw model strings, kept for audit only; never display them.
// `cut`: part of what this withheld dose was judged on (route, duration, note) is no longer in the shown row, so no later gate may verify it.
export interface GateDrug { drug: string; dose: string; status: GateStatus; evidenceIds: string[]; cut?: boolean }
export interface EvidenceGateReport { forDiagnosis: { icd10: string; label: string }; therapyRemoved: boolean; reason: string; drugs: GateDrug[] }

const GATE_STATUSES: readonly unknown[] = ["verified", "doseRemoved", "removed"];
export function validGate(value: unknown): value is EvidenceGateReport {
  return objectLike(value) && objectLike(value.forDiagnosis) && typeof value.forDiagnosis.icd10 === "string" && typeof value.forDiagnosis.label === "string" && typeof value.therapyRemoved === "boolean" && typeof value.reason === "string" && Array.isArray(value.drugs)
    && value.drugs.every(d => objectLike(d) && typeof d.drug === "string" && typeof d.dose === "string" && GATE_STATUSES.includes(d.status) && Array.isArray(d.evidenceIds) && d.evidenceIds.every(id => typeof id === "string") && (d.cut === undefined || typeof d.cut === "boolean"));
}

const UNVERIFIED = " (belum terverifikasi)";
const UNITS = { mg: "(?:mg|miligram)", mcg: "(?:mcg|µg|μg|ug|mikrogram)", g: "(?:g|gram)", iu: "(?:iu|ui|units?|u)", ml: "(?:ml|mililiter)", meq: "(?:meq)", mmol: "(?:mmol)", tetes: "(?:tetes|gtt)", semprotan: "(?:semprotan|semprot|spray)", puff: "(?:puff)", tablet: "(?:tablets?|tabs?|kaplets?)", kapsul: "(?:kapsul|kaps|capsules?)", "%": "%" };
// Drop, spray, puff, tablet and capsule counts are doses too: "1-2 semprotan" or "2 tablet" must appear in the passage like "500 mg".
// So are percent concentrations ("krim 5%") and a bare U, read as IU ("10 U" matches "10 IU" or "10 unit").
const UNIT: Record<string, string> = { ...UNITS, gtt: UNITS.tetes, semprot: UNITS.semprotan, spray: UNITS.semprotan, "µg": UNITS.mcg, "μg": UNITS.mcg, ug: UNITS.mcg, mikrogram: UNITS.mcg, miligram: UNITS.mg, gram: UNITS.g, ui: UNITS.iu, unit: UNITS.iu, units: UNITS.iu, u: UNITS.iu, mililiter: UNITS.ml, tablets: UNITS.tablet, tab: UNITS.tablet, tabs: UNITS.tablet, kaplet: UNITS.tablet, kaplets: UNITS.tablet, kaps: UNITS.kapsul, capsule: UNITS.kapsul, capsules: UNITS.kapsul };
// 1.200.000 and 1,200,000 are one number (thousands separators); "2,4 juta IU" keeps its multiplier.
const NUMBER = String.raw`(?:\d{1,3}(?:[.,]\d{3})+(?:[.,]\d+)?|\d+(?:[.,]\d+)?)(?:\s*(?:juta|ribu|million))?`;
// Range separators: hyphen and its Unicode forms (U+2010-2014), the minus sign U+2212 that FORNAS uses ("4−8 mL"),
// "~", "s/d", "sampai" and "hingga". Both ends are checked whichever is used: "250—500 mg" is not verified by "500 mg".
const DASH = "\\-‐‑‒–—−~";
const RANGE = String.raw`\s*(?:[${DASH}]|s\.?\/d\.?|s\.d\.?|sampai|hingga)\s*`;
// A strength, or a pair such as 5-40 mg (range) or 875/125 mg (combination) whose numbers share one unit.
const STRENGTH = new RegExp(String.raw`(?:(${NUMBER})(?:${RANGE}|\s*\/\s*))?(${NUMBER})\s*(tablets?|tabs?|kaplets?|kapsul|kaps|capsules?|mikrogram|miligram|mililiter|semprotan|semprot|spray|puff|tetes|gtt|gram|units?|mmol|meq|mcg|µg|μg|ug|mg|ui|iu|ml|g|u|%)(?:(?<=%)|\b)`, "gi");
// Per-unit tails such as "/5 ml", "/kg/24 jam" or "/m2"; a drug name after a slash is not one of them.
const PER = String.raw`(?:\s*(?:\/|\bper\b)\s*(?:\d[\d.,]*\s*)?(?:(?:ml|dl|l|vial|ampul|amp|tablet|tab|kapsul|kaps|kg\s*bb|kgbb|kilogram|kg|m2|hari|dosis|kali|jam|menit|mnt|detik)\b|m²))*(?:\s*(?:bb|berat\s*badan)\b)?`;
const SAFETY_TERM = /kontraindikasi|interaksi|hindari|jangan diberikan/;
// Two or more tablets per dose ("3 x 2 tablet", "2 tablet, 3 kali", "3 kali sehari 2 tablet", "2 kapsul sekaligus"): a strength just before it is tablet content, not a dose.
const TABLETS = String.raw`(?:1${RANGE})?[2-9]\s*(?:tablet|tab|kapsul|kaps|kaplet)s?\b`;
const UNITS_PER_DOSE = new RegExp(String.raw`\d+\s*[x×]\s*${TABLETS}|(?:^|[^\d.,/])${TABLETS}[\s,;]*(?:\d+\s*(?:[x×]|kali)|sekaligus|sekali|per\s*kali|tiap\s*kali)|\d+\s*kali\s*sehari[\s,;]*${TABLETS}`, "i");
// A passage doses with a strength when one of its occurrences is not followed, within 80 characters, by a multi-tablet dose;
// a tablet or capsule count is itself the dose.
const COUNTED = /(?:tablets?|tabs?|kaplets?|kapsul|kaps|capsules?)$/i;
// Only a strength the drug owns counts (`spans`, see `owned`); the tablet check reads the whole passage ("Diosmin 450 mg + Hesperidin
// 50 mg 3 x 2 tablet").
// A range counts only as the drug's own first strength: "parasetamol 500 mg; ibuprofen 200-400 mg" does not dose parasetamol 300 mg.
const FIRST_STRENGTH = new RegExp(STRENGTH.source, "i");
// A daily total ("1 mg/hari", "0,5-1,5 mg per hari", "1 mg sehari", "/kgBB/24 jam", "dibagi dalam 3 dosis", "dosis harian 1 mg",
// "sehari 1 mg", "dalam 24 jam", "/hr") is not the amount of each of several doses (`several`, as in 3x1mg or 1mg 3 kali sehari), unless the source
// writes a frequency of 2 or more before it ("3 x 500 mg/hari", "3 x 2-3 tetes sehari"). "500 mg sehari 3 kali", "3 kali
// sehari 500 mg" and "500 mg/8 jam" are per dose.
const FREQUENCY_BEFORE = new RegExp(String.raw`(?<![\d.,])(?:[2-9]|[1-9]\d+)\s*(?:[x×]|kali)\s*(?:sehari\s*)?(?:${NUMBER}${RANGE})?$`, "i");
const DAILY = (text: string, from: number, at: number, end: number) => {
  const tail = text.slice(end).match(new RegExp(`^${PER}`, "i"))![0];
  const before = text.slice(Math.max(from, at - 30), at);
  return /hari|24\s*jam/i.test(tail) || /^\s*(?:(?:sehari|per\s*hari)(?!\s*\d+\s*(?:[x×]|kali))|,?\s*(?:dibagi|terbagi)|\/\s*hr\b|dalam\s*24\s*jam)/i.test(text.slice(end + tail.length))
    || (/(?:sehari|harian|per\s*hari)\s*:?\s*$/i.test(before) && !/\d\s*(?:[x×]|kali)\s*sehari\s*:?\s*$/i.test(before));
};
// Within a daily range ("500-2000 mg/hari") several doses fit when together they stay inside it: 2 x 500 mg, not 2 x 2000 mg.
// Only used for the diabetes entries (`times` is 0 elsewhere).
const dailyTotal = (pattern: RegExp, m: RegExpMatchArray, times: number) => times > 0 && m[1] !== undefined && inRange(pattern, m) && inside.get(pattern)! * times <= amount(m[2]);
const doses = (pattern: RegExp, text: string, from: number, spans: [number, number][], several = false, times = 0) => [...text.matchAll(new RegExp(pattern.source, "gi"))]
  .some(m => spans.some(([a, b]) => m.index >= a && m.index < b) && (m[1] === undefined || (inRange(pattern, m) && !FIRST_STRENGTH.test(text.slice(from, m.index))))
    && !(several && DAILY(text, from, m.index, m.index + m[0].length) && !FREQUENCY_BEFORE.test(text.slice(from, m.index)) && !dailyTotal(pattern, m, times))
    && (COUNTED.test(m[0]) || !UNITS_PER_DOSE.test(text.slice(m.index + m[0].length, m.index + m[0].length + 80))));
// A single dose strength may also match a source range of the same unit and per-kg form ("6 mg" in "3 x 6-12 mg"); `inside`
// holds its value for that pattern, and the range must contain it. Only the dose gets such a pattern, never a safety threshold.
const inside = new WeakMap<RegExp, number>();
const scaleOf = (value: string) => /(?:juta|million)$/.test(value) ? 1e6 : /ribu$/.test(value) ? 1e3 : 1;
// Thousands separators only after a leading 1-9 ("1.200.000"); "0,125" is a decimal. Anything else unreadable is NaN and fails.
const amount = (value: string, scale = scaleOf(value)) => {
  const digits = value.replace(/\s*(?:juta|ribu|million)$/, "");
  return scale * Number(/^[1-9]\d{0,2}(?:[.,]\d{3})+$/.test(digits) ? digits.replace(/[.,]/g, "") : digits.replace(",", "."));
};
// A multiplier written once covers both ends ("1,2-2,4 juta IU"); a lower end with its own, different multiplier does not count.
const inRange = (pattern: RegExp, m: RegExpMatchArray) => {
  const value = inside.get(pattern);
  const high = scaleOf(m[2]), low = scaleOf(m[1]);
  if (value === undefined || (low !== 1 && low !== high)) return false;
  const [lo, hi] = [amount(m[1], high), amount(m[2], high)];
  return lo <= hi && lo <= value && value <= hi;
};

// English and Indonesian spellings of generic names converge: amoxicillin and amoksisilin -> amoksisilin,
// chlorpheniramine and klorfeniramin -> klorfeniramin.
// "Primaquin" and "primakuin" converge too.
function spell(word: string): string {
  return word.replace(/qu/g, "ku").replace(/ph/g, "f").replace(/th/g, "t").replace(/ch/g, "k").replace(/x/g, "ks").replace(/c(?=[eiy])/g, "s").replace(/c/g, "k").replace(/y/g, "i").replace(/(.)\1+/g, "$1").replace(/(.{4,})e$/, "$1");
}
// The OAT dose tables write the drugs as INH, RIF, PZA and EMB (Gaffer, 2026-10-23); each reads as the drug's name.
const ABBREVIATIONS: Record<string, string> = { inh: "isoniazid", rif: "rifampisin", pza: "pirazinamid", emb: "etambutol" };
const tokens = (text: string) => text.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").split(/[^a-z]+/).filter(Boolean).map(spell).map(word => ABBREVIATIONS[word] ?? word);
const names = (drug: string) => tokens(drug).filter(word => word.length >= 4);
const mentions = (passage: string[], drug: string) => { const wanted = names(drug); return wanted.length > 0 && wanted.every(word => passage.includes(word)); };
// A drug's window is the 200 characters after each mention of its first name word, cut at the next lettered item ("b." or "B.",
// not the unit of "2 g.") or bullet: "a. zidovudin 300 mg b. lamivudin 150 mg" does not dose lamivudin 300 mg.
const OWN_END = /(?:^|(?<!\d)\s)[A-Za-z][.)]\s|[•]|\n\s*-/;
// Within it a strength belongs to the drug whose name came last before it. A word that is not a known population, phase, form,
// route, timing, function or unit word (ALLOWED) and not the drug's own name names something else, and the strengths after it are
// not the drug's until its own name comes back. An unknown word fails safe: "parasetamol 500 mg; ibuprofen 400 mg", "rifampisin,
// INH 300 mg", "500 mg dengan glibenklamid 5 mg", "isosorbid dinitrat/nitrogliserin 0,4 mg" and "kalsium glukonat 1 g" do not dose
// the first drug, while "dewasa 500 mg; anak 250 mg" and "dapat dinaikkan sampai 40 mg" do. Three exceptions:
// - a bracket after the name (and its salt words) holding one short capital or only the drug's own and salt words is an alias:
//   "Efavirenz (EFV) 600 mg", "klorfeniramin maleat (CTM) 3 x 4 mg"; any other bracket is read word by word ("(atau ibuprofen)
//   400 mg", "(dengan HCT)", "dosis anak (TDF)");
// - in a FORNAS passage, form "1." before the entry's first strength, or the next form number, returns the strength to the
//   entry's drug ("... (TR-PB) 1. granula 3 g", "... Asma ... 2. cairan ih 0,25 mg/mL"), unless a new numbered entry began
//   ("2 btl/bulan. 10 timolol ... 1. tts mata 0,25%"); another "1." ("Ibuprofen 1. tab 400 mg") does not;
// - after a ")" closing a group opened before the name, a count per administration is the group's: "(Diosmin 450 mg + Hesperidin
//   50 mg) 3 x 2 tablet", "(Karbogliserin / Gliserin 10% atau ... Dokusat 0.5%) 3 x 2-3 tetes".
// A model-written combination's other name is a partner after a strength with no new mention of the drug in between, or after a
// ",", ";", "(", "atau", "dan" or "serta": neither "Parasetamol/Ibuprofen" 400 mg from "parasetamol 500 mg; ibuprofen 400 mg" or "parasetamol,
// ibuprofen 400 mg", nor "Amoxicillin clavulanate" 125 mg from "amoksisilin 500 mg + asam klavulanat 125 mg". Only name words of
// four or more letters are the drug's own ("Rifampisin + INH" does not own "INH 300 mg"). Once a vitamin is named, a letter code
// is a name: "vitamin K 1 mg, vitamin C 500 mg" doses vitamin K 1 mg only, "vitamin B1 100 mg, B6 10 mg" B1 100 mg only. A
// column table (the name right after another name, across "|" too, then two strengths in a row, the second not a tablet or
// capsule count) is not read: "Parasetamol Ibuprofen 500 mg 400 mg", "| Parasetamol | Ibuprofen |\n| Dewasa | 500 mg | 400 mg |".
// Salt and ester words, never a drug alone ("klorfeniramin maleat 3 x 4 mg"); natrium, kalium and kalsium are drugs alone.
const SALTS = ["maleat", "mesilat", "mesylate", "besilat", "tartrat", "suksinat", "hidroklorida", "hcl", "hidrobromida", "sulfat", "fosfat", "sitrat", "asetat", "laktat", "glukonat", "klorida", "trihidrat", "monohidrat", "dihidrat", "propionat", "dipropionat", "valerat", "asetonid", "furoat", "dekanoat", "palmitat", "trometamol"];
const SALT = new Set(SALTS.map(spell));
const ALLOWED = new Set([...SALTS, "anak", "dewasa", "lansia", "bayi", "neonatus", "remaja", "pediatrik", "wanita", "pria", "pasien", "dosis", "maks", "maksimal", "maksimum", "awal", "mula", "mulai", "kemudian", "lalu", "dilanjutkan", "selanjutnya", "pemeliharaan", "rumatan", "diberikan", "pemberian", "sebanyak", "setiap", "tiap", "selama", "sekali", "kali", "sehari", "harian", "hari", "minggu", "bulan", "tahun", "jam", "menit", "mnt", "detik", "pagi", "siang", "sore", "malam", "sebelum", "sesudah", "setelah", "makan", "tidur", "diulang", "dibagi", "terbagi", "dinaikkan", "ditingkatkan", "diturunkan", "dititrasi", "dapat", "bisa", "bila", "jika", "apabila", "perlu", "untuk", "pada", "bagi", "dengan", "dalam", "dan", "atau", "serta", "yang", "per", "sampai", "hingga", "sd", "ke", "di", "berat", "badan", "usia", "umur", "rawat", "inap", "jalan", "nyeri", "ringan", "sedang", "tunggal", "bolus", "drip", "pelan", "perlahan", "bb", "kgbb", "kg", "mg", "mcg", "ml", "dl", "iu", "unit", "gram", "juta", "ribu", "mmol", "x", "tablet", "tab", "kapsul", "kaps", "kaplet", "sirup", "suspensi", "drop", "tetes", "gtt", "puff", "semprot", "semprotan", "spray", "injeksi", "inj", "infus", "salep", "krim", "gel", "larutan", "serbuk", "granul", "granula", "supositoria", "ampul", "amp", "vial", "oral", "intravena", "intramuskular", "subkutan", "rektal", "topikal", "inhalasi", "iv", "im", "sc", "po", "ih", "sl", "prn", "od", "bid", "tid", "qid", "qd", "hs",
  // more forms and insulin regimen words
  "pasta", "losion", "lotion", "bedak", "sampo", "ovula", "solusio", "inhaler", "nebulisasi", "patch", "transdermal", "basal", "prandial", "forte",
  // symptoms and course, never a drug name ("Parasetamol, demam ringan, 500 mg")
  "demam", "batuk", "mual", "muntah", "diare", "gatal", "akut", "kronik", "kronis", "khusus", "hanya", "terutama",
  // FORNAS form abbreviations ("1. tts mata 0,25%", "1. tab sal selaput 5 mg", "2. cairan ih 0,25 mg/mL")
  "tts", "mata", "telinga", "hidung", "sal", "salut", "selaput", "enterik", "serb", "cairan", "sir", "susp", "supp", "lar", "aerosol", "nebul", "film", "lepas", "lambat", "kunyah", "dispersibel", "btl", "tbg"].map(spell));
const ALIAS = /^((?:\s+\p{L}+){0,2})\s*\(([^()\d]{0,60})\)/u;
const VITAMIN = /^[A-K]\d{0,2}$/;
const COLUMNS = new RegExp(String.raw`^[\s|]*(?:[A-Za-z]+[\s|:]*)?(?:${STRENGTH.source})[\s|]*(?:${STRENGTH.source})`, "i");
const FORNAS_FORM = /(?<![\d.,])\d{1,2}\.\s/g;
const ENTRY = /(?:^|\s)\d{1,3}\s+$/;
const SHARED = /(?:tablets?|tabs?|kaplets?|kapsul|kaps|capsules?|tetes|gtt|puff|semprotan|semprot|spray)$/i;
const ownedSpans = (win: string, own: string[], partners: string[], code: string | undefined, fornas: boolean) => {
  const bracket = win.match(ALIAS);
  const named = (word: string) => tokens(word).every(t => own.includes(t) || SALT.has(t));
  const inside = bracket?.[2].trim() ?? "";
  const alias = bracket && bracket[1].split(/\s+/).filter(Boolean).every(named) && (/^[A-Z]{2,5}$/.test(inside) || inside.split(/[^\p{L}]+/u).filter(Boolean).every(named)) ? bracket[0].length : 0;
  const strengths = [...win.matchAll(STRENGTH)];
  const events = [
    ...strengths.map(m => ({ at: m.index, kind: "strength", m })),
    ...[...win.matchAll(/\p{L}+\d*/gu)].filter(w => w.index >= alias && !strengths.some(s => w.index >= s.index && w.index < s.index + s[0].length)).map(m => ({ at: m.index, kind: "word", m })),
    ...(fornas ? [...win.matchAll(FORNAS_FORM)].map(m => ({ at: m.index, kind: "form", m })) : []),
    ...[...win.matchAll(/[(),;]/g)].filter(m => m.index >= alias && !(m[0] === "," && /\d/.test(win[m.index + 1] ?? ""))).map(m => ({ at: m.index, kind: "mark", m })),
  ].sort((a, b) => a.at - b.at);
  const spans: [number, number][] = [];
  let owner = "self", entry = false, depth = 0, dosed = false, mentioned = false, separated = false, form = 0, vitamin = own[0] === "vitamin";
  for (const { at, kind, m } of events) {
    if (kind === "strength") {
      if (owner === "self" || (owner === "group" && SHARED.test(m[3]))) spans.push([at, at + m[0].length]);
      dosed = true; mentioned = false;
    } else if (kind === "form") {
      const n = Number(m[0].trim().slice(0, -1));
      if (!entry && (n === 1 ? !dosed : n === form + 1)) owner = "self";
      form = n;
    } else if (kind === "mark") {
      if (m[0] !== ")") separated = true;
      if (m[0] === "(") depth++; else if (m[0] === ")") { if (depth) depth--; else owner = "group"; }
    } else if (vitamin && (VITAMIN.test(m[0]) || (VITAMIN.test(m[0].toUpperCase()) && (/vit(?:amin)?\.?\s*$/i.test(win.slice(0, at)) || !win.slice(0, at).trim())))) {
      owner = m[0].toLowerCase() === code ? "self" : "other";
    } else {
      const words = tokens(m[0]).filter(word => word.length >= 2);
      vitamin ||= words.includes("vitamin");
      if (words.includes(own[0])) { owner = "self"; mentioned = true; separated = false; }
      else if (words.some(word => partners.includes(word))) owner = (dosed && !mentioned) || separated ? "other" : "self";
      else if (words.some(word => ["atau", "dan", "serta"].includes(word))) separated = true;
      else if (words.some(word => !own.includes(word) && !ALLOWED.has(word))) { owner = "other"; entry ||= ENTRY.test(win.slice(0, at)); }
    }
  }
  return spans;
};
// The window opens after the drug's first name word, and only where the clause also holds its other name words, before or after
// it: "natrium diklofenak 50 mg" and "amoksisilin 500 mg + asam klavulanat" dose; the "isosorbid" of "; isosorbid mononitrat"
// does not open a window for isosorbid dinitrat. The name is read without its strength ("Benzatin penisilin G 2,4 juta IU").
const owned = (text: string, drug: string, fornas: boolean) => {
  const [first, ...rest] = names(unstrength(drug));
  const own = [first, ...rest];
  const partners = rest.filter(word => !ALLOWED.has(word));
  const code = drug.match(/vit(?:amin)?\.?\s*([A-K]\d{0,2})\b/i)?.[1].toLowerCase();
  return [...text.matchAll(/\p{L}+/gu)].filter(m => tokens(m[0]).includes(first)).flatMap(m => {
    const from = m.index + m[0].length;
    const window = text.slice(from, from + 200);
    const to = from + (window.search(OWN_END) < 0 ? window.length : window.search(OWN_END));
    const clause = tokens(text.slice(Math.max(0, m.index - 60), m.index).split(/[;,\n]|\.\s/).at(-1) + " " + text.slice(from, to));
    const previous = text.slice(Math.max(0, m.index - 40), m.index).match(/(\p{L}+)[\s|]+$/u)?.[1] ?? "";
    const columns = COLUMNS.exec(window);
    if (tokens(previous).some(word => word.length >= 2 && !own.includes(word) && !ALLOWED.has(word)) && columns && !COUNTED.test(columns[6])) return [];
    const spans = ownedSpans(text.slice(from, to), own, partners, code, fornas).map(([a, b]): [number, number] => [from + a, from + b]);
    const near = text.slice(Math.max(0, m.index - 60), m.index).split(/[;,\n]|\.\s/).at(-1) + " " + text.slice(m.index, to).split(/[;\n]|\.\s/)[0];
    return rest.every(word => clause.includes(word) && tokens(near).includes(word)) && namedAsWritten(near, drug) ? [{ from, spans }] : [];
  });
};
// Words that do not single out one disease: qualifiers, function words, and any word in three or more catalog names (demam, akut, jantung).
// Computed once per catalogue index (the server's from the data folder, the browser's from /api/theoracle/index).
let counted: { entries: readonly CatalogueEntry[]; counts: Map<string, number>; names: Set<string> } | undefined;
const catalogStats = () => {
  const entries = catalogueIndex();
  if (counted?.entries !== entries) {
    const counts = new Map<string, number>();
    const category = (d: CatalogueEntry) => d.kode.split(",").map(code => code.trim().slice(0, 3));
    entries.forEach(d => {
      const words = new Set(tokens(d.nama));
      // A child's entry is not another disease when an entry of the same ICD-10 category has the word: "Pneumonia pada Anak" beside "Pneumonia Komuniti".
      const again = words.has("anak") ? entries.filter(other => other !== d && !tokens(other.nama).includes("anak") && category(other).some(code => category(d).includes(code))) : [];
      const repeated = new Set(again.flatMap(other => tokens(other.nama)));
      words.forEach(word => { if (!repeated.has(word)) counts.set(word, (counts.get(word) ?? 0) + 1); });
    });
    counted = { entries, counts, names: new Set(entries.map(d => d.nama)) };
  }
  return counted;
};
// Everyday words of catalogue names, found all over the library ("atau", "hati", "terbuka"). A name that has no other word left is still
// recognised where a passage writes the whole name ("fraktur terbuka", "benda asing di hidung"); see `wholeNames`.
const EVERYDAY = new Set(["atau", "tingkat", "kondisi", "besar", "oral", "atas", "kelainan", "rendah", "normal", "derajat", "bagian", "sedang", "lama", "failure", "bawah", "tulang", "post", "tatalaksana", "kontak", "buruk", "sederhana", "remaja", "dini", "lahir", "stabil", "idiopatik", "spontan", "makan", "drug", "stress", "posisi", "kering", "perjalanan", "pendek", "tahap", "grade", "anterior", "eksaserbasi", "akhir", "common", "biasa", "mayor", "terbuka", "tertutup", "media", "menyeluruh", "tumpul", "tajam", "kimia", "fixed", "transient", "campuran", "komplit", "dekat", "jauh", "tumbuh", "eksterna", "transmitted", "attack", "deep", "benign", "bawaan", "putus", "pecah", "hidung", "telinga", "otak", "vena", "hati", "keringat"].map(spell));
const GENERIC = new Set(["diabetes", "melitus", "mekanik", "persalinan", "preterm", "ruptur", "pelvis", "gigitan", "janin", "gawat", "terganggu", "waktu", "lewat", "ganda", "pusat", "tali", "dalam", "bahu", "kulit", "basal", "plasenta", "solusio", "ganas", "pleura", "chest", "sendi", "skuamosa", "uteri", "parasetamol", "overdosis", "asi", "subkutan", "bayi", "tangan", "skin", "shock", "toxic", "mendadak", "gelisah", "fenomena", "kongenital", "maligna", "spinalis", "kronis", "infeksi", "tanpa", "dengan", "komplikasi", "lain", "lainnya", "pada", "anak", "dewasa", "umum", "tidak", "lokasi", "spesifik", "acute", "chronic", "disease", "infection", "syndrome", "disorder", "without", "complication", "unspecified", "specified", "other", "status", "type", "tipe", "primer", "sekunder", "adult", "child", "fever", "signs", "warning", "human", "virus", "organism", "origin", "site", "acquired", "upper", "lower", "tract", "essential", "primary", "secondary", "mild", "moderate", "severe", "recurrent", "bacterial", "viral", "elsewhere", "classified", "presumed", "nos", "nec"].map(spell));
// The distinctive words of the diagnosis label and of the TheOracle catalog names for its code.
// Short capitals such as HIV count too, but not Roman numerals (stage II) or the words of a label written all in capitals.
// ICD-10 2010 (the BPJS list) codes haemorrhoids I84; the catalog uses the later K64. Guidelines write ODHA (orang dengan HIV/AIDS) for HIV,
// and ambeien or wasir for hemoroid (since SSOT v0.6 the catalog has one hemoroid entry, without those lay names).
const CATALOG_CODE: Record<string, string> = { I84: "K64" };
const SYNONYMS: Record<string, string[]> = { hiv: ["odha"], hemoroid: ["ambeien", "wasir"] };
const distinctive = (name: string) => tokens(name).filter(word => word.length >= 4 && !GENERIC.has(word) && !EVERYDAY.has(word) && (catalogStats().counts.get(word) ?? 0) < 3);
// Categories whose subcodes are one disease treated alike: diabetes with a complication, depression, tachycardia, stroke,
// asthma, peritonitis, impetigo, kidney failure, abortion, pre-eclampsia.
const ONE_DISEASE = /^(?:E1[0-4]|F32|I47|I63|J45|K65|L01|N18|O03|O14)/;
const codesOf = (icd10: string) => { const code = icd10.trim().toUpperCase(); return [code, ...(CATALOG_CODE[code.slice(0, 3)] ? [CATALOG_CODE[code.slice(0, 3)]] : [])]; };
/** Every entry that covers the diagnosis's code or category. All of them are read, because a neighbour's age or weight limit withholds a dose too. */
export const catalogEntries = (diagnosis: { icd10: string }) => { const codes = codesOf(diagnosis.icd10); return catalogueIndex().filter(d => codes.some(c => referenceIncludes(d.kode, c))).map(d => d.nama); };
/** Those of them that may give the diagnosis a dose. */
export const dosingEntries = (diagnosis: { icd10: string; label?: string }) => {
  const codes = codesOf(diagnosis.icd10), [code] = codes;
  const covering = catalogueIndex().filter(d => codes.some(c => referenceIncludes(d.kode, c)));
  // An entry with this very code goes before one that only carries its category: Hemoptisis (R04.2) takes no dose from Epistaksis (R04, R04.0).
  // Kept beside it: an entry for an age group, which is what keeps a child from the adult doses, and one that names the same disease (Malaria beside Malaria Serebral).
  const exact = covering.filter(d => d.kode.toUpperCase().split(",").some(own => codes.includes(own.trim())));
  // A label that names the family itself ("Dermatofitosis", the category with three or more of its codes) is every site's.
  const family = exact.some(d => { const own = d.kode.toUpperCase().split(",").map(c => c.trim()); return d.nama.toLowerCase() === (diagnosis.label ?? "").trim().toLowerCase() && own.includes(code.slice(0, 3)) && own.filter(c => c.startsWith(`${code.slice(0, 3)}.`)).length > 2; });
  if (ONE_DISEASE.test(code) || family || !exact.some(d => !ageGroup(d.nama))) return covering.map(d => d.nama);
  const same = new Set([diagnosis.label ?? "", ...exact.map(d => d.nama)].flatMap(distinctive));
  return covering.filter(d => exact.includes(d) || ageGroup(d.nama) || distinctive(d.nama).some(word => same.has(word))).map(d => d.nama);
};
const diagnosisWords = (diagnosis: { icd10: string; label: string }, entries: string[], everyday: boolean) => new Set([diagnosis.label, ...entries]
  .flatMap(name => [...tokens(name).filter(word => word.length >= 4 && (catalogStats().counts.get(word) ?? 0) < 3), ...(name === name.toUpperCase() ? [] : (name.match(/\b[A-Z]{2,}\b/g) ?? []).filter(word => !/^[IVXL]+$/.test(word)).flatMap(tokens).filter(word => (catalogStats().counts.get(word) ?? 0) < 3))])
  .filter(word => !GENERIC.has(word) && (everyday || !EVERYDAY.has(word))).flatMap(word => [word, ...(SYNONYMS[word] ?? [])]));
/** The names of the diagnosis that everyday words alone tell apart, as their words in order, without what stands in brackets. */
const wholeNames = (diagnosis: { icd10: string; label: string }) => [diagnosis.label, ...dosingEntries(diagnosis)].flatMap(name => {
  const words = tokens(name.replace(/\([^)]*\)/g, " ")), rare = words.filter(word => word.length >= 4 && !GENERIC.has(word) && (catalogStats().counts.get(word) ?? 0) < 3);
  return words.length > 1 && rare.length && rare.every(word => EVERYDAY.has(word)) ? [` ${words.join(" ")} `] : [];
});
// Diabetes is named by its type (g06; Gaffer, 2026-12-19): "diabetes" and "melitus" are common words in the real catalogue, and
// counting them anyway let a type 2 passage dose type 1. Withheld unless plain ("Setuju, perketat"): a dose counts only when its own
// sentence names exactly its type, or names none under a title that names exactly that type. Joined types ("tipe 1 dan 2"), another
// glucose disorder (type "3"), and any denial or comparison in the sentence withhold it, correct or not; under a title, so does a
// denial in the sentence before. The dose of a sentence goes when the next one denies it, and no sentence takes the title's type after
// one that names another. All of this reads only the diagnosis's own catalogue entries: free guideline text never doses diabetes, whatever
// it or the label says, because every list of harmful phrases missed one (Gaffer, 2026-12-19: "Setuju, katalog saja"). A label that contradicts the ICD-10 code matches no type.
const DIABETES_CODE = /^(?:E1[0-4]|O24)/i;
const NO_UNIT = String.raw`\b(?!\s*(?:[x×]|kali\b|tab|kaps|kapl|mg\b|mcg\b|g\b|ml\b|unit|iu\b|jam\b|menit|hari\b|minggu|bulan|tahun|%|[-–]\s*\d)|[.,/]\d)`;
const TYPE_NUMBER = `(1|2|ii|i|satu|dua|one|two)${NO_UNIT}`;
const DIABETES_TYPE = new RegExp(String.raw`\b(?:tipe|type)[\s-]*(1|2|ii|i|satu|dua|one|two)\b(?:\s*(?:dan|atau|maupun|serta|and|or|[/&])\s*(?:(?:diabetes(?:\s+mell?itus)?|dm)\s+)?(?:(?:tipe|type)[\s-]*)?${TYPE_NUMBER})?|\b(?:dm\s*t?|diabetes(?:\s+mell?itus)?)[\s-]*([12])${NO_UNIT}|\bt[\s-]*([12])\s*dm?\b|\b(n?iddm|pra-?\s?diabet\p{L}*|prediabet\p{L}*|gesta(?:s|t)ional|dmg|gdm|mody|lada|juvenil\p{L}*|tergantung\s+insulin|(?:ke)?hamil(?:an)?|pregnan\p{L}*|(?:intoleransi|toleransi)\s+glukosa|impaired|tgt|gdpt|igt|ifg|polikistik|polycystic|pcos|(?:dm|diabetes(?:\s+mell?itus)?)\s+(?:(?:tipe|type)\s+)?(?:lain\p{L}*|other|\())(?!\p{L})`, "giu");
const TYPE_OF: Record<string, string> = { i: "1", satu: "1", one: "1", iddm: "1", ii: "2", dua: "2", two: "2", niddm: "2" };
const diabetesTypes = (text: string) => [...text.matchAll(DIABETES_TYPE)].map(m => [...new Set(m.slice(1).filter(Boolean).map(n => /^[12]$/.test(n) ? n : TYPE_OF[n.toLowerCase()] ?? "3"))].sort().join(""));
const onlyType = (text: string) => { const types = new Set(diabetesTypes(text)); return types.size === 1 ? [...types][0] : ""; };
const diabetesType = (diagnosis: { icd10: string; label: string }) => {
  const type = { E10: "1", E11: "2" }[diagnosis.icd10.trim().toUpperCase().slice(0, 3)];
  const label = diabetesTypes(diagnosis.label).join("");
  if (!type) return !DIABETES_CODE.test(diagnosis.icd10.trim()) ? undefined : label ? onlyType(diagnosis.label) || "none" : "unstated";
  return label && !label.includes(type) ? "none" : type;
};
const DENIED = /\b(?:tidak|tak|tdk|tanpa|belum|bukan|jangan|kecuali|kurang|no|not|never|non|none|nor|without|unless|except|against|cannot|avoid\p{L}*|exclu\p{L}*|contra\p{L}*|kontra\p{L}*|stop\p{L}*|discontinu\p{L}*|insufficient|inadequate|lack\p{L}*|ineffective|instead|rather|versus|vs|placebo|plasebo|daripada|dibanding\p{L}*|gagal|fail\p{L}*|keluarga|family|terbatas|limited|unsuitable|menyebabkan|caus\p{L}*|ganti|diganti|withh\p{L}*|withdr\p{L}*|ketoasidosis|ketoacidosis|riwayat|history|banding|differential|risiko|berisiko|risk|cegah|prevent\p{L}*)(?!\p{L})|hati-hati|hindar|larang|henti|cegah|tunda|bahaya|n['’]t(?!\p{L})/iu;
// What the next sentence may say to take a dose back ("Penggunaan rutin tidak dianjurkan"); "risiko" or "tanpa komorbid" there does not.
const RETRACTED = /\b(?:tidak|tak|tdk|belum|bukan|jangan|no|not|never|cannot|avoid\p{L}*|contra\p{L}*|kontra\p{L}*|terbatas|limited|insufficient|stop\p{L}*|discontinu\p{L}*|ketoasidosis|ketoacidosis)(?!\p{L})|hindar|larang|henti|tunda|bahaya|n['’]t(?!\p{L})/iu;
// An extracted SSOT line ("- obat: …; dosis: …; konteks: …") is one sentence.
const SSOT_LINE = /(\s-\s(?=obat:))/i;
// An extracted line that quotes a vial or an infusion mix ("dosis: 100 U; … kutipan: … mengandung 100 U/mL", "mencampur 50 U")
// holds no dose. Neither does insulin by infusion: "4-8 unit/jam" is a rate, not an amount per injection.
const NOT_GIVEN = /(?:units?|iu|ui|\bu|\du)\s*(?:\/|per|tiap|dalam)\s*(?:\d+\s*)?ml|campur|encer|larut/i;
const INFUSED = /\binfus|\bdrip\b|\biv\b|intravena|\d\s*(?:units?|iu|ui|u)\s*(?:(?:\/|per)\s*kg\s*(?:bb)?\s*)?(?:\/|per|tiap|setiap)\s*(?:jam|h|hour)\b/i;
const notGiven = (sentence: string) => NOT_GIVEN.test(sentence) || (/insulin/i.test(sentence) && INFUSED.test(sentence));
// An extracted line whose own quote gives the amount per day ("dosis: 500-2000mg; … kutipan: Metformin 500-2000mg/hari") gets it back.
const QUOTED = /(- obat: [^;]*; dosis: )([^;/]+)(;(?:(?!- obat: |## )[\s\S])*?kutipan: )((?:(?!- obat: |## )[\s\S])*)/gi;
const perDay = (text: string) => text.replace(QUOTED, (all, head: string, dose: string, middle: string, quote: string) => {
  const bare = (value: string) => value.toLowerCase().replace(/\s+/g, "").replace(/[‐‑‒–—−]/g, "-");
  const pieces = bare(quote).split(bare(dose));
  // The quote may stop at "/24", before "jam".
  return pieces.slice(1).some((rest, i) => /^(?:(?:\/|per)(?:24(?!\d)|hari|hr)|sehari(?!\d+(?:x|kali)))/.test(rest) || /(?:harian|sehari|perhari):?$/.test(pieces[i])) ? `${head}${dose.trim()}/hari${middle}${quote.replace(/(?:\/|\bper)\s*24(?!\s*\d|\s*jam)/gi, "/hari")}` : all;
});
// Children and adults keep to their own entries: "Diabetes melitus pada anak" takes nothing from the adult type 2 entry.
const CHILD = /\b(?:anak|kanak|bayi|balita|neonat\p{L}*|remaja|adoles\p{L}*|pa?ediatri\p{L}*|child\p{L}*|infan\p{L}*|juvenil\p{L}*|(?:usia|umur)\s*(?:(?:1[0-7]|\d)\s*(?:tahun|thn?)|\d+\s*(?:bulan|minggu|hari)))(?!\p{L})/iu;
// Diabetes of an unstated type (E14) takes the type its own entry's title names, if any.
const dosesOfType = (title: string, text: string, stated: string) => {
  const type = stated === "unstated" ? onlyType(title) : stated;
  const sentences = text.split(SSOT_LINE).flatMap(entry => /^obat:/i.test(entry) ? [entry] : entry.split(/(\.(?=\s+[\p{L}(]|\s*$))/u)).filter(Boolean);
  const titled = !DENIED.test(title) && onlyType(title) === type;
  let before = "", drifted = false;
  return sentences.map((sentence, i) => {
    if (/^\W*$/.test(sentence)) return sentence;
    const own = diabetesTypes(sentence).length > 0;
    const denied = DENIED.test(sentence) || notGiven(sentence) || (!own && DENIED.test(before)) || RETRACTED.test(sentences.slice(i + 1).find(next => !/^\W*$/.test(next)) ?? "");
    before = sentence;
    drifted ||= own && onlyType(sentence) !== type;
    return !denied && (own ? type !== "" && onlyType(sentence) === type : titled && !drifted) ? sentence : " ";
  }).join("");
};
const number = (value: string) => value.replace(/[.,]/g, "[.,]").replace(/\s+/g, "\\s*");
// Each number of a pair needs its own match: the first stands alone or opens the same pair.
// One tablet or capsule next to a strength such as 500 mg adds nothing to check: the 500 mg is the dose.
// Without `percent`, a percent is not a strength (a safety item's "eGFR turun >50%" is a threshold).
// Each strength is per kg or not on its own ("10 mg/kgBB, maks 500 mg"), and "per kg" reads like "/kg".
// Per kg may follow another per-unit tail ("10 mg/hari/kgBB") or the other end of a range ("10 mg - 15 mg/kgBB").
const PER_KG = String.raw`(?:${RANGE}${NUMBER}\s*[a-zµμ]+)?(?:\s*\/\s*(?:\d[\d.,]*\s*)?(?:hari|dosis|kali|jam|menit|mnt|detik)\b)*\s*(?:\/|per)\s*(?:kg|kilogram)`;
// With `within`, a single strength also matches a source range around it (see `inside`); a model range keeps both ends exact.
// A single strength never matches a number of a slash group: "300/300/600 mg" and "300 mg/150 mg" are positional.
// Insulin's IU per mL is the vial ("inj 100 IU/mL") and its IU per hour a rate, never a dose.
const INSULIN = /insulin|glargin|aspart|lispro|detemir|degludek|degludec|glulisin/;
const strengths = (dose: string, percent = true, within = false) => {
  const text = dose.toLowerCase();
  const found = [...text.matchAll(STRENGTH)].filter(m => percent || m[3] !== "%");
  return found.filter(m => !(COUNTED.test(m[3]) && !m[1] && m[2] === "1" && found.some(o => !COUNTED.test(o[3])))).flatMap(m => {
    const tail = new RegExp(`^${PER_KG}`).test(text.slice(m.index + m[0].length)) ? `(?=${PER_KG})` : `(?!${PER_KG})`;
    const unit = `\\s*${UNIT[m[3]]}${m[3] === "%" ? "" : "\\b"}${tail}${UNIT[m[3]] === UNITS.iu && INSULIN.test(text) ? String.raw`(?!\s*(?:\/|per|tiap|setiap)\s*(?:(?:\d+\s*)?ml|jam|h\b|hour))` : ""}`;
    if (within && !m[1]) {
      const ranged = new RegExp(`(?<![\\d.,]|\\/\\s*)(?:${number(m[2])}|(${NUMBER})${RANGE}(${NUMBER}))(?!\\s*\\/\\s*\\d)${unit}`, "i");
      inside.set(ranged, amount(m[2]));
      return [ranged];
    }
    if (!m[1]) return [new RegExp(`(?<![\\d.,]|\\/\\s*)${number(m[2])}(?!\\s*\\/\\s*\\d)${unit}`, "i")];
    return [`${number(m[1])}(?:(?:${RANGE}|\\s*\\/\\s*)${number(m[2])})?`, number(m[2])].map(value => new RegExp(`(?<![\\d.,])${value}${unit}`, "i"));
  });
};
// Clauses end at ";", a newline, a "," that is not a decimal mark ("0,9%" stays whole) or a "." that ends a sentence ("maks. 4 g" stays whole).
const CLAUSE = /((?:[;\n]|(?<!\d),|,(?!\d)|\.(?=\s*(?:[A-Z]|$)))\s*)/;
const CONDITION = /^(?:kecuali|bila|jika|apabila|hanya)\b/i;
// How many doses a day the draft states; unreadable is Infinity, so no daily total holds it.
const timesADay = (dose: string) => {
  const found = [...dose.matchAll(/(?<![\d.,])(\d+)\s*(?:[x×]|kali)|[x×]\s*(\d+)(?![\d.,]*\s*[a-zµμ%])|(?:tiap\s*|q)(\d+)\s*(?:jam|h)\b/gi)].map(m => m[3] ? 24 / Number(m[3]) : Number(m[1] ?? m[2]));
  return found.length ? Math.max(...found) : Infinity;
};
const PARTIAL = " (sebagian belum terverifikasi)";
// Strips every strength with its per-unit tails; "Amoxicillin 500 mg/clavulanate 125 mg" -> "Amoxicillin/clavulanate".
// A frequency glued to a strength goes with it ("3x500 mg", "500mg x 3", "x 3 hari"), so does the D of "D5%", and a
// bracket left empty or holding only a limit word goes too ("Isoniazid (maks 300 mg)" -> "Isoniazid").
const GLUED = String.raw`(?:\d+\s*[x×]\s*|(?<![a-z])[x×]\s*(?=\d)|(?<![a-z])d(?=\d+(?:[.,]\d+)?\s*%))?`;
const FREQUENCY = String.raw`(?:\s*[x×]\s*\d+(?:\s*(?:hari|kali)\b|(?![\d.,]*\s*[a-zµμ%])))?`;
const STRIP = new RegExp(GLUED + STRENGTH.source + PER + FREQUENCY, "gi");
const tidy = (text: string) => text.replace(STRIP, "")
  .replace(/\s*\/\s*/g, "/").replace(/^\/+|\/+$/g, "").replace(/\s+/g, " ")
  .replace(/[([]\s*(?:(?:max|maks|maksimal|maximum|hingga|sampai|s\.?d\.?|s\/d)(?![a-z]))?[\s,;:./]*[)\]]/gi, "").replace(/\(\s+/g, "(").replace(/\s+([,;:)])/g, "$1").replace(/\s+-(?=\p{L})/gu, "-")
  .replace(/\s+/g, " ").replace(/^[\s,;:\-‐‑‒–—−~/]+|[\s,;:\-‐‑‒–—−~/]+$/g, "");
// Repeats until nothing changes: a removal can bring a leftover number next to a leftover unit ("3 (500 mg) kapsul"),
// and STRIP matches every strength, so the fixed point holds none.
export const unstrength = (text: string): string => { const next = tidy(text); return next === text ? text : unstrength(next); };
// Numbers that are not amounts: how often, how long, when, age and body weight. What is left after these and the readable strengths is
// a number the gate cannot read ("999", "999 mgs", "3 gr"), and it is not shown as verified. The numbers taken out are recognised by
// their shape, not checked against the source.
const VALUE = String.raw`\d+(?:[.,]\d+)?`;
const SPAN = String.raw`${VALUE}(?:${RANGE}[<>≤≥]?\s*${VALUE})?`;
const TIMES_COUNT = String.raw`(?<![\d.,/])(?:1\d|2[0-4]|[1-9])(?![\d/]|[.,]\d)`;
// Units `strengths` does not read: a number or a number word before one is an unread amount.
const ANY_UNIT = String.raw`(?:${Object.values(UNITS).slice(0, -1).join("|")}|ampule?s?|ampoules?|vials?|flakon|botol|sac?hets?|saset|bungkus|sendok|sdt|sdm|cth|supp?ositoria|ovula|tube|cc|grs?|grams|mgs|mcgs|kg|liter)(?!\p{L})`;
const THEN_UNIT = String.raw`[\s,;:.()[\]@]*${ANY_UNIT}`;
// No unit may follow such a number, also not behind a bracket, a comma or "@"; right behind it only these words may stand, without a unit after them.
const NOT_UNIT = String.raw`(?!\s*(?!(?:sehari|hari|per|selama|sebelum|sesudah|setelah|saat|tiap|setiap|bila|jika|kali|untuk|dan|pasca\p{L}*|p\.?c|a\.?c|p\.?o|i\.?v|i\.?m|s\.?c|prn|oral|pagi|siang|sore|malam)\b(?!${THEN_UNIT}))\p{L}|${THEN_UNIT})`;
const PERIOD = String.raw`(?:jam|menit|mnt|detik|hari|hr|minggu|mgg|pekan|bulan|bln|tahun|thn|th|h)\b`;
// "per hari 80", "/hari 999" and "tiap jam 80" give an amount for a time, not a day or an hour.
const NOT_RATE = String.raw`(?<!(?:\/|\b(?:per|tiap|setiap))[\s-]*)`;
const SLOT = String.raw`(?:1\/2|[0-3])`;
const NOT_AMOUNTS = [
  // "3 x 1" and "3 dd 1" (de die, a day); "1-0-1", the morning, noon and night count. "1-0-999" and "999 dd" stay unread.
  String.raw`${TIMES_COUNT}\s*(?:[x×]|dd)\s*1(?!\d|[.,]\d|\/(?!\s*hari\b))${NOT_UNIT}`,
  String.raw`${TIMES_COUNT}(?:${RANGE}${TIMES_COUNT})?\s*(?:[x×]|kali\b|dd(?!\p{L}))`,
  String.raw`(?<![\p{L}\d.,/]|\d\s*-\s*)${SLOT}(?:\s*-\s*${SLOT}){2,3}(?!\s*-|[\d/]|[.,]\d)${NOT_UNIT}`,
  String.raw`[x×]\s*${TIMES_COUNT}${NOT_UNIT}`,
  String.raw`(?:(?<!\d\s*)\/|\bper)\s*\d{1,2}(?:${RANGE}\d{1,2})?\s*${PERIOD}`,
  String.raw`(?<![\d.,/])${SPAN}\s*${PERIOD}`,
  String.raw`${NOT_RATE}\b(?:hari|minggu|bulan)\s*(?:ke\s*-?\s*)?\d{1,2}(?:${RANGE}\d{1,2})?(?![\d/]|[.,]\d)${NOT_UNIT}`,
  String.raw`${NOT_RATE}\b(?:jam|pukul)\s*\d{1,2}(?:[.:]\d{2}(?:\s*(?:,|dan)\s*\d{1,2}[.:]\d{2})*)?(?![\d/]|[.,]\d)${NOT_UNIT}`,
  String.raw`(?<![\d.,/])${SPAN}\s*(?:kg|kilogram)\b`,
  String.raw`(?<![\d.,/])${TIMES_COUNT}(?:${RANGE}${TIMES_COUNT})?\s*(?:dosis|siklus)\b`,
].map(source => new RegExp(source, "giu"));
// A route, duration or note may also hold a name with a digit ("vitamin B6", "SpO2"), a date, a temperature, a blood pressure or a limit
// of a named value ("eGFR < 30"), but not of a dose ("dosis < 999").
const NOT_AMOUNTS_IN_TEXT = [
  String.raw`\b(?:trimester|derajat|stadium|grade|tipe|skor|NIHSS)\s*[<>≤≥]?\s*\d{1,2}(?:${RANGE}\d{1,2})?(?!\d|[.,/]\d)${NOT_UNIT}`,
  String.raw`(?<![\p{L}\d])\d{1,2}[-/.]\d{1,2}[-/.]\d{4}(?!\d)`,
  String.raw`(?<![\d.,/])${SPAN}\s*(?:°\s*C\b|mmHg\b)`, String.raw`(?<![\d.,/])\d{2,3}\s*/\s*\d{2,3}\s*mmHg\b`,
  String.raw`(?<![\p{L}\d])(?!(?:dosis|dose|maks|max|total|sampai|hingga)\p{L}*\s*[<>≤≥])\p{L}[\p{L}\d]*\s*[<>≤≥]=?\s*${VALUE}(?![\d/]|[.,]\d)${NOT_UNIT}`,
  String.raw`(?<![\p{L}\d])(?!(?:dosis|dose|maks|max|min|total|beri|po|iv|im|sc|x|ke)\d)\p{L}{1,5}\d{1,2}\p{L}{0,2}(?![\p{L}\d])`,
].map(source => new RegExp(source, "giu"));
// "sepuluh", "sebelas", "seratus" and "seribu" are read as "se" and the next word: listing them too would give a long run of them
// exponentially many readings.
const NUMBER_WORDS = String.raw`(?<!\p{L}|\d\s*)(?:(?:se|satu|dua|tiga|empat|lima|enam|tujuh|delapan|sembilan|setengah|separuh|seperempat|belas|puluh|ratus|ribu|juta)\s*)+`;
const SPELLED = new RegExp(String.raw`${NUMBER_WORDS}(?:[([]\s*)?${ANY_UNIT}`, "giu");
const leftover = (text: string, shapes: RegExp[]) => shapes.reduce((rest, shape) => rest.replace(shape, " ¤ "), text.replace(/(?<!\p{L})m[²³2](?![\p{L}\d])/gu, "m").replace(STRENGTH, " ¤ "));
const unread = (text: string, field = false) => text.search(SPELLED) >= 0 || /\p{N}/u.test(leftover(text, field ? [...NOT_AMOUNTS, ...NOT_AMOUNTS_IN_TEXT] : NOT_AMOUNTS));
// The words of a name that `names` skips: short ones ("HCT", the G of "penisilin G"), and ones with a digit ("B6", "5-FU", "70/30").
// Each must stand in the passage as written; a bare number is an unread amount.
const JOINING = new Set(["dan", "atau", "serta", "and", "or", "of", "plus"]);
const plainWords = (text: string) => text.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").split(/[^a-z]+/).filter(Boolean);
const shortWords = (drug: string) => plainWords(unstrength(drug)).filter(word => word.length < 4 && !ABBREVIATIONS[word] && !SALT.has(spell(word)) && !ALLOWED.has(spell(word)) && !JOINING.has(word));
const numbered = (drug: string) => leftover(drug, []).match(/[\p{L}\p{N}]*\p{N}[\p{L}\p{N}]*(?:[-/:.,][\p{L}\p{N}]+)*/gu) ?? [];
const namedAsWritten = (text: string, drug: string) => {
  // Without the strengths, so the "g" of "1 g" is not the G of "penisilin G".
  const words = plainWords(leftover(text, []));
  return drug.search(SPELLED) < 0 && shortWords(drug).every(word => words.includes(word)) && numbered(drug).every(word => /\p{L}|\d[/:]\d/u.test(word)
    && new RegExp(String.raw`(?<![\p{L}\p{N}.,/:])${word.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")}(?![\p{L}\p{N}]|[.,/:]\d|\s*(?:${Object.values(UNITS).join("|")})(?!\p{L}))`, "iu").test(text));
};
/** A drug name for display beside a withheld dose: without strengths and without the bare numbers the gate cannot read. */
export const shownName = (drug: string): string => unstrength(unstrength(drug).replace(SPELLED, " ").replace(/(?<![\p{L}\p{N}\-/:.,])\p{N}+(?:[.,]\p{N}+)*(?![\p{L}\-/:]|[.,]?\p{N})(?:\s*(?:mgs|mcgs|grs?|cc|(?:mili|milli|mikro|micro)\p{L}+)(?!\p{L}))?|(?<![\p{L}\p{N}])\p{N}+(?:mgs|mcgs|grs?|cc|(?:mili|milli|mikro|micro)\p{L}+)(?!\p{L})/giu, " "));
const AMOUNT = new RegExp(STRENGTH.source + PER, "gi");
/** The amounts written in a dose with their body-weight or volume tail, without its frequency or any other words; empty for a rate
 * ("500 mg/jam", "500 mg per 8 jam"), whose time the gate does not check for every drug. For display only. */
export const doseAmount = (dose: string): string => { const found = [...dose.matchAll(AMOUNT)].map(m => m[0].trim()); return found.some(a => /(?:\/|\bper\b)\s*(?!24\s*jam)(?:\d[\d.,]*\s*)?(?:jam|menit|mnt|detik)\b/i.test(a)) ? "" : found.join(" "); };
// The components of a drafted drug name, each without its strength.
const drugParts = (drug: string) => drug.split(/\s*\+\s*/).map(part => unstrength(part).trim()).filter(part => names(part).length);
// A component without a word of four letters ("HCT") is not among them, so nothing may be shown or counted from the parts alone.
const dropsPart = (drug: string) => drug.split(/\s*\+\s*/).filter(part => /\p{L}/u.test(unstrength(part))).length > drugParts(drug).length;

// Tablet-count doses (Gaffer, 2026-10-21: "kekuatan per tablet + jumlah + frekuensi"). A draft dose that is only a count
// ("1x4tablet") is verified when a passage about the diagnosis gives, in one "dan"-separated part of a clause that names the drug
// or the alias the guideline gives it ("Piperakuin (DHP)"; for a combination only an alias after its last component), the same
// count and the same times a day, and a passage gives its strength per tablet ("tiap tablet mengandung 40 mg … dan 320 mg …", or
// for one drug a FORNAS entry with one tablet strength). A clause with a weight band ("BB > 60 kg") verifies only a draft that
// states a weight inside that band. It is shown with the strength per tablet: "dihidroartemisinin 40 mg + piperakuin 320 mg", "4 tablet sekali sehari".
const COUNT_UNIT = String.raw`(tablets?|tabs?|kaplets?|kapsul|kaps|capsules?)\b`;
const MASS = /\d\s*(?:mg|mcg|µg|μg|ug|g|gram|miligram|ml|iu|ui|%)(?![a-z])/i;
const TIMES: Record<string, number> = { sekali: 1, satu: 1, dua: 2, tiga: 3, empat: 4 };
const timesOf = (text: string) => {
  const digits = /(?<![\d.,])(\d+)\s*(?:[x×]|kali\b)/i.exec(text)?.[1];
  const word = /\b(sekali|(?:satu|dua|tiga|empat)\s+kali)\b/i.exec(text)?.[1].split(/\s+/)[0].toLowerCase();
  return digits ? Number(digits) : word ? TIMES[word] : undefined;
};
const timesText = (n: number) => n === 1 ? "sekali sehari" : `${["", "", "dua", "tiga", "empat"][n] ?? n} kali sehari`;
// Weights in kg, in the passage and in the draft (g08): a range ("41-59 kg"), an open limit ("> 60 kg", "hingga 59 kg", "60 kg atau
// lebih") or one number. A draft fits a range when its own weight lies inside it. For an upper limit alone it must also name that
// limit, so 10 kg does not take an adult count given "hingga 59 kg" (Gaffer, 2026-12-19); a bare number must be named as it is. A run
// of columns ("46-55 56-70 kg") and a body weight that cannot be read ("BB 41-59:") fit nothing.
const KILO = String.raw`(\d{1,3}(?:[.,]\d+)?)\s*`;
const KG = String.raw`(?:kilogram|kilo|kg)(?:s|\s*\/?\s*bb)?(?![a-z]|\s*\/)`;
const WEIGHT = new RegExp(String.raw`(?<![\d.,])${KILO}(?:(?:${KG}\s*)?(?:${RANGE}|sampai\s+dengan\s*)${KILO})?${KG}`, "gi");
const UNREAD_WEIGHT = /(?<!kg\s?)\b(?:BB|berat\s*badan)\b[^\d;¤]{0,20}\d/i;
const ORDER = String.raw`\s*(?:atau\s+sama\s+dengan|=)?\s*$`;
const AT_MOST = new RegExp(String.raw`(?:[<≤]|(?<!tidak\s)kurang\s+dari|tidak\s+lebih\s+dari|di\s*bawah|hingga|sampai(?:\s+dengan)?|s\/d|\bmaks(?:imal|imum)?\.?)${ORDER}`, "iu");
const AT_LEAST = new RegExp(String.raw`(?:[>≥]|(?<!tidak\s)lebih\s+dari|tidak\s+kurang\s+dari|di\s*atas|minimal|mulai(?:\s+dari)?)${ORDER}`, "iu");
interface Weight { low: number; high: number; limit?: number; above?: boolean }
const UNREADABLE: Weight = { low: Infinity, high: -Infinity };
const weightsIn = (text: string): Weight[] => [...text.matchAll(WEIGHT)].map((m): Weight => {
  const first = Number(m[1].replace(",", ".")), second = m[2] === undefined ? undefined : Number(m[2].replace(",", "."));
  const before = text.slice(Math.max(0, m.index - 40), m.index), after = text.slice(m.index + m[0].length, m.index + m[0].length + 40);
  if (/\d\s+$/.test(before)) return UNREADABLE;
  if (second !== undefined) return { low: first, high: second };
  if (AT_MOST.test(before) || /^\s*(?:atau\s+kurang|ke\s*bawah)/i.test(after)) return { low: 0, high: first, limit: first };
  if (AT_LEAST.test(before) || /^\s*(?:atau\s+lebih|ke\s*atas|\+)/i.test(after)) return { low: first, high: Infinity, above: /(?:>|(?<!tidak\s)lebih\s+dari|di\s*atas)\s*$/i.test(before) };
  return { low: first, high: first };
}).concat(UNREAD_WEIGHT.test(text.replace(WEIGHT, "¤")) ? UNREADABLE : []);
// Any sign of a body weight, readable or not: "41-59 kg", "berat badan", "Berat (kg)", "Kelompok berat 41-59". Not the "kg BB" of "mg/kg BB".
const HAS_WEIGHT = /\b(?:berat|bobot)\s*[:<>≤≥]|\bwt\b|(?<![\/\d]\s?)\bkg\s*:?\s*\d|(?<!kg\s?\/?)\bBB\b|\b(?:berat|bobot)\s*badan\b|\bweigh\p{L}*|\d\s*(?:kg|kilo)(?!\s*\/\s*m)|\(\s*(?:dalam\s+)?kg\s*\)|\b(?:berat|bobot)\b[^.\d]{0,20}\d+\s*(?:[-–—]|sampai|hingga|s\/d)\s*\d/iu;
const fits = (own: Weight, band: Weight) => {
  if (own.low > own.high || band.low > band.high) return false;
  const names = (n: number) => own.low === n || own.high === n;
  if (band.low === band.high) return names(band.low);
  if (band.above && own.high === band.low) return false;
  return own.low >= band.low && own.high <= band.high && (band.limit === undefined || names(band.limit));
};
// An abbreviation in capitals: "DHP", "DHA-PPQ".
const SHORT = String.raw`[A-Z]{2,5}(?:\s*[-/+]\s*[A-Z]{2,5})*`;
const PER_TABLET = /(?:tiap|setiap|per)\s+(?:tablet|kaplet|kapsul)\s+(?:mengandung|berisi)\s*:?\s*([^.;]{0,200})/gi;
// `null`: the passages tie this count to a weight the draft does not have, so no other rule may verify it.
const tabletDose = (r: AadiTherapy["regimen"][number], evidence: { id: string; text: string; fornas: boolean }[], about: { id: string; text: string; fornas: boolean }[]) => {
  const plain = (p: { id: string; text: string; fornas: boolean }) => ({ ...p, text: p.text.replace(/\s+/g, " ") });
  const passages = evidence.map(plain);
  const stated = new RegExp(String.raw`(?<![\d.,])(\d+(?:[.,]\d+)?(?:\s*\/\s*\d+)?)\s*${COUNT_UNIT}`, "i").exec(r.dose);
  if (!stated) return undefined;
  const count = /^\d+$/.test(stated[1]) ? stated : undefined;
  const times = timesOf(r.dose.replace(stated[0], " "));
  const unit = /^ka?ps|^cap/i.test(stated[2]) ? "kapsul" : "tablet";
  const parts = drugParts(r.drug);
  if (!parts.length) return undefined;
  if (dropsPart(r.drug)) return null;
  const last = names(parts.at(-1)!)[0];
  const aliases = passages.flatMap(p => [...p.text.matchAll(new RegExp(String.raw`(\p{L}+)(?:\s+(?:${SALTS.join("|")}))*\s*\((${SHORT})\)`, "gu"))]
    .filter(m => tokens(m[1]).includes(last) && parts.slice(0, -1).every(part => names(part).every(word => tokens(p.text.slice(Math.max(0, m.index - 120), m.index)).includes(word))))
    .map(m => tokens(m[2]).join(" ")).concat([...p.text.matchAll(new RegExp(String.raw`\b(${SHORT})\s*\(([^)]{3,80})\)`, "g"))]
      .filter(m => parts.every(part => names(part).every(word => tokens(m[2]).includes(word)))).map(m => tokens(m[1]).join(" "))));
  // A combination's alias or name is not one component's: "DHP (dihidroartemisinin + piperakuin) 4 tablet" does not dose piperakuin
  // alone. Such an alias still ties the count to a weight (`related`), but verifies nothing.
  const ownWords = new Set(parts.flatMap(names));
  const foreign = (text: string) => { const words = tokens(text).filter(word => word.length >= 3); return words.length > 0 && words.every(word => !ownWords.has(word) && !ALLOWED.has(word)); };
  const joined = (text: string) => [...text.matchAll(/(\p{L}+(?:\s+\p{L}+)?(?:\s*\([^)]*\))?)(?:\s*\d[\d.,]*\s*(?:mg|mcg|g))?\s*[+/&\-]\s*(?=(\p{L}+(?:\s+\p{L}+)?))/gu)]
    .some(m => (tokens(m[1]).some(word => ownWords.has(word)) && foreign(m[2])) || (foreign(m[1]) && tokens(m[2]).some(word => ownWords.has(word))));
  // Two drug names side by side, or joined by "dengan", "plus" or "bersama", are a combination too; an unknown neighbour counts as a
  // drug by its ending.
  const DRUG_LIKE = /(?:in|ol|en|id|il|on|am|im|ir|unat|eter)$|^asam$/;
  const drugLike = (word: string) => foreign(word) && tokens(word).some(w => !SALT.has(w) && DRUG_LIKE.test(w));
  const isOwn = (word: string) => tokens(word).some(w => ownWords.has(w));
  const beside = (text: string) => {
    const words = [...text.replace(/\([A-Z][A-Z\s/+-]{1,10}\)/g, " ").matchAll(/\p{L}+|[^\p{L}\s]/gu)].map(m => m[0]).filter(word => !/^(?:dengan|plus|bersama)$/i.test(word));
    return words.slice(1).some((word, i) => (isOwn(words[i]) && drugLike(word)) || (drugLike(words[i]) && isOwn(word)));
  };
  const combination = (text: string) => joined(text) || beside(text);
  const whole = (list: string) => tokens(list).every(word => ownWords.has(word) || SALT.has(word) || ["dan", "atau", "serta"].includes(word));
  const strict = passages.flatMap(p => [
    ...[...p.text.matchAll(new RegExp(String.raw`(\p{L}+)(?:\s+(?:${SALTS.join("|")}))*\s*\((${SHORT})\)`, "gu"))]
      .filter(m => aliases.includes(tokens(m[2]).join(" ")) && tokens(m[1]).includes(last) && !combination(p.text.slice(Math.max(0, m.index - 120), m.index + m[1].length))).map(m => tokens(m[2]).join(" ")),
    ...[...p.text.matchAll(new RegExp(String.raw`\b(${SHORT})\s*\(([^)]{3,80})\)`, "g"))].filter(m => parts.every(part => names(part).every(word => tokens(m[2]).includes(word))) && whole(m[2])).map(m => tokens(m[1]).join(" ")),
  ]);
  const aliased = (words: string[], among = aliases) => among.some(alias => ` ${words.join(" ")} `.includes(` ${alias} `));
  const ownCount = new RegExp(String.raw`(?<![\d.,])(?<![${DASH}/]\s*)${stated[1].replace(/[.,]/, "[.,]").replace(/\s*\/\s*/, "\\s*/\\s*")}\s*${COUNT_UNIT}`, "i");
  const weighed = weightsIn([r.dose, r.note, r.duration].join("; "));
  const inBands = (bands: Weight[]) => bands.every(band => weighed.length > 0 && weighed.every(own => fits(own, band)));
  const anyCount = new RegExp(String.raw`(?:[\d½¼¾])\s*${COUNT_UNIT}`, "gi");
  const counts = (text: string) => [...text.matchAll(anyCount)].length;
  const named = (text: string) => { const words = tokens(text); return (parts.every(own => names(own).every(word => words.includes(word))) && !combination(text)) || aliased(words, strict); };
  const clauses = (text: string) => text.replace(/\([^()]{3,80}\)/g, list => list.replace(/\s(?:dan|serta)\s/gi, " + ")).split(/;|\.\s/).filter(sentence => !tied || !DENIED.test(sentence)).flatMap(sentence => sentence.split(/,(?!\d)(?!\s*(?:dan|serta|ditambah)\s)/).map(clause => clause.split(/,?\s(?:dan|serta|ditambah|atau(?!\s+(?:lebih|kurang|sama)\b))\s/i)));
  const states = (part: string) => named(part) && ownCount.test(part) && (!times || timesOf(part.replace(ownCount, " ")) === times);
  // The same count in a passage that holds a weight anywhere, also as an end or the inside of a range ("2-3 tablet"), ties it to a weight.
  const stands = Number(stated[1].replace(",", "."));
  const range = new RegExp(String.raw`(\d+)\s*(?:${RANGE}|sampai\s+dengan\s*)(\d+)\s*${COUNT_UNIT}`, "gi");
  const related = about.map(plain).filter(p => passages.some(own => own.id === p.id) || aliased(tokens(p.text)));
  const tied = related.some(p => HAS_WEIGHT.test(p.text) && (ownCount.test(p.text) || [...p.text.matchAll(range)].some(m => stands >= Number(m[1]) && stands <= Number(m[2]))));
  // Then only a plain pair verifies it: one band and one count in one "dan"-separated part, or a part after a leading band
  // ("BB > 60 kg 4 tablet DHP dan primakuin 3 tablet") that sets no condition of its own and whose drug has no other count there.
  const pairs = (parted: string[]) => parted.some((part, i) => {
    const bands = weightsIn(part);
    if (!states(part) || counts(part) !== 1) return false;
    if (parted.some(other => HAS_WEIGHT.test(other) && !counts(other))) return false;
    const leads = (text: string) => weightsIn(text.slice(0, Math.max(0, text.search(anyCount)))).length === 1;
    if (bands.length) return bands.length === 1 && (leads(part) || (/\b(?:untuk|pada|bila|jika|apabila|for|in|if)\b[^\d]{0,40}[\d.,]+[^\d]*(?:[\d.,]+[^\d]*)?$/i.test(part) && parted.every(other => !counts(other) || weightsIn(other).length === 1))) && inBands(bands);
    const lead = weightsIn(parted[0]);
    return i > 0 && lead.length === 1 && parted.slice(1).every(other => !HAS_WEIGHT.test(other)) && leads(parted[0])
      && !/\b(?:untuk(?!\s+\d+\s*hari)|bila|jika|apabila|pada|berat|for|if|when)\b/i.test(part) && parted.filter(other => named(other) && counts(other)).length === 1 && inBands(lead);
  });
  const counted = (tied ? related : passages).filter(p => clauses(p.text).some(parted => tied ? pairs(parted) : parted.some(states)));
  // "Tiap tablet mengandung 40 mg dihidroartemisinin dan 320 mg piperakuin": a tablet of two drugs is never one drug's count.
  const mixed = related.some(p => [...p.text.matchAll(PER_TABLET)].some(m => { const held = [...m[1].matchAll(/\d\s*(?:mg|mcg|g)\s+(\p{L}+)/giu)].map(h => h[1]); return held.some(isOwn) && held.some(foreign); }));
  if (mixed || (tied && !counted.length)) return null;
  if (!count || !times || MASS.test(r.dose)) return undefined;
  // The strength of each component, from one passage: number before or after the component's name.
  const strengthOf = (text: string, part: string) => {
    const first = names(part)[0];
    const before = [...text.matchAll(new RegExp(String.raw`(${NUMBER})\s*(mg|mcg|g)\s+(\p{L}+)`, "giu"))].find(m => tokens(m[3])[0] === first);
    const after = [...text.matchAll(new RegExp(String.raw`(\p{L}+)\s+(${NUMBER})\s*(mg|mcg|g)\b`, "giu"))].find(m => tokens(m[1])[0] === first);
    return before ? `${before[1]} ${before[2].toLowerCase()}` : after ? `${after[2]} ${after[3].toLowerCase()}` : undefined;
  };
  const fornasStrength = (text: string) => {
    const first = names(parts[0])[0];
    const values = [...text.matchAll(/\p{L}+/gu)].filter(m => tokens(m[0]).includes(first)).flatMap(m => {
      const window = text.slice(m.index + m[0].length, m.index + m[0].length + 160);
      // The next numbered entry ("8 kina"), not a strength ("15 mg").
      const end = window.search(/\s\d{1,3}\s+(?!(?:mg|mcg|g|gram|ml|iu|tab|tablet|kaps|kapsul)\b)\p{L}/u);
      return [...(end < 0 ? window : window.slice(0, end)).matchAll(new RegExp(String.raw`(?<![\d.,])\d\.\s*(?:tab|tablet|kaps|kapsul)\s+(${NUMBER})\s*(mg|mcg|g)\b`, "gi"))].map(s => `${s[1]} ${s[2].toLowerCase()}`);
    });
    return new Set(values).size === 1 ? values[0] : undefined;
  };
  const strong = passages.map(p => {
    const sentence = [...p.text.matchAll(PER_TABLET)].map(m => parts.map(part => strengthOf(m[1], part))).find(found => found.every(Boolean));
    const strengths = sentence ?? (parts.length === 1 && p.fornas ? [fornasStrength(p.text)] : undefined);
    return strengths?.every(Boolean) ? { id: p.id, strengths: strengths as string[] } : undefined;
  }).find(Boolean);
  if (!counted.length || !strong) return undefined;
  return {
    drug: parts.map((part, i) => `${part} ${strong.strengths[i]}`).join(" + "),
    dose: `${count[1]} ${unit} ${timesText(times)}`,
    evidenceIds: about.filter(p => p.id === strong.id || counted.some(c => c.id === p.id)).map(p => p.id),
  };
};

// The gate reads the therapy passages and then the diagnosis passages of the same case, each passage once: a dose the
// diagnosis retrieval found (tenofovir 300 mg for HIV) is evidence too, and both bundles are cited with the draft. The dose
// passages of the diagnosis's own catalogue entry (catalogueGrounding) come last.
export function gateEvidence(...groundings: unknown[]): TheOracleGroundingBundle | undefined {
  const [first, ...rest] = groundings.filter(validTheOracleGrounding);
  return first && rest.reduce((all, next) => ({ ...all, evidence: [...all.evidence, ...next.evidence.filter(e => !all.evidence.some(a => a.evidenceId === e.evidenceId))] }), first);
}

/** The passages of the diagnosis's own catalogue entry (`entry`, all of them) that verify a drafted dose the searches found no
 *  evidence for (Gaffer, 2026-12-19). The dose is decided on the whole entry, so a passage that ties a count to a body weight
 *  still withholds it. The final gate reads only the searches and the passages kept here, so a passage is kept only while those
 *  verify nothing the whole entry withholds: the passage that doses one drug may state another drug's count plainly (review,
 *  2026-12-23). One passage per drug is kept where one is enough, within the size of a stored bundle. Where a drug's passages
 *  all state such a count, the first is kept together with the entry's passages that withhold that count again, so the drug
 *  keeps the dose the whole entry verifies. */
export function catalogueGrounding(therapy: AadiTherapy, bundle: TheOracleGroundingBundle | undefined, entry: TheOracleGroundingBundle, diagnosis: { icd10: string; label: string }, ageYears?: number | null, weightKg?: number | null): TheOracleGroundingBundle | undefined {
  const found = bundle?.evidence ?? [];
  const missed = entry.evidence.filter(e => !found.some(f => f.evidenceId === e.evidenceId));
  const gate = (extra: typeof missed) => gateTherapy(therapy, { ...entry, evidence: [...found, ...extra] }, diagnosis, ageYears, weightKg).report.drugs;
  const before = gate([]);
  const whole = gate(missed);
  const picked = new Set<string>();
  // What the final gate will say of these passages, and the drugs it verifies although neither the searches nor the whole entry do.
  const final = (ids: Set<string>) => gate(missed.filter(e => ids.has(e.evidenceId)));
  const undue = (drugs: GateDrug[]) => drugs.flatMap((d, j) => d.status === "verified" && before[j].status !== "verified" && whole[j].status !== "verified" ? [j] : []);
  // Adds, one at a time, a passage of the entry that names an unduly verified drug and withholds its dose again.
  const withheld = (start: Set<string>, i: number): Set<string> | undefined => {
    let all = start;
    for (;;) {
      const drugs = final(all);
      if (drugs[i].status !== "verified") return undefined;
      const [victim] = undue(drugs);
      if (victim === undefined) return all;
      const next = all.size < MAX_GROUNDING_EVIDENCE && missed.find(e => !all.has(e.evidenceId) && whole[victim].evidenceIds.includes(e.evidenceId) && final(new Set([...all, e.evidenceId]))[victim].status !== "verified");
      if (!next) return undefined;
      all = new Set([...all, next.evidenceId]);
    }
  };
  whole.forEach((drug, i) => {
    if (before[i].status === "verified" || drug.status !== "verified") return;
    const needed = missed.filter(e => drug.evidenceIds.includes(e.evidenceId));
    let choice: Set<string> | undefined, mend: Set<string> | undefined;
    for (const set of [...needed.map(e => [e]), needed]) {
      const all = new Set([...picked, ...set.map(e => e.evidenceId)]);
      if (all.size > MAX_GROUNDING_EVIDENCE) continue;
      const drugs = final(all);
      if (drugs[i].status !== "verified") continue;
      if (!undue(drugs).length) { choice = all; break; }
      mend ??= all;
    }
    (choice ?? (mend && withheld(mend, i)))?.forEach(id => picked.add(id));
  });
  // A child's dose the searches alone verify, but the entry withholds (an adult dose, where the searches missed the child's own line), is withheld
  // with the entry's passages that name the drug: one where one is enough. No other dose the entry verifies may be lost by it.
  if (typeof ageYears === "number" && ageYears < 18) whole.forEach((drug, i) => {
    const now = final(picked);
    if (drug.status === "verified" || now[i].status !== "verified") return;
    const needed = missed.filter(e => drug.evidenceIds.includes(e.evidenceId) && !picked.has(e.evidenceId));
    const found = [...needed.map(e => [e]), needed].map(set => new Set([...picked, ...set.map(e => e.evidenceId)])).find(all => {
      if (all.size > MAX_GROUNDING_EVIDENCE) return false;
      const drugs = final(all);
      return drugs[i].status !== "verified" && now.every((d, j) => whole[j].status !== "verified" || d.status !== "verified" || drugs[j].status === "verified");
    });
    found?.forEach(id => picked.add(id));
  });
  return picked.size ? { ...entry, evidence: missed.filter(e => picked.has(e.evidenceId)).map((e, i) => ({ ...e, retrievalRank: i + 1 })) } : undefined;
}

// A cross-referenced dose (SSOT v0.6, `sumber` "rujukan silang") is another disease's general dose (Gaffer, 2026-10-23): its
// statement, from "- obat:" to the next one or the next "## " section, still names the drug, but no strength is read from it.
const CROSS_REFERENCED = /- obat: (?:(?!- obat: |## )[\s\S])*?; sumber: rujukan silang(?:(?!- obat: |## )[\s\S])*/g;

// The KKI list lines that the SSOT itself marks as several diseases' text in one ("Insulin … || Metformin 500 mg …" under type 1):
// no strength is read from them, up to the next source heading or section (Gaffer, 2026-12-19).
const MERGED = /\[[^\]]*teks gabungan[^\]]*\](?:(?!## |\[[^\]]*(?:\(hal\.|Katalog|Oracle|\.pdf|KKI\]))[\s\S])*/gi;

// What a fixed combination is made of: "terdiri dari 2 tablet (INH dan RIF), 3 tablet (INH, RIF dan PZA)" counts drugs, not doses.
const COMBINED = new RegExp(String.raw`\d+\s*(?:tablets?|tabs?|kaplets?|kapsul|kaps)\s*(?=\(([^()\d]{3,80})(?:\)|$))`, "gi");
const withoutCombined = (text: string) => text.replace(COMBINED, (all, list: string) => {
  const words = tokens(list).filter(word => !["dan", "atau", "serta"].includes(word));
  return words.length > 1 && /[,+/]|\bdan\b/i.test(list) && !words.some(word => ALLOWED.has(word)) ? "" : all;
});

// Patient age (Gaffer, 2026-12-27): a dose stated for another age group is not evidence for this patient. The group is read only where a
// source names it, in a title ("Pneumonia pada Anak", "pneumonia-dewasa-2023.pdf") or in an extracted line's `populasi`; one that names both,
// or none, serves every age. Newborn sources reach two months (WHO's young infant, 0-59 days) and infant sources two years. With the age unknown nothing here applies.
type AgeGroup = "newborn" | "infant" | "child" | "adult";
const ADULT_WORDS = /\b(?:dewasa|adults?|lansia|geriatri\p{L}*)(?!\p{L})|\b(?:lanjut usia|usia (?:tua|lanjut))\b/iu;
const CHILD_WORDS = /\b(?:(?:anak){1,2}|kanak|balita|remaja|adoles\p{L}*|pa?ediatri\p{L}*|child\p{L}*|infantil|juvenil\p{L}*)(?!\p{L})/iu;
const NEWBORN_WORDS = /\b(?:neonat\p{L}*|BBLR|(?:bayi|berat|lahir)\b.*\b(?:lahir|prematur|preterm|minggu))(?!\p{L})/iu;
const INFANT_WORDS = /\b(?:bayi|infants?)(?!\p{L})/iu;
// A `populasi` that is only an age: "1-3 tahun", "Usia 6-11 bulan", "Umur < 12 bulan". A lower limit alone ("> 5 tahun") serves adults too.
const CHILD_AGES = /(?:^|\b(?:usia|umur)\s*)(?:(?:<|kurang dari)\s*|\d+\s*(?:(?:tahun|bulan|minggu|hari)\s*)?[-–]\s*[<≤]?\s*)(?:(?:1[0-8]|\d)\s*(?:tahun|thn?)|\d+\s*bulan)\s*$/iu;
const ageGroup = (text: string): AgeGroup | undefined => {
  const young = CHILD_WORDS.test(text) || CHILD_AGES.test(text) ? "child" : NEWBORN_WORDS.test(text) ? "newborn" : INFANT_WORDS.test(text) ? "infant" : undefined;
  return ADULT_WORDS.test(text) ? young || /\batau\b/i.test(text) ? undefined : "adult" : young;
};
const OLDEST = { newborn: 2 / 12, infant: 2, child: 18 };
const forAge = (text: string, age: number) => { const group = ageGroup(text); return !group || (group === "adult" ? age >= 18 : age < OLDEST[group]); };
// A title for infants ("Kolestasis pada Bayi") names whom the disease starts in and may also dose older children, so it serves every child.
const titleForAge = (title: string, age: number) => forAge(title, age) || (age < 18 && ageGroup(title) === "infant");
const POPULATION = /; populasi: ([^;]*)/i;
// The ages a `populasi` states for children, in years: "anak umur 6 tahun atau lebih", "1-3 tahun", "anak sampai umur 1 tahun". Read only where the
// text is about a person's age ("pasca infark > 1 tahun" is not) and denies nothing; "remaja" alone starts at ten.
const AGE_SAID = /\b(?:usia|umur|berusia|berumur|anak|balita|bayi|remaja)\b|^\s*(?:[<>≤≥]=?\s*)?\d/iu;
const AGE_LIMIT = /(?:(<|≤|kurang dari|di\s?bawah|sampai(?: dengan)?|hingga|maksimal)|(>|≥|lebih dari|di\s?atas|minimal|mulai))?=?\s*(?:(?:usia|umur)\s*)?(\d+(?:[.,]\d+)?)(?:\s*(tahun|thn?|bulan|bln|hari|minggu)(?=\s*(?:[-–]|hingga|sampai|s\/d)))?(?:\s*(?:[-–]|hingga|sampai|s\/d)\s*(<|kurang dari)?\s*≤?\s*(\d+(?:[.,]\d+)?))?\s*(tahun|thn?|bulan|bln)\b(?:\s*(ke atas|atau lebih|ke bawah|atau kurang))?/giu;
// A body weight the line names ("anak, berat > 40 kg", "BB < 15 kg") that no child of this age has: without the patient's own weight (see `fitsWeight`) the line is only
// held against WHO's -3 and +3 SD weights, the wider of boys and girls (Child Growth Standards; Growth Reference 2007 from five to ten years).
// HEAVIEST is read at the end of the year of age and LIGHTEST at its start; from ten years on WHO gives no weight for age, so no upper limit applies.
const HEAVIEST = [13.3, 17.1, 21, 25.2, 29.5, 33.4, 38.3, 44.1, 51.1, 59.2];
const LIGHTEST = [2, 6.3, 8.1, 9.6, 10.9, 12.1, 13.5, 14.8, 16.3, 18.1, 20.3];
// The weights a `populasi` states, each a choice; a lower and an upper limit without "atau" are one range ("berat > 40 kg, maksimal 50 kg").
const CHOICE = /\batau\b(?!\s*(?:lebih|kurang))/i;
const weightBands = (group: string): Weight[] => {
  const bands = weightsIn(group.replace(/([-–])\s*[<≤]\s*(?=\d)/g, "$1")).filter(band => band.low <= band.high);
  const from = bands.filter(band => band.high === Infinity), to = bands.filter(band => band.limit !== undefined);
  const low = Math.max(...from.map(band => band.low)), high = Math.min(...to.map(band => band.high));
  return from.length && to.length && !CHOICE.test(group) ? [{ low, high, above: from.some(band => band.above && band.low === low) }, ...bands.filter(band => !from.includes(band) && !to.includes(band))] : bands;
};
// The patient's own weight, where the case has it, against the weights a line is for ("anak, berat > 23-40 kg"). "dewasa atau BB > 40 kg" leaves an
// adult a choice, but a child only the weight; a choice between a weight and an age decides nothing.
const fitsWeight = (group: string, kg: number, child: boolean) => {
  const bands = CHOICE.test(group) && !(child && ADULT_WORDS.test(group) && !/\b(?:tahun|thn?|bulan|bln)\b/i.test(group)) ? [] : weightBands(group);
  return !bands.length || bands.some(band => kg >= band.low && kg <= band.high && !(band.above && kg === band.low));
};
const fitsStatedWeight = (group: string, age: number) => {
  const bands = weightBands(group);
  return !bands.length || bands.some(band => band.low <= (HEAVIEST[Math.floor(age)] ?? Infinity) && band.high >= LIGHTEST[Math.min(Math.floor(age), 10)]);
};
const fitsStatedAge = (group: string, age: number, weightKg?: number | null) => {
  if (age >= 18) return true;
  // The patient's own weight decides where the case has it; below five one that no child of that age has is a slip.
  if (typeof weightKg === "number" && !fitsWeight(group, weightKg, true)) return false;
  if ((age < 5 || typeof weightKg !== "number") && !fitsStatedWeight(group, age)) return false;
  if (!AGE_SAID.test(group) || /\b(?:tidak|bukan|jangan|kontra\p{L}*)(?!\p{L})/iu.test(group)) return true;
  if (/\bremaja\b/i.test(group) && !/\b(?:anak|balita|bayi)\b/i.test(group) && age < 10) return false;
  const number = (value: string) => Number(value.replace(",", "."));
  const limits = [...group.matchAll(AGE_LIMIT)].map(([, below, above, first, firstUnit, under, last, unit, after]) => {
    const years = (name: string) => /^h/i.test(name) ? 1 / 365 : /^m/i.test(name) ? 7 / 365 : /^b/i.test(name) ? 1 / 12 : 1;
    const year = years(unit);
    if (last) return age >= number(first) * years(firstUnit ?? unit) && age < (number(last) + (under ? 0 : 1)) * year;
    if (below || /bawah|kurang/i.test(after ?? "")) return /^(?:<|kurang|di)/i.test(below ?? "") ? age < number(first) * year : age <= number(first) * year;
    return above || after ? age >= number(first) * year : true;
  });
  return !limits.length || limits.some(Boolean);
};
// A line a child may take from an entry written for no stated age: it names children without a denial.
const servesChild = (line: string) => (CHILD_WORDS.test(line) || INFANT_WORDS.test(line)) && !/\b(?:tidak|bukan|jangan|kontra\p{L}*)(?!\p{L})/iu.test(line);
/** What an SSOT passage states for a patient of this age. `childOnly`: the diagnosis has a children's entry of its own and this is not it. */
const linesForAge = (text: string, age: number, childOnly: boolean, weightKg?: number | null) => text.split(/(?=- obat: |## )/).map(line => line.startsWith("- obat: ")
  ? forAge(POPULATION.exec(line)?.[1].trim() ?? "", age) && fitsStatedAge(POPULATION.exec(line)?.[1].trim() ?? "", age, weightKg) && (!childOnly || servesChild(line)) ? line : " "
  : childOnly ? " " : line).join("");

// How a dose is given, in the draft and in an SSOT line. A line is not evidence for a draft that gives the dose more often than the line says,
// daily where the line says weekly, by another route, or as a bolus where the line dilutes or infuses it. What cannot be read on either side
// decides nothing, and neither does a line that leaves the frequency open ("dapat diulang", "bila perlu", "hari 1-5, diulang setiap 3 minggu").
const COUNT_WORD: Record<string, number> = { se: 1, sekali: 1, satu: 1, dua: 2, tiga: 3, empat: 4, lima: 5, enam: 6, bid: 2, bd: 2, tid: 3, qid: 4 };
const OPEN_ENDED = /\bulang|diulang|bila perlu|jika perlu|kalau perlu|\bprn\b|bila (?:nyeri|demam|sesak)|\bterbagi|\bdibagi|hari\s*(?:ke[- ]?)?\d|\bh\d|\bhari pertama|\b(?:setengah|1\/2)\s*jam|loading|dosis awal|\bmenit\b|\bsiklus/i;
const EVERY = String.raw`(?:\/|\b(?:per|tiap|setiap|q))\s*`;
const LONG = String.raw`(minggu|pekan|bulan)`;
const WEEKLY = new RegExp(String.raw`${EVERY}(?:(\d+)\s*)?${LONG}\b|\bse(minggu|bulan)\b|\b(mingguan|bulanan)\b`, "i");
/** Doses a day; `undefined` when it cannot be read. */
const daily = (text: string): number | undefined => {
  const found = [...text.matchAll(/(?<![\d.,/])(?:\d+\s*[-–]\s*)?(\d+)\s*(?:[x×]|kali\b)|\b(satu|dua|tiga|empat|lima|enam)\s+kali\b|\b(sekali|bid|bd|tid|qid)\b|[x×]\s*(\d+)(?![\d.,]*\s*[a-zµμ%])/gi)]
    .map(m => m[1] ?? m[4] ? Number(m[1] ?? m[4]) : COUNT_WORD[(m[2] ?? m[3]).toLowerCase()]);
  const times = found.length ? Math.max(...found) : undefined;
  const long = WEEKLY.exec(text);
  if (long) return (times ?? 1) / ((/bulan/i.test(long[0]) ? 30 : 7) * Number(long[1] ?? 1));
  const hours = [...text.matchAll(new RegExp(String.raw`${EVERY}(\d+)(?:\s*[-–]\s*\d+)?\s*(?:jam|h)\b`, "gi"))].map(m => 24 / Number(m[1]));
  // "3x/24 jam" is three a day; "500 mg/8 jam" is too.
  if (hours.length) return Math.max(...hours, ...(Math.max(...hours) === 1 && times ? [times] : []));
  return times ?? (/\b(?:setiap|tiap|per)\s*(?:hari|malam|pagi)\b|\bharian\b|\bsehari\b|dosis tunggal|single dose/i.test(text) ? 1 : undefined);
};
const ROUTES: [string, RegExp][] = [
  ["oral", /\boral|\bper\s?os\b|\bp\.?\s?o\b|\bperoral|\bminum|\bdiminum|\benteral|\b(?:tablet|tab|kapsul|sirup)\b/i], ["iv", /\bi\.?\s?v\b|intra\s?vena|\binfus|\bbolus|\bdrip\b/i], ["im", /\bi\.?\s?m\b|intra\s?mus[ck]ul/i],
  ["sc", /\bs\.?\s?c\b|sub[ck]utan|\bsubkutis/i], ["topical", /topi[ck]al|\bkrim\b|\bsalep|\boles|dioles|\blosion|\bgel\b|\bsampo|kompres/i], ["inhaled", /inhal|hirup|nebul/i],
  ["rectal", /re[ck]tal|supp?ositori/i], ["sublingual", /sublingual/i], ["eye", /\bmata\b/i], ["ear", /telinga/i], ["nose", /hidung|nasal/i], ["spinal", /intrate[ck]al|epidural|\bspinal/i], ["vaginal", /vagina/i], ["other", /intra\s?-?(?:peritoneal|arteri|artikular|lesi|osse?us|dermal|kutan)/i],
];
const routes = (text: string) => new Set([...ROUTES.filter(([, words]) => words.test(text)).map(([name]) => name), ...(/injeksi|\binj\b|suntik|\bparenteral/i.test(text) ? ["iv", "im", "sc"] : []), ...(/\bsistemi[ck]/i.test(text) ? ["oral", "iv", "im"] : [])]);
const DILUTED = /tetes\s*\/\s*menit|\bdalam\s+\d[\d.,]*\s*(?:ml|cc|l|liter)\b|dilarut|diencer|pengencer|\binfus|\bdrip\b/i;
const BOLUS = /\bbolus|\bpush\b|\bcepat\b/i;
const withoutQuote = (line: string) => line.replace(/; kutipan: [\s\S]*/i, " ");
const field = (line: string, name: string) => new RegExp(String.raw`; ${name}: ([^;]*)`, "i").exec(line)?.[1].trim() ?? "";
interface Given { often: number | undefined; weekly: boolean; routes: Set<string>; bolus: boolean; weightKg?: number | null; child: boolean }
const givenBy = (r: AadiTherapy["regimen"][number], weightKg: number | null | undefined, child: boolean): Given => {
  const often = daily(r.dose) ?? daily(r.duration) ?? daily(r.note);
  return { often, weekly: often !== undefined && often < 0.5, routes: routes(r.route || r.dose), bolus: BOLUS.test([r.dose, r.route, r.note].join(" ")), weightKg, child };
};
const fitsGiven = (line: string, draft: Given) => {
  if (typeof draft.weightKg === "number" && !fitsWeight(field(line, "populasi"), draft.weightKg, draft.child)) return false;
  const amount = field(line, "dosis"), often = field(line, "frekuensi"), route = field(line, "rute"), stated = `${amount}; ${often}`;
  const source = OPEN_ENDED.test(stated) ? undefined : daily(stated);
  if (source !== undefined && (draft.often === undefined ? source < 0.5 : draft.often > source * 1.01)) return false;
  const from = routes(route);
  if (from.size && draft.routes.size && ![...from].some(name => draft.routes.has(name))) return false;
  return !(draft.bolus && DILUTED.test([stated, route, field(line, "kutipan")].join(" ")) && !BOLUS.test([stated, route, field(line, "kutipan")].join(" ")));
};
// Outside an SSOT line: a strength directly followed by its week or month ("150 mg/minggu", "150 mg sekali seminggu") doses no daily draft.
const WEEKLY_STRENGTH = new RegExp(String.raw`${STRENGTH.source}${PER}(?=\s*,?\s*(?:(?:\d+\s*(?:[x×]|kali)|sekali|(?:satu|dua|tiga)\s+kali)\s*)?(?:${EVERY}(?:\d+\s*)?${LONG}\b|se(?:minggu|bulan)\b|(?:mingguan|bulanan)\b))`, "gi");
/** What a passage states for a draft given this way. A line that states the dose another way also silences the entry's own prose around it. */
const linesForGiven = (text: string, ssot: boolean, draft: Given, states: (text: string) => boolean) => {
  const read = draft.weekly ? text : text.replace(WEEKLY_STRENGTH, all => " ".repeat(all.length));
  if (!ssot) return read;
  const parts = read.split(/(?=- obat: |## )/), isLine = (part: string) => part.startsWith("- obat: ");
  const fitting = parts.filter(part => isLine(part) && fitsGiven(part, draft)), other = parts.filter(part => isLine(part) && !fitsGiven(part, draft));
  if (!other.length) return read;
  // The quote of a fitting line often holds the next line's dose too ("10-15 kg: 200 mg, 16-21 kg: 400 mg").
  return other.some(states) ? fitting.map(withoutQuote).join("") : parts.filter(part => !isLine(part) || fitting.includes(part)).join("");
};

// "400 mg dosis tunggal (dewasa dan anak usia > 2 tahun)": a quote that gives one dose to both, whatever `populasi` kept of it.
const BOTH_AGES = /\bdewasa\s*(?:dan|atau|maupun|serta|\/)\s*anak|\banak(?:\s*-?\s*anak)?\s*(?:dan|atau|maupun|serta|\/)\s*(?:orang\s+)?dewasa/i;
/** The lines of an SSOT passage that state a dose for adults, or (`fitting`) for a child of this age, without
 *  their quotes: the quote of a children's line often gives the adult dose too. */
const statedLines = (text: string, age: number, fitting: boolean, weightKg?: number | null) => text.split(/(?=- obat: |## )/).filter(line => {
  const group = POPULATION.exec(line)?.[1].trim() ?? "";
  const both = (ADULT_WORDS.test(group) && !ageGroup(group)) || (BOTH_AGES.test(line) && (line.match(/dewasa/gi) ?? []).length <= (ADULT_WORDS.test(group) ? 2 : 1));
  return line.startsWith("- obat: ") && group && (fitting ? fitsStatedAge(group, age, weightKg) && (both || (ageGroup(group) !== undefined && forAge(group, age))) : ageGroup(group) === "adult");
}).map(withoutQuote).join(" ");
/** The dose lines whose `populasi` states an age or weight this child does not have, or (`fitting`) every line that serves the child. */
const linesOfChild = (text: string, age: number, fitting: boolean, weightKg?: number | null) => text.split(/(?=- obat: |## )/).filter(line => {
  const group = POPULATION.exec(line)?.[1].trim() ?? "";
  // An adult line is left to `statedLines`, which reads the quotes that give one dose to both.
  return line.startsWith("- obat: ") && (fitting ? fitsStatedAge(group, age, weightKg) && forAge(group, age) : ageGroup(group) !== "adult" && !(fitsStatedAge(group, age, weightKg) && forAge(group, age)));
}).map(withoutQuote).join(" ");

export const AGE_MISSING = "Umur pasien belum diisi, jadi dosis yang khusus untuk anak atau dewasa tidak ditampilkan. Isi umur, lalu jalankan ulang analisis.";

export function gateTherapy(therapy: AadiTherapy, bundle: TheOracleGroundingBundle | undefined, diagnosis: { icd10: string; label: string } | undefined, ageYears?: number | null, weightKg?: number | null, labelsOnly = false, broad = false): { therapy: AadiTherapy | undefined; report: EvidenceGateReport } {
  const forDiagnosis = therapy.forDiagnosis;
  const removed = (reason: string) => ({ therapy: undefined, report: { forDiagnosis, therapyRemoved: true, reason, drugs: therapy.regimen.map((r): GateDrug => ({ drug: r.drug, dose: r.dose, status: "removed", evidenceIds: [] })) } });
  if (!bundle?.evidence.length) return removed("Referensi Oracle untuk terapi tidak tersedia; dosis tidak ditampilkan.");
  if (!diagnosis || forDiagnosis.icd10.trim().toUpperCase().slice(0, 3) !== diagnosis.icd10.trim().toUpperCase().slice(0, 3)) return removed(`Terapi ditulis untuk diagnosis lain (${forDiagnosis.icd10}), bukan ${diagnosis?.icd10 ?? "diagnosis kerja"}.`);
  // Two readings, and a dose must stand in both: the diagnosis's own entries and telling names decide what may verify it (`own`), and every
  // entry of its category, with everyday words counted as names (`broad`), what withholds it. So the first never drops a limit the second has.
  const all = catalogEntries(diagnosis), own = broad ? all : dosingEntries(diagnosis);
  const named = diagnosisWords(diagnosis, own, broad);
  const whole = broad ? [] : wholeNames(diagnosis);
  const broadly = broad || labelsOnly || (own.length === all.length && diagnosisWords(diagnosis, all, true).size === named.size) ? undefined
    : gateTherapy(therapy, bundle, diagnosis, ageYears, weightKg, false, true).report;
  const type = diabetesType(diagnosis);
  // An SSOT disease entry (one document per entry) is about the diagnosis only when it is one of the diagnosis's own catalog
  // entries: "Rinitis Alergika" does not dose food allergy, whatever its text says (Gaffer, 2026-10-23). A guideline topic outside
  // the catalog ("Nyeri") and the PDFs are about it when their title or text names it.
  // The children's entries of this diagnosis that fit the patient: an entry for no stated age then gives a child only its children's lines.
  const childEntries = !labelsOnly && typeof ageYears === "number" && ageYears < 18 ? own.filter(name => { const group = ageGroup(name); return group && group !== "adult" && titleForAge(name, ageYears); }) : [];
  const diabetic = DIABETES_CODE.test(diagnosis.icd10.trim());
  const about = (item: TheOracleGroundingBundle["evidence"][number], words: string[]) => diabetic ? item.source.origin === "ssot" && own.includes(item.source.title) && (typeof ageYears === "number" || CHILD.test(item.source.title) === CHILD.test(diagnosis.label)) : item.source.origin === "ssot" && catalogStats().names.has(item.source.title)
    ? own.includes(item.source.title) : [...tokens(item.source.title), ...words].some(word => named.has(word)) || whole.some(name => ` ${tokens(item.source.title).join(" ")} | ${words.join(" ")} `.includes(name));
  // Another age group's text still names the drug (`words`), but no strength is read from it.
  const ofAge = (source: TheOracleGroundingBundle["evidence"][number]["source"], text: string) => typeof ageYears !== "number" ? text : !titleForAge(source.title, ageYears) ? " "
    : source.origin === "ssot" ? linesForAge(text, ageYears, childEntries.length > 0 && own.includes(source.title) && !childEntries.includes(source.title), weightKg) : text;
  const everyAge = (item: TheOracleGroundingBundle["evidence"][number]) => withoutCombined(item.source.origin === "ssot" ? item.text.replace(CROSS_REFERENCED, " ").replace(MERGED, " ") : item.text);
  const passages = bundle.evidence.map(item => { const words = tokens(item.text); const read = ofAge(item.source, everyAge(item)); const text = diabetic ? perDay(read) : read; return { id: item.evidenceId, text, everyAge: everyAge(item), ssot: item.source.origin === "ssot", dosing: type ? dosesOfType(item.source.title, text, type) : text, fornas: /fornas/i.test(item.source.title), words, about: about(item, words) }; });
  const naming = (drug: string) => passages.filter(p => mentions(p.words, drug));
  // A strength counts only from a passage about the diagnosis: an azole list for cryptococcosis does not dose pityriasis versicolor.
  const dosingFor = (drug: string, asWritten = true) => naming(drug).filter(p => p.about && (!asWritten || namedAsWritten(p.text, drug))).map(p => ({ ...p, text: p.dosing }));
  // A strength outside `dose` is shown only when one passage naming the drug carries all of it.
  const carried = (text: string, among: { text: string }[], percent = true) => { const patterns = strengths(text, percent); return !patterns.length || among.some(p => patterns.every(pattern => pattern.test(p.text))); };
  const counted = new Map<number, { drug: string; dose: string }>();
  // The age only withholds: a count that another age group's line contradicts stays withheld, whatever is left without that line.
  const ageless = typeof ageYears === "number" ? gateTherapy(therapy, bundle, diagnosis, undefined, weightKg, true, broad).report.drugs : undefined;
  let ageMissing = broadly?.reason === AGE_MISSING;
  const decided = therapy.regimen.map((r, i): GateDrug => {
    const named = naming(r.drug);
    if (!named.length) return { drug: r.drug, dose: r.dose, status: "removed", evidenceIds: [] };
    if (unread(r.dose) || (ageless && ageless[i].status !== "verified") || (broadly && broadly.drugs[i].status !== "verified")) return { drug: r.drug, dose: r.dose, status: "doseRemoved", evidenceIds: named.map(p => p.id) };
    // A dose that is only a tablet or capsule count tries the tablet rule first, which also shows the strength per tablet;
    // otherwise the count is read as before.
    // The count must stand on every passage that names the drug, then on those that name each component as written: a passage
    // that writes the name another way may still tie the count to a body weight. When the two give another strength, neither is shown.
    const agreed = (all: ReturnType<typeof tabletDose>, own: () => ReturnType<typeof tabletDose>) => { const written = all && own(); return all && written && (written.drug !== all.drug || written.dose !== all.dose) ? null : written; };
    const count = (among: Parameters<typeof tabletDose>[1]) => tabletDose(r, among, passages.filter(p => p.about).map(p => ({ ...p, text: p.dosing })));
    const tablet = new RegExp(String.raw`\d\s*${COUNT_UNIT}`, "i").test(r.dose) ? agreed(count(dosingFor(r.drug, false)), () => count(dosingFor(r.drug))) : undefined;
    if (tablet) { counted.set(i, { drug: tablet.drug, dose: tablet.dose }); return { drug: r.drug, dose: r.dose, status: "verified", evidenceIds: tablet.evidenceIds }; }
    if (tablet === null) return { drug: r.drug, dose: r.dose, status: "doseRemoved", evidenceIds: named.map(p => p.id) };
    const patterns = strengths(r.dose + " " + r.drug, true, true);
    // "3x1mg", "2-3x2%", "1mg 3 kali sehari", "1mg x 3", "1mg tiap 8 jam", "q8h" and "tid" are several doses; the "x3" of "1x3g" is not a frequency.
    const several = /\b(?:bid|tid|qid|bd)\b/i.test(r.dose) || [...r.dose.matchAll(/(?<![\d.,])(\d+)\s*(?:[x×]|kali)|[x×]\s*(\d+)(?![\d.,]*\s*[a-zµμ%])|(?:tiap\s*|q)(\d+)\s*(?:jam|h)\b/gi)].some(m => m[3] ? Number(m[3]) < 24 : Number(m[1] ?? m[2]) >= 2);
    const states = (p: { text: string; fornas: boolean }) => patterns.length > 0 && owned(p.text, r.drug, p.fornas).some(({ from, spans }) => patterns.every(pattern => doses(pattern, p.text, from, spans, several, diabetic ? timesADay(r.dose) : 0)));
    // A dose the source labels for adults, or for a child of another age or weight, is not this child's because prose repeats it without the label;
    // a line for the child's age that states it is.
    if (typeof ageYears === "number" && ageYears < 18) {
      const labelled = (fitting: boolean) => naming(r.drug).some(p => p.about && p.ssot && states({ ...p, text: statedLines(p.everyAge, ageYears, fitting, weightKg) }));
      const lines = (fitting: boolean) => naming(r.drug).some(p => p.about && p.ssot && states({ ...p, text: linesOfChild(p.everyAge, ageYears, fitting, weightKg) }));
      if ((labelled(false) && !labelled(true)) || (lines(false) && !lines(true))) return { drug: r.drug, dose: r.dose, status: "doseRemoved", evidenceIds: named.map(p => p.id) };
    }
    const given = givenBy(r, weightKg, typeof ageYears === "number" && ageYears < 18);
    const dosing = dosingFor(r.drug).filter(p => {
      if (!states(p)) return false;
      const text = linesForGiven(p.text, p.ssot, given, part => states({ ...p, text: part }));
      return text === p.text || states({ ...p, text });
    });
    return dosing.length ? { drug: r.drug, dose: r.dose, status: "verified", evidenceIds: dosing.map(p => p.id) } : { drug: r.drug, dose: r.dose, status: "doseRemoved", evidenceIds: named.map(p => p.id) };
  });
  // With the age unknown, a dose that a title or a line keeps to one age group waits for the age: it must serve a child of five and an adult alike,
  // unless the diagnosis itself names the group ("Pneumonia pada anak").
  const labelled = ageGroup(diagnosis.label);
  const anyAge = typeof ageYears !== "number" && !labelsOnly && decided.some(d => d.status === "verified") && bundle.evidence.some(e => ageGroup(e.source.title) || (e.source.origin === "ssot" && POPULATION.test(e.text))) ? (labelled ? [labelled === "adult" ? 40 : labelled === "child" ? 5 : 1 / 12] : [40, 5]).map(age => gateTherapy(therapy, bundle, diagnosis, age, weightKg, true, broad).report.drugs) : [];
  const drugs = decided.map((drug, i): GateDrug => {
    if (drug.status !== "verified" || anyAge.every(other => other[i].status === "verified")) return drug;
    ageMissing = true;
    return { ...drug, status: "doseRemoved", evidenceIds: naming(drug.drug).map(p => p.id) };
  });
  const kept = therapy.regimen.filter((_, i) => drugs[i].status !== "removed");
  const shown = (r: AadiTherapy["regimen"][number]) => {
    // A field keeps its leading clauses up to the first unsupported one: "IV, 1 g dalam 100 ml" keeps "IV" when 1 g is unsupported.
    // It is blanked when that would cut a condition loose or drop an exception ("Hindari bila CrCl <30 ml/menit, kurangi dosis").
    const named = dosingFor(r.drug);
    const text = (field: string) => {
      if (unread(field, true)) return "";
      const parts = field.split(CLAUSE);
      const clauses = parts.filter((_, i) => i % 2 === 0);
      const cut = clauses.findIndex(clause => !carried(clause, named));
      if (cut < 0) return carried(field, named) ? field : "";
      // Cut only where no passage about the drug has the rest: one that writes the name another way may hold the limit cut off here.
      if (clauses.findIndex(clause => !carried(clause, dosingFor(r.drug, false))) !== cut) return "";
      const kept = parts.slice(0, 2 * cut).join("").replace(/[\s;,.]+$/, "");
      const balanced = (kept.match(/\(/g) ?? []).length === (kept.match(/\)/g) ?? []).length;
      return cut && balanced && carried(kept, named) && !clauses.slice(cut).some(clause => CONDITION.test(clause.trim())) ? kept + PARTIAL : "";
    };
    const i = therapy.regimen.indexOf(r);
    return { ...(drugs[i].status === "verified" ? { ...r, ...counted.get(i) } : { ...r, drug: shownName(r.drug), dose: "" }), route: text(r.route), duration: text(r.duration), note: text(r.note) };
  };
  // A warning is kept whatever age its source names.
  const safety = (items: string[]) => items.flatMap(item => {
    const words = tokens(item);
    const named = therapy.regimen.filter(r => mentions(words, r.drug));
    const keptNamed = kept.filter(r => named.includes(r));
    if (named.length && !keptNamed.length) return [];
    if (!carried(item, passages.filter(p => (keptNamed.length ? keptNamed : kept).some(r => mentions(p.words, r.drug))).map(p => ({ text: p.everyAge })), false)) return [];
    const specific = words.filter(w => w.length >= 5 && !named.some(r => tokens(r.drug).includes(w)));
    const supported = keptNamed.length > 0 && !unread(item, true) && passages.some(p => keptNamed.every(r => mentions(p.words, r.drug)) && SAFETY_TERM.test(p.everyAge.toLowerCase()) && specific.some(w => p.words.includes(w)));
    return [supported ? item : item + UNVERIFIED];
  });
  const rows = therapy.regimen.map((r, i) => drugs[i].status === "removed" ? undefined : shown(r));
  const judged = drugs.map((drug, i): GateDrug => { const r = therapy.regimen[i], row = rows[i]; return drug.status === "doseRemoved" && row && (row.route !== r.route || row.duration !== r.duration || row.note !== r.note) ? { ...drug, cut: true } : drug; });
  const gated: AadiTherapy = { forDiagnosis, regimen: rows.filter(row => row !== undefined), interactions: safety(therapy.interactions), contraindications: safety(therapy.contraindications) };
  const reason = kept.length ? ageMissing ? AGE_MISSING : "" : "Tidak ada obat yang indikasinya terverifikasi di Oracle.";
  return { therapy: kept.length ? gated : undefined, report: { forDiagnosis, therapyRemoved: !kept.length, reason, drugs: judged } };
}

const drugKey = (drug: string) => shownName(drugParts(drug).join(" + ") || unstrength(drug)).toLowerCase();

/** The regimen row of each report entry, by position; `undefined` when it has none. The report and the regimen keep the drafted
 * order, so the nth row of a name belongs to the nth entry of that name: a drug written twice keeps two verdicts. An entry the
 * gate removed has no row. Drugs match by their components without strengths, as `tabletDose` rewrites a verified name. When a name
 * has more or fewer entries than rows, which row belongs to which entry is unknown, so none of them is paired. */
export function rowsOfReport(drugs: readonly GateDrug[], regimen: AadiTherapy["regimen"]): (number | undefined)[] {
  const rows = regimen.map(r => drugKey(r.drug));
  const entries = drugs.map(d => d.status === "removed" ? undefined : drugKey(d.drug));
  return entries.map((name, j) => {
    if (name === undefined) return undefined;
    const own = rows.flatMap((row, i) => row === name ? [i] : []);
    return own.length === entries.filter(entry => entry === name).length ? own[entries.slice(0, j).filter(entry => entry === name).length] : undefined;
  });
}

/** Each report entry as the therapy section and the dose check list show it: its regimen row, the status that row bears out, and
 * whether the report names the drug more than once. Without a certain row, or with a row that shows no dose, none is verified. */
export function shownEntries(drugs: readonly GateDrug[], regimen: AadiTherapy["regimen"]): { entry: GateDrug; row?: AadiTherapy["regimen"][number]; status: GateStatus; repeated: boolean }[] {
  const rows = rowsOfReport(drugs, regimen);
  const keys = drugs.map(d => drugKey(d.drug));
  return drugs.map((entry, j) => {
    const at = rows[j], row = at === undefined ? undefined : regimen[at];
    return { entry, row, status: entry.status === "verified" && !row?.dose.trim() ? "doseRemoved" : entry.status, repeated: keys.filter(key => key === keys[j]).length > 1 };
  });
}

/** The one late-gate rule (Gaffer, 2026-10-17), used by the gateway, the browser client and stored drafts. The result's
 * therapy is gated for its likely diagnosis against the bundle. With an earlier report (`stored`), that report keeps its
 * removals and safety items, marked as not verified when they hold an amount the gate cannot read; the doses the current gate no longer verifies are downgraded to doseRemoved, and (2026-10-21,
 * the tablet rule) a doseRemoved dose the current gate verifies from the same stored evidence is upgraded, so the report
 * never contradicts the dose shown. Each entry is compared with its own row (`rowsOfReport`), never with another row of the same drug;
 * without a row, no entry stays verified. `ageYears` is the case's age: a dose stated for another age group is not evidence. */
export function applyTherapyGate(result: AadiResult, bundle: TheOracleGroundingBundle | undefined, stored?: EvidenceGateReport, ageYears?: number | null, weightKg?: number | null): { result: AadiResult; gate: EvidenceGateReport | undefined } {
  if (!result.therapy) return { result, gate: stored };
  const likely = result.differential.likely[0];
  // A stored regimen is the gated one, its removed doses blank; they are gated again from the report's audit copy.
  const rows = stored ? rowsOfReport(stored.drugs, result.therapy.regimen) : [];
  const regimen = result.therapy.regimen.map((r, i) => {
    const own = stored?.drugs[rows.indexOf(i)];
    // A tablet count stored as verified before short components were checked shows a name without them; the audit copy has the full one.
    return own?.dose && (r.dose ? dropsPart(own.drug) : own.status === "doseRemoved" && !own.cut) ? { ...r, drug: own.drug, dose: own.dose } : r;
  });
  const late = gateTherapy({ ...result.therapy, regimen }, bundle, likely && { icd10: likely.icd10, label: likely.label }, ageYears, weightKg);
  if (!late.therapy) {
    const withoutTherapy = { ...result };
    delete withoutTherapy.therapy;
    return { result: withoutTherapy, gate: late.report };
  }
  if (!stored) return { result: { ...result, therapy: late.therapy }, gate: late.report };
  const marked = (items: string[]) => items.map(item => item.endsWith(UNVERIFIED) || !unread(item, true) ? item : item + UNVERIFIED);
  return {
    result: { ...result, therapy: { ...result.therapy, regimen: late.therapy.regimen, interactions: marked(result.therapy.interactions), contraindications: marked(result.therapy.contraindications) } },
    gate: { ...stored, drugs: stored.drugs.map((d, j) => {
      const row = rows[j];
      const now = row === undefined ? undefined : late.report.drugs[row];
      if (d.status === "verified" && now?.status !== "verified") return { ...d, status: "doseRemoved" as const, ...(now?.cut ? { cut: true } : {}) };
      return d.status === "doseRemoved" && now?.status === "verified" ? { ...d, status: "verified" as const, evidenceIds: now.evidenceIds } : d;
    }) },
  };
}
