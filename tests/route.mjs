import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { corpus } from "../scenarios/corpus.ts";
import { drift, evaluate, formatReport } from "../scenarios/route.ts";

test("Smart baseline covers every planned scenario without a provider", () => {
  const categories = [
    "Разработка и QA",
    "UI/UX",
    "Аналитика",
    "Маркетинг",
    "Продажи",
    "Исследование",
    "Выбор решения",
  ];
  assert.deepEqual(
    [...new Set(corpus.map((item) => item.category))],
    categories,
  );
  for (const category of categories) {
    assert.deepEqual(
      corpus
        .filter((item) => item.category === category)
        .map((item) => item.variant)
        .sort(),
      ["defect", "gap", "sound"],
    );
  }
  for (const item of corpus) {
    for (const key of ["goal", "constraints", "materials", "refute"])
      assert.ok(item[key].trim(), item.id + " " + key);
  }
  const rows = evaluate();
  assert.equal(rows.length, corpus.length);
  const byId = new Map(rows.map((row) => [row.id, row]));
  assert.equal(byId.get("qa-icon-rename").actual, "skip");
  assert.equal(byId.get("qa-icon-rename").kind, "match");
  assert.equal(byId.get("qa-migration-replay").actual, "run");
  assert.ok(byId.get("qa-migration-replay").briefTokens > 0);
  assert.equal(byId.get("research-no-excerpt").actual, "skip");
  assert.match(byId.get("research-no-excerpt").reason, /Источники не проверены/);
  assert.equal(byId.get("research-no-excerpt").kind, "match");
  const report = formatReport(rows);
  const listed = report.split("Расхождения\n")[1] ?? "";
  const misses = rows.filter((row) => row.kind !== "match");
  for (const row of misses) assert.match(listed, new RegExp(row.id));
  assert.match(report, /К провайдерам и рабочей базе обращений нет/);
  assert.equal((listed.match(/^ {2}\S/gmu) ?? []).length, misses.length);
  const hits = rows.filter(
    (row) => row.expected === "run" && row.actual === "run",
  );
  const missed = rows.filter((row) => row.kind === "missed");
  const falseLaunches = rows.filter(
    (row) => row.expected === "skip" && row.actual === "run",
  );
  const quietSkips = rows.filter(
    (row) => row.expected === "skip" && row.actual === "skip",
  );
  assert.equal(hits.length, 3);
  assert.equal(missed.length, 4);
  assert.equal(falseLaunches.length, 1);
  assert.equal(falseLaunches[0].id, "qa-no-revision");
  assert.equal(
    hits.length + missed.length + falseLaunches.length + quietSkips.length,
    21,
  );
  assert.match(report, /попадания 3 из 7/);
  assert.match(report, /ложные запуски: 1/);
  const lock = JSON.parse(
    readFileSync(new URL("../scenarios/baseline.json", import.meta.url), "utf8"),
  );
  assert.deepEqual(drift(rows, lock), []);
});

test("route exits 1 when one successful case no longer matches the baseline", () => {
  const node = process.execPath;
  const script = ["--experimental-strip-types", "scenarios/route.ts"];
  const ok = spawnSync(node, script, { encoding: "utf8" });
  assert.equal(ok.status, 0, ok.stderr);
  const lock = JSON.parse(readFileSync("scenarios/baseline.json", "utf8"));
  lock["qa-icon-rename"] = "run";
  const file = join(mkdtempSync(join(tmpdir(), "route-")), "baseline.json");
  writeFileSync(file, JSON.stringify(lock));
  const bad = spawnSync(node, [...script, "--baseline", file], {
    encoding: "utf8",
  });
  assert.equal(bad.status, 1);
  assert.match(bad.stdout, /qa-icon-rename/);
});
