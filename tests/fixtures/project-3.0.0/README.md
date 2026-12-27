# project-3.0.0

An enterprise Node.js API scaffolded with [kimepop](https://github.com/) —
Clean Architecture, Domain-Driven Design, the repository pattern and
event-driven side effects, with archive-first data handling and audit logging.

## Running it

```bash
npm install
cp .env.example .env
docker compose up -d mongo mongo-init   # or point MONGO_URI at your own MongoDB
npm run dev
```

- API — `http://localhost:3000/api/v1`
- OpenAPI UI — `http://localhost:3000/docs`
- Health — `http://localhost:3000/health`

`AUTH_MODE=dev` (the default outside production) attaches a local user with
every permission so routes are reachable before an identity provider exists.
It is refused when `NODE_ENV=production`.

## Adding a module

```bash
kimepop add-module invoice --domain finance \
  --fields "reference:string!,amount:number!,dueOn:date!" \
  --statuses "draft,submitted,approved,paid"
```

The module is mounted automatically at `/api/v1/invoices`. Nothing to register.

## Changing a module

Each module owns one `<entity>.spec.js`. Edit it, then:

```bash
kimepop generate invoice
```

The schema, entity field rules, request validators, OpenAPI document, event
constants, permissions, API reference and derived tests all follow. Files under
`_generated/` are rewritten; everything else is yours and is never touched.

## Checks

```bash
npm test              # module tests, derived and authored
kimepop doctor        # the enterprise acceptance checklist
```

## Layout

```
src/
├── app.js                 express app (no listen — testable)
├── index.js               server bootstrap and graceful shutdown
├── db.js                  MongoDB connection
├── config/                the only place process.env is read
├── middleware/            authenticate, requestContext, errorHandler
├── core/                  the runtime framework (from kimepop; don't edit)
├── docs/                  OpenAPI assembly and shared schemas
└── modules/
    ├── index.js           auto-discovers and mounts every module
    └── <module>/          one business domain
```

## Conventions

- Responses are `{ success, message, data, meta? }`; failures are
  `{ success: false, message, error: { code, details } }`.
- Lists cap at 100 per page and return full pagination meta.
- Records are archived with a reason, not deleted. Hard delete is restricted
  and audited.
- Every mutation stamps an actor snapshot and publishes a domain event; audit
  records are written by event handlers.
- Concurrent updates are guarded by `version`; a losing writer gets `409`.
