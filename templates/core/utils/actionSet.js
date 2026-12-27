/**
 * Resolves a custom action's declarative `set` (module spec `customActions`)
 * into field changes. The vocabulary is closed on purpose — now, actor,
 * input.<field>, literal — so it can never grow into a second language;
 * anything conditional belongs in the action's hook.
 */
function applyActionSet(set = [], { input = {}, actor = null, clock }) {
  const changes = {};
  for (const { field, source, value } of set) {
    if (source === "now") changes[field] = clock.now();
    else if (source === "actor") changes[field] = actor;
    else if (source === "input") changes[field] = input[value];
    else changes[field] = value;
  }
  return changes;
}

module.exports = { applyActionSet };
