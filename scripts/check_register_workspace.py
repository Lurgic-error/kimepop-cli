"""Independently compare a register package and its freshly generated workspace.

Usage: python3 -B scripts/check_register_workspace.py SOURCE WORKSPACE
Read-only. Does not execute code, migrations or database connections.
"""

import argparse
import csv
import json
from collections import Counter
from pathlib import Path


def compare(label, actual, expected):
    if actual != expected:
        raise SystemExit(f"Mismatch in {label}")


def load(path):
    return json.loads(path.read_text(encoding="utf-8"))


def rows(root, name):
    with (root / name).open(encoding="utf-8-sig", newline="") as file:
        return list(csv.DictReader(file))


def bag(items):
    return Counter(json.dumps(row, sort_keys=True) for row in items)


def check(source, output):
    services = rows(source, "registers/Services.csv")
    owners = rows(source, "registers/Ownership.csv")
    routes = rows(source, "registers/Routes.csv")
    compare("service names", sorted(p.name for p in (output / "services").iterdir()),
            sorted(s["Service"] for s in services))
    compare("ownership", load(output / "ownership.json"),
            {r["ID"]: r["Service"] for r in owners})
    actual = load(output / "routes.json")
    compare("gateway", Counter((r["service"], r["operationId"], r["method"], r["path"],
                               r["permission"], r.get("ifMatch", False), r.get("anonymous", False))
                              for r in actual),
            Counter((r["Service"], r["Operation"], r["Method"], r["Path"], r["Permission"],
                     r["IfMatch"].lower() == "true", r["Authentication"] == "anonymous")
                    for r in routes))
    if (output / "deploy/gateway").is_dir():
        compare("client audiences", sorted(p.stem for p in (output / "deploy/gateway").glob("*.json")),
                sorted({r["Authentication"].lower() for r in routes}))
        for audience in {r["Authentication"] for r in routes}:
            gateway = load(output / "deploy/gateway" / (audience.lower()+".json"))
            expected = [r for r in routes if r["Authentication"] == audience]
            compare("gateway policy", Counter((r["service"], r["operation"], r["method"], r["path"],
                                                r["permission"], r["audience"], r["anonymous"]) for r in gateway),
                    Counter((r["Service"], r["Operation"], r["Method"], r["Path"], r["Permission"],
                             audience, audience == "anonymous") for r in expected))
            ops = load(output / "web/clients" / (audience.lower()+".json"))["operations"]
            compare("client surface", Counter((key, r["method"], r["path"], r["anonymous"]) for key, r in ops.items()),
                    Counter((r["Operation"], r["Method"], r["Path"], audience == "anonymous") for r in expected))
    private = []
    collected = {key: [] for key in ("workflows", "routes", "fields", "referrals", "broker", "evidence")}
    policies = {}
    for row in services:
        name = row["Service"]
        folder = output / "services" / name
        spec = load(folder / "service.json")
        metadata = spec["metadata"]
        compare("service definition", metadata["service"], row)
        go = row["Runtime"].lower() == "go"
        compare("runtime", (folder / "go.mod").is_file(), go)
        if go:
            compare("database", spec["databaseName"], row["Database"])
            compare("architecture", spec["architecture"], "strict")
            commands = folder / "internal/adapters/commands"
            enabled = bool(metadata.get("policies"))
            compare("command storage", (commands / "schema.sql").exists(), enabled)
            compare("policy generation", (folder / "internal/application/workflow/policy_gen.go").exists(), enabled)
            compare("broker adapter", (commands / "jetstream.go").exists(), enabled and bool(metadata.get("broker")))
            if enabled:
                compare("acceptance evidence", load(folder / "testing/workflow-evidence.json"), metadata.get("evidence"))
                if metadata.get("broker"):
                    compare("broker permissions", bag(load(folder / "deploy/broker-grants.json")), bag(metadata["broker"]))
        if int(row["Routes"]):
            compare("client contract", (folder / "openapi.json").read_bytes(),
                    (source / "services" / name / "openapi.json").read_bytes())
        for key in collected:
            if key in metadata:
                values = metadata[key]
                collected[key].extend(values.values() if isinstance(values, dict) else values)
        policies.update(metadata.get("policies", {}))
        for op in load(folder / "operations.json"):
            if op.get("private"):
                private.append((name, op["operationId"], op["method"], op["path"]))
        if go:
            for file, package in [("openapi.json", "clientapi"), ("private.json", "privateapi")]:
                if (folder / file).exists():
                    compare("typed adapter", (folder / "internal/adapters" / package /
                                              "contracts_gen.go").is_file(), True)
    expected_private = []
    if (source / "contracts/internal.json").exists():
        for path, methods in load(source / "contracts/internal.json")["paths"].items():
            for method, op in methods.items():
                if isinstance(op, dict) and "operationId" in op:
                    expected_private.append((op["x-owner"], op["operationId"], method.upper(), path))
    compare("private operations", sorted(private), sorted(expected_private))
    compare("workflow metadata", bag(collected["workflows"]), bag(owners))
    compare("route metadata", bag(collected["routes"]), bag(routes))
    for key, file in [("fields", "inputs/Fields.csv"), ("referrals", "registers/Referrals.csv"),
                      ("broker", "registers/Broker-ACL.csv"), ("evidence", "registers/Workflow-evidence.csv")]:
        expected = rows(source, file) if (source / file).exists() else []
        copies = [r for r in expected if key == "broker" or (key == "referrals" and r["Mode"] == "Broker")]
        compare(key, bag(collected[key]), bag(expected + copies))
    if (source / "inputs/policy.json").exists():
        compare("policy metadata", policies, load(source / "inputs/policy.json"))
    print(f"Matched {len(services)} services, {len(owners)} workflows, {len(routes)} gateway "
          f"operations, {len(private)} private operations and {len(collected['fields'])} fields")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("workspace", type=Path)
    options = parser.parse_args()
    check(options.source, options.workspace)
