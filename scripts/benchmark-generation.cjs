// Reproducible synthetic fixtures. Ref fields have different roles even when
// two point to the same entity. Every edge stays within one owning service.
"use strict";
const sizes = { small: [1, 10], medium: [10, 100], large: [37, 300], enterprise: [100, 1000] };
function fixture(size, runtime) {
  const [owners, total] = sizes[size], name = "inventory";
  const modules = [];
  for (let i = 0; i < owners; i++) {
    const count = Math.floor(total / owners) + Number(i < total % owners);
    const owner = i ? "domain-" + i : name;
    const key = (j) => "record" + (i * 10 + j);
    for (let j = 0; j < count; j++) {
      const fields = [];
      for (let k = 0; k < 100; k++) {
        const ref = j > 0 && k < j + Number(j <= 5);
        fields.push({
          name: (ref ? "source" : "value") + k,
          type: ref ? "ref" : "string",
          required: !ref && k === 99,
          array: false,
          arg: ref ? key(k % j) : "",
        });
      }
      modules.push({ name: key(j), domain: "", fields, statuses: [], ...(i ? {service: owner} : {}) });
    }
  }
  return { version: 1, name, runtime, database: "sqlite", nodeDatabase: "sqlite", enterprise: false, modules };
}
module.exports = { sizes, fixture };

if (require.main === module) {
  const path = require("node:path"), fs = require("node:fs");
  if (process.argv.length !== 3 || !process.argv[2])
    throw Error("Usage: node scripts/benchmark-generation.cjs NEW_DIRECTORY");
  const output = path.resolve(process.argv[2]);
  fs.mkdirSync(output, { mode:0o700 });
  for (const size of Object.keys(sizes)) for (const runtime of ["go","node"]) {
    const value = fixture(size, runtime);
    const file = size + "-" + runtime + ".json";
    fs.writeFileSync(path.join(output,file),JSON.stringify(value),{flag:"wx",mode:0o600});
    console.log(file, sizes[size][0], "services,", value.modules.length, "modules");
  }
}
