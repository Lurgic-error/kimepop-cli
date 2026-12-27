# Service clients

The manifest pins the generator version and the route digest. Regenerate with
kimepop-go sdk and review API changes before publishing a versioned package.
The Go Client.Call accepts a context, operation ID and Request. Close response
bodies. Configure enterprise client certificates in a trusted transport.

For example when the service declares tickets, use the JavaScript client over
HTTPS with an identity callback owned by the application.

```js
import {Client} from './client.mjs'
const api = new Client(origin, {token: async refresh => getAccessToken(refresh)})
const ticket = await (await api.call('findTicket', {path:{ticketId:'42'}})).json()
for await (const page of api.pages('listTickets')) render(page)
```

Enable retries for safe reads. Supply an Idempotency-Key via idempotencyKey
only for mutations that implement replay protection. The client supports one
refresh after a 401. Pass a Blob, filename and path options to upload.
Run node --test client.test.mjs. The TypeScript facade uses client.mjs and
client.d.mts. Install React and React Query for query.ts. Serve the optional
admin directory with ui.json and client.mjs on the same trusted HTTPS origin.
Pass the session from your authenticated shell through kimepop:session with
detail containing token and permissions. Clear the session on logout.
Navigation is a convenience. Always enforce server permissions.
