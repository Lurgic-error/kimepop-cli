// Enhance Swagger's own controls. The client retains its requests, schemas and
// in-memory authorization. Hide recognized credentials in rendered examples.
(() => {
  "use strict";
  const root = document.documentElement;
  if (root.hasAttribute("data-kp-interactions")) return;
  root.setAttribute("data-kp-interactions", "");
  const find = (node, selector) => node.querySelector(selector);
  function text(node, value) {
    if (node && node.textContent !== value) node.textContent = value;
  }
  function label(node, name) {
    if (node && !node.hasAttribute("aria-label")) node.setAttribute("aria-label", name);
  }
  function note(parent, name, tag = "p") {
    let el = find(parent, "." + name);
    if (!el) {
      el = document.createElement(tag);
      el.className = name;
      parent.append(el);
    }
    return el;
  }

  // Keep the existing React subtree in place so its form and close buttons
  // still work. While it is open the surrounding application is inert.
  const trigger = ".auth-wrapper button.authorize, .opblock-summary .authorization__btn";
  let opener, modal;
  const suspended = new Set();
  document.addEventListener("click", (event) => {
    const button = event.target.closest?.(trigger);
    if (!modal && button) opener = button;
  }, true);
  function authorize() {
    const next = find(document, ".swagger-ui .dialog-ux .modal-ux");
    if (modal && modal !== next) {
      for (const sibling of suspended) sibling.inert = false;
      suspended.clear();
      root.classList.remove("kp-authorizing");
      if (!next) {
        const target = opener?.isConnected ? opener : find(document, ".auth-wrapper button.authorize");
        target?.focus({ preventScroll: true });
        opener = null;
      }
      modal = null;
    }
    if (!next) return;
    if (!modal) {
      modal = next;
      modal.setAttribute("role", "dialog");
      modal.setAttribute("aria-modal", "true");
      modal.setAttribute("aria-label", "Authorize requests");
      root.classList.add("kp-authorizing");
      for (let row = modal.closest(".dialog-ux"); row && row !== document.body; row = row.parentElement) {
        for (const sibling of row.parentElement.children) {
          if (sibling === row || !(sibling instanceof HTMLElement) || sibling.inert) continue;
          sibling.inert = true;
          suspended.add(sibling);
        }
      }
    }
    const header = find(modal, ".modal-ux-header");
    if (header) {
      text(find(header, "h3"), "Authorize requests");
      label(find(header, ".close-modal"), "Close authorization");
    }
    for (const form of modal.querySelectorAll(".auth-container form")) {
      const close = find(form, ".btn-done");
      if (close) close.type = "button";
      const bearer = find(form, 'input[id="auth-bearer-value"]');
      const saved = find(form, 'button[aria-label="Remove authorization"]');
      if (!bearer && !saved) continue;
      const fields = find(form, "div");
      if (!fields) continue;
      const hint = note(fields, "kp-auth-hint");
      if (bearer) {
        bearer.type = "password";
        bearer.autocomplete = "off";
        bearer.spellcheck = false;
        bearer.setAttribute("autocapitalize", "none");
        bearer.setAttribute("aria-label", "Bearer token");
        text(find(form, 'label[for="auth-bearer-value"]'), "Bearer token");
        hint.id = "kp-auth-instructions";
        bearer.setAttribute("aria-describedby", hint.id);
        text(hint, "Paste the token only. Swagger adds the Bearer prefix. Reload or log out to clear it.");
      } else {
        hint.setAttribute("role", "status");
        text(hint, "Token applied to this tab. The API checks your access on each request.");
      }
    }
    if (!modal.contains(document.activeElement))
      (find(modal, 'input:enabled') || find(modal, '.btn-done, .close-modal'))?.focus();
  }
  document.addEventListener("keydown", (event) => {
    if (!modal || event.isComposing) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      find(modal, ".close-modal, .btn-done")?.click();
    }
    if (event.key !== "Tab") return;
    const items = [...modal.querySelectorAll("button:enabled, input:enabled, select:enabled, a[href], textarea:enabled")]
      .filter((node) => node.tabIndex >= 0 && node.getClientRects().length);
    // WebKit may skip every button in a dialog when full keyboard access
    // is off. Keep all visible actions in the same circular tab order.
    if (items.length) {
      const index = items.indexOf(document.activeElement);
      const next = index === -1 ? 0 : (index + (event.shiftKey ? -1 : 1) + items.length) % items.length;
      event.preventDefault();
      items[next].focus();
    }
  }, true);

  // Follow the tab order inside the active operation only. Keep the native
  // React action responsible for preserving the request between views.
  document.addEventListener("keydown", (event) => {
    const current = event.target.closest?.(".swagger-ui .opblock-body .tablinks[role=tab]");
    if (!current || modal || event.ctrlKey || event.altKey || event.metaKey) return;
    const group = current.closest("[role=tablist]");
    if (!group || !["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    const tabs = [...group.querySelectorAll(".tablinks:enabled")];
    const index = tabs.indexOf(current);
    if (index < 0) return;
    const next = {
      Home: 0, End: tabs.length - 1,
      ArrowRight: (index + 1) % tabs.length,
      ArrowLeft: (index + tabs.length - 1) % tabs.length,
    }[event.key];
    event.preventDefault();
    event.stopPropagation();
    tabs[next].click();
    tabs[next].focus();
  }, true);

  // Validate syntax without reserializing the draft. The server still owns
  // field validation. A parser error can echo private input, so never log it.
  let errorId = 0;
  const editor = ".swagger-ui .opblock-section-request-body textarea.body-param__text";
  const revealError = new WeakSet();
  function validJSON(panel, value) {
    const type = find(panel, "select.content-type")?.value || "";
    const json = /^application\/(?:[a-z0-9.+_-]+\+)?json(?:\s*;|$)/i.test(type);
    try {
      if (json && (value.trim() || find(panel, ".required"))) JSON.parse(value);
      return true;
    } catch {
      return false;
    }
  }
  function checkJSON(input) {
    const wrapper = input.parentElement;
    if (!validJSON(input.closest(".opblock-section-request-body"), input.value)) {
      const error = note(wrapper, "kp-json-error");
      if (!error.id) error.id = "kp-json-error-" + ++errorId;
      error.setAttribute("role", "alert");
      text(error, "Enter valid JSON. Check quotes, commas and matching brackets.");
      input.setAttribute("aria-invalid", "true");
      input.setAttribute("aria-describedby", error.id);
      return false;
    }
    const error = find(wrapper, ".kp-json-error");
    if (error) {
      input.removeAttribute("aria-invalid");
      input.removeAttribute("aria-describedby");
      error.remove();
    }
    return true;
  }
  document.addEventListener("click", (event) => {
    const execute = event.target.closest?.(".swagger-ui .opblock-body .btn.execute");
    if (!execute || execute.disabled) return;
    const body = execute.closest(".opblock-body");
    const input = find(body, editor);
    if (input && !input.disabled && !checkJSON(input)) {
      event.preventDefault();
      event.stopImmediatePropagation();
      input.focus();
    } else if (!input) {
      // Schema unmounts the editor. Read Swagger's in-memory draft for
      // this operation only, and return to Edit Value if it needs a fix.
      const panel = find(body, ".opblock-section-request-body");
      const edit = panel && find(panel, ".model-example [role=tab]");
      if (edit?.getAttribute("aria-selected") !== "false") return;
      const block = body.closest(".opblock");
      const path = find(block, ".opblock-summary-path")?.dataset.path;
      const method = find(block, ".opblock-summary-method")?.textContent.trim().toLowerCase();
      const draft = window.ui?.getSystem?.().oas3Selectors?.requestBodyValue?.(path, method);
      if (typeof draft !== "string" || validJSON(panel, draft)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      revealError.add(body);
      edit.click();
    }
  }, true);
  document.addEventListener("input", (event) => {
    const input = event.target;
    if (input.matches?.(editor) && find(input.parentElement, ".kp-json-error")) checkJSON(input);
  });

  // The syntax highlighter can split a header or JSON value across spans.
  // Replace only the matching text ranges, retaining React's node ownership.
  function protectExample(code) {
    const source = code.textContent;
    const area = code.closest(".curl-command");
    const query = /([?&](?:(?:access_|refresh_)?token|api_?key|password|secret)=)([^&#\s'"]+)/gi;
    const header = /((?:authorization|cookie|x-api-key):[ \t]*(?:(?:Bearer|Basic)[ \t]+)?)([^\r\n]+?)(?=['"][ \t]*\\?[ \t]*$)/gim;
    const json = /("(?:(?:(?:new|current|old|confirm)_?)?password|(?:client_?)?secret|(?:(?:access|refresh|session)_?)?token|api_?key|passcode|t?otp|recovery_?code)"\s*:\s*")((?:[^"\\]|\\.)+)(?=")/gi;
    const spans = [];
    for (const pattern of area ? [header, json, query] : [query]) {
      for (const match of source.matchAll(pattern)) {
        if (match[2] === "[redacted]") continue;
        const start = match.index + match[1].length;
        spans.push({ start, end: start + match[2].length });
      }
    }
    if (!spans.length) {
      if (area && !source.includes("[redacted]")) find(area, ".kp-copy-status")?.remove();
      return;
    }
    // A JSON value may itself contain a confidential URL. Replace the
    // outermost range once so offsets in adjacent spans remain valid.
    spans.sort((a, b) => a.start - b.start);
    const ranges = [];
    for (const span of spans) {
      const last = ranges.at(-1);
      if (last && span.start < last.end) last.end = Math.max(last.end, span.end);
      else ranges.push(span);
    }
    const walker = document.createTreeWalker(code, NodeFilter.SHOW_TEXT);
    let offset = 0, first = 0;
    for (let node; (node = walker.nextNode());) {
      const end = offset + node.length;
      while (ranges[first]?.end <= offset) first++;
      let after = first;
      while (ranges[after]?.start < end) after++;
      for (let i = after - 1; i >= first; i--) {
        const span = ranges[i];
        const from = Math.max(offset, span.start);
        node.replaceData(from - offset, Math.min(end, span.end) - from, span.start === from ? "[redacted]" : "");
      }
      offset = end;
    }
    if (!area) return;
    const status = note(area, "kp-copy-status");
    status.setAttribute("role", "status");
    text(status, "Credentials hidden in this command.");
  }
  // The native copy handler holds the original command in memory. Copy the
  // rendered, redacted command instead when it contains private headers.
  document.addEventListener("click", async (event) => {
    const area = event.target.closest?.(".swagger-ui .curl-command .copy-to-clipboard")?.closest(".curl-command");
    const code = area && find(area, "pre.curl");
    if (!code) return;
    protectExample(code);
    const status = find(area, ".kp-copy-status");
    if (!status) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    try {
      await navigator.clipboard.writeText(code.textContent);
      text(status, "Copied the redacted command.");
    } catch {
      text(status, "Copy unavailable. Select the command to copy it manually.");
      code.focus();
    }
  }, true);

  function execution(body) {
    const header = find(body, ".responses-wrapper > .opblock-section-header");
    if (!header) return;
    const status = note(header, "kp-request-status", "span");
    status.setAttribute("role", "status");
    const busy = !!find(body, ".loading-container");
    const live = find(body, ".live-responses-table");
    const code = find(live || body, ".live-responses-table tbody .response-col_status")?.textContent.match(/\b[1-5]\d\d\b/)?.[0];
    const write = !body.closest(".opblock-get, .opblock-head, .opblock-options");
    const reason = { 200:"OK", 201:"Created", 202:"Accepted", 204:"No content", 400:"Check request", 401:"Authentication required", 403:"Access denied", 404:"Not found", 409:"Conflict", 422:"Invalid input", 429:"Too many requests" };
    let message = "", kind = "";
    if (busy) {
      message = "Sending request…";
      kind = "pending";
    } else if (find(body, ".validation-errors, .kp-json-error")) {
      message = live ? "Request not sent. Previous response below." : "Check the request fields.";
      kind = "error";
    } else if (code) {
      message = code + " · " + (reason[code] || (code >= 500 ? "Server error" : code >= 400 ? "Request rejected" : "Response received"));
      kind = code >= 400 ? "error" : "success";
    } else if (live) {
      message = write ? "Outcome unknown. Check saved records before retrying." : "No response. Check the connection and try again.";
      kind = "error";
    }
    status.dataset.state = kind;
    text(status, message);
  }

  // Keep Swagger in charge of the selected example and its in-memory
  // draft. Reflow only changes which control is visible.
  const examplePickers = new WeakMap();
  function syncExample(group) {
    let picker = examplePickers.get(group);
    if (!picker) {
      const select = document.createElement("select");
      select.className = "kp-example-view";
      select.setAttribute("aria-label", group.closest(".opblock-section-request-body") ?
        "Request body view" : "Response view");
      select.hidden = true;
      group.after(select);
      const tabs = () => Array.from(group.querySelectorAll("button[role=tab]"));
      function sync() {
        const buttons = tabs();
        if (select.options.length !== buttons.length || buttons.some((button, i) => {
          const option = select.options[i];
          return option.value !== button.dataset.name || option.textContent !== button.textContent ||
            option.disabled !== button.disabled;
        })) {
          select.replaceChildren(...buttons.map((button) => {
            const option = new Option(button.textContent, button.dataset.name);
            option.disabled = button.disabled;
            return option;
          }));
        }
        select.value = buttons.find((b) => b.getAttribute("aria-selected") === "true")?.dataset.name || "";
      }
      select.onchange = () => {
        const button = tabs().find((b) => b.dataset.name === select.value);
        if (button && !button.disabled) button.click();
        sync();
      };
      function layout() {
        if (!group.isConnected || !group.parentElement.clientWidth) return;
        const small = innerWidth <= 480 ||
          group.parentElement.clientWidth < 18 * parseFloat(getComputedStyle(root).fontSize);
        if (group.hidden === small) return;
        const focused = group.contains(document.activeElement) || document.activeElement === select;
        group.hidden = small;
        select.hidden = !small;
        if (focused) (small ? select : find(group, '[aria-selected=true]'))?.focus({ preventScroll: true });
      }
      const observer = new ResizeObserver(layout);
      observer.observe(group.parentElement);
      picker = { sync, layout };
      examplePickers.set(group, picker);
    }
    picker.sync();
    picker.layout();
  }
  window.matchMedia("(max-width:480px)").addEventListener("change", () => {
    for (const group of document.querySelectorAll(".swagger-ui .model-example [role=tablist]"))
      examplePickers.get(group)?.layout();
  });

  function operation(body) {
    for (const code of body.querySelectorAll(".curl-command pre.curl, .request-url pre")) protectExample(code);
    for (const field of body.querySelectorAll(".parameters-col_description :is(input, select, textarea)")) {
      const row = field.closest("tr");
      if (!row) continue;
      const name = row.dataset.paramName || find(row, ".parameter__name")?.textContent.trim();
      if (name) label(field, name);
      if (find(row, ".parameter__name.required")) field.setAttribute("aria-required", "true");
      if (field.classList.contains("invalid")) field.setAttribute("aria-invalid", "true");
      else field.removeAttribute("aria-invalid");
    }
    const invalid = find(body, ".validation-errors");
    if (invalid) invalid.setAttribute("role", "alert");
    for (const tab of body.querySelectorAll(".tablinks[role=tab]"))
      tab.tabIndex = tab.getAttribute("aria-selected") === "false" ? -1 : 0;
    for (const group of body.querySelectorAll(".model-example [role=tablist]")) syncExample(group);
    for (const input of body.querySelectorAll("textarea.body-param__text")) {
      label(input, "Request body");
      input.spellcheck = false;
      input.autocomplete = "off";
      if (find(input.closest(".opblock-section-request-body") || body, ".opblock-title.required"))
        input.setAttribute("aria-required", "true");
      if (revealError.delete(body)) {
        if (!checkJSON(input)) input.focus();
      } else if (find(input.parentElement, ".kp-json-error")) checkJSON(input);
    }
    for (const select of body.querySelectorAll("label[id] select[id]")) {
      const wrapper = select.closest("label");
      if (wrapper.id === select.id) {
        wrapper.removeAttribute("id");
        wrapper.htmlFor = select.id;
      }
    }
    for (const heading of body.querySelectorAll("thead .col_header")) {
      if (heading.localName === "th") heading.scope = "col";
      else heading.setAttribute("role", "columnheader");
    }
    for (const table of body.querySelectorAll(".responses-table")) {
      const empty = [...table.querySelectorAll("tbody .response-col_links")].every(
        (cell) => !cell.textContent.trim() || cell.textContent.trim() === "No links");
      table.classList.toggle("kp-no-links", empty);
    }
    for (const pre of body.querySelectorAll("pre")) pre.tabIndex = 0;
    execution(body);
  }

  // React updates a single operation at a time. Avoid rescanning large
  // definitions or changing inactive panels on every editor keystroke.
  const changes = new MutationObserver((records) => {
    const bodies = new Set();
    for (const record of records) {
      const target = record.target.nodeType === Node.TEXT_NODE ? record.target.parentElement : record.target;
      const body = target?.closest?.(".swagger-ui .opblock-body");
      if (body) bodies.add(body);
      for (const node of record.addedNodes) {
        if (!(node instanceof Element)) continue;
        if (node.matches(".opblock-body")) bodies.add(node);
        else if (!body) node.querySelectorAll(".opblock-body").forEach((element) => bodies.add(element));
      }
    }
    authorize();
    for (const body of bodies) if (body.isConnected) operation(body);
  });
  changes.observe(document, { childList: true, characterData: true, subtree: true, attributeFilter: ["aria-selected", "disabled"] });
  authorize();
  document.querySelectorAll(".swagger-ui .opblock-body").forEach(operation);
})();
