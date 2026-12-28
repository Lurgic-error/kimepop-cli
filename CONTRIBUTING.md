# Contributing to Kimepop

Work from a feature branch based on development. Describe what a developer should be able to do, add a regression test and reproduce the failure. Update the generator or templates so a new service and an upgraded service receive the same fix. Preserve authored files. See [generated and authored files](docs/generated-vs-authored.md).

Use Node.js with built-in SQLite, npm, Go 1.26 or later, and disposable databases. Run `npm ci`, `npm test`, `npm run test:integration` and `go test ./...`. The integration suite needs a local MongoDB server. Follow [local verification](docs/GO-PARITY.md#reproduce-the-checks-locally) for the full environment, database requirements and release checks. Use synthetic examples only.

For changes to shared behavior, extend the live comparison before implementing the change. Exercise a new project and an upgrade, including a real request, a rejected request and regeneration with authored edits. Document any changes to compatibility, access, storage and recovery. Report tool versions and skipped checks with the change. Maintainers promote reviewed work from development to testing to main.

Report sensitive issues through the [security process](SECURITY.md).

## Public test scope

The source includes the tests used for both generators. Checks that explicitly require private historical logs or the internal review register are marked as skipped in this distribution. They run on the private development checkout. All runtime features, shared contracts and synthetic application tests remain available.
