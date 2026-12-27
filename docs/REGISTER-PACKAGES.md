# Web clients and deployment packages for register workspaces

[Import guide](REGISTER-WORKSPACES.md) · [Command and worker wiring](REGISTER-DELIVERY.md) · Local verification

New register imports set the workspace field `registerPackages` to true.
Existing manifests retain their previous layout. For an existing imported
project, reimport to a fresh directory, review the new specification and
run a reviewed [workspace sync](GO-WORKSPACES.md). Keep implementation
code outside generated files. Build the web folder in a clean directory
outside the workspace so symlinks and stale audience bundles cannot
become part of an upgrade.

## Build the web package

```sh
build=$(mktemp -d)
cp -R "$BACKEND/web" "$build/web"
(cd "$build/web" && npm ci && npm run build)
```

Use Node 22 or later. Each gateway audience gets a separate strict TypeScript
client and a separate ES module. Copy only the necessary module and its
matching chunk directory to an authorized host. Serve the entry and chunks
as one immutable version. Never publish the workspace root. The transport
supports bearer and anonymous operations on the imported JSON profile.
Workload-only audiences need a server host with the required client TLS
identity. A bearer token alone cannot supply that identity. The client
compiler rejects unsupported authentication and custom headers.

Requests take `path`, `query`, `header` and `body` as declared by each
operation. Successful calls return typed data and an ETag. The transport
uses an HTTPS origin with a loopback HTTP exception for tests. It disables
redirects, ambient credentials and automatic retries. For uncertain writes,
preserve the original attempt and use the owner's authorized reconciliation
operation before considering a resend. A client response cannot authorize
a business operation.

### Mount the portal

An audience receives a portal when an owner exposes matching protected
GET operations for queue and read, with a rows collection and a record
envelope. Supply the workflow ID in the Routes column `Workflow` or use
the workflow ID followed by an underscore in operation IDs. The queue
expects string id, reference and stage, optional officeLabel and nextAction,
and an optional nextCursor. The record expects id, reference, stage,
version and createdAt. The host provides its session-specific visible
workflow IDs and optional English and Swahili title translations. The
service checks scope at read time. Remount on tenant or identity changes.

The generated web README shows the mount function. Load the matching
`dist/portals/<audience>/index.css` alongside its JavaScript. The portal
uses the page fragment for workflow and record links. Search is sent to
the service when supported. Sorting affects the loaded page. The default portal is
read-only. Enable [business forms and approval workflows](REGISTER-FORMS.md)
with the host business adapter and protected owner bindings.

## Inspect a deployment

The generated `deploy` directory contains one Kustomize base per Go API
and a distinct worker base for broker owners. Four environments provide
per-workload overlays. The service folders retain their original Dockerfile
and authored hooks. External runtimes need their own approved images and
manifests. The worker package assumes an owner-built worker executable
using the reviewed intake and JetStream integration. Supplying the API
image as the worker would start the wrong process.

```sh
kubectl kustomize "$BACKEND/deploy/environments/testing/$WORKLOAD"
python3 -B "$BACKEND/deploy/render.py" testing "$WORKLOAD" "$PINNED_IMAGE" > "$REVIEW_FILE"
```

Use a trusted release inventory. The renderer verifies generated service
bases and overlays, requires a registry path pinned to a SHA-256 digest
and writes YAML to stdout. It never applies the file. The operator must
verify image provenance and the image-to-workload mapping independently.

- Provision namespaces, service-specific settings and TLS secrets externally.
  Keep each owner database isolated. The default ingress policy admits
  same-namespace pods labelled `kimepop.io/gateway=true` for routed APIs.
  Restrict who can assign that label. Private callers and egress need
  reviewed policies for the target infrastructure.
- Use the audience inventories under `deploy/gateway` for gateway policies.
  They are routing inputs. Configure audience verification, TLS, limits
  and policy enforcement on the gateway itself.
- Use `deploy/broker` to scope publish and consume subjects. Configure
  explicit durable management and acknowledgment permissions separately.
  See the delivery guide for tenant isolation, retries and reconciliation.
- Review resource sizing, probes and replicas. A TCP readiness probe
  confirms a listening socket only. Stage external dependencies, migrations,
  backups, restoration tests and monitoring before authorizing rollout.

For rollback, stop affected writers and consumers, reconcile pending
commands, preserve receipts and durable offsets, then render the previous
compatible digest from its matching source inventory. Verify the restored
version and service behavior. Follow development → testing → main and keep
deployment approval separate.
