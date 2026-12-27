const fs = require("node:fs");
const path = require("node:path");
const { contracts, env, principal, kind } = require("../templates/core/service-links/contract");

const {integrationTemplates, integrationDocuments} = require("./web/project-model.mjs");
const { integrationDocs } = require("./web/integration-documents.mjs");

function integrationFiles(services, integrations, serviceName, { previousGo = false } = {}) {
  if (!Array.isArray(integrations)) throw new Error("Expected integration contracts.");
  if (!integrations.length) return {};
  const owners = new Map(services.map((s) => [s.name, s]));
  const runtime = owners.get(serviceName)?.runtime;
  if (owners.size !== services.length || !["node", "go"].includes(runtime))
    throw new Error("Check integration service ownership.");
  const cfg = contracts({ version: 1, service: serviceName, integrations }, {goCommands:true});
  cfg.integrations = cfg.integrations.filter((link) => {
    if (
      ((link.ordered || link.trigger.startsWith("action:")) && [link.source,link.target].some(name=>owners.get(name)?.runtime!=="go")) ||
      !owners.get(link.source)?.owns?.includes(link.sourceModule) ||
      !owners.get(link.target)?.owns?.includes(link.targetModule)
    )
      throw new Error("Check source and target module ownership for integration " + link.id);
    return link.source === serviceName || link.target === serviceName;
  });
  if (!cfg.integrations.length) return {};

  const out = {};
  const documents = { contracts: cfg, ...integrationDocs(cfg, kind) };
  for (const name of integrationDocuments) {
    const doc = documents[name];
    out["integrations/" + name + ".json"] = Buffer.from(JSON.stringify(doc, null, 2) + "\n");
  }
  const go = runtime === "go";
  const outgoing=cfg.integrations.filter(link=>link.source===serviceName);
  const files = integrationTemplates(runtime, outgoing.length>0 && !previousGo);
  const values = {
    senders: outgoing.map(link=>senderInterface(link,go)).join("\n\n"),
    mapReceipt: !go && cfg.integrations.some((link) => link.source === serviceName && link.receiptField)
      ? fs.readFileSync(path.join(__dirname, "../templates/integrations/receipt.js.tmpl"), "utf8").trim()
      : "",
    test: go ? "go test ./integrations" : "node --test integrations/client.test.cjs",
    bindings: cfg.integrations
      .map(
        (l) =>
          `- ${l.enabled ? "Enabled" : "Disabled"} · ${l.id} v${l.version} · ${l.source}.${l.sourceModule} → ${l.target}.${l.targetModule} · ${l.method} ${l.path}\n  ${principal(l)} with ${l.permission}. Sender settings are ${env(l)}_ORIGIN and ${l.clientCredentials ? `${env(l)}_TOKEN_URL, ${env(l)}_CLIENT_ID, ${env(l)}_CLIENT_SECRET (optional ${env(l)}_TOKEN_CA_FILE)` : env(l)+"_TOKEN"}.`,
      )
      .join("\n"),
    count: cfg.integrations.length,
    checks: go && !previousGo ? bindingChecks(cfg.integrations) : "",
    types: cfg.integrations.map((l) => {
      const version = go && !previousGo ? `const Version_${l.id.replaceAll("-", "_")} = ${l.version}\n\n` : "";
      return version + typeDeclarations(l, go, l.source === serviceName);
    }).join("\n\n"),
    service: serviceName,
    module: "kimepop.local/" + serviceName,
  };
  for (const file of files) {
    const template = fs.readFileSync(
      path.join(__dirname, "../templates/integrations", file + (previousGo && file === "client_test.go" ? ".v1.tmpl" : ".tmpl")),
      "utf8",
    );
    out["integrations/" + file] = Buffer.from(template.replace(/\{\{(\w+)\}\}/g, (_, name) => values[name]));
  }
  return out;
}

// Match Go's sorted map encoding without depending on input property order.
function bindingChecks(links) {
  return links.map((l) => {
    const keys = [...new Set([...Object.keys(l), ...l.mappings.flatMap(Object.keys)])].sort();
    const reviewed = JSON.stringify(l, keys);
    return `  case "${l.id}":
   if link.Version != Version_${l.id.replaceAll("-", "_")} || string(got) != \`${reviewed}\` { t.Fatal("contract differs from reviewed binding", link.ID) }
`;
  }).join("");
}

function senderInterface(link,go) {
  const name=link.id.replaceAll("-", "_");
  if(!go)return `export interface Sender_${name} {\n  send_${name}: typeof client.send_${name};\n}`;
  const params=link.ordered?"deliveryID, stream string, sequence int":"deliveryID string";
  const args=link.ordered?"deliveryID, stream, sequence":"deliveryID";
  const result=link.receiptField?"Receipt_"+name:"DeliveryResult";
  const signature=`Send_${name}(ctx context.Context, ${params}, payload Payload_${name}) (${result}, error)`;
  return `type Sender_${name} interface {
\t${signature}
}

func (ServiceClient) ${signature} {
\treturn Send_${name}(ctx, ${args}, payload)
}

var _ Sender_${name} = ServiceClient{}`;
}

function typeDeclarations(link, go, outgoing) {
  const name = link.id.replaceAll("-", "_");
  if (go) {
    const fields = link.mappings.map((m) => {
      const type = { string: "string", number: "float64", integer: "int64", boolean: "bool" }[kind(m.type)];
      const field = m.to[0].toUpperCase() + m.to.slice(1);
      return (
        "\t" +
        field +
        " " +
        (m.required ? "" : "*") +
        type +
        ' `json:"' +
        m.to +
        (m.required ? "" : ",omitempty") +
        '"`'
      );
    });
    if (link.receiptField) {
      const response=`type Receipt_${name} struct {\n\tID string \`json:"${link.receiptField}"\`\n\tStatus int \`json:"status"\`\n\tDuplicate bool \`json:"duplicate"\`\n}`;
      const operation=outgoing?`\n\nfunc Send_${name}(ctx context.Context, deliveryID string, payload Payload_${name}) (Receipt_${name}, error) {\n\tresult, err := send(ctx, "${link.id}", deliveryID, payload)\n\treturn Receipt_${name}{ID: result.ReceiptID, Status: result.Status, Duplicate: result.Duplicate}, err\n}`:"";
      return `type Payload_${name} struct {\n${fields.join("\n")}\n}\n\n`+response+operation;
    }
    const send = outgoing && link.ordered
      ? `\n\nfunc Send_${name}(ctx context.Context, deliveryID, stream string, sequence int, payload Payload_${name}) (integration.DeliveryResult, error) {\n\treturn integration.InvokeOrdered(ctx, raw, "${link.id}", deliveryID, stream, sequence, payload)\n}`
      : outgoing
      ? `\n\nfunc Send_${name}(ctx context.Context, deliveryID string, payload Payload_${name}) (integration.DeliveryResult, error) {\n\treturn send(ctx, "${link.id}", deliveryID, payload)\n}`
      : "";
    return `type Payload_${name} struct {\n${fields.join("\n")}\n}` + send;
  }
  const fields = link.mappings.map(
    (m) =>
      "  " +
      m.to +
      (m.required ? "" : "?") +
      ": " +
      (kind(m.type) === "integer" ? "number" : kind(m.type)) +
      ";",
  );
  const result = link.receiptField ? "Receipt_" + name : "DeliveryResult";
  const receipt = link.receiptField
    ? `\n\nexport interface ${result} {\n  ${link.receiptField}: string;\n  status: number;\n  duplicate: boolean;\n}`
    : "";
  const send = outgoing
    ? `\n\nexport function send_${name}(deliveryId: string, payload: Payload_${name}): Promise<${result}>;`
    : "";
  return `export interface Payload_${name} {\n${fields.join("\n")}\n}` + receipt + send;
}

module.exports = { integrationFiles };
