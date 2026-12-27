"""Contract copies, menu, post-checks, guard, settings and the simulation adapter."""

from __future__ import annotations

import ast
import hashlib
import json
import os
import re
import subprocess
import sys
from pathlib import Path

import pytest

from service import ASSIST_DIR, SRC_DIR
from service.contract import (
    CONTRACT_DIR,
    REQUEST,
    RESPONSE,
    UNFILLABLE_FIELDS,
    errors,
    unavailable_response,
)
from service.menu import EXCLUDED_TOOLS, PLANNING_TOOLS
from service.postchecks import (
    SERVICE_DIR,
    apply,
    icd_codes,
    incompatible_rule,
    normalize_code,
    resolve_code,
    stated_absences,
)
from service.prompts import (
    ASSESSMENT_INSTRUCTIONS,
    ASSESSMENT_SCHEMA,
    THERAPY_SCHEMA,
    case_text,
)
from service.settings import StartupRefused, check_startup, load_settings
from service.sim_benchmark import parse_args, simulation_response

from .conftest import needs_full_icd

VENDORED = [
    "aadi-step-request.schema.json",
    "aadi-step-response.schema.json",
    "examples/aadi-step-request.example.json",
    "examples/aadi-step-response.example.json",
]


def sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


# --------------------------------------------------------------------------- contract


def test_the_med_assist_examples_satisfy_the_vendored_schemas():
    request = json.loads((CONTRACT_DIR / VENDORED[2]).read_text(encoding="utf-8"))
    response = json.loads((CONTRACT_DIR / VENDORED[3]).read_text(encoding="utf-8"))
    assert errors(REQUEST, request) == []
    assert errors(RESPONSE, response) == []


def test_an_unavailable_response_is_contract_valid():
    assert errors(RESPONSE, unavailable_response("X", "y", "v", None, None)) == []


def test_source_files_record_the_real_hashes():
    source = (CONTRACT_DIR / "SOURCE.md").read_text(encoding="utf-8")
    for name in VENDORED:
        assert f"`{name}` | `{sha256(CONTRACT_DIR / name)}`" in source
    icd_source = (SERVICE_DIR / "data" / "SOURCE.md").read_text(encoding="utf-8")
    # The public tree carries a marked sample in place of the private list (2026-11-18), so there is nothing to pin.
    if json.loads((SERVICE_DIR / "data" / "icd10.json").read_text(encoding="utf-8")).get("_metadata", {}).get("sample") is not True:
        assert sha256(SERVICE_DIR / "data" / "icd10.json") in icd_source


@pytest.mark.skipif(not os.environ.get("MED_ASSIST_CONTRACT_DIR"), reason="MED_ASSIST_CONTRACT_DIR not set")
def test_vendored_contract_matches_med_assist():
    source_dir = Path(os.environ["MED_ASSIST_CONTRACT_DIR"])
    for name in VENDORED:
        assert (CONTRACT_DIR / name).read_bytes() == (source_dir / name).read_bytes(), name


def test_the_assessment_schema_uses_the_contract_field_names():
    response_schema = json.loads((CONTRACT_DIR / VENDORED[1]).read_text(encoding="utf-8"))
    assert response_schema["properties"]["unfilled"]["items"]["properties"]["field"]["enum"] == list(UNFILLABLE_FIELDS)
    contract_fields = set(response_schema["properties"]) - {"contractVersion", "status", "error", "meta", "therapy"}
    assert set(ASSESSMENT_SCHEMA["properties"]) == contract_fields
    therapy = response_schema["properties"]["therapy"]
    assert "therapy" not in response_schema["required"]
    assert set(therapy["properties"]) == set(THERAPY_SCHEMA["properties"])
    regimen = therapy["properties"]["regimen"]["items"]["properties"]
    assert set(regimen) == set(THERAPY_SCHEMA["properties"]["regimen"]["items"]["properties"])


# --------------------------------------------------------------------------- menu and import weight


def test_menu_matches_the_upstream_planning_tools_minus_procedure_search():
    tree = ast.parse((SRC_DIR / "run.py.txt").read_text(encoding="utf-8"))
    upstream = next(
        [element.id for element in node.value.generators[0].iter.elts]
        for node in ast.walk(tree)
        if isinstance(node, ast.Assign) and getattr(node.targets[0], "id", None) == "tools"
    )
    assert [tool["function"]["name"] for tool in PLANNING_TOOLS] == [n for n in upstream if n not in EXCLUDED_TOOLS]
    assert all(tool["function"]["strict"] for tool in PLANNING_TOOLS)


def test_the_service_imports_without_torch_transformers_or_qdrant():
    code = (
        "import sys; sys.path.insert(0, sys.argv[1]); import service.app, service.sim_benchmark; "
        "print(sorted(m for m in ('torch', 'transformers', 'qdrant_client', 'tool_execs') if m in sys.modules))"
    )
    result = subprocess.run([sys.executable, "-c", code, str(ASSIST_DIR)], capture_output=True, text=True, check=True)
    assert result.stdout.strip() == "[]"


# --------------------------------------------------------------------------- post-checks


@pytest.mark.parametrize(
    ("raw", "expected"),
    [("K35.8", "K35.8"), (" k35.8 ", "K35.8"), ("K35.80", "K35.8"), ("K35", "K35"), ("K99.1", None), ("X99.99", "X99.9"), ("", None)],
)
@needs_full_icd
def test_icd_normalization(raw, expected):
    from service.postchecks import icd_codes

    assert normalize_code(raw, icd_codes()) == expected


@pytest.mark.parametrize(
    ("raw", "label", "expected"),
    [
        # a valid code that names another disease is replaced when the label names exactly one code
        ("A98.4", "Chikungunya", "A92.0"),
        ("A17.8", "Tuberculous meningitis", "A17.0"),
        ("N83.2", "Torsion of ovary, ovarian pedicle and fallopian tube", "N83.5"),
        ("A96.0", "Machupo haemorrhagic fever", "A96.1"),
        # a code that is not in the list is recovered from the label, then from its category
        ("K35.0", "Acute appendicitis with generalized peritonitis", "K35.2"),
        ("K35.0", "Acute appendicitis", "K35"),
        ("N44.0", "Torsion of testis", "N44"),
        # no unambiguous repair: a valid code is kept, an unknown code is given up
        ("N36.0", "Urethritis", "N36.0"),
        ("I63.9", "Ischemic stroke", "I63.9"),
        ("N39.0", "Infeksi Saluran Kemih", "N39.0"),
        ("K99.1", "Invented", None),
        ("I16.1", "Hypertensive emergency", None),
        # a matching or more general label never changes a valid code
        ("K35.8", "Acute appendicitis", "K35.8"),
        ("K35.80", "Appendicitis (ICD-10-CM style)", "K35.8"),
        ("J18.9", "Pneumonia, unspecified organism", "J18.9"),
    ],
)
@needs_full_icd
def test_icd_code_is_checked_against_its_label(raw, label, expected):
    code, note = resolve_code(raw, label, icd_codes())
    assert code == expected
    assert (note is not None and note.startswith("repaired")) == (expected is not None and expected != normalize_code(raw, icd_codes()))


@needs_full_icd
def test_a_cannot_miss_diagnosis_with_an_unknown_code_is_repaired_not_removed():
    assessment = {
        "differential": {
            "likely": [{"icd10": "A98.4", "label": "Chikungunya", "confidenceTier": "low"}],
            "alternatives": [],
            "cannotMiss": [{"icd10": "K35.0", "label": "Acute appendicitis", "confidenceTier": "low"}],
        },
        "evidence": [{"icd10": "K35.0", "supporting": ["nyeri perut kanan bawah"], "opposing": []}],
        "missingInformation": [],
        "nextBestActions": [],
        "disposition": None,
        "unfilled": [],
        "therapy": {"forDiagnosis": {"icd10": "A98.4", "label": "Chikungunya"}, "regimen": [], "interactions": [], "contraindications": []},
    }
    fields, notes = apply(assessment, {"demographics": {"sex": "M"}, "facilityCapabilities": []})

    assert [d["icd10"] for d in fields["differential"]["cannotMiss"]] == ["K35"]
    assert [d["icd10"] for d in fields["differential"]["likely"]] == ["A92.0"]
    assert fields["evidence"][0]["icd10"] == "K35"
    assert fields["therapy"]["forDiagnosis"]["icd10"] == "A92.0"
    assert fields["unfilled"] == []
    assert len(notes) == 3 and all("repaired" in note for note in notes)


@pytest.mark.parametrize(
    ("code", "demographics", "violated"),
    [
        ("N70.0", {"sex": "M"}, "female"),
        ("N77", {"sex": "F"}, None),
        ("N40", {"sex": "F"}, "male"),
        ("N51", {"sex": "M"}, None),
        ("O80", {"sex": "M"}, "pregnancy"),
        ("O80", {"sex": "F", "pregnant": False}, "pregnancy"),
        ("O80", {"sex": "F"}, None),  # pregnancy status unknown: keep
        ("N70.0", {"sex": "unknown"}, None),
        ("N78", {"sex": "M"}, None),
    ],
)
def test_sex_and_pregnancy_rules(code, demographics, violated):
    assert incompatible_rule(code, demographics) == violated


# --------------------------------------------------------------------------- guard and runner


def test_runner_uses_the_shared_guard():
    runner = (SRC_DIR / "run_one_case.py.txt").read_text(encoding="utf-8")
    assert "from common.guard import ApiGuard, RunAborted" in runner
    assert not re.search(r"^class (ApiGuard|RunAborted)", runner, re.MULTILINE)


def test_guard_limits_calls_and_cost():
    from types import SimpleNamespace

    from common.guard import ApiGuard, RunAborted

    guard = ApiGuard(max_calls=2, max_usd=0.5)
    usage = SimpleNamespace(prompt_tokens=20_000, completion_tokens=1_000, completion_tokens_details=None)
    guard.before_call()
    record = guard.record_success("o1", "plan", SimpleNamespace(usage=usage, model="o1-2024-12-17"), 0)
    assert record["cost_usd"] == pytest.approx(0.36)
    guard.before_call()
    guard.record_success("gpt-4o-2024-11-20", "assessment", SimpleNamespace(usage=usage, model="gpt-4o"), 0)
    with pytest.raises(RunAborted):
        guard.before_call()


# --------------------------------------------------------------------------- settings


@pytest.mark.parametrize(
    ("env", "message"),
    [
        ({"AADI_SERVICE_ENV": "production", "AADI_DEV_TOKEN": "t", "OPENAI_API_KEY": "k"}, "AADI_DATA_POLICY is not set"),
        (
            {"AADI_SERVICE_ENV": "production", "AADI_DATA_POLICY": "synthetic-only", "OPENAI_API_KEY": "k"},
            "no production token verifier",
        ),
        ({"AADI_SERVICE_ENV": "staging", "AADI_DEV_TOKEN": "t", "OPENAI_API_KEY": "k"}, "Unknown"),
        ({"AADI_SERVICE_ENV": "development", "OPENAI_API_KEY": "k"}, "AADI_DEV_TOKEN"),
        ({"AADI_SERVICE_ENV": "development", "AADI_DEV_TOKEN": "t"}, "OPENAI_API_KEY"),
    ],
)
def test_startup_is_refused(env, message):
    with pytest.raises(StartupRefused, match=message):
        check_startup(load_settings(env), environ=env)


def test_development_with_token_and_key_starts():
    env = {"AADI_SERVICE_ENV": "development", "AADI_DEV_TOKEN": "t", "OPENAI_API_KEY": "k"}
    check_startup(load_settings(env), environ=env)


# --------------------------------------------------------------------------- simulation adapter


@pytest.mark.parametrize(
    ("summary", "status", "likely"),
    [
        ({"status": "completed", "final_diagnosis": "Acute appendicitis"}, "ok", ["K35"]),
        ({"status": "completed", "final_diagnosis": "Perforated appendix with abscess"}, "ok", []),
        ({"status": "aborted by guard: limit", "final_diagnosis": None}, "unavailable", []),
    ],
)
@needs_full_icd
def test_simulation_responses_fit_the_contract(summary, status, likely):
    response = simulation_response(summary, 2.5, "aadi-sim/test", "gpt-4o+o1")
    assert errors(RESPONSE, response) == []
    assert response["status"] == status
    assert [d["icd10"] for d in response["differential"]["likely"]] == likely
    if status == "ok":
        assert len(response["unfilled"]) == 8 - len(likely)


def test_simulation_cli_requires_an_explicit_cost_cap():
    with pytest.raises(SystemExit):
        parse_args(["--cases", "c", "--out", "o", "--max-calls", "10"])


# --------------------------------------------------------------------------- privacy


@pytest.mark.parametrize(
    ("text", "kinds"),
    [
        ("bising usus normal, abdomen supel", []),
        ("Ibu pasien mengatakan demam sejak 2 hari", []),
        ("TD 120/80, nadi 88", []),
        # Gaffer, 2026-10-19: a title counts only with its dot, as in the client (Tn., Ny., Sdr., Sdri., Bpk., Ibu.).
        ("Ibu Sari mengeluh nyeri", []),
        ("dirujuk oleh dr. Hartono", []),
        ("Ny. Ani datang kontrol", ["TITLED_NAME"]),
        ("email pasien: a.b@contoh.id", ["EMAIL"]),
        ("hp +6281234567890", ["BPJS", "PHONE_62", "PHONE_GENERAL"]),
    ],
)
def test_pii_patterns_without_clinical_false_positives(text, kinds):
    from service.privacy import pii_kinds

    assert pii_kinds(text) == kinds


PII_PARITY = json.loads((Path(__file__).resolve().parents[3] / "tests" / "fixtures" / "pii-parity.json").read_text(encoding="utf-8"))


@pytest.mark.parametrize("row", PII_PARITY["cases"], ids=lambda row: row["text"])
def test_engine_blocks_exactly_the_parity_rows_marked_for_it(row):
    """The client's side of this fixture is tests/pii-parity.test.ts; the engine never refuses what the client passed."""
    from service.privacy import pii_kinds

    assert bool(pii_kinds(row["text"])) == row["engine"]


def test_empty_settings_fall_back_to_defaults():
    settings = load_settings({"AADI_PLAN_MODEL": "", "AADI_STEP_DEADLINE_S": "", "AADI_DEV_TOKEN": "t"})
    # The step deadline default matches scripts/aadi-profile.json (row 31); the models stay AADI's validated ones.
    assert settings.plan_model == "o1" and settings.step_deadline_s == 20 and settings.dev_token == "t"
    assert settings.plan_model_choices == ("o1",)


def test_plan_model_choices_always_include_the_default_and_carry_the_provider_prefix():
    settings = load_settings(
        {"AADI_LLM_PROVIDER": "openrouter", "AADI_PLAN_MODEL": "inception/mercury-2",
         "AADI_PLAN_MODEL_CHOICES": " gpt-6-luna, inception/mercury-2,,google/gemini-3.1-flash-lite:nitro "}
    )
    assert settings.plan_model_choices == (
        "inception/mercury-2", "openai/gpt-6-luna", "google/gemini-3.1-flash-lite:nitro"
    )


def test_live_smoke_requires_an_explicit_cost_cap():
    from service.smoke_live import parse_args as smoke_args

    with pytest.raises(SystemExit):
        smoke_args([])
    assert smoke_args(["--max-usd", "1"]).deadline_s == 120.0


def test_recorded_finding_states_reach_the_model_as_written_and_are_explained():
    """Med Assist sends present and absent findings with DITEMUKAN / TIDAK DITEMUKAN and leaves
    unexamined ones out; the assessment rules say what each means."""
    case = json.loads((CONTRACT_DIR / "examples" / "aadi-step-request.example.json").read_text(encoding="utf-8"))["case"]
    case["physicalExam"] = [
        "Auskultasi paru: Ronki basah halus — DITEMUKAN",
        "Auskultasi paru: Wheezing — TIDAK DITEMUKAN",
    ]
    text = case_text(case)
    assert "Auskultasi paru: Ronki basah halus — DITEMUKAN; Auskultasi paru: Wheezing — TIDAK DITEMUKAN" in text
    assert '"TIDAK DITEMUKAN" means it was examined and is\n  absent' in ASSESSMENT_INSTRUCTIONS
    assert "never treat it as absent" in ASSESSMENT_INSTRUCTIONS


def test_smoke_live_measures_against_the_profile_step_deadline():
    from service.smoke_live import LIVE_DEADLINE_S

    profile = json.loads((Path(__file__).resolve().parents[3] / "scripts" / "aadi-profile.json").read_text(encoding="utf-8"))
    assert LIVE_DEADLINE_S == profile["stepDeadlineS"]


def test_body_weight_reaches_the_model_only_when_given():
    """docs/FEATURE-IDEAS.md idea 5: Gaffer ruled on 2026-11-19 that the model may see the weight. A case without it
    reads exactly as before. The evidence gate still checks every dose the model writes."""
    case = json.loads((CONTRACT_DIR / "examples" / "aadi-step-request.example.json").read_text(encoding="utf-8"))["case"]
    without = case_text(case)
    assert "weight" not in without
    case["demographics"]["weightKg"] = 12.5
    first = case_text(case).splitlines()[0]
    assert first.endswith("; weight: 12.5 kg")
    assert case_text(case).replace("; weight: 12.5 kg", "") == without


TYPHOID = (
    "Laki-laki 34 tahun, BB 65 kg, demam 5 hari naik terutama sore, nyeri kepala, mual, sulit BAB. Tidak ada alergi obat. "
    "TD 110/70, nadi 84, suhu 38,9, RR 20, SpO2 98%. Lidah kotor.\nTemuan tambahan: trombosit 90.000, leukosit 3.200."
)


def _checked(item: str, complaint: str = TYPHOID, **case) -> tuple[list[str], list[str]]:
    case = {"chiefComplaint": complaint, "vitals": {}, **case}
    evidence, unstated = stated_absences([{"icd10": "A91", "supporting": ["Demam 5 hari"], "opposing": [item]}], case)
    assert evidence[0]["supporting"] == ["Demam 5 hari"]
    return evidence[0]["opposing"], unstated


@pytest.mark.parametrize(
    ("item", "kept", "unstated"),
    [
        # The beta draft of 2026-12-28.
        ("Tidak ada manifestasi perdarahan spontan", [], ["manifestasi perdarahan spontan"]),
        ("Tidak ada ruam", [], ["ruam"]),
        ("Tidak batuk", [], ["batuk"]),
        ("Perdarahan gusi (-)", [], ["Perdarahan gusi"]),
        ("Uji torniket negatif", [], ["Uji torniket"]),
        ("Demam 5 hari tanpa batuk", ["Demam 5 hari"], ["batuk"]),
        ("Tidak ada alergi, ruam", ["Tidak ada alergi"], ["ruam"]),
    ],
)
def test_an_absence_the_case_never_states_leaves_the_evidence(item, kept, unstated):
    assert _checked(item) == (kept, unstated)


@pytest.mark.parametrize(
    ("item", "complaint", "case"),
    [
        ("Tidak ada riwayat alergi", TYPHOID, {}),
        ("Trombosit 90.000", TYPHOID, {}),
        ("Tidak ada leukositosis", TYPHOID, {}),
        ("Tidak ada data riwayat perjalanan", TYPHOID, {}),
        ("Tidak bisa BAB", TYPHOID, {}),
        ("TD stabil 110/70", TYPHOID, {}),
        ("Tidak ada tanda syok", "Demam 5 hari", {"vitals": {"systolic": 110, "diastolic": 70}}),
        ("Tidak ada demam", "Batuk 3 hari", {"vitals": {"temperature": 36.7}}),
        ("Tidak ada sesak napas", "Demam 3 hari. Tidak ada batuk, pilek, sesak", {}),
        ("Tidak ada perdarahan gusi", "Demam 3 hari, tidak ada gusi berdarah", {}),
        ("Tidak ada nyeri dada", "Batuk 3 hari, nyeri dada disangkal", {}),
        ("Tidak ada ruam", "Demam 3 hari, ruam (-)", {}),
        ("Tidak ada ruam", "Demam 3 hari", {"physicalExam": ["Ruam: TIDAK DITEMUKAN"]}),
        ("Tidak ada muntah", "Demam 3 hari", {"anamnesis": {"qa": [{"question": "Apakah ada muntah?", "answer": "Tidak"}]}}),
        ("Uji torniket negatif", "Demam 3 hari", {"results": [{"name": "Uji torniket", "value": "negatif"}]}),
        ("Tidak ada diare", "Demam 3 hari, BAB normal", {}),
        ("Tidak ada batuk darah", "Batuk 3 minggu. Batuk darah belum pernah", {}),
        ("Tidak ada kejang", "Kejang tidak ada, demam 3 hari", {}),
        ("Tidak ada penurunan kesadaran", "Demam 3 hari, compos mentis", {}),
    ],
)
def test_an_absence_the_case_supports_stays(item, complaint, case):
    assert _checked(item, complaint, **case) == ([item], [])


def test_a_present_finding_does_not_support_its_absence():
    assert _checked("Tidak ada muntah", "Demam 3 hari, muntah 4 kali") == ([], ["muntah"])


def test_an_unstated_absence_becomes_missing_information_once():
    if "A91" not in icd_codes():
        pytest.skip("needs the full ICD-10 list")
    dengue = {"icd10": "A91", "label": "Dengue haemorrhagic fever", "confidenceTier": "low"}
    assessment = {
        "differential": {"likely": [dengue], "alternatives": [], "cannotMiss": []},
        "evidence": [{"icd10": "A91", "supporting": [], "opposing": ["Tidak ada perdarahan spontan", "Tidak ada ruam"]}],
        "missingInformation": ["Riwayat perdarahan (gusi, hidung)"], "nextBestActions": [], "disposition": None, "unfilled": [],
    }
    fields, notes = apply(assessment, {"chiefComplaint": TYPHOID, "demographics": {"sex": "M"}, "facilityCapabilities": []})
    assert fields["evidence"][0]["opposing"] == []
    assert fields["missingInformation"] == ["Riwayat perdarahan (gusi, hidung)", "Belum tertulis di kasus: ruam"]
    assert notes.count("evidence: removed an absence the case does not state") == 2
