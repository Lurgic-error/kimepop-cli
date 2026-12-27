# Calling another module's action

Declare the dependency in `uses`. For example, call
`saleActions.releaseSale({ saleId, actor, input, session, correlationId })` from the parent action.
This runs input validation, record policy and transition checks. The caller is responsible for route permission checks.

Pass the parent transaction session through. The child queues events in
`session.pendingEvents` until the caller commits. An uninitialized session is refused before a read or write. Keep external effects in event handlers because transaction callbacks can run more than once.
