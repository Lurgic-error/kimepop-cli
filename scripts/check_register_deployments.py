"""Render and inspect each generated overlay locally. Requires kubectl and PyYAML."""
import argparse
import concurrent.futures
import json
from pathlib import Path
import subprocess
import yaml


def verify(workspace):
    overlays = workspace / "deploy/environments"
    workloads = {}
    grants = {}
    for folder in (workspace / "services").iterdir():
        spec = json.loads((folder / "service.json").read_text())
        if spec["runtime"] != "go":
            continue
        name = spec["name"]
        workloads[name] = (name, "api")
        for row in spec["metadata"].get("broker", []):
            grants[row["Subject"]] = (row["Publisher"], row["Subscriber"])
        if spec.get("registerWorkflow") and spec["metadata"].get("broker"):
            workloads[name+"-worker"] = (name, "worker")
    for owner, role in workloads.values():
        if role == "worker":
            plan = json.loads((workspace / f"deploy/broker/{owner}.json").read_text())
            assert sorted(plan["publish"]) == sorted(s for s, (pub, _) in grants.items() if pub == owner)
            assert sorted(plan["consume"]) == sorted(s for s, (_, sub) in grants.items() if sub == owner)

    def check(folder):
        target = folder.name
        owner, role = workloads[target]
        stage = folder.parent.name
        result = subprocess.check_output(["kubectl", "kustomize", folder], timeout=60, text=True)
        resources = list(yaml.safe_load_all(result))
        assert len(resources) == (3 if role == "api" else 2)
        objects = {r["kind"]: r for r in resources}
        for obj in resources:
            assert obj["metadata"]["name"] == target and obj["metadata"]["namespace"] == "kp-"+stage
        spec = objects["Deployment"]["spec"]
        labels = spec["template"]["metadata"]["labels"]
        assert labels == {"app.kubernetes.io/name": owner, "app.kubernetes.io/component": role}
        assert spec["selector"]["matchLabels"] == labels == objects["NetworkPolicy"]["spec"]["podSelector"]["matchLabels"]
        pod = spec["template"]["spec"]
        assert not pod["automountServiceAccountToken"] and pod["securityContext"]["runAsNonRoot"]
        assert pod["volumes"][0]["secret"]["secretName"] == target+"-tls"
        app, = pod["containers"]
        assert app["envFrom"] == [{"secretRef": {"name": target+"-settings"}}]
        assert app["securityContext"]["readOnlyRootFilesystem"] and not app["securityContext"]["allowPrivilegeEscalation"]
        assert {r["name"]: r["value"] for r in app["env"]}["APP_ENV"] == stage
        assert app["image"] == "registry.invalid/"+target+":unreviewed"
        if role == "api":
            assert objects["Service"]["spec"]["selector"] == labels
        else:
            assert "Service" not in objects and "ingress" not in objects["NetworkPolicy"]["spec"]

    folders = []
    for stage in ("development", "testing", "production", "recovery"):
        children = list((overlays / stage).iterdir())
        assert {f.name for f in children} == set(workloads)
        folders.extend(children)
    with concurrent.futures.ThreadPoolExecutor(max_workers=3) as pool:
        list(pool.map(check, folders))
    print(f"Verified {len(folders)} overlays, {len(workloads)} workloads and {len(grants)} broker grants")


if __name__ == "__main__":
    if not __debug__:
        raise SystemExit("run without Python optimization")
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("workspace", type=Path)
    verify(p.parse_args().workspace)
