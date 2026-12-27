/**
 * controllers-pass-actor (code phase)
 *
 * The find and list use cases now receive the actor so the module policy can
 * scope reads. kimepop 3.0.0's controllers passed only the validated input.
 */

const { replaceSnippet } = require("./engine");
const { namesOf, fileTarget, existing } = require("./shared");

function snippets(module, kind) {
  const { S, P, c } = namesOf(module);
  return kind === "find"
    ? {
        before: `const result = await ${c}Services.find${S}(input);`,
        after: `const result = await ${c}Services.find${S}({ ...input, actor: httpRequest.user });`,
      }
    : {
        before: `const { data, meta } = await ${c}Services.list${P}(query);`,
        after: `const { data, meta } = await ${c}Services.list${P}({ ...query, actor: httpRequest.user });`,
      };
}

module.exports = {
  id: "controllers-pass-actor",
  description: "Pass the actor from the find and list controllers to their use cases",
  phase: "code",

  targets(ctx) {
    return existing(
      ctx.modules.flatMap((m) => {
        const { S, P } = namesOf(m);
        return [
          { ...fileTarget(m, "controllers", `find${S}.js`), kind: "find" },
          { ...fileTarget(m, "controllers", `list${P}.js`), kind: "list" },
        ];
      })
    );
  },

  isApplied(source, { module, kind }) {
    // The call itself must pass the actor; a mention elsewhere does not count.
    const { S, P } = namesOf(module);
    const call = kind === "find" ? `find${S}\\(\\s*\\{\\s*\\.\\.\\.input` : `list${P}\\(\\s*\\{\\s*\\.\\.\\.query`;
    return new RegExp(`\\b${call}\\s*,\\s*actor\\b`).test(source);
  },

  apply(source, { module, kind }) {
    const { before, after } = snippets(module, kind);
    return replaceSnippet(source, before, after);
  },

  manual({ module, kind }) {
    const { before, after } = snippets(module, kind);
    const { S, P } = namesOf(module);
    const file = kind === "find" ? `find${S}.js` : `list${P}.js`;
    const policyNote =
      kind === "find"
        ? `\nThe find${S} use case calls ${namesOf(module).policy}(actor, record) once upgraded; kimepop leaves ` +
          `that call out while this controller passes no actor. If you add it by hand first, the policy is ` +
          `called with a null actor until this edit is made — a policy that reads actor fields would then fail.`
        : "";
    return (
      `In src/modules/${module.name}/controllers/${file}, pass the authenticated user to the use case ` +
      `so its policy can check access. Replace\n  ${before}\nwith\n  ${after}` +
      policyNote
    );
  },
};
