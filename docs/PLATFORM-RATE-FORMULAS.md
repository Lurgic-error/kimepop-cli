# Count shares and tiered charges

Both Go and Node.js services calculate these fields on the server. Start in
**Configure module → Computed fields → Add formula**. The deep link for the
sample `claim` module is `?view=formulas&module=claim`. Start with public
scalar inputs in the same module and a writable decimal result field, or
create a new result in the editor. The formula makes its result server-owned.

## Count share in basis points

Choose integer fields for **Count** and **Total**. A count of 1 out of 6 gives
1,666.67 basis points at two decimal places with half-even rounding. A full
share is 10,000 basis points, equivalent to 100%. Allow enough integer digits
in the result. Send whole JSON numbers, with a positive total and a count
between zero and that total. Decimal text such as `"6"` follows the existing
number conversion rules. Use values within the safe integer range.

## Tiered charge

Choose a decimal amount, a currency field and a billing unit field. Use
separate string or enum fields for the currency and unit. Select the exact
values expected on each record. The supported currencies are USD, EUR, GBP,
KES, TZS and UGX. The supported units are item, hour, kg, request and worker.
Currency conversion and unit conversion require a separate application rule.

1. Enter **Effective from in UTC** as `YYYY-MM-DD`. The service uses the
   record's server-issued creation instant. Records created before that UTC
   date cannot start using the schedule automatically.
2. Use 1–24 increasing minimums, beginning at zero. Enter whole rates from
   0 to 10,000 basis points. A rate of 500 means 5%. The highest applicable
   minimum sets one rate for the entire amount. An amount equal to a tier's
   minimum qualifies for that tier.
3. Choose **Rounding** for the decimal result. Exact refuses loss of precision.
   Truncate, half up and half even apply once at the final decimal scale.
4. Optionally select another public decimal under **Declared charge**. The
   absolute difference between that declaration and the rounded amount must
   be at most **Allowed difference**. A tolerance of zero requires equality.
   Minimums and tolerance accept up to 18 whole and eight fractional digits.
   Use nonnegative amounts and declarations. A missing declaration fails
   when comparison is enabled.

For example, charging 500 basis points on `10.10` produces `0.505`. At two
decimal places half even gives `0.50`, and half up gives `0.51`. With half
even and a tolerance of `0.01`, a declaration of `0.49` or `0.51` passes.
The persisted charge is `0.50` in both cases.

The examples use fictional terms. The application owner is responsible for
the schedule and its effective date.

## Review, upgrade and repair

Save a draft before changing an existing service. For an older runtime,
preview the framework upgrade before generating these formulas. Review the
changed code and the migration plan separately. Keep a verified backup and
the matching application source, runtime and schema revision.

An edited schedule needs a higher formula version. The editor increases it
when you save. Keep the original result name, precision, decimal scale,
operand names and comparison mode during a rate-only revision. Existing
priced rows retain their recorded terms and creation instant through edits
and reviewed repairs. New rows use the current version. Repricing older rows,
changing the input layout or reconstructing missing pricing history needs a
separately reviewed migration.

After regenerating, choose **Review stored results**. The equivalent previews
for a supported module named `claim` are run from the project root.

```sh
kimepop-go migrate-fields claim --recalculate --json
kimepop migrate-fields claim --recalculate --json
```

Use the command for your runtime. Review affected records, effective formula
versions and resulting values. A row that still uses an earlier schedule can
already be current. Resolve every blocker before applying a reviewed repair.
An existing charge with missing or inconsistent terms must be reconciled
against trusted history. Never infer the old schedule from today's settings.
Pause writers before applying, retain the change receipt and rerun preview
before resuming service. If recovery is needed, restore the verified backup
and matching runtime together, then validate record versions and charges.

These checks apply to the existing bounded formula-repair feature. Modules
with protected fields, custom validation or policies can require manual
migration. No cross-service lookup or remote tariff source is involved.
See [workflow policies](PLATFORM-WORKFLOWS.md) for independent write guards.
