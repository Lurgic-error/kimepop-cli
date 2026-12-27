// Validate the bytes captured at publish time against the design owner's schemas.
const Ajv = require("ajv")
const {readFileSync} = require("node:fs")
const read = path => JSON.parse(readFileSync(path, "utf8"))
const ajv = new Ajv()
ajv.addFormat("uuid", /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i)
ajv.addFormat("date-time", s => /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z$/.test(s) && Number.isFinite(Date.parse(s)))
const validate = ajv.compile(read(process.argv[2]))
if (!validate(read(process.argv[3]))) throw new Error(ajv.errorsText(validate.errors))
