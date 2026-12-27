// Run against the original EWURA design and a disposable web build.
import assert from "node:assert/strict"
import { createServer } from "node:http"
import { once } from "node:events"
import { readFileSync, readdirSync, statSync } from "node:fs"
import { resolve } from "node:path"
import { createRequire } from "node:module"
import { pathToFileURL } from "node:url"

const [design, web] = process.argv.slice(2).map((p) => resolve(p))
const load = (p) => JSON.parse(readFileSync(p, "utf8"))
const req = createRequire(web + "/package.json")
const compiled = req("esbuild").buildSync({
  absWorkingDir: web,
  entryPoints: ["fields.tsx"],
  write: false,
  bundle: true,
  platform: "node",
  format: "esm",
  jsx: "automatic",
})
const { prepare, blank } = await import(
  "data:text/javascript;base64," + Buffer.from(compiled.outputFiles[0].contents).toString("base64")
)
const catalog = load(web + "/clients/staff.screens.json")
const policy = load(design + "/inputs/policy.json")
const forms = new Map()
for (const screen of catalog) {
  assert.equal(screen.separate, policy[screen.id].requiresSeparateSigner)
  for (const action of ["create", "revise", "submit", "assess", "return", "record"]) {
    const command = screen.commands[action]
    assert.equal(command.operation, screen.id + "_" + action)
    assert.equal(command.key, "Idempotency-Key")
    assert.equal(command.match, action === "create" ? "" : "If-Match")
    forms.set(command.operation, { command, screen })
  }
}
assert.equal(forms.size, 666)
let prepared = 0
const clients = new Map()
let seen = 0,
  expected,
  requests = 0
const server = createServer(async (req, res) => {
  requests++
  assert.equal(req.method, expected.method)
  assert.equal(req.url, expected.path)
  assert.equal(!!req.headers.authorization, expected.audience !== "anonymous")
  for (const [key, v] of Object.entries(expected.header)) assert.equal(req.headers[key.toLowerCase()], v)
  let body = ""
  for await (const chunk of req) body += chunk
  assert.deepEqual(body ? JSON.parse(body) : undefined, expected.body)
  res.writeHead(expected.status, { "Content-Type": "application/json", ETag: '"1"' })
  res.end(JSON.stringify(expected.result))
})
server.listen(0, "127.0.0.1")
await once(server, "listening")
const origin = "http://127.0.0.1:" + server.address().port
try {
  for (const name of readdirSync(design + "/services")) {
    const dir = design + "/services/" + name
    if (!readdirSync(dir).includes("openapi.json")) continue
    const doc = load(dir + "/openapi.json")
    function sample(s) {
      if (s.$ref)
        return sample(
          s.$ref
            .slice(2)
            .split("/")
            .reduce((v, k) => v[k], doc),
        )
      if (s.enum) return s.enum[0]
      if (s.type === "object")
        return Object.fromEntries((s.required ?? []).map((k) => [k, sample(s.properties[k])]))
      if (s.type === "array") return Array.from({ length: s.minItems ?? 0 }, () => sample(s.items))
      if (s.type === "boolean") return true
      if (s.type === "integer" || s.type === "number") return s.minimum ?? 1
      if (s.format === "uri") return "https://example.invalid/source"
      if (s.format === "date") return "2026-01-01"
      if (s.format === "date-time") return "2026-01-01T00:00:00Z"
      if (s.format === "uuid") return "00000000-0000-4000-8000-000000000001"
      if (s.pattern?.includes("{64}")) return "a".repeat(64)
      if (s.pattern?.includes("[1-9]")) return "1"
      return "x".repeat(Math.max(1, s.minLength ?? 1))
    }
    for (const [route, item] of Object.entries(doc.paths))
      for (const [verb, op] of Object.entries(item)) {
        if (!op.operationId) continue
        const audience = Object.keys((op.security ?? doc.security)[0] ?? {})[0] ?? "anonymous"
        if (!clients.has(audience)) {
          const mod = await import(pathToFileURL(web + "/dist/" + audience + ".js"))
          const api = mod.createClient({
            origin,
            token: async () => {
              assert.notEqual(audience, "anonymous")
              return "synthetic"
            },
          })
          clients.set(audience, api)
        }
        const input = {}
        for (const param of [...(item.parameters ?? []), ...(op.parameters ?? [])]) {
          if (!param.required) continue
          ;(input[param.in] ??= {})[param.name] = sample(param.schema)
        }
        if (op.requestBody) input.body = sample(op.requestBody.content["application/json"].schema)
        const status = Object.keys(op.responses).find((s) => /^2\d\d$/.test(s))
        const result = sample(op.responses[status].content["application/json"].schema)
        expected = {
          method: verb.toUpperCase(),
          audience,
          status: Number(status),
          result,
          path:
            route.replace(/\{([^}]+)\}/g, (_, k) => input.path[k]) +
            (input.query ? "?" + new URLSearchParams(input.query) : ""),
          body: input.body,
          header: input.header ?? {},
        }
        const client = clients.get(audience)
        if (forms.has(op.operationId)) {
          const { command, screen } = forms.get(op.operationId)
          const ctx = {
            sw: false,
            hints: screen.widgets,
            choices: (key) => {
              const field = screen.widgets[key]
              if (field === "Controlled choice") return [{ value: "x", label: "Synthetic" }]
              const path = key.split(".")
              let rule = command.body
              for (const segment of path) {
                rule = rule?.properties?.[segment.replace("[]", "")]
                if (segment.endsWith("[]")) rule = rule?.items
              }
              return rule?.format === "uuid" ? [{ value: sample(rule), label: "Fixture" }] : undefined
            },
            label: () => undefined,
          }
          const checked = prepare(command.body, { ...input.body, unregistered: "discard" }, ctx)
          assert.deepEqual(checked.errors, {}, op.operationId)
          assert.deepEqual(checked.body, input.body, op.operationId)
          assert.ok(Object.keys(prepare(command.body, blank(command.body), ctx).errors).length > 0)
          input.body = checked.body
          prepared++
        }
        const output = await (forms.has(op.operationId) ? client.command : client.call)(
          op.operationId,
          input,
        )
        assert.equal(output.etag, '"1"')
        assert.deepEqual(output.data, result)
        await assert.rejects(client.call(op.operationId, { ...input, unexpected: true }), TypeError)
        seen++
      }
  }
  for (const [audience, client] of clients) {
    await assert.rejects(client.call("notRegistered", {}), TypeError)
    if (audience !== "staff") await assert.rejects(client.call("OP030_list", {}), TypeError)
  }
  await assert.rejects(
    clients.get("staff").command("OP030_list", {}),
    (e) => e.status === 403 && !e.uncertain,
  )
  await assert.rejects(
    clients.get("staff").command("OP030_submit", {}),
    (e) => e.status === 0 && !e.uncertain,
  )
  assert.equal(prepared, 666)
  console.log("Form projection passed", prepared, "commands")
  assert.equal(requests, seen)
  assert.equal(seen, 1046)
  console.log("Validated", seen, "HTTP requests and responses across", clients.size, "audiences")
  const { createClient } = await import(pathToFileURL(web + "/dist/anonymous.js"))
  const attempt = {
    body: { channel: "test", serviceKind: "test", receivedAt: "2026-01-01T00:00:00Z" },
    header: { "Idempotency-Key": "00000000-0000-4000-8000-000000000001" },
  }
  let tries = 0
  const lost = createClient({
    origin,
    fetch: async () => {
      tries++
      throw Error("offline")
    },
  })
  await assert.rejects(lost.call("alert", attempt), (e) => e.uncertain === true)
  assert.equal(tries, 1)
  const invalid = createClient({
    origin,
    fetch: async () => Response.json({ unexpected: "invalid" }, { status: 202 }),
  })
  await assert.rejects(invalid.call("alert", attempt), (e) => e.uncertain === true)
  assert.ok(statSync(web + "/dist/portals/staff/index.js").size > 0)
  assert.ok(statSync(web + "/dist/staff.js").size < 500000, "load validators on demand")
} finally {
  server.close()
}
