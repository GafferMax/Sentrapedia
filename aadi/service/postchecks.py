"""Deterministic clinical post-checks on the model's assessment (step S5)."""

from __future__ import annotations

import json
import os
import re
from functools import lru_cache
from pathlib import Path

SERVICE_DIR = Path(__file__).resolve().parent
NOT_AVAILABLE_NOTE = "Not available here; consider referral."
# The ICD-10 list is private data since 2026-11-18 (its redistribution licence is unverified): it is read from the
# Sentrapedia data folder, at the same relative path as in the capsule, and the public tree carries a marked sample.
ICD_NOT_INSTALLED = "Daftar ICD-10 belum terpasang di server ini. Analisis tidak dijalankan."


def icd_path() -> Path:
    base = os.environ.get("SENTRAPEDIA_DATA_DIR", "").strip()
    return Path(base) / "aadi" / "service" / "data" / "icd10.json" if base else SERVICE_DIR / "data" / "icd10.json"


def icd_installed() -> bool:
    return icd_path().is_file()


@lru_cache(maxsize=1)
def icd_entries() -> tuple[dict, ...]:
    return tuple(json.loads(icd_path().read_text(encoding="utf-8"))["icd10"])


@lru_cache(maxsize=1)
def icd_codes() -> frozenset[str]:
    return frozenset(entry["kode"] for entry in icd_entries())


@lru_cache(maxsize=1)
def sex_rules() -> tuple[dict, ...]:
    return tuple(json.loads((SERVICE_DIR / "rules" / "sex_icd_ranges.json").read_text(encoding="utf-8"))["rules"])


def normalize_code(raw: str, codes: frozenset[str]) -> str | None:
    """The WHO code for `raw`, or None. An ICD-10-CM style code (e.g. K35.80) whose first four
    characters exist is shortened to that WHO code."""
    code = raw.strip().upper()
    if code in codes:
        return code
    if len(code) > 5 and code[:5] in codes:
        return code[:5]
    return None


# Words that carry no meaning when a diagnosis label is compared with an official ICD-10 name.
_FILLER = frozenset(["a", "an", "and", "as", "by", "due", "in", "not", "of", "or", "the", "to", "with", "without"])
_GENERIC = _FILLER | frozenset(
    ["acute", "chronic", "disease", "diseases", "disorder", "disorders", "other", "specified", "unspecified", "nos", "site", "type", "classified", "elsewhere"]
)


def _words(text: str) -> list[str]:
    return [word for word in re.findall(r"[a-z0-9]+", text.lower()) if word not in _FILLER]


@lru_cache(maxsize=1)
def _name_index() -> tuple[dict[str, str], dict[str, str], dict[str, frozenset[str]]]:
    """Official names by code, codes by exact name (unique names only), codes by name word."""
    names = {entry["kode"]: entry["nama_en"].strip() for entry in icd_entries()}
    by_name: dict[str, list[str]] = {}
    by_word: dict[str, set[str]] = {}
    for code, name in names.items():
        words = _words(name)
        by_name.setdefault(" ".join(words), []).append(code)
        for word in words:
            by_word.setdefault(word, set()).add(code)
    unique = {key: found[0] for key, found in by_name.items() if key and len(found) == 1}
    return names, unique, {word: frozenset(found) for word, found in by_word.items()}


def code_for_label(label: str, near: str) -> str | None:
    """The code whose official name the label states, or None when that is not unambiguous.
    An exact name wins. Otherwise every label word must occur in the official name, and exactly
    one such code may exist in the nearest scope that has any: the three-character category of
    `near`, then its chapter letter, then the whole list."""
    _, unique, by_word = _name_index()
    words = _words(label)
    exact = unique.get(" ".join(words))
    if exact:
        return exact
    if not set(words) - _GENERIC:
        return None
    found: frozenset[str] | None = None
    for word in set(words):
        matches = by_word.get(word, frozenset())
        found = matches if found is None else found & matches
        if not found:
            return None
    near = near.strip().upper()
    for scope in (near[:3], near[:1], ""):
        scoped = [code for code in found if code.startswith(scope)] if scope or not near else list(found)
        if scoped:
            return scoped[0] if len(scoped) == 1 else None
    return None


def resolve_code(raw: str, label: str, codes: frozenset[str]) -> tuple[str | None, str | None]:
    """The WHO code for a diagnosis the model wrote as (code, label), and an audit note when the
    code was repaired or looks wrong. The label is the model's own statement of the diagnosis, so
    a code that names another disease is replaced only when the label identifies one code
    unambiguously; otherwise the code is kept and the mismatch is noted. A code that is not in the
    list is recovered from the label, then from its three-character category, before it is given up."""
    names, _, _ = _name_index()
    shown = raw.strip().upper()
    code = normalize_code(raw, codes)
    if code is None:
        repaired = code_for_label(label, shown)
        if repaired is None and shown[:3] in codes and set(_words(label)) & set(_words(names[shown[:3]])) - _GENERIC:
            repaired = shown[:3]
        return (repaired, f"repaired {shown} to {repaired} from its label") if repaired else (None, None)
    label_words = set(_words(label)) - _GENERIC
    own_words = set(_words(names[code])) | set(_words(names.get(code[:3], "")))
    exact = _name_index()[1].get(" ".join(_words(label)))
    if exact and exact not in (code, code[:3]):
        return exact, f"repaired {code} to {exact}: label is the official name of {exact}"
    if label_words and not label_words & own_words:
        repaired = code_for_label(label, code)
        if repaired and repaired != code:
            return repaired, f"repaired {code} to {repaired} from its label"
        return code, f"{code} kept: label does not match its official name"
    return code, None


def incompatible_rule(code: str, demographics: dict) -> str | None:
    """The requirement a known sex or pregnancy status violates, or None."""
    category = code[:3]
    sex, pregnant = demographics["sex"], demographics.get("pregnant")
    for rule in sex_rules():
        if not rule["from"] <= category <= rule["to"]:
            continue
        requires = rule["requires"]
        if requires == "female" and sex == "M":
            return requires
        if requires == "male" and sex == "F":
            return requires
        if requires == "pregnancy" and (sex == "M" or pregnant is False):
            return requires
    return None


def _text(value) -> str:
    """An optional free-text field of the 2026-10-20 report extensions; empty when absent or blank."""
    return value.strip() if isinstance(value, str) else ""


# A stated absence ("Tidak ada perdarahan spontan") is a recorded finding only when the physician wrote it. The prompt
# forbids adding one, yet the model did on beta (2026-12-28), so the case decides here. Indonesian wording only, as the
# fast assessment writes it. When in doubt a finding stays: a real negative finding must not be lost.
_ABSENT = re.compile(
    r"\b(?:tidak|tak)\s+(?:ada(?:nya)?|ditemukan|terdapat|didapatkan|tampak|disertai|mengalami|dilaporkan|mengeluh(?:kan)?)\b|\btanpa\b|\bmenyangkal\b|^(?:tidak|tak)\b",
    re.IGNORECASE,
)
_ABSENT_AFTER = re.compile(r"\s*(?:\(-\)|\(-/-\)|:?\s*\b(?:negatif|disangkal|tidak ada|tidak ditemukan))\s*\.?$", re.IGNORECASE)
_CASE_ABSENT = re.compile(r"\b(?:tidak|tak|tdk|tanpa|menyangkal|belum|bukan|no|denies|without)\b", re.IGNORECASE)
_VAGUE = frozenset(
    ["ditemukan", "ada", "adanya", "nya", "tanda", "gejala", "riwayat", "keluhan", "manifestasi", "temuan", "yang", "pada", "di", "ke", "dari", "dengan", "saat", "ini", "sejak", "jelas", "khas", "spontan", "aktif", "akut", "berat", "ringan", "hebat", "signifikan", "lain", "lainnya", "nyata", "nyeri", "tekan", "pasien", "klinis", "fisik", "pemeriksaan", "dilaporkan", "disertai", "mengalami", "pernah"]
)
# Findings the case can settle in other words: a recorded value or a stated state.
_SETTLED_BY = (
    (r"hipotens|hipertens|syok|shock", "bloodPressure", r"\b(?:td|tensi|tekanan darah)\b"),
    (r"takikardi|bradikardi|syok|shock", "heartRate", r"\b(?:nadi|hr)\b"),
    (r"demam|febris|hipertermi|hipotermi", "temperature", r"\b(?:suhu|afebris)\b"),
    (r"takipn|bradipn|distres|sesak", "respiratoryRate", r"\b(?:rr|napas|nafas)\b"),
    (r"hipoks|desaturas|sianosis", "spo2", r"\b(?:spo2|saturasi)\b"),
    (r"kesadaran", "gcs", r"\b(?:compos|cm|sadar|gcs)\b"),
    (r"trombosit", "", r"trombosit|plt"),
    (r"leuko", "", r"leukosit|wbc"),
    (r"anemi", "", r"\bhb\b|hemoglobin|anemis|konjungtiva"),
    (r"hiperglikemi|hipoglikemi", "", r"\b(?:gds|gdp|gula|glukosa)\b"),
    (r"diare|konstipasi", "", r"\bbab\b"),
    (r"disuri|hematuri|poliuri|oliguri", "", r"\bbak\b|kencing|urin"),
    (r"defans|peritoni", "", r"supel"),
    (r"dehidrasi", "", r"turgor|mukosa"),
    (r"ronki|ronkhi|wheezing", "", r"vesikuler"),
)


def _finding_words(text: str) -> list[str]:
    found = [word for word in re.findall(r"[a-z0-9]+", text.lower()) if len(word) > 2 and word not in _FILLER]
    return [word for word in found if word not in _VAGUE] or [word for word in found if word in ("nyeri", "tekan")]


def _same(a: str, b: str) -> bool:
    return a == b or (min(len(a), len(b)) >= 5 and a[:5] == b[:5])


def _names_first(statement: str, absent: re.Match) -> bool:
    """"kejang tidak ada", "Ruam: TIDAK DITEMUKAN", "Batuk: tidak": nothing is named after the word of absence."""
    return not _finding_words(statement[absent.end():])


def _case_statements(case: dict) -> tuple[str, set[str]]:
    """Everything the physician wrote, in lower case, and the words standing in a stated absence."""
    anamnesis = case.get("anamnesis") or {}
    parts = [case.get("chiefComplaint") or "", anamnesis.get("freeText") or ""]
    parts += [line for field in ("physicalExam", "knownConditions", "allergies") for line in case.get(field, [])]
    parts += [f"{pair['question'].rstrip(' ?')}: {pair['answer']}" for pair in anamnesis.get("qa", [])]
    parts += [f"{result['name']}: {result['value']}" for result in case.get("results", [])]
    absent: set[str] = set()
    for sentence in re.split(r"[;\n]|[.!?](?!\d)", "\n".join(parts)):
        found = _CASE_ABSENT.search(sentence)
        if found:
            absent.update(_finding_words(sentence if _names_first(sentence, found) else sentence[found.start():]))
        if re.search(r"\bdisangkal\b", sentence, re.IGNORECASE):
            absent.update(_finding_words(sentence))
        for clause in sentence.split(","):
            found = _CASE_ABSENT.search(clause)
            if re.search(r"\(-|-\)|\bnegatif\b|\bnormal\b", clause, re.IGNORECASE) or (found and _names_first(clause, found)):
                absent.update(_finding_words(clause))
    return "\n".join(parts).lower(), absent


def _settled(finding: str, case: dict, text: str) -> bool:
    vitals = case.get("vitals", {})
    recorded = set(vitals) | ({"bloodPressure"} if "systolic" in vitals else set())
    return any(re.search(term, finding, re.IGNORECASE) and (vital in recorded or re.search(words, text)) for term, vital, words in _SETTLED_BY)


def stated_absences(evidence: list[dict], case: dict) -> tuple[list[dict], list[str]]:
    """The evidence without absences the case never states, and those absences as findings still to be recorded."""
    text, absent = _case_statements(case)
    written = re.findall(r"[a-z0-9]+", text)
    unstated: list[str] = []

    def keep(item: str) -> str:
        after, found = _ABSENT_AFTER.search(item), _ABSENT.search(item)
        if after and item[: after.start()].strip():
            head, lead, body, plain = "", "", item[: after.start()], False
        elif found:
            head, lead, body = item[: found.start()], found.group(0), item[found.end():]
            plain = " " not in lead.strip() and lead.lower() in ("tidak", "tak")
        else:
            return item
        if re.search(r"\b(?:data|informasi|hasil)\b", body, re.IGNORECASE):
            return item
        kept, dropped = [], []
        for finding in re.split(r"\s*(?:,|/|\batau\b|\bdan\b|\bmaupun\b)\s*", body.strip(" .:")):
            words = _finding_words(finding)
            # A bare "tidak" can also open a complaint ("Tidak bisa BAB"), so there any mention in the case keeps it.
            known = [*absent, *(written if plain else ())]
            backed = not words or any(_same(word, other) for word in words for other in known) or _settled(finding, case, text)
            (kept if backed else dropped).append(finding.strip())
        if not dropped:
            return item
        unstated.extend(dropped)
        if not kept:
            return head.strip(" ,;")
        return f"{head}{lead} {', '.join(kept)}" if lead else f"{', '.join(kept)}{item[after.start():]}"

    checked = [
        {**entry, **{side: [kept for kept in map(keep, entry[side]) if kept] for side in ("supporting", "opposing")}} for entry in evidence
    ]
    return checked, list(dict.fromkeys(unstated))


def apply(assessment: dict, case: dict) -> tuple[dict, list[str]]:
    """Return the contract fields after the checks, plus notes for the audit log. The report's optional fields
    (discriminators, status, indication, reasoningNote) are kept only when filled, so an answer without them
    keeps its earlier shape."""
    codes = icd_codes()
    notes: list[str] = []
    unfilled = list(assessment["unfilled"])
    kept_codes: dict[str, str] = {}
    differential = {}
    for list_name, items in assessment["differential"].items():
        kept, removed = [], []
        for item in items:
            code, note = resolve_code(item["icd10"], item["label"], codes)
            if code is None:
                removed.append(f"{item['icd10']} (not a WHO ICD-10 code)")
                continue
            rule = incompatible_rule(code, case["demographics"])
            if rule:
                removed.append(f"{code} (requires {rule})")
                continue
            if note:
                notes.append(note)
            elif code != item["icd10"]:
                notes.append(f"normalized {item['icd10']} to {code}")
            kept_codes[item["icd10"]] = code
            entry = {key: value for key, value in item.items() if key != "discriminators"}
            if _text(item.get("discriminators")):
                entry["discriminators"] = _text(item["discriminators"])
            kept.append({**entry, "icd10": code})
        differential[list_name] = kept
        if removed:
            unfilled.append(
                {"field": f"differential.{list_name}", "reason": "Removed by deterministic checks: " + "; ".join(removed)}
            )

    evidence = [
        {**entry, "icd10": kept_codes[entry["icd10"]]} for entry in assessment["evidence"] if entry["icd10"] in kept_codes
    ]

    evidence, unstated = stated_absences(evidence, case)
    missing = list(assessment["missingInformation"])
    asked = [*missing, *(action["item"] for action in assessment["nextBestActions"])]
    for finding in unstated:
        notes.append("evidence: removed an absence the case does not state")
        if not any(_same(word, other) for line in asked for other in _finding_words(line) for word in _finding_words(finding)):
            missing.append(f"Belum tertulis di kasus: {finding}")

    capabilities = case["facilityCapabilities"]
    actions = []
    for action in assessment["nextBestActions"]:
        reason = action["reason"]
        if action["kind"] == "test" and capabilities and action["matchedCapability"] not in capabilities:
            reason = f"{reason} {NOT_AVAILABLE_NOTE}".strip()
        entry = {"kind": action["kind"], "item": action["item"], "reason": reason}
        if action["kind"] == "test" and _text(action.get("indication")):
            entry["indication"] = _text(action["indication"])
        actions.append(entry)

    fields = {
        "differential": differential,
        "evidence": evidence,
        "missingInformation": missing,
        "nextBestActions": actions,
        "disposition": assessment["disposition"],
        "unfilled": unfilled,
    }
    if _text(assessment.get("reasoningNote")):
        fields["reasoningNote"] = _text(assessment["reasoningNote"])
    if "therapy" in assessment:
        therapy = assessment["therapy"]
        target = therapy["forDiagnosis"]
        code, note = resolve_code(target["icd10"], target["label"], codes)
        if note:
            notes.append(f"therapy: {note}")
        code = code or target["icd10"]
        fields["therapy"] = {**therapy, "forDiagnosis": {**target, "icd10": code}}
    return fields, notes
