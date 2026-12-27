# Working in project-3.2.0

A kimepop API: each module's `<entity>.spec.js` generates its schema, validators, OpenAPI, events, permissions, docs and tests; you write the business logic around them. Read `docs/_generated/KIMEPOP.md` before editing any spec.

## Generated vs authored

| Kind | Where | On `kimepop generate` |
|---|---|---|
| Derived | `_generated/`, `tests/_generated/`, `docs/API.md`, `docs/_generated/` | rewritten from the spec every time |
| Module README | `src/modules/<m>/README.md` | follows the spec until someone edits it, then left alone |
| Authored | everything else | written once, never touched again |

`.kimepop/state.json` records hashes of the authored files kimepop wrote. Commit it; never edit it.

## Where logic goes

| You need | Put it in |
|---|---|
| A field rule (required, enum, length, pattern, create-only) | the spec, then `kimepop generate <module>` |
| A cross-field invariant | `validate(props)` in `src/modules/<m>/entities/<entity>.js` |
| A workflow step | a use case in `src/modules/<m>/use-cases/` |
| Who may touch which record | `assertCanAccess<Entity>` in `src/modules/<m>/policies/<entity>.policy.js` — return `true` or `false` (a strict boolean), or throw; `null`/`undefined` allow. Sync or async; build it with `Boolean(...)` |
| A side effect (notify, sync, enqueue) | a subscriber in `src/modules/<m>/handlers/<entity>Handlers.js` |

## Recipes

`kimepop` below is the globally installed CLI (`npm i -g kimepop`), not a
project dependency — this project only depends on what `package.json` lists.

**Add a module**

```bash
kimepop add-module invoice --domain finance \
  --fields "reference:string!,amount:number!,dueOn:date!" --statuses "draft,issued,paid,archived"
```

It mounts at `/api/v1/invoices` with no registration step.

**Add a sub-module** (mounts at `/api/v1/invoices/lines`; creating one answers 422 when the parent does not exist)

```bash
kimepop add-sub-module invoice line --fields "description:string!,amount:number!"
```

**Change a module:** edit its spec, then run `kimepop generate invoice`.

**Take a newer kimepop:** run `kimepop upgrade --dry-run` to see what would change, then `kimepop upgrade` on a clean working tree and review `git diff`.

**Change a status from a use case** (the entity enforces the transition table; `expectedVersion` turns a concurrent write into 409):

```js
const previous = await invoiceRepository.findById(invoiceId);
await enforcePolicy(assertCanAccessInvoice(actor, previous), "You may not access this invoice.");
const entity = makeInvoice(previous).changeStatus("paid", actor, reason);
const updated = await invoiceRepository.updateById(invoiceId, entity.toObject(), {
  expectedVersion: previous.version,
});
eventsHandler.publish(InvoiceEvents.STATUS_CHANGED, makeEvent({
  eventName: InvoiceEvents.STATUS_CHANGED, actor, entity: updated, previous, reason,
}));
```

List a status in the spec's `managedStatuses` when only a use case like this may set it.

Always call a policy through `enforcePolicy` (from `src/core`, injected via `use-cases/index.js`): a bare `assertCanAccessInvoice(actor, previous);` ignores a `false` return and never awaits an async policy, so the denial is lost.

**Add a custom action** (`buildMakeRoutes` routes only exact controller names such as `createInvoice`, and only for actions the spec declares — a controller outside the declared actions has no permission and is never auto-routed; a `customActions` entry gets its route, validator, permission, OpenAPI and audited event derived for you):

```js
customActions: {
  issue: { from: ["draft"], to: "issued", set: { issuedOn: "now" }, event: "ISSUED" },
},
```

1. Add the entry under `customActions` in `invoice.spec.js`, then `kimepop generate invoice`.
2. Fill in the business rule in the authored stub it wrote,
   `src/modules/invoice/actions/issue/issue.hook.js` — a record hook returns
   `undefined` or `{ changes?, status?, meta?, events? }`; a collection hook
   returns `{ data, meta?, events? }`; a query hook returns `{ data, meta? }`.
3. Grant `invoice:issue` to any role that should call it — it is already in
   the permission registry, no extra step needed.
4. `npx jest` and `npm run doctor -- --strict`.

With `transaction: true`, pass the hook's `session` to every repository call.
The MongoDB driver may retry a transaction callback on transient errors, so a
transactional hook must be safe to run more than once — put external side
effects (email, HTTP calls) in event handlers, which run after commit. To call
another module's action inside the transaction, pass the session and the
correlation id: `saleActions.releaseSale({ saleId, actor, input, session, correlationId })`
— its events publish after your commit, not before.

An action refuses a session not opened by a kimepop action (one without
`session.pendingEvents`), because its queued events would never be published or
audited. From a hand-written transaction, queue and publish them yourself:

```js
const { result, events } = await withTransaction(mongoose, async (session) => {
  if (session) session.pendingEvents = [];
  const released = await saleActions.releaseSale({ saleId, actor, input: {}, session, correlationId });
  // ...your own writes, each with { session }
  return { result: released, events: session ? session.pendingEvents : [] };
});
for (const e of events) eventsHandler.publish(e.eventName, e);
```

See `docs/_generated/KIMEPOP.md`'s "Custom actions" section for every
`customActions` key, the hook contract, preconditions (`from`/`to`),
cross-module calls (`uses`) and transactions.

**Verify before you finish**

```bash
npx jest
npm run doctor -- --strict
```

`--strict` also fails on unfinished authored work: a stub `validate` hook, `it.todo`-only tests, a policy still marked `kimepop:policy-stub`, README placeholders.

## Rules

- Never edit a file under `_generated/` or `docs/API.md`. Change the spec and regenerate.
- Never read `process.env` outside `src/config`; import the config instead.
- Never use `console.log`; use `logger` from `src/core`.
- Never send `status` through the generic `PATCH /:id`; use `PATCH /:id/status` or a use case. `archived` is reached only through `PATCH /:id/archive`.
- Never spread a raw request into use-case input; validators shape it. `makeControllerCallback` already reduces `req.user` to the actor snapshot — use `httpRequest.user`.
- Never edit `src/core` to add domain fields to the actor; declare them in `kimepop.config.js` and regenerate.
- Publish events only after the write succeeds.
