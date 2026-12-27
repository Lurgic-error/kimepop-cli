// Locale configuration applies only to the rendered client. The wire format,
// authored labels, raw record strings and business values remain untouched.
let words = {};
export let activeLanguage = "en";
let numbers = new Intl.NumberFormat("en-US", { maximumSignificantDigits: 17 });
let calendar, instant;
export function configureLocale(language, settings, catalogue) {
  if (!["en", "sw"].includes(language)) throw Error("Unsupported language.");
  const { locale, timeZone } = settings[language];
  if (
    !["en-US", "en-GB", "en-TZ", "sw-TZ"].includes(locale) ||
    !locale.startsWith(language + "-") ||
    typeof timeZone !== "string" ||
    !timeZone ||
    !catalogue[language]
  )
    throw Error("Check locale settings.");
  const placeholders = (text) => (text.match(/\{\w+\}/g) || []).sort().join("|");
  for (const [key, phrase] of Object.entries(catalogue[language])) {
    if (typeof phrase !== "string" || !phrase.trim() || placeholders(key) !== placeholders(phrase))
      throw Error("Invalid translation or placeholder.");
  }
  const date = { year: "numeric", month: "2-digit", day: "2-digit" };
  const dateLocale = locale === "en-US" ? "en-US" : "en-GB";
  const time = new Intl.DateTimeFormat(dateLocale, {
    ...date,
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
    timeZoneName: "shortOffset",
  });
  calendar = new Intl.DateTimeFormat(dateLocale, { ...date, timeZone: "UTC" });
  instant = time;
  numbers = new Intl.NumberFormat(locale, { maximumSignificantDigits: 17 });
  words = catalogue[language];
  activeLanguage = language;
  if (globalThis.document) document.documentElement.lang = locale;
}
export function t(key, values = {}) {
  const phrase = Object.hasOwn(words, key) ? words[key] : key;
  return phrase.replace(/\{(\w+)\}/g, (_, name) => {
    if (!Object.hasOwn(values, name)) throw Error("Missing label value.");
    return String(values[name]);
  });
}
export function formatValue(field, value, currency) {
  if (value == null) return "—";
  if (field.type === "enum" && field.optionLabels && Object.hasOwn(field.optionLabels, value))
    return field.optionLabels[value].trim();
  if (field.type === "boolean") return value ? t("Yes") : t("No");
  if (["timestamp", "dateOnly"].includes(field.type)) {
    const timestamp = new Date(value);
    if (!Number.isFinite(timestamp.valueOf())) return value;
    return field.type === "dateOnly" ? calendar.format(timestamp) : instant.format(timestamp);
  }
  let amount;
  if (typeof value === "number") amount = numbers.format(value);
  else if (["decimal", "percentage"].includes(field.type) && /^-?\d+(?:\.\d+)?$/.test(value)) {
    // Group the integer only. Decimal strings can exceed JS number precision.
    const [whole, fraction] = value.replace(/^-/, "").split(".");
    amount =
      (value.startsWith("-") ? "-" : "") +
      BigInt(whole).toLocaleString(numbers.resolvedOptions().locale) +
      (fraction ? "." + fraction : "");
  } else return value;
  return currency ? currency + " " + amount : amount;
}

// Each language gets its own presentation copy. Never overwrite a route,
// choice value, submitted field name or the original service manifest.
export function localizeRegisters(registers, { titles = {}, options = {} }) {
  const map = (value) => value && typeof value === "object" && !Array.isArray(value);
  const distinct = (keys, labels) => {
    if (!map(labels) || Object.keys(labels).some((k) => !keys.includes(k))) throw Error("Unknown label.");
    const seen = new Set();
    for (const key of keys) {
      const text = Object.hasOwn(labels, key) ? labels[key] : key;
      if (
        typeof text !== "string" ||
        !text.trim() ||
        (Object.hasOwn(labels, key) && text.length > 80) ||
        seen.has(text.trim().toLowerCase())
      )
        throw Error("Invalid label.");
      seen.add(text.trim().toLowerCase());
    }
  };
  distinct(
    registers.map((m) => m.name),
    titles,
  );
  if (!map(options)) throw Error("Invalid options.");
  const pending = new Set(Object.keys(options));
  const result = registers.map((m) => ({
    ...m,
    title: Object.hasOwn(titles, m.name) ? titles[m.name].trim() : m.name,
    fields: m.fields.map((field) => {
      const path = m.name + "." + field.name;
      if (field.type !== "enum" || !pending.delete(path)) return field;
      distinct(field.values, options[path]);
      return { ...field, optionLabels: options[path] };
    }),
  }));
  if (pending.size) throw Error("Unknown option field.");
  return result;
}
