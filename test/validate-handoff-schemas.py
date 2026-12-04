"""Validate public handoff fixtures with JSON Schema 2020-12."""

import json
from pathlib import Path

from jsonschema import Draft202012Validator
from referencing import Registry, Resource


DOCS = Path(__file__).resolve().parents[1] / "docs"
FIXTURES = DOCS / "fixtures" / "handoff-v1"


def read_json(path):
    return json.loads(path.read_text(encoding="utf-8"))


brief = read_json(DOCS / "handoff-brief-v1.schema.json")
result = read_json(DOCS / "handoff-preview-result-v1.schema.json")
export = read_json(DOCS / "export-result-v1.schema.json")
for schema in (brief, result, export):
    Draft202012Validator.check_schema(schema)

schema_base = result["$id"].rsplit("/", 1)[0]
registry = Registry().with_resources([
    (brief["$id"], Resource.from_contents(brief)),
    (f"{schema_base}/export-result-v1.schema.json", Resource.from_contents(export)),
])
validators = {
    "brief": Draft202012Validator(brief, format_checker=Draft202012Validator.FORMAT_CHECKER),
    "result": Draft202012Validator(result, registry=registry),
}

valid = sorted(FIXTURES.glob("*.json"))
invalid = sorted((FIXTURES / "invalid").glob("*.json"))
for path in [*valid, *invalid]:
    kind = "result" if path.stem.endswith("-result") else "brief"
    instance = read_json(path)
    validator = validators[kind]
    if path in valid:
        validator.validate(instance)
    elif validator.is_valid(instance):
        raise AssertionError(f"Expected an invalid {kind}: {path.name}")

print(f"Validated {len(valid)} public handoff fixtures and rejected {len(invalid)} invalid fixtures.")
