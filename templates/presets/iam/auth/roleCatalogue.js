/**
 * Caches the roles collection as { [roleName]: permissions[] }, read through
 * a function rather than fetched once at startup, so a role edited while the
 * server is running is visible again once the TTL lapses, without a
 * restart. Takes its repository by injection — never imports a model.
 */
const CACHE_TTL_MS = 30_000;

function buildLoadRoleCatalogue({ roleRepository, ttlMs = CACHE_TTL_MS }) {
  let cache = Object.freeze({});
  let expiresAt = 0;
  let pending = null;

  async function refresh() {
    const catalogue = {};
    let page = 1;
    for (;;) {
      const { data, meta } = await roleRepository.findAll({ page, limit: 100 });
      for (const role of data) catalogue[role.name] = role.permissions || [];
      if (!meta.hasNext) break;
      page += 1;
    }
    cache = Object.freeze(catalogue);
    expiresAt = Date.now() + ttlMs;
    return cache;
  }

  return async function loadRoleCatalogue() {
    if (Date.now() < expiresAt) return cache;
    // Concurrent callers during a cache miss share one in-flight refresh
    // rather than each issuing their own findAll pagination sweep.
    if (!pending) pending = refresh().finally(() => (pending = null));
    return pending;
  };
}

module.exports = { buildLoadRoleCatalogue, CACHE_TTL_MS };
