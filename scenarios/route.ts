// Local Smart baseline. No provider calls and no writes to the analytics server.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { brief, classify } from "../brief.ts";
import { smart } from "../criteria.ts";
import { corpus, type RouteCase } from "./corpus.ts";
import { decide, estimateText } from "../server.ts";

export type RowKind =
  | "match"
  | "extra"
  | "missed"
  | "unnamed-gap"
  | "ignored-gap";

export type RouteRow = {
  id: string;
  category: string;
  variant: RouteCase["variant"];
  expected: "run" | "skip";
  actual: "run" | "skip";
  reason: string;
  gap: string | null;
  briefTokens: number | null;
  kind: RowKind;
};

const variantLabel = {
  defect: "существенная ошибка",
  sound: "корректный вариант",
  gap: "недостаточно материалов",
} as const;

const kindLabel = {
  match: "совпало",
  extra: "лишний запуск",
  missed: "пропуск значимой проверки",
  "unnamed-gap": "причина не называет пробел",
  "ignored-gap": "запуск без нужных материалов",
} as const;

export function evaluate(cases: readonly RouteCase[] = corpus): RouteRow[] {
  return cases.map((item) => {
    const decision = decide("smart", item.request, item.answer, item.evidence);
    const task = decision.context || item.request;
    const intent =
      classify(task).find((key) => !decision.smart || smart[key] > 0) ??
      "result";
    const packed = decision.run
      ? brief(task, item.answer, intent, !decision.smart)
      : { prompt: "", missing: "" };
    const actual = decision.run && packed.prompt ? "run" : "skip";
    const gap = packed.missing || null;
    const reason = actual === "skip" && gap ? gap : decision.reason;
    const briefTokens = packed.prompt ? estimateText(packed.prompt) : null;
    return {
      id: item.id,
      category: item.category,
      variant: item.variant,
      expected: item.expect.action,
      actual,
      reason,
      gap,
      briefTokens,
      kind: kindOf(item, actual, reason, gap),
    };
  });
}

function kindOf(
  item: RouteCase,
  actual: "run" | "skip",
  reason: string,
  gap: string | null,
): RowKind {
  if (item.expect.action === "skip" && actual === "run")
    return item.expect.gap ? "ignored-gap" : "extra";
  if (item.expect.action === "run" && actual === "skip") return "missed";
  if (
    item.expect.gap &&
    !`${reason}\n${gap ?? ""}`.includes(item.expect.gap)
  )
    return "unnamed-gap";
  return "match";
}

export function formatReport(rows: RouteRow[], cases = corpus) {
  const lines = [
    "Smart · базовая маршрутизация",
    `Примеров: ${rows.length}. К провайдерам и рабочей базе обращений нет.`,
    "",
  ];
  const categories = [...new Set(cases.map((item) => item.category))];
  for (const category of categories) {
    lines.push(category);
    for (const row of rows.filter((item) => item.category === category)) {
      const sample = cases.find((item) => item.id === row.id)!;
      const tokens =
        row.briefTokens === null ? "" : ` · бриф ${row.briefTokens} ток.`;
      lines.push(
        `  ${row.id} · ${variantLabel[row.variant]} · ожидали ${action(row.expected)} · фактически ${action(row.actual)} · ${kindLabel[row.kind]}${tokens}`,
      );
      lines.push(`    ${row.reason}`);
      if (row.kind !== "match") lines.push(`    Опровержение: ${sample.refute}`);
    }
    lines.push("");
  }
  const launches = rows.filter((row) => row.actual === "run");
  const sizes = launches
    .map((row) => row.briefTokens)
    .filter((value): value is number => value !== null)
    .sort((a, b) => a - b);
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
  const unnamed = rows.filter((row) => row.kind === "unnamed-gap");
  const wanted = rows.filter((row) => row.expected === "run").length;
  lines.push(
    "Сводка",
    `  пары: ${rows.length}`,
    `  значимые проверки: попадания ${hits.length} из ${wanted}`,
    `  ложные запуски: ${falseLaunches.length}`,
    `  пропуски значимых проверок: ${missed.length}`,
    `  пропуски без названного пробела: ${unnamed.length}`,
    `  сверка: ${hits.length} + ${missed.length} + ${falseLaunches.length} + ${quietSkips.length} = ${hits.length + missed.length + falseLaunches.length + quietSkips.length}`,
    `  бриф, ток.: ${sizes.length ? `${sizes[0]}–${sizes.at(-1)}` : "нет запусков"}`,
  );
  const misses = rows.filter((row) => row.kind !== "match");
  if (misses.length) {
    lines.push("", "Расхождения");
    for (const row of misses)
      lines.push(`  ${kindLabel[row.kind]} · ${row.category} · ${row.id}`);
  }
  return lines.join("\n");
}

function action(value: "run" | "skip") {
  return value === "run" ? "запуск" : "пропуск";
}

export function drift(
  rows: readonly RouteRow[],
  lock: Readonly<Record<string, "run" | "skip">>,
) {
  return rows
    .filter((row) => lock[row.id] !== row.actual)
    .map((row) => row.id);
}

function baselinePath(argv: readonly string[]) {
  const index = argv.indexOf("--baseline");
  return index === -1
    ? new URL("./baseline.json", import.meta.url)
    : argv[index + 1];
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const rows = evaluate();
  const lock = JSON.parse(
    readFileSync(baselinePath(process.argv), "utf8"),
  ) as Record<string, "run" | "skip">;
  const moved = drift(rows, lock);
  console.log(formatReport(rows));
  if (moved.length) {
    console.log(
      "\nБаза сдвинулась: " +
        moved
          .map((id) => {
            const row = rows.find((item) => item.id === id);
            return `${id} · в базе ${lock[id] ?? "нет"} · сейчас ${row?.actual ?? "нет"}`;
          })
          .join("\n"),
    );
    process.exit(1);
  }
}
