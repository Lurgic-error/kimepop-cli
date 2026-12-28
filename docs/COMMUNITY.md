# Kimepop Community

Both generators and all existing features are free to use. Generate, edit, test, upgrade and run projects without a Kimepop account or activation service. The same applies to the local console, administration clients, enterprise setup, IAM, audits, database integrations, multi-service workspaces, marketplace tools, migrations and deployment templates. There are no Kimepop limits on seats, projects, requests or generated services.

Kimepop does not require a hosted subscription. You choose your own infrastructure and dependencies. Your databases, identity providers, hosting providers and third-party extensions may have their own terms. Existing application permissions, trust checks and provider requirements still apply.

## Install and check both editions

The [Node.js 3.4.6 and Go 0.5.0-rc.7 downloads](https://github.com/Lurgic-error/kimepop-cli/releases/tag/v0.5.0-rc.7) are unsigned. Compare the SHA-256 digest of your download with its entry in `SHA256SUMS` before installing. This checks file integrity and does not authenticate the publisher.

| Edition | Local install | Check |
| --- | --- | --- |
| Node.js | With Node.js 20.19 or later, run `npm install -g ./kimepop-3.4.6.tgz` | `kimepop --version` |
| Go | Extract the archive matching your operating system and architecture. Put the executable on PATH. Use Go 1.26 or later to build generated applications. | `kimepop-go --version` |

From an empty working directory, try either or both examples. Each creates a different directory.

```sh
kimepop create-project inventory --db sqlite
kimepop-go --offline new orders --db sqlite
```

Follow the generated README in each service. Keep the local builder on loopback. See the [console guide](GUI.md), [Go guide](GO.md), [runtime differences](GO-PARITY.md) and [upgrade guide](UPGRADING.md). Test an upgrade against a copy before changing a working service. Retain the original source and a restorable database backup.

## Maintaining the free edition

Proposed changes must preserve existing free functionality. Include an independent installation test, regeneration with authored code and a working generated API. New optional managed services must remain separate. Do not add compulsory telemetry, a licence server or a paid feature check to either CLI, its templates or generated services.

The [MIT licence](../LICENSE) accompanies the source. Retain third-party notices. The [security policy](../SECURITY.md) describes how to report an issue privately. This build does not designate a long-term support line.
