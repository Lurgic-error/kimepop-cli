import { architectureFor } from "../../gui/web/project-model.mjs";
import { pathToFileURL } from "node:url";
export function scenario(count = 13) {
  const d = {
    name: "alpha",
    version: 1,
    runtime: "go",
    database: "postgres",
    nodeDatabase: "sqlite",
    enterprise: false,
    modules: [],
  };
  const services = [
    "alpha",
    "beta",
    "charlie",
    "delta",
    ...Array.from({ length: count - 4 }, (_, i) => "member-" + (i + 5)),
  ];
  const uuid = (n) => "00000000-0000-4000-8000-" + String(n).padStart(12, "0");
  const field = (name, type = "string", arg = "") => ({ name, type, arg, array: false, required: false });
  for (const [i, service] of services.entries()) {
    const names = i
      ? ["entry"]
      : [
          "entry",
          "entry/detail",
          "productWithAnEspeciallyLongInventoryReconciliationName",
          ...Array.from({ length: 22 }, (_, j) => "item" + j),
        ];
    for (const name of names)
      d.modules.push({
        name,
        domain: "",
        statuses: [],
        ...(i ? { service } : {}),
        fields: [
          field("label"),
          field("rating", "integer"),
          ...(name === "item1" ? [field("itemId", "ref", "item0")] : []),
        ],
      });
  }
  const a = (d.architecture = architectureFor(d));
  a.project.name = "Synthetic collaboration lab";
  a.project.id = uuid(1);
  a.services.forEach((s, i) => {
    s.id = uuid(i + 2);
    s.domains = [i < 4 ? "Operations" : "Independent"];
  });
  a.resources.forEach((m, i) => (m.id = uuid(count + i + 2)));
  a.relations = [];
  function link(i, j, kind, contract, proposal = false) {
    const owner = j == null ? null : a.resources.find((m) => m.service === services[j] && m.name === "entry");
    a.relations.push({
      id: uuid(100000 + a.relations.length),
      from: a.services[i].id,
      to: j == null ? "external:carrier" : a.services[j].id,
      kind,
      contract,
      version: "1",
      proposal,
      resource: owner?.id || "",
      field: owner?.fields.rating || "",
      method: kind === "http" ? "POST" : "",
      path: kind === "http" ? "/entries" : "",
      permission: "",
      description: "Synthetic contract",
      evidence: "",
    });
  }
  link(0, 1, "http", "place");
  link(0, 1, "http", "reserve");
  link(0, 2, "http", "validate");
  link(1, 2, "event", "order.sent");
  link(1, 3, "event", "order.sent");
  link(2, 0, "http", "notify");
  link(3, null, "external", "delivery");
  link(4, 1, "identifier", "");
  link(0, 5, "rpc", "review", true);
  if (count > 13) for (let i = 6; i < count - 1; i++) link(i, i + 1, "http", "read" + i);
  return d;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  console.log(JSON.stringify(scenario(Number(process.argv[2] || 13)), null, 2));
