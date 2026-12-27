// Compare scoped follow-ups without changing the original result or counting
// an interrupted exchange as an editor success.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { observeRun, readRun, namedResult } = require("./behavior-current.cjs");

function operations(text) {
  const [header, ...lines] = text.trimEnd().split("\n");
  assert.equal(
    header,
    "route\taction\tdeclared effect\tHTTP 2xx\t2xx with editor frame\tHTTP 4xx or 5xx\tunknown or interrupted\tall requests\tstatuses",
  );
  const rows = new Map();
  for (const line of lines) {
    const cells = line.split("\t");
    assert.equal(cells.length, 9);
    const [route, action, effect] = cells;
    const key = cells.slice(0, 3).join("\t");
    assert.ok(
      route && action && effect && !rows.has(key),
      "Missing or repeated operation",
    );
    const counts = cells.slice(3, 8).map((x) => {
      assert.match(x, /^(0|[1-9]\d*)$/);
      assert(Number.isSafeInteger(Number(x)));
      return Number(x);
    });
    const [success, editor, errors, unknown, total] = counts;
    assert.ok(editor <= success);
    const observed = [0, 0, 0, 0];
    if (cells[8] !== "—")
      for (const term of cells[8].split("; ")) {
        const m = /^(\d{3}|interrupted|unknown) × ([1-9]\d*)$/.exec(term);
        assert.ok(m, "Invalid status totals");
        const [, code, n] = m;
        observed[3] += Number(n);
        if (code === "interrupted" || code === "unknown")
          observed[2] += Number(n);
        else if (+code >= 200 && +code < 300) observed[0] += Number(n);
        else if (+code >= 400 && +code < 600) observed[1] += Number(n);
        else assert.fail("Unexpected HTTP status");
      }
    assert.deepEqual(observed, [success, errors, unknown, total]);
    rows.set(key, { route, action, effect, editor, errors, unknown });
  }
  assert.ok(rows.size);
  return rows;
}

function compareOutcomes(first, next) {
  const baseline = operations(first),
    later = operations(next);
  assert.deepEqual(
    [...later.keys()].sort(),
    [...baseline.keys()].sort(),
    "Different operation catalogues",
  );
  const changes = [];
  for (const [key, row] of baseline) {
    if (row.editor) continue;
    const current = later.get(key);
    changes.push({
      route: row.route,
      action: row.action,
      effect: row.effect,
      original: row.editor,
      later: current.editor,
      rejected: current.errors,
      interrupted: current.unknown,
    });
  }
  return changes;
}

function verifyRepeat(title, initial, repeat) {
  assert.equal(initial.exit, 1);
  assert.equal(repeat.exit, 0);
  const failed = namedResult(initial.log, title),
    passed = namedResult(repeat.log, title);
  assert.equal(failed.outcome, "failed");
  assert.equal(passed.outcome, "passed");
  return [failed.lines[0], passed.lines[0]];
}

// Match all the failures from an original worker to named results on the
// same frozen input. Keep both exits and digests. This is diagnostic only,
// never a replacement for the release check or historical test ledger.
function repeatTable(root, pairs) {
  const [, tree] = fs
    .readFileSync(path.join(root, "tree"), "utf8")
    .trimEnd()
    .split("\n");
  assert.match(tree, /^[1-9]\d* [0-9a-f]{64}$/);
  const rows = [
    "initial worker\tworker failures\tworker cancellations\tinitial exit\tinitial SHA-256\tline\trepeat worker\trepeat exit\trepeat SHA-256\tline\ttitle",
  ];
  for (const pair of pairs) {
    const [a, b, ...rest] = pair.split("=");
    assert.ok(a && b && a !== b && !rest.length);
    const first = observeRun(root, a, tree),
      later = readRun(root, b, tree);
    const log = first.log
      .replace(/\x1b\[[0-9;]*[a-zA-Z]/g, "")
      .split("✖ failing tests:")[0];
    const names = [
      ...log.matchAll(/^✖ ([^\r\n\t]+?) \(\d+(?:\.\d+)?ms\)$/gm),
    ].map((m) => m[1]);
    const failed = Number(log.match(/^ℹ fail (\d+)$/m)?.[1]);
    const cancelled = Number(log.match(/^ℹ cancelled (\d+)$/m)?.[1]);
    // The spec reporter uses the same cross for failures and cancellations.
    assert.ok(
      names.length && names.length === failed + cancelled,
      "Unmatched non-passing results",
    );
    for (const title of names) {
      const [x, y] = verifyRepeat(title, first, later);
      rows.push(
        [
          a,
          failed,
          cancelled,
          first.exit,
          first.digest,
          x,
          b,
          later.exit,
          later.digest,
          y,
          title,
        ].join("\t"),
      );
    }
  }
  return rows.join("\n") + "\n";
}

if (require.main === module && process.argv[2] === "--repeats") {
  assert.ok(
    process.argv.length >= 5,
    "Supply frozen run root and original=repeat pairs",
  );
  process.stdout.write(repeatTable(process.argv[3], process.argv.slice(4)));
} else if (require.main === module) {
  const paths = process.argv.slice(2);
  assert.equal(
    paths.length,
    2,
    "Supply original and follow-up outcomes.tsv paths",
  );
  const gaps = compareOutcomes(...paths.map((p) => fs.readFileSync(p, "utf8")));
  console.log(
    "route\taction\teffect\toriginal editor 2xx\tlater editor 2xx\tlater errors\tlater interrupted",
  );
  for (const r of gaps) console.log(Object.values(r).join("\t"));
  if (gaps.some((r) => !r.later)) process.exitCode = 1;
}
module.exports = { compareOutcomes, verifyRepeat, repeatTable };
