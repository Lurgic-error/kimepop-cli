# Publish and retrieve extensions

The companion CLI can publish signed Go and Node.js packages to a directory you control. Consumers can search and fetch an exact version from the resulting static catalogue. Publication does not install code or grant access to a service.

## Prepare

Use separate publishing and review accounts. Give only the publisher write access to a private staging directory. Use the [signed bundle format](GO.md#signed-local-extensions) and the correct minimum and maximum versions for the target runtime. Configure `KIMEPOP_EXTENSION_KEYS` independently on the publisher and each consumer with trusted publisher IDs and standard base64 Ed25519 public keys. Keep private keys outside the catalogue. For Go install the matching `kimepop-go` on PATH or set `KIMEPOP_GO` to its absolute path.

## Publish

From a checkout run the command for the target. In an installation replace `node bin/cli.js` with `kimepop`.

```sh
node bin/cli.js marketplace publish go ./signed-go.json ./staged
node bin/cli.js marketplace publish node ./signed-node.json ./staged
```

Review the returned version, publisher and SHA-256 digest. Record the digest with the release approval. Serve only the reviewed `go.json` and `node.json` files at stable, operator-owned HTTPS URLs. The CLI writes locally. Hosting, access controls and distribution of trusted keys stay with the operator.

Each catalogue contains at most 256 base64 bundles of up to 512 KiB each and is limited to 16 MiB in total. All entries must pass the selected verifier. A second publisher for an existing name or duplicate version blocks publication. Publishing locks one runtime at a time and replaces the catalogue by rename on the same filesystem. If interrupted, confirm no writer is active, verify the last catalogue and remove only the abandoned lock and pending file before retrying.

## Find and save

```sh
node bin/cli.js marketplace search go https://packages.example.org/go.json postal
node bin/cli.js marketplace fetch go https://packages.example.org/go.json postal@v1.0.0 "$REVIEWED_SHA256" ./review.json
```

For Node.js use `node` and its catalogue URL. Check the exact name, version, signer and independently recorded digest. The client verifies the entire catalogue again and creates a new file without overwriting a previous download. Only test fixtures can use plain HTTP on 127.0.0.1. Redirects, credentials and query strings are rejected. Review the bundle with the target runtime before installation. Use the [local extension procedure](GO.md#signed-local-extensions) or the Node.js console extension controls.

A valid signature does not establish that an extension is appropriate, safe to run or current. To withdraw a release, republish an approved snapshot without that version, notify consumers and review existing installations. Rotate trust independently if a signing key is retired. This protocol has no automatic freshness or revocation service.

[Local checks](../tests/marketplace.cjs) used two signed versions per target, a loopback HTTP server and temporary output directories. They verified exact bytes and exercised invalid signatures, conflicting publishers, duplicate versions, unexpected metadata, wrong pins, redirects, filtered-out damage and occupied paths. Public hosting and organization-specific trust rollouts remain unverified.
