// An ordinary downstream install ignores dependency overrides in a library.
const { createRequire } = require('node:module');
const parser = createRequire(require.resolve('swagger-jsdoc'));
const expected = require('../package.json').overrides['swagger-jsdoc'].glob;
if (parser('glob/package.json').version !== expected) {
  throw new Error('Run npm ci before packing the local preview.');
}
