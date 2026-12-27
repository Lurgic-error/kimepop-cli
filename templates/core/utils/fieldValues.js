// ISO codes accepted by Go's language.ParseRegion and currency.ParseISO.
const countries = new Set("AC AD AE AF AG AI AL AM AN AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BU BV BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CP CQ CR CS CT CU CV CW CX CY CZ DD DE DG DJ DK DM DO DY DZ EA EC EE EG EH ER ES ET EZ FI FJ FK FM FO FQ FR FX GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU HV IC ID IE IL IM IN IO IQ IR IS IT JE JM JO JP JT KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MI MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NH NI NL NO NP NQ NR NT NU NZ OM PA PC PE PF PG PH PK PL PM PN PR PS PT PU PW PY PZ QA RE RH RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SU SV SX SY SZ TA TC TD TF TG TH TJ TK TL TM TN TO TP TR TT TV TW TZ UA UG UK UM UN US UY UZ VA VC VD VE VG VI VN VU WF WK WS YD YE YT YU ZA ZM ZR ZW".split(" "));
const currencies = new Set("ADP AED AFA AFN ALK ALL AMD ANG AOA AOK AON AOR ARA ARL ARM ARP ARS ATS AUD AWG AZM AZN BAD BAM BAN BBD BDT BEC BEF BEL BGL BGM BGN BGO BHD BIF BMD BND BOB BOL BOP BOV BRB BRC BRE BRL BRN BRR BRZ BSD BTN BUK BWP BYB BYN BYR BZD CAD CDF CHE CHF CHW CLE CLF CLP CNH CNX CNY COP COU CRC CSD CSK CUC CUP CVE CYP CZK DDM DEM DJF DKK DOP DZD ECS ECV EEK EGP ERN ESA ESB ESP ETB EUR FIM FJD FKP FRF GBP GEK GEL GHC GHS GIP GMD GNF GNS GQE GRD GTQ GWE GWP GYD HKD HNL HRD HRK HTG HUF IDR IEP ILP ILR ILS INR IQD IRR ISJ ISK ITL JMD JOD JPY KES KGS KHR KMF KPW KRH KRO KRW KWD KYD KZT LAK LBP LKR LRD LSL LTL LTT LUC LUF LUL LVL LVR LYD MAD MAF MCF MDC MDL MGA MGF MKD MKN MLF MMK MNT MOP MRO MTL MTP MUR MVP MVR MWK MXN MXP MXV MYR MZE MZM MZN NAD NGN NIC NIO NLG NOK NPR NZD OMR PAB PEI PEN PES PGK PHP PKR PLN PLZ PTE PYG QAR RHD ROL RON RSD RUB RUR RWF SAR SBD SCR SDD SDG SDP SEK SGD SHP SIT SKK SLL SOS SRD SRG SSP STD STN SUR SVC SYP SZL THB TJR TJS TMM TMT TND TOP TPE TRL TRY TTD TWD TZS UAH UAK UGS UGX USD USN USS UYI UYP UYU UZS VEB VEF VND VNN VUV WST XAF XAG XAU XBA XBB XBC XBD XCD XDR XEU XFO XFU XOF XPD XPF XPT XRE XSU XTS XUA YDD YER YUD YUM YUN YUR ZAL ZAR ZMK ZMW ZRN ZRZ ZWD ZWL ZWR".split(" "));

const formats = {
  bigInteger: /^(0|-?[1-9][0-9]{0,999})$/,
  uuid: /^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i,
  ulid: /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/,
  phone: /^\+[1-9]\d{6,14}$/,
  timeOnly: /^(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d$/,
};
const record = v => !!v && typeof v === "object" && !Array.isArray(v);
const text = v => typeof v === "string" && v.trim().length > 0;
const pair = v => record(v) && Object.keys(v).length === 2;

function dateOnly(s) {
  if (typeof s !== "string" || !/^\d{4}-\d\d-\d\d$/.test(s)) return false;
  const date = new Date(s);
  return Number.isFinite(date.valueOf()) && date.toISOString().slice(0, 10) === s;
}

function decimalPattern({ precision, scale }) {
  return "^-?(0|[1-9][0-9]{0," + (precision - scale - 1) + "})" +
    (scale ? "\\.[0-9]{" + scale + "}" : "") + "$";
}
function exact(s, field) {
  if (typeof s !== "string" || s.length > field.precision + 2 ||
      !new RegExp(decimalPattern(field)).test(s) || /^-0(?:\.0+)?$/.test(s)) return false;
  const scaled = value => BigInt(value.replace(".", ""));
  const n = scaled(s);
  return (field.type !== "percentage" || (n >= 0n && n <= 100n * 10n ** BigInt(field.scale))) &&
    (field.minExact == null || n >= scaled(field.minExact)) &&
    (field.maxExact == null || n <= scaled(field.maxExact));
}

// Parse Go duration components without rounding nanoseconds through Number.
function duration(s) {
  if (typeof s !== "string" || !s.length || s.length > 1024) return false;
  const units = { ns: 1n, us: 1000n, "µs": 1000n, "μs": 1000n, ms: 1000000n,
    s: 1000000000n, m: 60000000000n, h: 3600000000000n };
  const parts = /(\d+(?:\.\d*)?|\.\d+)(ns|us|µs|μs|ms|s|m|h)/gy;
  const value = s.replace(/^[+-]/, "");
  if (value === "0") return true;
  if (!value) return false;
  let total = 0n;
  while (parts.lastIndex < value.length) {
    const match = parts.exec(value);
    if (!match) return false;
    const [whole, fraction = ""] = match[1].split(".");
    total += BigInt(whole + fraction) * units[match[2]] / (10n ** BigInt(fraction.length));
  }
  return total <= (s.startsWith("-") ? 2n ** 63n : 2n ** 63n - 1n);
}

function richText(s) {
  if (typeof s !== "string") return false;
  const stack = [];
  for (const part of s.split("<").slice(1)) {
    const tag = /^(\/?)(p|strong|em|ul|ol|li|code|blockquote|br)>/.exec(part);
    if (!tag) return false;
    if (tag[1]) {
      if (stack.pop() !== tag[2]) return false;
    } else if (tag[2] !== "br" && stack.push(tag[2]) > 32) return false;
  }
  return stack.length === 0;
}

const coordinate = (n, max) => Number.isFinite(n) && Math.abs(n) <= max;
const point = p => Array.isArray(p) && p.length === 2 && coordinate(p[0], 180) && coordinate(p[1], 90);
const line = a => Array.isArray(a) && a.length >= 2 && a.every(point);
function geometry(v) {
  if (!pair(v)) return false;
  const a = v.coordinates;
  if (v.type === "Point") return point(a);
  if (v.type === "LineString") return line(a);
  return v.type === "Polygon" && Array.isArray(a) && a.length > 0 &&
    a.every(r => line(r) && r.length >= 4 && r[0].every((x, i) => r.at(-1)[i] === x));
}

function valid(field, v) {
  const { type } = field;
  if (Object.hasOwn(formats, type)) return typeof v === "string" && formats[type].test(v);
  const currency = code => currencies.has(code) && (!field.currencies?.length || field.currencies.includes(code));
  switch (type) {
    case "decimal": case "percentage": return exact(v, field);
    case "currency": return currency(v);
    case "money": return pair(v) && currency(v.currency) && exact(v.amount, field);
    case "quantity": return pair(v) && text(v.unit) && Buffer.byteLength(v.unit) <= 32 &&
      (!field.units?.length || field.units.includes(v.unit)) && exact(v.value, field);
    case "country": return countries.has(v);
    case "dateOnly": return dateOnly(v);
    case "dateRange": return pair(v) && dateOnly(v.start) && dateOnly(v.end) && v.start <= v.end;
    case "timestamp": return typeof v === "string" && v.length <= 35 && dateOnly(v.slice(0, 10)) &&
      formats.timeOnly.test(v.slice(11, 19)) && /^.{10}T.{8}(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(v) && Number.isFinite(Date.parse(v));
    case "duration": return duration(v);
    case "url":
      if (!text(v) || !/^https?:\/\/[^/?#]+/i.test(v) || /[\s\\]/.test(v) || v.split("/")[2].includes("@")) return false;
      try { return !!new URL(v).hostname; } catch { return false; }
    case "address": return record(v) && countries.has(v.country) && text(v.city) && text(v.line1) &&
      Object.entries(v).every(([k, value]) => ["line1","line2","city","region","postalCode","country"].includes(k) && text(value));
    case "coordinates": return pair(v) && coordinate(v.latitude, 90) && coordinate(v.longitude, 180);
    case "localizedText":
      if (!record(v) || !Object.keys(v).length) return false;
      try { return Object.entries(v).every(([k, value]) => text(value) && Intl.getCanonicalLocales(k)[0] === k); }
      catch { return false; }
    case "geometry": return geometry(v);
    case "richText": return richText(v);
    case "file": case "image": return text(v);
    case "document": return pair(v) && text(v.fileId) && typeof v.sha256 === "string" && /^[a-f0-9]{64}$/.test(v.sha256);
    case "polymorphicRef": return pair(v) && field.targets.includes(v.module) && text(v.id);
    case "sequence": return text(v);
    case "secret": return typeof v === "string" && Buffer.byteLength(v) >= 12 && Buffer.byteLength(v) <= 1024;
    case "encrypted": return typeof v === "string" && v.length > 0;
    default: return false;
  }
}

module.exports = { valid, decimalPattern, formats };
