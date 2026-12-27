"""Check rendered Kubernetes objects without contacting a cluster."""
from pathlib import Path
import subprocess
import yaml

CHART = Path(__file__).parent / "kimepop-go"
IMAGE = "registry.example.org/service@sha256:" + "a" * 64


def render(*settings, rejected=False):
    command = ["helm", "template", "review", str(CHART)]
    for setting in settings:
        command.extend(["--set", setting])
    p = subprocess.run(command, text=True, capture_output=True)
    if rejected:
        assert p.returncode, "accepted incomplete or unsafe settings"
        return
    assert p.returncode == 0, p.stderr
    return list(yaml.safe_load_all(p.stdout))


def check():
    common = ["image=" + IMAGE, "configSecret=review-config"]
    enterprise = [*common, "tlsSecret=review-tls"]
    objects = render(*enterprise, "outboxWorker=true", "metrics=true")
    svc, = [x for x in objects if x["kind"] == "Service"]
    assert svc["spec"]["type"] == "ClusterIP"
    deployments = [x for x in objects if x["kind"] == "Deployment"]
    assert len(deployments) == 2
    workers = 0
    for deploy in deployments:
        template = deploy["spec"]["template"]
        pod = template["spec"]
        assert pod["securityContext"]["runAsNonRoot"] and not pod["automountServiceAccountToken"]
        c, = pod["containers"]
        assert c["image"] == IMAGE and c["securityContext"]["readOnlyRootFilesystem"]
        assert c["securityContext"]["capabilities"]["drop"] == ["ALL"]
        assert c["envFrom"] == [{"secretRef": {"name": "review-config"}}]
        env = {v["name"]: v["value"] for v in c["env"]}
        assert env["DB_DRIVER"] == "postgres" and env["AUTH_MODE"] == "jwt"
        assert pod["volumes"][0]["secret"]["secretName"] == "review-tls"
        assert env["TLS_CERT_FILE"] == "/run/kimepop/tls.crt"
        if c.get("args"):
            workers += 1
            assert c["args"] == ["outbox-worker"] and "ports" not in c
            assert svc["spec"]["selector"] != template["metadata"]["labels"]
        else:
            assert svc["spec"]["selector"] == template["metadata"]["labels"]
            assert env["METRICS_ENABLED"] == "true"
            assert "tcpSocket" in c["readinessProbe"]
    assert workers == 1
    standard = render(*common, "enterprise=false")
    api, = [x for x in standard if x["kind"] == "Deployment"]
    pod = api["spec"]["template"]["spec"]
    assert "volumes" not in pod
    assert pod["containers"][0]["readinessProbe"]["httpGet"]["path"] == "/ready"
    for args in [common, ["image=" + IMAGE, "tlsSecret=tls"],
                 [*enterprise, "image=example:latest"],
                 [*common, "enterprise=false", "outboxWorker=true"],
                 [*enterprise, "replicas=0"]]:
        render(*args, rejected=True)
    c, = pod["containers"]
    assert c["resources"]["requests"]["cpu"] and c["resources"]["limits"]["memory"]
    assert "tcpSocket" in c["livenessProbe"] and "tcpSocket" in c["startupProbe"]
    assert api["spec"]["strategy"]["rollingUpdate"]["maxUnavailable"] == 0
    enhanced = render(*enterprise, "scaleMax=6", "networkPolicy=true",
                      "disruptionBudget=true", "retentionSchedule=0 3 * * *",
                      "retentionSecret=review-retention", "retentionToken=review-token", "migrationImage=" + IMAGE,
                      "migrationSecret=review-migration")
    kinds = {obj["kind"]: obj for obj in enhanced}
    assert kinds["HorizontalPodAutoscaler"]["spec"]["maxReplicas"] == 6
    assert kinds["PodDisruptionBudget"]["spec"]["minAvailable"] == 1
    assert kinds["NetworkPolicy"]["spec"]["ingress"][0]["ports"][0]["port"] == 3000
    cron = kinds["CronJob"]["spec"]
    assert cron["concurrencyPolicy"] == "Forbid"
    tasks = [(kinds["Job"]["spec"], "review-migration", ["migrate", "apply"]),
             (cron["jobTemplate"]["spec"], "review-retention", ["retention-archive"])]
    for task, secret, args in tasks:
        assert task["backoffLimit"] == 0
        pod = task["template"]["spec"]
        assert pod["restartPolicy"] == "Never" and not pod["automountServiceAccountToken"]
        worker, = pod["containers"]
        assert worker["args"] == args and worker["securityContext"]["readOnlyRootFilesystem"]
        assert worker["envFrom"][0]["secretRef"]["name"] == secret
    mount = cron["jobTemplate"]["spec"]["template"]["spec"]
    assert {v["secret"]["secretName"] for v in mount["volumes"]} == {"review-token", "review-tls"}
    options = {v["name"]:v["value"] for v in mount["containers"][0]["env"]}
    assert options["KIMEPOP_RETENTION_TOKEN_FILE"] == "/run/kimepop/retention/token"
    render(*enterprise, "retentionSchedule=0 3 * * *", "retentionSecret=review-retention", rejected=True)
    for invalid in ["scaleMax=1", "migrationImage=unsafe:latest", "retentionSchedule=bad", "migrationImage=" + IMAGE]:
        render(*enterprise, invalid, rejected=True)
    ingress = render(*common, "enterprise=false", "ingressHost=api.example.org",
                     "ingressSecret=ingress-tls")
    public, = [x for x in ingress if x["kind"] == "Ingress"]
    assert public["spec"]["tls"][0]["secretName"] == "ingress-tls"
    render(*enterprise, "ingressHost=api.example.org", "ingressSecret=tls", rejected=True)
    print("Helm standard, enterprise, worker isolation and invalid configurations passed")


if __name__ == "__main__":
    check()
