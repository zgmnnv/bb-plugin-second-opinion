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
  instructions,
} from "./brief.ts";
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
  mode: policy.optional(),
  custom: criteria.optional(),
});
type Choice = z.infer<typeof choice>;
const target = z.object({ threadId: z.string().min(1) });

type Mode = z.infer<typeof policy>;
type Run = {
  seq?: number;
  id: string;
  digest: string;
  model: string;
  reason: string;
};
const usage = z.object({
  totalTokens: z.number(),
  inputTokens: z.number(),
  cachedInputTokens: z.number(),
  outputTokens: z.number(),
});
const report = z.object({
  id: z.string(),
  model: z.string(),
  reason: z.string(),
  phase: z.string(),
  seq: z.number().optional(),
  text: z.string().optional(),
  usage: usage.nullable(),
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
    rules.followUps &&
    followUp.test(q) &&
    !/^[-−](ревью|review)(?=\s|$)/iu.test(evidence.previous?.trim() ?? "")
      ? (evidence.previous?.trim() ?? "")
      : "";
  if (q.startsWith(compareRequest)) return skip("Сопоставление выводов");
  if (evidence.once === "skip") return skip("Без ревью для этого сообщения");
  if (!a) return skip("Нет ответа");
  if (
    /^[-−](ревью|review)(?=\s|$)/iu.test(q) ||
    /^(?:без (?:второго мнения|ревью)|не (?:запускай|делай) ревью)(?:[.,:!\s]|$)/iu.test(
      q,
    )
  )
    return skip("Ревью отменено в запросе");
  if (
    evidence.once === "force" ||
    /^\+(ревью|review)(?=\s|$)/iu.test(q) ||
    /^(?:дай второе мнение|запусти (?:независимое )?ревью|попроси вторую модель проверить)(?:[.,:!\s]|$)/iu.test(
      q,
    )
  )
    return run("Явный запрос", previous);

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
  const reason =
    points
      .filter(([n]) => n > 0)
      .map(([n, label]) => label + " +" + n)
      .join(", ") || (cosmetic ? "оформление" : "нет существенных признаков");
  return {
    run: score >= rules.threshold,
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
        row.messageSeq < seq &&
        row.turnRequest?.status !== "rejected"
      )
        older.set(row.messageSeq, row.text);
      if (row.kind !== "work" || row.sourceSeqEnd < seq) continue;
      if (row.workKind === "file-change" && row.status === "completed") {
        const c = row.change;
        hash.update(JSON.stringify([c.path, c.diff, c.diffStats]));
        if (!/\.(md|txt|png|jpe?g|css|svg|lock)$/i.test(c.path))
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
      if (
        row.initiator !== "user" ||
        row.senderThreadId ||
        row.turnRequest?.status === "rejected"
      )
        return null;
      return { text: row.text, seq: row.messageSeq };
    }
  }
  return null;
}

export default function plugin(bb: BbPluginApi) {
  const store = bb.storage.kv;
  const armed = new Map<string, "force" | "skip" | "auto">();

  const running = new Set<string>();
  const get = async (id: string) => {
    const saved = await store.get<Choice>("review/" + id);
    if (!saved) return null;
    // Older Custom profiles have no independent-review criteria.
    return saved.custom
      ? { ...saved, custom: { ...smart, ...saved.custom } }
      : saved;
  };
  async function update(id: string, status: string) {
    await store.set("status/" + id, status);
    bb.realtime.publish("changed", { threadId: id });
  }
  async function set(id: string, value: Choice | null) {
    armed.delete(id);
    await store.set("review/" + id, value);
    await update(id, "");
  }
  const lastReview = async (id: string) => await store.get<Run>("last/" + id);
  async function inspect(run: Run) {
    let phase = "нет данных";
    let tokens = null;
    let text: string | undefined;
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
    };
  }
  function refreshChild(thread: {
    parentThreadId: string | null;
    originPluginId: string | null;
  }) {
    if (thread.parentThreadId && thread.originPluginId === bb.pluginId)
      bb.realtime.publish("changed", { threadId: thread.parentThreadId });
  }

  async function read(threadId: string) {
    const lastRun = await lastReview(threadId);
    const seq = await store.get<number>("decision/" + threadId);
    const thread = await bb.sdk.threads.get({ threadId });
    return {
      review: await get(threadId),
      ...(seq != null ? { seq } : {}),
      status: (await store.get<string>("status/" + threadId)) ?? "",
      child: !!thread.parentThreadId,
      last: lastRun ? await inspect(lastRun) : null,
    };
  }
  bb.rpc.register(rpcContract, {
    read: ({ threadId }) => read(threadId),
    set: async ({ threadId, review }) => {
      const t = await bb.sdk.threads.get({ threadId });
      if (review && (t.parentThreadId || t.providerId === review.providerId))
        throw new Error("Выберите другого провайдера в основном диалоге.");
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
    if (ctx.initiator !== "user" || ctx.senderThreadId) {
      if (ctx.attempt === "start-turn") {
        armed.delete(id);
      }
      return { action: "proceed" };
    }
    try {
      let once: "force" | "skip" | "auto" = "auto";
      if (submission?.pluginId === bb.pluginId) {
        const override = z
          .object({ once: z.enum(["force", "skip"]) })
          .safeParse(submission.data);
        if (override.success) once = override.data.once;
        const result = choice.safeParse(submission.data);
        if (
          result.success &&
          result.data.providerId !== ctx.requestedExecution.providerId
        ) {
          await set(id, result.data);
        }
      }
      if (await get(id)) {
        if (ctx.attempt === "start-turn" || !armed.has(id) || once === "skip")
          armed.set(id, once);
      }
    } catch {
      bb.log.warn("Could not arm review");
    }
    return { action: "proceed" };
  });

  bb.events.on("thread.failed", ({ thread }) => {
    armed.delete(thread.id);
    refreshChild(thread);
  });
  bb.events.on("thread.archived", ({ thread }) => {
    armed.delete(thread.id);
    refreshChild(thread);
  });
  bb.events.on("thread.deleted", async ({ thread }) => {
    armed.delete(thread.id);
    refreshChild(thread);
    for (const prefix of ["review/", "status/", "seq/", "last/", "decision/"])
      await store.delete(prefix + thread.id);
  });
  bb.events.on("thread.idle", async ({ thread, lastAssistantText }) => {
    const id = thread.id;
    refreshChild(thread);
    const once = armed.get(id);
    if (
      !armed.delete(id) ||
      running.has(id) ||
      !lastAssistantText?.trim() ||
      thread.parentThreadId ||
      thread.archivedAt ||
      thread.deletedAt
    )
      return;
    running.add(id);
    try {
      const selected = await get(id);
      if (!selected) return;
      const { providerId, model } = selected;
      const environmentId = thread.environmentId;
      if (!environmentId || thread.providerId === providerId)
        return await update(
          id,
          "Ревью пропущено. Проверьте окружение и выбор провайдера.",
        );
      const { rows } = await bb.sdk.threads.timeline({
        threadId: id,
        segmentLimit: 4,
        includeNestedRows: true,
        deferContent: false,
      });
      const message = userMessage(rows);
      if (
        !message ||
        message.seq <= ((await store.get<number>("seq/" + id)) ?? -1)
      )
        return;
      await store.set("decision/" + id, message.seq);
      const mode = selected.mode ?? "smart";
      const facts = evidenceFor(rows, message.seq);
      const decision = decide(
        mode,
        message.text,
        lastAssistantText,
        { ...facts, once: once === "auto" ? undefined : once },
        selected.custom,
      );
      if (!decision.run)
        return await update(id, "Пропуск · " + decision.reason);
      const previous = await lastReview(id);
      const request = decision.context
        ? decision.context + "\nПродолжение: " + message.text
        : message.text;
      const rules =
        mode === "custom" && selected.custom ? selected.custom : smart;
      const intent =
        classify(decision.context || message.text).find(
          (key) => !decision.smart || rules[key] > 0,
        ) ?? "result";
      const { prompt, missing } = brief(
        request,
        lastAssistantText,
        intent,
        !decision.smart,
      );
      if (!prompt) return await update(id, "Пропуск · " + missing);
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
          ]),
        )
        .digest("hex");

      if (decision.smart && previous?.digest === digest) {
        const prior = await inspect(previous);
        if (prior.phase === "завершено" || prior.phase === "в работе")
          return await update(id, "Пропуск · повтор предыдущего ревью");
      }
      const providers = await bb.sdk.providers.list({ environmentId });
      const available = providers.some(
        (p) =>
          p.id === providerId &&
          p.available &&
          p.capabilities.permissionModes.includes("accept-edits"),
      );
      if (
        !available ||
        !(
          await bb.sdk.providers.models({ providerId, environmentId })
        ).models.some((m) => m.id === model)
      )
        return await update(
          id,
          "Модель недоступна. Ревью пропущено без замены.",
        );
      const current = await bb.sdk.threads.get({ threadId: id });
      const latest = await get(id);
      if (
        current.status !== "idle" ||
        current.providerId === providerId ||
        current.archivedAt ||
        current.parentThreadId ||
        latest?.model !== model ||
        latest.mode !== selected.mode ||
        settingsKey(latest.custom ?? smart) !==
          settingsKey(selected.custom ?? smart) ||
        latest.providerId !== providerId ||
        current.environmentId !== environmentId
      )
        return;
      await store.set("seq/" + id, message.seq);
      const child = await bb.sdk.threads.spawn({
        projectId: thread.projectId,
        environment: { type: "reuse", environmentId },
        parentThreadId: id,
        parentNotifications:
          mode === "custom" && selected.custom?.notify ? "auto" : "off",
        providerId,
        model,
        permissionMode: "accept-edits",
        title: "Review · " + model,
        prompt,
      });
      const run = { id: child.id, digest, model, reason, seq: message.seq };
      await store.set("last/" + id, run);
      await update(id, "Запуск · " + reason);
    } catch {
      await update(
        id,
        "Не удалось подтвердить запуск. Проверьте дочерние диалоги.",
      );
    } finally {
      running.delete(id);
    }
  });
}
