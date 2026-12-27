# Review field privacy and make synthetic samples

Run these commands in a generated Node.js service. They read saved declarations locally. No database connection, administrator account or running server is required. They print JSON to stdout and leave project files unchanged.

For a public-field download with the same row limits, use [Generate test data in the console](CONSOLE-PRIVACY.md).

```sh
kimepop privacy inventory
kimepop privacy fixtures claim --count 3
kimepop fixtures claim/line --count 2
```

## Review the inventory

Use `privacy inventory` to find fields for a manual privacy review. It lists modules and fields in name order, walking nested objects and arrays of objects. For example, `profile.contacts.email` identifies a declared property. It contains no array positions or record values.

Each entry names its module, field, type, classification, read and write permissions, mask and export setting. The local report can contain sensitive schema and permission names. Keep it in the same access boundary as the source. The console applies a separate public-field filter.

- Explicit classifications take precedence, followed by protected, server-owned and input-only field categories.
- `suspected` means the name or type suggests personal information. Review those fields alongside `unclassified` fields. Neither result establishes the actual contents.
- `exported` is false for this Node.js profile because it has no generated `exportFields` declaration. The inventory cannot detect separately authored exports.
- An empty service produces `[]`. Missing permission and mask strings are empty.

## Make local samples

`fixtures` and `privacy fixtures` are equivalent. Specify an existing business module. For a child, either `claim/line` or `claim.line` works. The default count is one. You can request up to 10,000 samples when the count multiplied by the number of top-level fields stays at or below 100,000.

Values are deterministic. For example, a first row might contain `{"email":"sample-1@example.invalid","title":"sample-1","enabled":true}`. The generator never takes values from records, examples, defaults or enum literals. It can synthesize the following 14 scalar types.

| Family | Types |
| --- | --- |
| Text and links | string, email, url |
| Numbers | integer, number, decimal, percentage, bigInteger |
| Time | date, dateOnly, timeOnly, timestamp, duration |
| Logical | boolean |

Locked, private, conditional-visibility, computed, structured, array, reference, enum, numbering and other unsupported fields are omitted. Numeric limits, lengths, exact formats and guided validation patterns are checked. Node omits fields with custom regular expressions. IAM account, role and session modules cannot produce samples. A row with no eligible values is `{}`. Required fields, unique combinations and workflow conditions may need manual inputs before an application accepts a sample.

## Source requirements

The commands inspect the service manifest and static `.spec.js` declarations. Use direct `module.exports = {...}` JSON declarations or unchanged built-in IAM presets. Code in the project is never executed by these commands. Duplicate keys, conflicting modules, ambiguous routes, unsupported declarations, links and unresolved references cause a nonzero exit without partial JSON.

The local reader allows up to 1 MiB per declaration and 16 MiB for the manifest and declarations together. The same limits apply to requested sample text expansion during declaration validation. Output is bounded to 16 MiB. Use a smaller count or a single generated service if the limit is exceeded.

To run the isolated comparison with Go, set `KIMEPOP_GUI_TEST_GO` to your local Go CLI executable and run `node --test --test-concurrency=1 tests/node-privacy.cjs`.
