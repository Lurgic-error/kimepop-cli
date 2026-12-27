# Architecture decision · Contract-first workspace imports

## Context

A service catalogue can already define owners, typed HTTP documents and
authority requirements before application code exists. Treating every row
as a CRUD module would create additional routes and infer write semantics
without owner review. A separate compiler or a fork of the runtime would
also leave two upgrade paths to maintain.

## Decision

Import publishes a portable, reviewed input to the existing workspace
generator. It never publishes live authority. Compare ownership in both
directions, separate gateway and internal contracts, and reject mismatched
audience names, methods, paths, permissions, revision requirements or counts.
Keep original client bytes. Route inventories describe routing. Each selected
Go service also compiles its snapshot into typed HTTP adapter packages.

The optional strict profile keeps the framework engine in
`internal/platform/application` and reserves the inner packages for
domain-specific types, ports and use cases. Existing transport, identity
and persistence implementations stay outside both inner layers.
Composition stays in the working service entry point. Generated tests check
both direct import direction and transitive transport dependencies.

The schema proposal uses a closed set of PostgreSQL column types and checks.
It deliberately drops references to tables in the input model, retains UUIDs,
and recreates local parent-child links by tenant and revision. An owner must
design the attestation, lifecycle, scope and audit model for each reference.
A reviewable proposal can be rerendered. An applied owner migration cannot.

## Consequences and rollback

A generated workspace is useful for builds, contract comparison and denial
tests before handlers exist. It cannot demonstrate a business outcome.
The typed compiler rejects unsupported schema constructs and non-local
references. Regenerate from a reviewed specification when the contract
changes. Keep custom business code in authored hooks and new files.
Adopting the strict profile changes framework import paths. Check local
imports during a profile change and rebuild each affected service.

Keep the previous manifest, source tree, release inventory and database
backups. An unsuccessful import has no published destination. For a
completed sync, quiesce writers and restore the previous tree reported by
the command. Recheck the matching contract digests and service builds.
Database recovery and message reconciliation remain separate, owner-led
operations.

## Decision on commands and durable delivery

Keep lifecycle and role eligibility in the generated application package.
The HTTP adapter validates the contract and binds the request to the
authenticated identity and target. A trusted owner adapter must still
obtain live assignment, authority and clearance. OpenAPI examples and
register rows cannot grant access. Unknown actions remain unbound.
Use a single local PostgreSQL transaction to record state, owner effects,
audit, replay response and any external delivery intent. Bound HTTP bodies
and stored command responses to 1 MiB and referral envelopes to 8 KiB.

Publishing directly from the HTTP handler can lose a committed transfer
or deliver an aborted one. Distributed commits would couple the services
to a shared transaction coordinator. Use a leased outbox, explicit broker
acknowledgments and a recipient inbox with unique effect keys. Broker
deduplication has a finite window. Each recipient independently checks the
projection and writes its local effect and receipt. Keep same-owner work
inside the original transaction. Reject a changed owner, subject or grant
on regeneration. Treat tenant accounts and service identities as separate
trust boundaries. A broker grant controls transport only.

This costs extra storage, operational monitoring and owner-specific
authorization code. Use the [integration and recovery procedure](REGISTER-DELIVERY.md)
before enabling a binding. Source rollback alone cannot undo a delivered
effect. Reconcile command, transfer and disposition records on both sides.

## Decision on client and deployment packages

Generate clients from the same bounded, local contract resolution used by
the Go service. Partition by checked gateway audience. Exclude provider-only
operations and do not copy examples or descriptions into validation rules.
Compile validators at build time and fetch them in chunks. A single bundle
would put unrelated credentials and routing assumptions into the same
host and force a queue view to load all validation code.

Provide a reusable read-only React view where compatible queue and detail
contracts exist. The host supplies identity, current permissions and
translations. Automatic form submission or approval based on register
metadata would bypass the owner's workflow decisions.

Render one workload at a time with separate API and worker identities.
A monolithic apply would unnecessarily couple unrelated releases. Placeholder
images, explicit digest selection and local rendering keep infrastructure
changes reviewable. Preserve prior image digests, workspace inventory and
database compatibility evidence as described in the
[package guide](REGISTER-PACKAGES.md).

## Decision on business forms and approvals

Extend compatible portals with optional command forms from the resolved
request schema and policy metadata. Keep the default GET-only host contract.
A separate handwritten editor per operation duplicates validation and
allows the wire contract and review screen to drift. A metadata-only
approval engine cannot know live authority or the validity of linked evidence.

The service owns protected changes. For the versioned profile, compare
revision and assessment references to the same object's committed receipts
inside the locked mutation. This relies on the current one-assessment
lifecycle and retained receipts. Workflows with different stages need an
explicit policy extension. The browser preserves an opaque attempt across
reloads in the same tab. A trusted host supplies the scoped lookup.
See the [form guide](REGISTER-FORMS.md) for integration, recovery and rollback.
