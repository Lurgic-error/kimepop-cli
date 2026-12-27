// File contents never leave this browser. Replacing an input or closing the
// review terminates its worker, even while decoding a large reference.
import { apiDiffLimit, compareOpenAPI, validateOpenAPI } from "./api-diff.mjs";

async function read(source) {
  if (typeof source === "string") return source;
  if (source.size > apiDiffLimit) throw Error("Choose a JSON file up to 8 MiB.");
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(await source.arrayBuffer());
  } catch {
    throw Error("Choose a readable UTF-8 JSON file.");
  }
}

self.onmessage = async ({ data }) => {
  const contents = [];
  for (const [index, source] of data.entries()) {
    if (!source) continue;
    try {
      const text = await read(source);
      validateOpenAPI(text);
      contents[index] = text;
    } catch (error) {
      self.postMessage({ index, issue: error.message });
      return;
    }
  }
  try {
    self.postMessage({ changes: contents[0] && contents[1] ? compareOpenAPI(...contents) : null });
  } catch {
    self.postMessage({ issue: "These contracts could not be compared. Check both documents." });
  }
};
