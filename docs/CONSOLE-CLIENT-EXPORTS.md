# Download an SDK or contract test kit

Open the saved folder of a standalone Go service in the local Kimepop console.
Go to **Console → API & records → API documentation** and choose **Export client**
in the **Generated routes** header. You can leave the service stopped.

Already have your own public OpenAPI or AsyncAPI files? Choose
[Go contract tools](CONSOLE-GO-CONTRACTS.md) in this dialog to generate typed
Go interfaces, check compatibility or combine two OpenAPI files.

1. Check the project name and module count. The package covers all saved
   modules. A search, sort or filter in the route list has no effect on it.
   Apply or regenerate changes first if you want them in this package.
2. Choose **SDK** or **Test kit**. Press **Prepare ZIP**.
3. Review the filename, file count and byte size. Select **Download ZIP**.
   The console checks the project version and session again. Check your
   browser's downloads and review the contents privately before sharing.

| Choice | Files in the ZIP | Using the files |
| --- | --- | --- |
| SDK | The generated `sdk/` tree, including Go, JavaScript, TypeScript, Python, Java, C#, Kotlin, Swift and Dart clients, public field metadata and examples | Read `sdk/README.md` and select a client for your platform. |
| Test kit | `testing/postman.json`, `testing/bruno/` and `testing/k6.js` | Import the chosen collection or review the k6 readiness check. Supply a test address, parameters and authorized test identity separately. |

Generated module requests use the default `/api/v1` paths. Check the target
address and any custom prefix before use. The collection includes write
requests. Run them only against an authorized test service with test data.
Exporting does not start a service, run a request, sign in or change grants.
The receiving API still enforces permissions, tenant scope and field rules.

**Hide** or **Escape** keeps preparation active on this documentation page.
Choose **Export client** again to return. **Cancel export** abandons preparation
without starting a download. **Discard ZIP** clears the in-memory result so you
can choose another package. A file already saved on your device stays there.
Leaving the page or reloading also releases the current result. If the project
or session changed, reopen API documentation and prepare the current version.

## Scope and troubleshooting

The operator who opened the source folder can generate a client through the
trusted local host. This is independent of any data API account. Wire
definitions, route names and required permissions can reveal how a service
works, so treat the package as private. The console does not read records
or copy account seeds, credentials, authored files or existing SDK changes
into the ZIP. Keep secrets out of public schema text and examples.

The host uses an installed `kimepop-go` outside the selected folder. In a
private temporary directory it runs `docs` against the saved declarations,
compares generated documentation and installed route, grant and field
visibility metadata, then runs `sdk` or `testkit`. Only the listed client
files are packaged. The host removes temporary output on completion or
failure. It never runs the selected service's code. If declarations, grants
or visibility have changed, review `kimepop-go generate --dry-run`, apply the
intended generation and reopen the service. Running `docs` alone does not
install a changed route or field policy.

This action is available for saved standalone Go projects with modules.
Node.js projects, service workspaces and deployment targets are outside this
export. For custom spec paths, imported declarations or overrides, use the
Go CLI locally. The console allows up to 512 module declarations, 4,096
client files and 45 seconds of preparation. The staged declarations,
uncompressed client files and ZIP each have an 8 MiB limit.

The full CLI test kit also writes server-side tests, scripts and container
support. Some of those tests embed private model definitions. Keep them
inside the service. To review writes to your working tree before using either
full CLI command, run `kimepop-go sdk --dry-run` or `kimepop-go testkit --dry-run`.

## Local verification

From the generator checkout, use an absolute path to a matching Go CLI and
the local GUI test dependencies. The tests generate disposable projects and
compare the files in each ZIP with independent CLI output.

```sh
export KIMEPOP_GO="$(command -v kimepop-go)"
export KIMEPOP_GUI_TEST_GO="$KIMEPOP_GO"
KP_OPERATIONS_LIVE=1 node --test --test-concurrency=1 tests/client-exports.cjs tests/browser/client-exports.cjs
```

The live test starts and stops a synthetic SQLite service on loopback. Set
`KP_OPERATIONS_LIVE=0` for the stopped-service route. The same browser test
accepts `KIMEPOP_GUI_ENGINE=webkit` or `KIMEPOP_GUI_ENGINE=firefox`.
