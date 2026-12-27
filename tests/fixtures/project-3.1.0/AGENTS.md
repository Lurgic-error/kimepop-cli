# Working in project-3.1.0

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

**Add a custom action by hand** (`buildMakeRoutes` routes only exact controller names such as `createInvoice`, and only for actions the spec declares — a controller outside the declared actions has no permission and is never auto-routed; anything else is yours to route):

1. Use case `use-cases/payInvoice.js`; add `const payInvoice = require("./payInvoice")(baseDeps);` to `use-cases/index.js` and to `invoiceServices`.
2. Controller `controllers/payInvoice.js` (copy `changeInvoiceStatus.js`'s shape), registered in `controllers/index.js` as `payInvoice`.
3. Permission in `policies/invoice.policy.js`: export `permissions: { ...permissions, pay: "invoice:pay" }`. If IAM (`add-iam`) is installed, do not grant that exact string from a role: a spec cannot declare extra permissions yet, so `invoice:pay` never appears in the permission registry and `roles/seed/roles.json` granting it fails `kimepop doctor`'s `project.permissions` check. Grant the module wildcard `invoice:*` instead — it passes that check (it matches any real permission the `invoice` spec declares) and satisfies `authorize(permissions.pay)` at runtime too, because `hasPermission` treats `<resource>:*` as every action on that resource.
4. Route in `routes/invoiceRoutes.js`, on a router placed before `buildMakeRoutes`. That ordering matters for a one-segment custom path — a bare `POST /export`, say — which `buildMakeRoutes`'s generic `GET /:invoiceId` would otherwise swallow, reading `export` as the id. Express never matches `/:id` against a longer path like `/:invoiceId/pay`, so this particular nested action isn't actually at risk, but registering your router first is the safe default for any custom path:

```js
const express = require("express"); // at the top of the file
const router = express.Router();
router.patch("/:invoiceId/pay", authenticate, authorize(permissions.pay),
  makeControllerCallback(controllers.payInvoice));
router.use(buildMakeRoutes({ /* unchanged */ }));
return router;
```

5. OpenAPI in `src/modules/invoice/docs/invoice.pay.swagger.js`: a `@swagger` block for `/api/v1/invoices/{invoiceId}/pay` with a unique `operationId: payInvoice`, `security`, and the permission in its description.
6. Tests in `src/modules/invoice/tests/` for success, validation failure, permission failure and not found.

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
