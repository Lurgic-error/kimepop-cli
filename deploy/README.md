# Running a generated service on Kubernetes

This optional Helm chart is shared across services. It creates a ClusterIP
Service and Deployment for an existing Linux image, plus an optional
enterprise outbox worker that the Service selector excludes. The image must
start the compiled Go binary as its entrypoint and run as UID 65532.
Use one release per service and tenant with an isolated PostgreSQL database.

Use Helm and Python with PyYAML to check both profiles locally.

```sh
python3 deploy/verify.py
helm template review deploy/kimepop-go \
  --set image="$PINNED_IMAGE" --set configSecret=review-config \
  --set tlsSecret=review-tls --set outboxWorker=true
```

Use a registry reference pinned by SHA-256 digest. Use pre-existing secret
names in Helm values. Keep the contents outside the chart, shell arguments
and review artifacts. The configuration secret supplies DATABASE_URL and
the issuer, audience, keys, purpose, subject list and tenant settings in the
[enterprise guide](../docs/GO.md#enterprise-service-setup). Workers require
OUTBOX_URL. The TLS secret supplies tls.crt, tls.key and ca.crt including
client trust. Set metrics=true for protected metrics.

The default enterprise profile requires a matching enterprise build.
Clients use mutual TLS on port 443 at the release name suffixed with -api.
Include this service DNS name in the certificate. Enterprise TCP readiness
only checks the listener. Run independent authenticated /ready checks with
a client certificate to verify database readiness. For a standard build
use enterprise=false, omit the TLS secret and worker, and supply JWT_SECRET
in the configuration secret. This profile serves HTTP internally on port 80
and needs transport protection at the infrastructure layer.

Before promotion, verify network isolation, issuer and certificate rotation,
startup migrations and resource limits in the target environment. Stage the
initial migration with one replica before scaling up. Verify delivery and
inbox reconciliation with the real receiver. Keep the prior image digest,
configuration and a verified backup. For rollback stop writes and workers,
restore a compatible database and configuration where necessary, redeploy
the prior image, and reconcile pending deliveries before reopening traffic.

## Optional rollout settings

Keep the chart's automatic rollout separate from database migration approval.
A release with scaleMax above zero uses the API replica count as the minimum.
It requires a CPU metrics provider. disruptionBudget keeps one API replica
available during voluntary disruptions. The startup and liveness probes test
the listener. Readiness for standard services uses /ready. Enterprise
deployments use TCP checks because the HTTP listener requires client TLS.

Enable networkPolicy only after labeling trusted client pods in the same
namespace with kimepop.local/access set to the Helm release name. This is
an ingress policy. Apply separate egress controls and restrict who can
change pod labels. ingressHost and ingressSecret expose the standard
service's /api/v1 path via TLS. Preserve the application's authentication
checks and configure the controller's HTTPS redirect. Enterprise services
require a separately configured gateway that preserves mutual TLS.

For an approved migration, render the Job with migrationImage and a
dedicated migrationSecret. The image needs a pinned CLI as its entrypoint,
the service specification and approved migrations as its working directory.
Render and review the Job separately, check the backup, run it once and
verify the database before rolling the application. Do not include migration
values in routine rollouts. Never use runtime credentials for migration.

For scheduled enterprise archival set retentionSchedule to a five-field
cron expression. retentionSecret names a dedicated runtime configuration
Secret with the archive policy and service-specific database and identity
settings. retentionToken names a separate Secret containing a short-lived
authorization token under the key token. Rotate it before the scheduled run.
A read-only volume supplies the token. Missing authorization fails closed.
Use the same enterprise transport Secret as the API. Suspend the schedule
before a restore. Check audit history before repeating a failed job.
