// The provider may return its own data on creation. A generated client
// consumes only the acknowledgement and the exact delivery ID in the header.
function acknowledgement(duplicate) {
  const yes = { type: "boolean", enum: [true] };
  const schema = {
    type: "object",
    required: duplicate ? ["success", "duplicate"] : ["success"],
    properties: duplicate ? { success: yes, duplicate: yes } : { success: yes },
  };
  return {
    description: duplicate ? "Already processed" : "Created",
    headers: {
      "X-Kimepop-Receipt": {
        description: "The committed Idempotency-Key.",
        required: true,
        schema: { type: "string", pattern: "^[A-Za-z0-9_-]{16,128}$" },
      },
    },
    content: { "application/json": { schema } },
  };
}

// The generator and the design preview serialize the same contract. The
// caller validates ownership, field scope and the supported wire types.
export function integrationDocs(cfg, kind) {
  const info = { title: cfg.service + " service integrations", version: "1.0.0" };
  const paths = Object.create(null);
  const channels = Object.create(null);
  const openapi = {
    openapi: "3.0.3",
    info,
    paths,
    security: [{ bearer: [] }],
    components: { securitySchemes: { bearer: { type: "http", scheme: "bearer", bearerFormat: "JWT" } } },
  };
  const asyncapi = { asyncapi: "2.6.0", info, channels };
  const parameters = [
    "Idempotency-Key",
    "X-Kimepop-Integration",
    "X-Kimepop-Source",
    "X-Kimepop-Version",
    "X-Kimepop-Tenant",
    "X-Kimepop-Organization",
    "traceparent",
  ].map((name) => ({
    name,
    in: "header",
    required: name !== "traceparent" && name !== "X-Kimepop-Organization",
    schema: { type: "string" },
  }));
  for (const link of cfg.integrations) {
    const properties = Object.fromEntries(link.mappings.map((m) => [m.to, { type: kind(m.type) }]));
    const required = link.mappings.filter((m) => m.required).map((m) => m.to);
    const payload = {
      title: link.id,
      type: "object",
      properties,
      additionalProperties: false,
      "x-version": link.version,
      "x-target": link.target,
      "x-required-permission": link.permission,
      "x-enabled": link.enabled,
      ...(link.protocol === "queue" ? {"x-kimepop-queue":link.topic} : {}),
      ...(link.externalWebhook ? {"x-external-webhook":true} : {}),
      ...(link.synchronize ? {"x-synchronize":["sourceStream","sourceSequence"]} : {}),
      ...(link.compensates ? {"x-compensates":link.compensates} : {}),
      ...(link.afterDelivery ? {"x-after-delivery":link.afterDelivery} : {}),
      ...(link.clientCredentials ? {"x-sender-authentication":"client_credentials"} : {}),
      ...(link.auditReceipts ? {"x-audit-receipts":true} : {}),
      ...(link.receiptField ? {"x-receipt-field":link.receiptField} : {}),
      ...(link.transition ? {"x-trigger-transition":link.transition} : {}),
      ...(link.deliverAt ? {"x-first-delivery-utc":link.deliverAt} : {}),
      ...(link.ordered ? {"x-record-order":["X-Kimepop-Stream","X-Kimepop-Sequence"]} : {}),
    };
    if (required.length) payload.required = required;
    const operation = (paths[link.path] ??= {
      post: {
        parameters,
        requestBody: { required: true, content: { "application/json": { schema: { anyOf: [] } } } },
        responses: {
          201: acknowledgement(false),
          200: acknowledgement(true),
          401: { description: "Authentication required" },
          403: { description: "Forbidden" },
          409: { description: "Conflicting delivery ID" },
        },
      },
    });
    operation.post.requestBody.content["application/json"].schema.anyOf.push(payload);
    if (link.protocol !== "event" && link.protocol !== "queue") continue;
    const channel = (channels[link.topic] ??= {});
    const operationKey = cfg.service === link.target ? "subscribe" : "publish";
    const message = (channel[operationKey] ??= { message: { oneOf: [] } });
    message.message.oneOf.push({ name: link.id, contentType: "application/json", payload });
  }
  return { openapi, asyncapi };
}
