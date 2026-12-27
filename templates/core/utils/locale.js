// Service-owned labels. Interpolate simple placeholders only, never code.
const packs = { sw: require("./locales/sw.json"), en: require("./locales/en.json") };
const check = (ok) => {
  if (!ok) throw Error("Invalid localisation settings or value.");
};
const labelKey = /^[a-zA-Z][a-zA-Z0-9_]*(\.[a-zA-Z][a-zA-Z0-9_]*)+$/;
const plain = (value) =>
  value !== null &&
  typeof value === "object" &&
  [null, Object.prototype].includes(Object.getPrototypeOf(value));
function slots(text) {
  const pattern = /\{\{\.[a-zA-Z][a-zA-Z0-9_]*\}\}/g;
  check(
    typeof text === "string" &&
      text.trim() &&
      Buffer.byteLength(text) <= 4096 &&
      !/[{}]/.test(text.replace(pattern, "")),
  );
  return (text.match(pattern) || []).sort().join(",");
}
function locale(language, country, timeZone, extra = {}) {
  check(
    Object.hasOwn(packs, language) &&
      ["US", "GB", "TZ"].includes(country) &&
      typeof timeZone === "string" &&
      timeZone.length > 0,
  );
  const dateFormat = new Intl.DateTimeFormat(country === "US" ? "en-US" : "en-GB", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    timeZone,
  });
  const format = new Intl.NumberFormat(language + "-" + country);
  const messages = { ...packs[language], ...extra };
  function text(key, values = {}) {
    check(Object.hasOwn(messages, key) && typeof messages[key] === "string" && messages[key].trim());
    return messages[key].replace(/\{\{\.(\w+)\}\}/g, (_, field) => {
      check(Object.hasOwn(values, field) && typeof values[field] === "string");
      return values[field];
    });
  }
  return {
    text,
    withCatalogue(data) {
      check(
        plain(data) &&
          Object.keys(data).length === 2 &&
          Object.hasOwn(data, "en") &&
          Object.hasOwn(data, "sw") &&
          plain(data.en) &&
          plain(data.sw),
      );
      const keys = Object.keys(data.en);
      check(keys.length && keys.length <= 1000 && keys.length === Object.keys(data.sw).length);
      for (const key of keys) {
        check(
          key.length <= 128 &&
            labelKey.test(key) &&
            !Object.hasOwn(messages, key) &&
            Object.hasOwn(data.sw, key) &&
            slots(data.en[key]) === slots(data.sw[key]),
        );
      }
      return locale(language, country, timeZone, { ...messages, ...data[language] });
    },
    labels(keys, values = {}) {
      check(Array.isArray(keys) && keys.length && keys.length <= 250 && new Set(keys).size === keys.length);
      return Object.fromEntries(
        keys.map((key) => {
          check(typeof key === "string" && labelKey.test(key));
          return [key, text(key, values)];
        }),
      );
    },
    year(value, firstMonth = 1) {
      check(
        value instanceof Date &&
          Number.isFinite(value.valueOf()) &&
          Number.isInteger(firstMonth) &&
          firstMonth >= 1 &&
          firstMonth <= 12,
      );
      const parts = Object.fromEntries(dateFormat.formatToParts(value).map((part) => [part.type, part.value]));
      return Number(parts.year) - (Number(parts.month) < firstMonth ? 1 : 0);
    },
    number(value) {
      check(typeof value === "bigint" || Number.isSafeInteger(value));
      return format.format(value);
    },
    date(value) {
      check(value instanceof Date && Number.isFinite(value.valueOf()));
      return dateFormat.format(value);
    },
    money(value, currency, scale) {
      check(
        typeof currency === "string" &&
          /^[A-Z]{3}$/.test(currency) &&
          Number.isInteger(scale) &&
          scale >= 0 &&
          scale <= 18,
      );
      check(typeof value === "bigint" || Number.isSafeInteger(value));
      const units = BigInt(value);
      const raw = (units < 0n ? -units : units).toString().padStart(scale + 1, "0");
      const end = raw.length - scale;
      return (
        currency +
        " " +
        (units < 0n ? "-" : "") +
        format.format(BigInt(raw.slice(0, end))) +
        (scale ? "." + raw.slice(end) : "")
      );
    },
  };
}
module.exports = { locale };
