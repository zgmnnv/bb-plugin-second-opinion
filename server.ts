import { createHash } from "node:crypto";
import { defineRpcContract, type BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";

import {
  smart,
  weights,
  bounds,
  flags,
  settingsKey,
  type Criteria,
} from "./criteria.ts";
import {
  brief,
  compareRequest,
  containsCredential,
  choosing,
  classify,
  clip,
  explicitReview,
  instructions,
  reviewTitle,
  withoutReviewCommand,
} from "./brief.ts";
import {
  journal,
  actions,
  type HistoryView,
  type RecordInput,
} from "./journal.ts";
import { reasons, tokenSchema } from "./metrics.ts";
import { countTokens } from "gpt-tokenizer/encoding/o200k_base";
export function estimateText(text: string) {
  if (!text || text.length > 100_000) return null;
  try {
    return countTokens(text, { disallowedSpecial: new Set<string>() });
  } catch {
    return null;
  }
}
const policy = z.enum(["smart", "custom"]);
const criteria = z
  .object({
    ...Object.fromEntries(
      Object.keys(weights).map((key) => [key, z.number().int().min(0).max(5)]),
    ),
    ...Object.fromEntries(
      Object.entries(bounds).map(([key, [, min, max]]) => [
        key,
        z.number().int().min(min).max(max),
      ]),
    ),
    ...Object.fromEntries(Object.keys(flags).map((key) => [key, z.boolean()])),
  })
  .strict() as unknown as z.ZodType<Criteria>;
const choice = z.object({
  providerId: z.string().min(1),
  model: z.string().min(1),
  reasoningLevel: z.string().min(1).optional(),
  mode: policy.optional(),
  custom: criteria.optional(),
  auto: z.boolean().optional(),
});
type Choice = z.infer<typeof choice>;
const target = z.object({ threadId: z.string().min(1) });

type Mode = z.infer<typeof policy>;
type Run = {
  input?: number | null;
  seq?: number;
  id: string;
  digest: string;
  model: string;
  reason: string;
};
const usage = tokenSchema.strip();
const report = z.object({
  id: z.string(),
  model: z.string(),
  reason: z.string(),
  phase: z.string(),
  seq: z.number().optional(),
  text: z.string().optional(),
  usage: usage.nullable(),
  estimate: z
    .object({ input: z.number().nullable(), output: z.number().nullable() })
    .nullable(),
});
export function reviewPrompt(request: string, answer: string) {
  return brief(request, answer, "result", false).prompt;
}
type Evidence = {
  once?: "force" | "skip";
  previous?: string;
  files?: number;
  lines?: number;
  failed?: boolean;
  auto?: boolean;
};
const followUp =
  /^(?:(?:ок|да|хорошо|давай|ладно)[,!. ]*)?(?:да|ок|давай|делай|продолжай|внедряй|приступай|реализуй|выполняй|исправь|сделай|go ahead|do it|continue|proceed)(?:\s+(?:это|так|дальше|первый вариант|второй вариант))?[.!…\s]*$/iu;
export function decide(
  mode: Mode,
  request: string,
  answer: string,
  evidence: Evidence = {},
  custom?: Criteria,
) {
  const rules = mode === "custom" && custom ? custom : smart;
  const q = request.trim(),
    a = answer.trim();
  const skip = (reason: string) => ({
    run: false,
    reason,
    smart: false,
    context: "",
  });
  const run = (reason: string, context = "") => ({
    run: true,
    reason,
    smart: false,
    context,
  });
  const previous =
    rules.followUps && followUp.test(q) ? (evidence.previous?.trim() ?? "") : "";
  if (q.startsWith(compareRequest)) return skip("Сопоставление выводов");
  if (evidence.once === "skip") return skip("Без ревью для этого сообщения");
  if (!a) return skip("Нет ответа");
  if (evidence.once === "force" || explicitReview(q))
    return run("Явный запрос", previous);
  if (evidence.auto === false) return skip("Autoreview выключен");

  const task = instructions(previous || q);
  const subject = task + "\n" + instructions(a);
  const intents = classify(previous || q);
  const edits = evidence.files ?? 0;
  const failed =
    evidence.failed ||
    /(?:тест\S*|сборк\S*|провер\S*)[^\n.]{0,36}(?:упал|не прош|провал)|\b(tests? failed|build failed|traceback|assertionerror)\b|(?:обнаружена|нашёл) регресси/iu.test(
      a,
    );
  const routine =
    /^(?:спасибо|благодарю|понял[аи]?|окей|thanks?|какой статус|что по статусу|статус|как дела|progress|status)[.!?…\s]*$/iu.test(
      q,
    );
  const clarification =
    /^(?:уточни|уточните|подскажите|подскажи|какой вариант|мне нужно уточнить|could you clarify)/iu.test(
      a,
    ) && a.length < 450;
  if (rules.skipRoutine && !edits && !failed && (routine || clarification))
    return skip(clarification ? "Уточнение" : "Служебная реплика");
  const implementation =
    /(?:установ|исправ|измени|реализ|добав|внедр|разработ|перепиш|настро|созда|обнов|оптимиз|перенес|перенос|откат|выкат|удал|переход|развер|спроектир|\b(?:implement|change|fix|add|update|deploy|migrate|build|delete|design|refactor)\b)/iu;
  const risk =
    /(?:миграци|авторизац|аутентификац|прав[ао] доступа|утечк|безопасност|уязвимост|плат[её]ж|биллинг|потер[яюи] данных|удал\S* (?:данны|базу)|продакш|депло[йя]|\b(?:migration|rollback|production|deploy|security|authentication|authorization|payment|billing|data loss|drop table)\b)/iu;
  const design =
    /(?:архитектур|план (?:релиза|внедрения|работ|перехода)|техническо[ег] решени|\b(?:architecture|implementation plan|design review)\b)/iu.test(
      subject,
    );
  const code =
    edits > 0 ||
    Array.from(a.matchAll(/```[^\n]*\n([\s\S]*?)```/gu)).some(
      (m) => m[1].length >= rules.snippet,
    ) ||
    (implementation.test(a) &&
      /(?:код\S*|функци|алгоритм|обработчик|эндпоинт|модул|скрипт|схем[ау]|плагин|\b(?:api|plugin|code|function|handler)\b|\.(?:ts|js|py|go|rs|swift)\b)/iu.test(
        a,
      ));
  const cosmetic =
    rules.cosmetic &&
    /(?:иконк|отступ|цвет|переимен|опечатк|шрифт|стиль|форматировани|\b(?:typo|formatting|rename|icon|color)\b)/iu.test(
      task,
    );
  const change =
    choosing.test(task) ||
    implementation.test(task) ||
    /^(?:сделай|почини|замени|напиши код|сравни|выбери|разбери|предложи|оцени|проверь|review|compare|choose)\s/iu.test(
      task,
    );
  const simple =
    /^(?:что такое|что значит|что означает|переведи|сократи|перефразируй|объясни (?:термин|фразу|цитату|строку|что)|объясни, что|explain (?:the )?(?:phrase|quote|term|meaning)|what is|translate|summarize)\s/iu.test(
      task,
    );
  const points: [number, string][] = [];
  const strongest = intents.sort((x, y) => rules[y] - rules[x]).at(0);
  if (strongest && (!simple || edits))
    points.push([rules[strongest], weights[strongest]]);
  if (failed) points.push([rules.failed, weights.failed]);
  if (
    risk.test(subject) &&
    (edits ||
      (!simple &&
        (change ||
          code ||
          design ||
          /откат|выполните|запустите|deploy|drop table/iu.test(a))))
  )
    points.push([rules.risk, weights.risk]);
  if (
    code &&
    (!cosmetic ||
      edits >= rules.files ||
      (evidence.lines ?? 0) >= rules.lines) &&
    (!simple || edits)
  )
    points.push([rules.code, weights.code]);
  if (edits >= rules.files || (evidence.lines ?? 0) >= rules.lines)
    points.push([rules.scale, weights.scale]);
  if (design && !simple && a.length >= rules.designLength)
    points.push([rules.design, weights.design]);
  if (change && !simple) points.push([rules.change, weights.change]);
  if (
    (code || design) &&
    /не удалось провер|не проверен|не запускал|не протестир|not tested|unverified/iu.test(
      a,
    )
  )
    points.push([rules.uncertain, weights.uncertain]);
  const score = points.reduce((sum, [n]) => sum + n, 0);
  const fileChange = edits > 0;
  const reason =
    [
      points
        .filter(([n]) => n > 0)
        .map(([n, label]) => label + " +" + n)
        .join(", "),
      fileChange ? "Изменение файла" : "",
    ]
      .filter(Boolean)
      .join(", ") || (cosmetic ? "оформление" : "нет существенных признаков");
  return {
    score,
    category: design
      ? ("design" as const)
      : code || fileChange
        ? ("code" as const)
        : ("other" as const),
    run: score >= rules.threshold || fileChange,
    smart: true,
    context: previous,
    reason:
      "Баллы " +
      score +
      " · порог " +
      rules.threshold +
      " · " +
      (previous ? "Продолжение · " : "") +
      reason,
  };
}

// Limit context to the task being continued. Don't carry unrelated turns into a fresh request.
function evidenceFor(rows: Rows, seq: number): Evidence & { changes: string } {
  const older = new Map<number, string>(),
    files = new Map<string, number>();
  const hash = createHash("sha256");
  let failed = false;
  function walk(items: Rows) {
    for (const row of items) {
      if (row.kind === "turn" && row.children) {
        walk(row.children);
        continue;
      }
      if (
        row.kind === "conversation" &&
        row.role === "user" &&
        row.initiator === "user" &&
        !row.senderThreadId &&
        !row.systemMessageKind &&
        row.messageSeq < seq &&
        row.turnRequest?.status !== "rejected"
      )
        older.set(row.messageSeq, row.text);
      if (row.kind !== "work" || row.sourceSeqEnd < seq) continue;
      if (row.workKind === "file-change" && row.status === "completed") {
        const c = row.change;
        hash.update(JSON.stringify([c.path, c.diff, c.diffStats]));
        files.set(
          c.path,
          (c.diffStats?.added ?? 0) + (c.diffStats?.removed ?? 0),
        );
      }
      if (
        row.workKind === "command" &&
        row.status === "error" &&
        /\b(test|pytest|unittest|build|tsc)\b/iu.test(String(row.command))
      )
        failed = true;
    }
  }
  walk(rows);
  const previous = [...older.entries()]
    .sort(([a], [b]) => b - a)
    .find(([, text]) => !followUp.test(text.trim()))?.[1];
  return {
    previous,
    files: files.size,
    lines: [...files.values()].reduce((x, y) => x + y, 0),
    failed,
    changes: hash.digest("hex"),
  };
}
const state = z.object({
  review: choice.nullable(),
  status: z.string(),
  seq: z.number().optional(),
  child: z.boolean(),
  last: report.nullable(),
});
export const rpcContract = defineRpcContract({
  history: {
    input: target.extend({ action: actions }),
    output: z.custom<HistoryView>(),
  },
  read: { input: target, output: state },
  set: { input: target.extend({ review: choice.nullable() }), output: state },
});

type Api = BbPluginApi["sdk"];
type Rows = Extract<
  Awaited<ReturnType<Api["threads"]["timeline"]>>,
  { rows: unknown }
>["rows"];
function finalAnswer(rows: Rows): string | undefined {
  for (const row of [...rows].reverse()) {
    if (row.kind === "turn") {
      if (row.status !== "completed") return;
      if (row.children?.length) return finalAnswer(row.children);
    }
    if (row.kind === "conversation")
      return row.role === "assistant" ? row.text.trim() : undefined;
  }
}
function userMessage(rows: Rows): { text: string; seq: number } | null {
  for (const row of [...rows].reverse()) {
    if (row.kind === "turn") {
      if (row.status !== "completed") return null;
      if (row.children) {
        if (
          row.children.some(
            (child) => child.kind === "conversation" && child.role === "user",
          )
        )
          return userMessage(row.children);
      }
    }
    if (row.kind === "conversation" && row.role === "user") {
      if (row.turnRequest?.status === "rejected") return null;
      if (
        row.initiator !== "user" ||
        row.senderThreadId ||
        row.systemMessageKind
      )
        continue;
      return { text: row.text, seq: row.messageSeq };
    }
  }
  return null;
}
// A system notice can share the turn with the human request. Scope the request
// to the turn whose answer just finished, so the notice does not hide it and
// does not borrow an older request.
function requestForAnswer(
  rows: Rows,
  answer: string,
): { text: string; seq: number } | null | undefined {
  const wanted = answer.trim();
  let sawAssistant = false;
  function walk(items: Rows): Rows | null {
    for (const row of [...items].reverse()) {
      if (row.kind !== "turn" || !row.children) continue;
      const nested = walk(row.children);
      if (nested) return nested;
      const text = finalAnswer(row.children);
      if (!text) continue;
      sawAssistant = true;
      if (text === wanted) return row.children;
    }
    return null;
  }
  const turn = walk(rows);
  if (!sawAssistant) return undefined;
  if (!turn) return null;
  for (const row of [...turn].reverse()) {
    if (row.kind !== "conversation" || row.role !== "user") continue;
    if (row.turnRequest?.status === "rejected") return null;
    if (row.initiator !== "user" || row.senderThreadId || row.systemMessageKind)
      continue;
    return { text: row.text, seq: row.messageSeq };
  }
  return null;
}

export default function plugin(bb: BbPluginApi) {
  const store = bb.storage.kv;
  const history = journal(bb);
  const armed = new Map<
    string,
    { once: "force" | "skip" | "auto"; main: string }
  >();

  const running = new Set<string>();
  const get = async (id: string) => {
    const saved = await store.get<Choice>("review/" + id);
    if (!saved) return null;
    // Older Custom profiles have no independent-review criteria.
    if (!saved.custom) return saved;
    const { notify: _retired, ...custom } = saved.custom as Criteria & {
      notify?: boolean;
    };
    return { ...saved, custom: { ...smart, ...custom } };
  };
  async function update(id: string, status: string) {
    await store.set("status/" + id, status);
    bb.realtime.publish("changed", { threadId: id });
  }
  async function set(id: string, value: Choice | null) {
    armed.delete(id);
    const previous = await get(id);
    await store.set("review/" + id, value);
    const choice = value ?? previous;
    const reason = value ? (previous ? "configured" : "enabled") : "disabled";
    if (choice)
      await history.add(id, {
        task: "other",
        outcome: "settings",
        reason,
        mode: choice.mode ?? "smart",
        threshold:
          choice.mode === "custom"
            ? (choice.custom?.threshold ?? smart.threshold)
            : smart.threshold,
        main: "",
        review: choice.model,
        score: null,
        seq: null,
        child: null,
        detail: reasons[reason],
        trace: null,
      });
    await update(id, "");
  }
  const lastReview = async (id: string) => await store.get<Run>("last/" + id);
  async function inspect(run: Run) {
    let phase = "нет данных";
    let tokens = null;
    let text: string | undefined;
    let output: number | null = null;
    try {
      const child = await bb.sdk.threads.get({ threadId: run.id });
      phase =
        child.failedTurn || child.deletedAt
          ? "ошибка"
          : child.status === "idle"
            ? "завершено"
            : child.status === "error"
              ? "ошибка"
              : "в работе";
      if (phase === "завершено") {
        phase = "нет результата";
        const { rows } = await bb.sdk.threads.timeline({
          threadId: run.id,
          segmentLimit: 1,
          includeNestedRows: true,
          deferContent: false,
        });
        const response = finalAnswer(rows);
        if (response && containsCredential(response))
          phase = "результат скрыт · возможен секрет";
        else if (response) {
          phase = "завершено";
          output = estimateText(response);
          text = clip(response, 1400);
        }
      }
      const [event] = await bb.sdk.threads.events.list({
        threadId: run.id,
        types: ["thread/tokenUsage/updated"],
        order: "desc",
        limit: 1,
      });
      if (event?.type === "thread/tokenUsage/updated") {
        const parsed = usage.safeParse(event.data.tokenUsage.total);
        if (parsed.success && parsed.data.totalTokens > 0) tokens = parsed.data;
      }
    } catch {
      /* Providers without usage keep the counter unknown. */
    }
    return {
      id: run.id,
      ...(run.seq != null ? { seq: run.seq } : {}),
      ...(text ? { text } : {}),
      model: run.model,
      reason: run.reason,
      phase,
      usage: tokens,
      estimate:
        run.input == null && output === null
          ? null
          : { input: run.input ?? null, output },
    };
  }
  async function refreshChild(
    thread: {
      id: string;
      parentThreadId: string | null;
      originPluginId: string | null;
    },
    failure?: "reviewError" | "interrupted",
  ) {
    const parent = thread.parentThreadId;
    if (!parent || thread.originPluginId !== bb.pluginId) return;
    const result = await inspect({
      id: thread.id,
      digest: "",
      model: "",
      reason: "",
    });
    if (!failure && result.phase === "в работе") return;
    const error =
      failure ??
      (result.phase === "завершено"
        ? undefined
        : result.phase === "нет результата"
          ? "noResult"
          : result.phase.includes("секрет")
            ? "secret"
            : "reviewError");
    await history.finish(
      parent,
      thread.id,
      error ? "failed" : "done",
      result.usage,
      error,
      result.estimate?.output ?? null,
    );
    bb.realtime.publish("changed", { threadId: parent });
  }

  async function read(threadId: string) {
    const lastRun = await lastReview(threadId);
    const seq = await store.get<number>("decision/" + threadId);
    const thread = await bb.sdk.threads.get({ threadId });
    const last = lastRun ? await inspect(lastRun) : null;
    if (last?.phase === "завершено" && last.usage)
      await history.finish(
        threadId,
        last.id,
        "done",
        last.usage,
        undefined,
        last.estimate?.output,
      );
    return {
      review: await get(threadId),
      ...(seq != null ? { seq } : {}),
      status: (await store.get<string>("status/" + threadId)) ?? "",
      child: !!thread.parentThreadId,
      last,
    };
  }
  bb.rpc.register(rpcContract, {
    history: async ({ threadId, action }) => {
      const t = await bb.sdk.threads.get({ threadId });
      if (t.parentThreadId) throw new Error("Откройте основной диалог");
      // Reconcile reviews that completed while bb was restarting.
      if (action.op === "read") {
        for (const row of await history.pending(threadId)) {
          if (!row.child) continue;
          const peek = await inspect({
            id: row.child,
            digest: "",
            model: row.review,
            reason: "",
          });
          if (peek.phase === "в работе" || peek.phase === "нет данных")
            continue;
          const ok = peek.phase === "завершено";
          await history.finish(
            threadId,
            row.child,
            ok ? "done" : "failed",
            peek.usage,
            ok
              ? undefined
              : peek.phase === "нет результата"
                ? "noResult"
                : "reviewError",
            peek.estimate?.output,
          );
        }
      }
      const result = await history.control(threadId, action);
      if (
        action.op === "clear" ||
        (action.op === "history" && !action.enabled)
      ) {
        for (const prefix of ["last/", "status/", "decision/"])
          await store.delete(prefix + threadId);
        bb.realtime.publish("changed", { threadId });
      }
      return result;
    },
    read: ({ threadId }) => read(threadId),
    set: async ({ threadId, review }) => {
      const t = await bb.sdk.threads.get({ threadId });
      if (review && t.parentThreadId)
        throw new Error("Ревью доступно в основном диалоге.");
      await set(threadId, review);
      return read(threadId);
    },
  });

  // Never rewrite, delay or reject a message. Only explicit user turns qualify.
  bb.experimental_hooks.on("message.dispatch", async (ctx) => {
    const id = ctx.thread.id;
    const submission = ctx.experimental_submission;
    if (ctx.parentThreadId || ctx.thread.parentThreadId)
      return { action: "proceed" };
    // A child outcome arrives as a system notice. It must not arm a review,
    // and it must not clear an arm that belongs to a newer human request.
    const notice = ctx.queuedMessages?.some((row) => row.systemNotice);
    if (ctx.initiator !== "user" || ctx.senderThreadId || notice)
      return { action: "proceed" };
    try {
      let once: "force" | "skip" | "auto" = "auto";
      if (submission?.pluginId === bb.pluginId) {
        const override = z
          .object({ once: z.enum(["force", "skip"]) })
          .safeParse(submission.data);
        if (override.success) once = override.data.once;
        const result = choice.safeParse(submission.data);
        if (result.success) await set(id, result.data);
      }
      if (await get(id)) {
        if (ctx.attempt === "start-turn" || !armed.has(id) || once === "skip")
          armed.set(id, { once, main: ctx.requestedExecution.model ?? "" });
      }
    } catch {
      bb.log.warn("Could not arm review");
    }
    return { action: "proceed" };
  });

  bb.events.on("thread.failed", async ({ thread }) => {
    armed.delete(thread.id);
    await refreshChild(thread, "reviewError");
  });
  bb.events.on("thread.archived", async ({ thread }) => {
    armed.delete(thread.id);
    await refreshChild(thread, "interrupted");
  });
  bb.events.on("thread.deleted", async ({ thread }) => {
    armed.delete(thread.id);
    await refreshChild(thread, "interrupted");
    await history.remove(thread.id);
    for (const prefix of ["review/", "status/", "seq/", "last/", "decision/"])
      await store.delete(prefix + thread.id);
  });
  bb.events.on("thread.idle", async ({ thread, lastAssistantText }) => {
    const id = thread.id;
    await refreshChild(thread);
    if (thread.parentThreadId || thread.archivedAt || thread.deletedAt) {
      armed.delete(id);
      return;
    }
    if (!lastAssistantText?.trim()) {
      armed.delete(id);
      return;
    }
    // A launch already in flight owns this idle. A service turn does not take
    // the slot: that happens only after a human request is found.
    if (running.has(id)) return;
    const slot = armed.get(id);
    if (!slot) return;
    const { once, main } = slot;
    let claimed = false;
    const meta: RecordInput = {
      main,
      review: "",
      task: "other",
      mode: "smart",
      score: null,
      threshold: smart.threshold,
      trace: null,
      child: null,
      seq: null,
      outcome: "failed",
      reason: "context",
      detail: "",
    };
    async function stop(
      reason: RecordInput["reason"],
      detail: string,
      outcome: "failed" | "skipped" = "failed",
    ) {
      await history.add(id, { ...meta, outcome, reason, detail });
      await update(id, detail);
    }
    try {
      const selected = await get(id);
      if (!selected) return;
      const { providerId, model } = selected;
      const mode = selected.mode ?? "smart";
      const rules =
        mode === "custom" && selected.custom ? selected.custom : smart;
      Object.assign(meta, { review: model, mode, threshold: rules.threshold });
      const environmentId = thread.environmentId;
      if (!environmentId)
        return await stop(
          "provider",
          "Ревью пропущено. Проверьте окружение.",
        );
      const { rows } = await bb.sdk.threads.timeline({
        threadId: id,
        segmentLimit: 4,
        includeNestedRows: true,
        deferContent: false,
      });
      const scoped = requestForAnswer(rows, lastAssistantText);
      const message = scoped === undefined ? userMessage(rows) : scoped;
      // No human request: leave the arm, and do not hold the launch slot.
      if (!message) return;
      if (running.has(id)) return;
      running.add(id);
      claimed = true;
      armed.delete(id);
      if (message.seq <= ((await store.get<number>("seq/" + id)) ?? -1))
        return;
      await store.set("decision/" + id, message.seq);
      meta.seq = message.seq;
      const facts = evidenceFor(rows, message.seq);
      const decision = decide(
        mode,
        message.text,
        lastAssistantText,
        {
          ...facts,
          once: once === "auto" ? undefined : once,
          ...(selected.auto === false ? { auto: false } : {}),
        },
        selected.custom,
      );

      const previous = await lastReview(id);
      const spoken = withoutReviewCommand(message.text);
      const earlier = withoutReviewCommand(decision.context);
      const request = earlier
        ? earlier + "\nПродолжение: " + spoken
        : spoken;

      const intent =
        classify(earlier || spoken).find(
          (key) => !decision.smart || rules[key] > 0,
        ) ?? "result";
      meta.task =
        intent === "result"
          ? "category" in decision
            ? decision.category
            : "other"
          : intent;
      meta.score = "score" in decision ? decision.score : null;
      meta.trace = JSON.stringify({
        files: facts.files,
        lines: facts.lines,
        testFailed: facts.failed,
        continuation: !!decision.context,
        once,
        requestChars: request.length,
        answerChars: lastAssistantText.length,
      });
      if (!decision.run)
        return await stop(
          decision.smart
            ? "score"
            : /отменено|Без ревью|Autoreview выключен/.test(
                decision.reason,
              )
              ? "refused"
              : "routine",
          "Пропуск · " + decision.reason,
          "skipped",
        );
      const { prompt, missing } = brief(
        request,
        lastAssistantText,
        intent,
        !decision.smart,
      );
      if (!prompt)
        return await stop(
          missing.includes("секрет")
            ? "secret"
            : intent === "pr"
              ? "diff"
              : "sources",
          "Пропуск · " + missing,
          "skipped",
        );
      const reason = [
        decision.reason,
        missing,
        intent !== "result" && !missing ? "Независимая оценка" : "",
      ]
        .filter(Boolean)
        .join(" · ");
      const digest = createHash("sha256")
        .update(
          JSON.stringify([
            providerId,
            model,
            request,
            intent === "selection" || intent === "research"
              ? prompt
              : lastAssistantText,
            facts.changes,
            ...(selected.reasoningLevel ? [selected.reasoningLevel] : []),
          ]),
        )
        .digest("hex");

      if (decision.smart && previous?.digest === digest) {
        const prior = await inspect(previous);
        if (prior.phase === "завершено" || prior.phase === "в работе")
          return await stop(
            "repeat",
            "Пропуск · повтор предыдущего ревью",
            "skipped",
          );
      }
      meta.reason = "unavailable";
      const providers = await bb.sdk.providers.list({ environmentId });
      const available = providers.some(
        (p) =>
          p.id === providerId &&
          p.available &&
          p.capabilities.permissionModes.includes("accept-edits"),
      );
      const reviewer = available
        ? (
            await bb.sdk.providers.models({ providerId, environmentId })
          ).models.find((m) => m.id === model)
        : undefined;
      if (!reviewer)
        return await stop(
          "unavailable",
          "Модель недоступна. Ревью пропущено без замены.",
        );
      const { reasoningLevel } = selected;
      if (
        reasoningLevel &&
        !reviewer.supportedReasoningEfforts?.some(
          (option) => option.reasoningEffort === reasoningLevel,
        )
      )
        return await stop(
          "unavailable",
          "Уровень рассуждения недоступен. Ревью пропущено без замены.",
        );
      const current = await bb.sdk.threads.get({ threadId: id });
      const latest = await get(id);
      if (
        current.status !== "idle" ||
        current.archivedAt ||
        current.parentThreadId ||
        latest?.model !== model ||
        latest.reasoningLevel !== reasoningLevel ||
        latest.mode !== selected.mode ||
        settingsKey(latest.custom ?? smart) !==
          settingsKey(selected.custom ?? smart) ||
        latest.providerId !== providerId ||
        current.environmentId !== environmentId
      )
        return;
      await store.set("seq/" + id, message.seq);
      meta.reason = "launch";
      const child = await bb.sdk.threads.spawn({
        projectId: thread.projectId,
        environment: { type: "reuse", environmentId },
        parentThreadId: id,
        parentNotifications: selected.auto !== false ? "auto" : "off",
        providerId,
        model,
        ...(reasoningLevel ? { reasoningLevel } : {}),
        permissionMode: "accept-edits",
        title: reviewTitle(earlier || spoken, meta.task),
        prompt,
      });
      const input = estimateText(prompt);
      meta.estimate = { input, output: null };
      const run = {
        input,
        id: child.id,
        digest,
        model,
        reason,
        seq: message.seq,
      };
      await history.add(id, {
        ...meta,
        child: child.id,
        outcome: "pending",
        reason: decision.smart ? "score" : "forced",
        detail: reason,
      });
      await store.set("last/" + id, run);
      await update(id, "Запуск · " + reason);
    } catch (error) {
      const timeout =
        error instanceof Error &&
        /timeout|timed out/i.test(error.name + " " + error.message);
      await stop(
        timeout ? "timeout" : meta.reason,
        timeout
          ? "Истекло время ожидания. Проверьте дочерние диалоги."
          : "Не удалось подтвердить запуск. Проверьте дочерние диалоги.",
      );
    } finally {
      if (claimed) running.delete(id);
    }
  });
}
