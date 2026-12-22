import { z } from "zod";

// This closed schema is shared by the plugin and collector. Free-form values
// (provider errors, custom model IDs, paths, prompts) never cross this boundary.
export const tasks = {
  code: "Код",
  design: "Архитектура",
  pr: "Ревью PR",
  research: "Исследование",
  selection: "Выбор решения",
  other: "Другое",
};
export const outcomes = {
  pending: "В работе",
  done: "Завершено",
  skipped: "Пропуск",
  failed: "Ошибка",
};
export const reasons = {
  score: "По баллам",
  forced: "По запросу",
  refused: "Без ревью",
  routine: "Служебная реплика",
  repeat: "Повтор",
  diff: "Нет diff",
  sources: "Нет источников",
  secret: "Возможный секрет",
  provider: "Нет подходящего провайдера",
  unavailable: "Модель недоступна",
  launch: "Сбой запуска",
  interrupted: "Прервано",
  noResult: "Нет результата",
  reviewError: "Сбой проверки",
  timeout: "Истекло время ожидания",
  context: "Нет контекста",
  enabled: "Включено",
  disabled: "Отключено",
  configured: "Изменены настройки",
};
export const ratings = {
  useful: "Полезно",
  unhelpful: "Не помогло",
  incorrect: "Ошибка модели",
};
const family = z.enum([
  "GPT",
  "Claude Sonnet",
  "Claude Opus",
  "Claude Fable",
  "Claude",
  "Grok",
  "Gemini",
  "other",
]);
export function familyOf(model: string): z.infer<typeof family> {
  const m = model.toLowerCase().split("/").pop() ?? "";
  if (/^gpt[-\d]/.test(m)) return "GPT";
  if (m.startsWith("claude-sonnet")) return "Claude Sonnet";
  if (m.startsWith("claude-opus")) return "Claude Opus";
  if (m.startsWith("claude-fable")) return "Claude Fable";
  if (m.startsWith("claude")) return "Claude";
  if (m.startsWith("grok")) return "Grok";
  if (m.startsWith("gemini")) return "Gemini";
  return "other";
}
const count = z.number().int().min(0).max(1_000_000_000);
export const tokenSchema = z
  .object({
    totalTokens: count,
    inputTokens: count,
    outputTokens: count,
    cachedInputTokens: count,
  })
  .strict();
const event = z
  .object({
    day: z.iso.date(),
    task: z.enum(Object.keys(tasks) as (keyof typeof tasks)[]),
    outcome: z.enum(["done", "failed", "skipped", "settings"]),
    reason: z.enum(Object.keys(reasons) as (keyof typeof reasons)[]),
    main: family,
    review: family,
    mode: z.enum(["smart", "custom"]),
    score: z.number().int().min(0).max(50).nullable(),
    threshold: z.number().int().min(1).max(35),
    rating: z.enum(["useful", "unhelpful", "incorrect"]).nullable(),
    seconds: count.nullable(),
    estimate: z
      .object({ input: count.nullable(), output: count.nullable() })
      .strict()
      .nullable(),
    usage: tokenSchema.nullable(),
  })
  .strict();
export const packetSchema = z
  .object({ version: z.literal("0.4.0"), events: z.array(event).max(100) })
  .strict();
export type Metric = z.infer<typeof event>;
export type Entry = Omit<
  Metric,
  "main" | "review" | "outcome" | "day" | "seconds"
> & {
  main: string;
  review: string;
  outcome: Metric["outcome"] | "pending";
  at: number;
  ms: number | null;
  id: string;
  child: string | null;
  seq: number | null;
  detail: string;
  trace: string | null;
};
export function packet(rows: Entry[]) {
  return packetSchema.parse({
    version: "0.4.0",
    events: rows
      .filter((r) => r.outcome !== "pending")
      .map((r) => ({
        day: new Date(r.at).toISOString().slice(0, 10),
        task: r.task,
        outcome: r.outcome,
        reason: r.reason,
        main: familyOf(r.main),
        review: familyOf(r.review),
        mode: r.mode,
        score: r.score,
        threshold: r.threshold,
        rating: r.rating,
        seconds: r.ms === null ? null : Math.round(r.ms / 1000),
        usage: r.usage,
        estimate: r.estimate,
      })),
  });
}
export function approximate(e: Metric["estimate"]) {
  return e && e.input !== null && e.output !== null ? e.input + e.output : null;
}
export function summarize(
  rows: Pick<Entry, "outcome" | "usage" | "rating" | "estimate">[],
) {
  const done = rows.filter((r) => r.outcome === "done");
  const measured = rows.filter((r) => r.usage !== null);
  const fallback = rows.filter(
    (r) => !r.usage && approximate(r.estimate) !== null,
  );
  return {
    estimated: fallback.length
      ? fallback.reduce((n, r) => n + approximate(r.estimate)!, 0)
      : null,
    done: done.length,
    failed: rows.filter((r) => r.outcome === "failed").length,
    skipped: rows.filter((r) => r.outcome === "skipped").length,
    rated: done.filter((r) => r.rating).length,
    useful: done.filter((r) => r.rating === "useful").length,
    measured: measured.length,
    tokens: measured.length
      ? measured.reduce((n, r) => n + (r.usage?.totalTokens ?? 0), 0)
      : null,
  };
}
