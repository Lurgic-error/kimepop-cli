// Source-aware inventory for Kimepop's vanilla DOM helpers. Do not evaluate a
// design or import its application code to discover controls.
const { parse } = require("@babel/parser");
const traverse = require("@babel/traverse").default;

const factories = new Map([
  ["button", 2], ["action", 2], ["checkbox", 2], ["picker", 3],
  ["issuerPicker", 1], ["input", null], ["swaggerLink", null],
]);
const elements = new Set(["a", "button", "input", "textarea", "select", "form", "summary"]);
const roles = new Set(["button", "option", "checkbox", "radio", "tab", "switch", "menuitem", "link", "slider"]);
const interactions = /^(?:key(?:down|up)|click|change|input|submit|cancel|toggle|mousedown|wheel|contextmenu|pointer(?:down|up|move|cancel)|lostpointercapture|drag(?:start|over|leave|end)|drop)$/;
const identifier = node => node?.name || node?.value;
const attr = (attrs, name) => attrs?.isObjectExpression()
  ? attrs.get("properties").find(p => identifier(p.node.key) === name)?.get("value") : undefined;
const slug = value => String(value || "").replace(/\s+/g, " ").trim().slice(0, 90);
const code = new WeakMap();
const short = p => p?.node ? slug(code.get(p.scope.getProgramParent().block).slice(p.node.start, p.node.end)) : "";
const position = (file, { line, column }) => file + ":" + line + ":" + (column + 1);
const label = p => {
  if (!p?.node) return "";
  if (p.isStringLiteral()) return slug(p.node.value);
  if (p.isBinaryExpression({ operator: "+" })) return slug(label(p.get("left")) + " " + label(p.get("right")));
  if (p.isTemplateLiteral()) return slug(p.node.quasis.map(s => s.value.cooked).join(" […] "));
  if (p.isConditionalExpression()) return slug(label(p.get("consequent")) + " / " + label(p.get("alternate")));
  return "[" + (p.isIdentifier() ? p.node.name : p.isMemberExpression() ? short(p) : "dynamic") + "]";
};

// app.js loads its shell via destructured Promise.all imports. Resolve each
// binding by module position so a same-named local helper won't be counted.
function lazyImport(binding, local) {
  if (!binding.isVariableDeclarator() || !binding.get("id").isArrayPattern()) return;
  const init = binding.get("init");
  if (!init.isAwaitExpression()) return;
  let load = init.get("argument");
  if (load.node.callee?.property?.name === "catch") load = load.get("callee.object");
  if (load.node.callee?.object?.name !== "Promise" || load.node.callee?.property?.name !== "all") return;
  const specs = load.node.arguments[0]?.elements || [];
  const i = specs.findIndex(n => n?.callee?.type === "Import" && n.arguments[0]?.value === "./ui.js");
  return binding.node.id.elements[i]?.properties?.find(p => p.value?.name === local)?.key?.name;
}

function forwarded(fn) {
  const rest = fn?.node.params?.[0];
  if (rest?.type !== "RestElement" || !fn.get("body").isBlockStatement()) return;
  const first = fn.get("body.body.0");
  if (!first?.isVariableDeclaration()) return;
  const call = first.get("declarations.0.init");
  if (!call?.isCallExpression() || call.node.arguments[0]?.type !== "SpreadElement" ||
      call.node.arguments[0].argument.name !== rest.argument.name) return;
  const variable = call.parent.id.name;
  if (!fn.node.body.body.some(s => s.type === "ReturnStatement" && s.argument?.name === variable)) return;
  return call;
}

// Follow lexical bindings, including thin local wrappers like primary().
// Never interpret an unrelated business method sharing a helper name.
function factory(p, file, depth = 0) {
  if (!p.isCallExpression() || depth > 3) return;
  const callee = p.get("callee"), args = p.get("arguments");
  if (callee.isMemberExpression() && callee.get("object").isIdentifier({ name: "document" }) &&
      callee.get("property").isIdentifier({ name: "createElement" })) return { name: "el", args };
  if (!callee.isIdentifier()) return;
  const local = callee.node.name;
  const binding = p.scope.getBinding(local)?.path;
  if (!binding) return;
  if (binding.isImportSpecifier() && binding.parent.source.value === "./ui.js")
    return { name: binding.node.imported.name, args };
  const imported = lazyImport(binding, local);
  if (imported) return { name: imported, args };
  if (file === "ui.js" && (local === "el" || factories.has(local))) return { name: local, args };
  if (binding.isFunctionDeclaration()) {
    const call = forwarded(binding);
    const template = call && factory(call, file, depth + 1);
    if (template && factories.has(template.name))
      return { name: template.name, args, wrapper: local, template: call };
  }
  if (!binding.isVariableDeclarator()) return;
  const fn = binding.get("init");
  if (!fn.isArrowFunctionExpression() || !fn.get("body").isCallExpression()) return;
  const underlying = factory(fn.get("body"), file, depth + 1);
  if (!underlying || !factories.has(underlying.name)) return;
  const params = fn.node.params.map(n => n.type === "AssignmentPattern" ? n.left.name : n.name);
  return {
    ...underlying, wrapper: local,
    args: underlying.args.map(arg => {
      const i = arg.isIdentifier() ? params.indexOf(arg.node.name) : -1;
      return i === -1 ? arg : args[i];
    }),
  };
}

function resolve(fn) {
  if (!fn?.node) return;
  if (fn.isFunction()) return fn;
  if (!fn.isIdentifier()) return;
  const path = fn.scope.getBinding(fn.node.name)?.path;
  if (path?.isFunction()) return path;
  if (path?.isVariableDeclarator() && path.get("init").isFunction()) return path.get("init");
}

function ownership(p) {
  let child = p;
  const gates = new Set();
  for (let path = p.parentPath; path; child = path, path = path.parentPath) {
    if (path.isFunction()) {
      const name = path.node.id?.name || path.parent.id?.name || identifier(path.node.key);
      if (name) return { owner: name, gates };
    }
    if (path.isIfStatement() || path.isConditionalExpression())
      gates.add((child.key === "alternate" ? "else " : "") + short(path.get("test")));
    if (path.isLogicalExpression() && child.key === "right") gates.add(short(path.get("left")));
  }
  return { owner: "module", gates };
}

function listener(p) {
  if (p.isAssignmentExpression() && p.get("left").isMemberExpression()) {
    const left = p.get("left");
    const key = identifier(left.node.property);
    if (typeof key === "string" && key.startsWith("on"))
      return { event: key.slice(2), subject: left.get("object"), handler: p.get("right") };
  }
  if (p.isCallExpression() && p.get("callee").isMemberExpression() &&
      identifier(p.node.callee.property) === "addEventListener")
    return { event: p.node.arguments[0]?.value || "dynamic", subject: p.get("callee.object"), handler: p.get("arguments.1") };
}

// A detached anchor used only to deliver bytes cannot receive a trusted
// gesture. Keep its ID in the inventory. If the link is inserted, returned,
// passed elsewhere, decorated, or given a listener, keep it primary.
function detachedDownload(p, args, local, references) {
  if (!p.getFunctionParent() || args.length !== 2 || !args[1]?.isObjectExpression()) return false;
  const keys = args[1].node.properties.map(item =>
    item.type === "ObjectProperty" && !item.computed && identifier(item.key));
  if (keys.length !== 2 || !keys.includes("href") || !keys.includes("download")) return false;
  const member = (node, key) => node?.isMemberExpression() && !node.node.computed &&
    node.get("property").isIdentifier({ name: key });
  const clicks = ref => {
    const call = ref.parentPath.parentPath;
    return ref.key === "object" && member(ref.parentPath, "click") && call.isCallExpression() &&
      ref.parentPath.key === "callee" && call.node.arguments.length === 0;
  };
  if (!local) return clicks(p);
  const binding = p.scope.getBinding(local);
  if (!binding?.constant || binding.kind !== "const" || !references.some(clicks)) return false;
  return references.every(ref => {
    if (clicks(ref)) return true;
    const call = ref.parentPath.parentPath;
    if (ref.key !== "object" || !member(ref.parentPath, "href") || !call.isCallExpression()) return false;
    const callee = call.get("callee");
    return member(callee, "revokeObjectURL") && callee.get("object").isIdentifier({ name: "URL" }) &&
      !callee.scope.getBinding("URL");
  });
}

function site(p, file) {
  const factoryCall = factory(p, file);
  if (!factoryCall) return;
  const { name, args, wrapper, template } = factoryCall;
  const { owner, gates } = ownership(p);
  let kind = name, attrs, title, native = false;
  const handlers = [];
  if (name === "el") {
    attrs = args[1];
    kind = args[0]?.node?.value;
    const role = attr(attrs, "role")?.node.value;
    if (roles.has(role)) kind = role;
    if (attrs?.isObjectExpression()) for (const a of attrs.get("properties")) {
      const key = identifier(a.node.key);
      if (key?.startsWith("on") && interactions.test(key.slice(2)))
        handlers.push(a.isObjectMethod() ? a : a.get("value"));
    }
    if (!elements.has(kind) && !roles.has(kind) && !handlers.length) return;
    native = ["a", "summary"].includes(kind) || attr(attrs, "type")?.node.value === "submit";
    if (kind === "button" && !attr(attrs, "type") && p.findParent(path =>
      path.isCallExpression() && path.node.arguments[0]?.value === "form")) native = true;
    title = attr(attrs, "aria-label") || attr(attrs, "title") || attr(attrs, "placeholder") || args[2];
  } else if (factories.has(name)) {
    const handler = factories.get(name);
    if (handler !== null) handlers.push(args[handler]);
    if (name === "input") {
      attrs = args[1];
      title = attr(attrs, "aria-label") || attr(attrs, "placeholder");
      if (attrs?.isObjectExpression()) for (const a of attrs.get("properties"))
        if (/^on/.test(identifier(a.node.key))) handlers.push(a.isObjectMethod() ? a : a.get("value"));
    } else {
      title = args[0];
      native = name === "swaggerLink";
    }
  } else return;
  const id = position(file, p.node.loc.start);
  for (const key of ["disabled", "readonly", "hidden", "aria-disabled"]) {
    const check = attr(attrs, key);
    if (check) gates.add(key + " " + (short(check) || "true"));
  }
  const parent = p.parentPath;
  if ((!title || !title.node) && parent.isCallExpression() && parent.node.callee.name === "label")
    title = parent.get("arguments.0");
  const local = parent.isVariableDeclarator() && parent.node.id.name;
  let read = false;
  const references = local ? [...(p.scope.getBinding(local)?.referencePaths || [])] : [];
  if (template) references.push(...(template.scope.getBinding(template.parent.id.name)?.referencePaths || []));
  for (const use of references) {
    if (!use.parentPath.isMemberExpression() || use.key !== "object") continue;
    const property = identifier(use.parent.property);
    const expr = use.parentPath.parentPath;
    if (["disabled", "hidden", "readOnly"].includes(property) && expr.isAssignmentExpression())
      gates.add(property + " " + short(expr.get("right")));
    if (property === "type" && expr.isAssignmentExpression() && expr.node.right.value === "submit")
      native = true;
    if (["value", "files", "checked", "selectedOptions"].includes(property) && use.parentPath.key !== "left")
      read = true;
    const item = listener(expr);
    if (item?.subject.node === use.node && interactions.test(item.event)) handlers.push(item.handler);
  }
  const names = [], functions = [];
  let empty = false;
  for (const value of handlers) {
    if (!value?.node || value.isNullLiteral()) continue;
    const fn = resolve(value);
    names.push(value.isFunction() ? position(file, value.node.loc.start) : short(value));
    if (!fn) continue;
    const body = fn.get("body");
    if (body.isBlockStatement() && !body.node.body.length) empty = true;
    functions.push({ start: fn.node.start, end: fn.node.end });
  }
  const internal = kind === "a" && !template && detachedDownload(p, args, local, references);
  const primary = !internal && !((file === "ui.js" && factories.has(owner)) ||
    (args[0]?.isSpreadElement() && forwarded(p.getFunctionParent())?.node === p.node) ||
    (parent.isArrowFunctionExpression() && parent.parentPath.isVariableDeclarator() && factories.has(name)));
  const effect = native ? "native" : empty ? "empty" : names.length ? "callback" : read ? "field read" : "inspect";
  return {
    id, kind, owner, primary, internal, wrapper, functions, effect: internal ? "scripted download" : effect, local,
    name: name === "issuerPicker" ? "IAM runtime" : name === "swaggerLink" ? "Swagger UI" :
      label(title) || local || kind,
    handler: [...new Set(names)].join(", "), gates: [...gates].join(" | "),
  };
}

// These edges cross a file or delegate events from a container. Record the
// actual installation site only while both sides exist. Its execution is
// separate evidence, never credited to every child in that container.
function delegates(sites, listeners, code) {
  for (const item of sites) {
    let candidates;
    if (item.id === "index.html:startup")
      candidates = listeners.filter(l => l.target === 'startup.querySelector("button")' && l.event === "click");
    if (item.id === "index.html:upload")
      candidates = listeners.filter(l => l.target === '$("#upload")' && l.event === "change");
    if (item.id.startsWith("app.js:") && item.local === "projectSwitch" &&
        code("app.js").includes("projectSwitcher(projectSwitch,"))
      candidates = listeners.filter(l => l.owner === "projectSwitcher" && l.target === "trigger");
    if (item.id.startsWith("schema.js:") && item.local && item.kind === "button" && item.effect === "inspect" &&
        code("schema.js").includes(item.local + ".dataset.trace = key") &&
        code("schema.js").includes('closest("[data-trace]")'))
      candidates = listeners.filter(l => l.id.startsWith("schema.js:") && l.target === "section" && l.event === "click");
    if (candidates?.length) {
      item.handler = candidates.map(l => l.id).join(", ");
      item.functions = [];
      item.effect = "delegated";
    }
  }
}

function discover(file, source) {
  const sites = [], listeners = [], functions = [];
  if (file.endsWith(".html")) {
    for (const match of source.matchAll(/<(a|button|input|select|textarea|summary|form)\b[^>]*>/gi)) {
      const kind = match[1], node = match[0];
      const key = node.includes('class="skip"') ? "skip" :
        node.match(/id="([\w-]+)"/)?.[1] || (kind === "button" &&
        /id="startup"(?:(?!<\/section>)[^])*$/.test(source.slice(0, match.index)) ? "startup" : match.index);
      sites.push({ id: file + ":" + key, owner: "document", primary: true, name: String(key),
        kind: key === "skip" ? key : kind, handler: "", gates: node.includes("hidden") ? "hidden" : "",
        effect: kind === "a" ? "native" : "inspect", functions: [] });
    }
  } else {
    const tree = parse(source, { sourceType: "module", attachComment: false });
    code.set(tree.program, source);
    traverse(tree, {
      Function(p) { functions.push({ start: p.node.start, end: p.node.end }); },
      "AssignmentExpression|CallExpression"(p) {
        const binding = listener(p);
        if (binding && (interactions.test(binding.event) || binding.event === "dynamic")) {
          const fn = resolve(binding.handler);
          listeners.push({ id: position(file, p.node.loc.start), event: binding.event,
            target: short(binding.subject), start: fn?.node.start, owner: ownership(p).owner });
        }
        if (p.isCallExpression()) {
          const row = site(p, file);
          if (row) sites.push(row);
        }
      },
    });
  }
  return { sites, listeners, functions };
}

module.exports = { discover, delegates };
