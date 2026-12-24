import { test } from "node:test";
import assert from "node:assert/strict";
import plugin, { decide, reviewPrompt, rpcContract } from "../server.ts";
import { reviewTitle } from "../brief.ts";
import { smart } from "../criteria.ts";
const review = { providerId: "acp-claude-acp", model: "cc/claude-opus-5-5" };
function setup() {
  const saved = new Map(),
    handlers = {},
    calls = [];
  const thread = {
    id: "t",
    status: "idle",
    projectId: "p",
    environmentId: "e",
    providerId: "codex",
  };
  const message = {
    kind: "conversation",
    role: "user",
    initiator: "user",
    text: "/review request",
    messageSeq: 21,
  };
  const rows = [
    message,
    { kind: "turn", status: "completed", children: [] },
  ];
  const provider = {
    id: review.providerId,
    available: true,
    capabilities: { permissionModes: ["accept-edits"] },
  };
  const on = (name, fn) => {
    handlers[name] = fn;
  };
  plugin({
    pluginId: "second-opinion",
    storage: { kv: saved },
    realtime: { publish() {} },
    rpc: {
      register(_, methods) {
        Object.assign(handlers, methods);
      },
    },
    experimental_hooks: { on },
    events: { on },
    sdk: {
      providers: {
        list: async () => [provider],
        models: async () => ({
          models: [
            {
              id: review.model,
              supportedReasoningEfforts: [
                { reasoningEffort: "medium" },
                { reasoningEffort: "high" },
              ],
            },
          ],
        }),
      },
      threads: {
        get: async () => thread,
        events: { list: async () => saved.get("events") ?? [] },
        timeline: async ({ threadId }) =>
          threadId === "child"
            ? {
                rows: saved.get("results") ?? [
                  {
                    kind: "turn",
                    status: "completed",
                    children: [
                      {
                        kind: "conversation",
                        role: "assistant",
                        text: "Review complete",
                      },
                    ],
                  },
                ],
              }
            : { rows },
        spawn: async (opts) => {
          calls.push(opts);
          return { id: "child" };
        },
      },
    },
  });
  return {
    thread,
    saved,
    calls,
    provider,
    message,
    rows,
    handlers,
    read: () => handlers.read({ threadId: "t" }),
    set: (value) => handlers.set({ threadId: "t", review: value }),
    dispatch: (opts) =>
      handlers["message.dispatch"]({
        thread,
        initiator: "user",
        requestedExecution: { providerId: "codex" },
        ...opts,
      }),
    idle: (answer = "result") =>
      handlers["thread.idle"]({ thread, lastAssistantText: answer }),
  };
}
test("disabled by default, thread scoped and disable cancels pending", async () => {
  const x = setup();
  await x.dispatch();
  await x.idle();
  assert.equal(x.calls.length, 0);
  await x.set(review);
  assert.equal((await x.handlers.read({ threadId: "other" })).review, null);
  await x.dispatch();
  await x.set(null);
  await x.idle();
  assert.equal(x.calls.length, 0);
});
test("one visible review for one reply, no recursion", async () => {
  const x = setup();
  await x.set(review);
  await x.dispatch();
  await Promise.all([x.idle(), x.idle()]);
  await x.dispatch();
  await x.idle();
  x.message.messageSeq++;
  await x.dispatch({ initiator: "system" });
  await x.idle();
  assert.equal(x.calls.length, 1);
  const [c] = x.calls;
  assert.equal(c.model, review.model);
  assert.equal("reasoningLevel" in c, false);
  assert.equal(c.providerId, review.providerId);
  assert.equal(c.permissionMode, "accept-edits");
  assert.equal(c.parentThreadId, "t");
  assert.deepEqual(c.environment, { type: "reuse", environmentId: "e" });
  assert.match(c.prompt, /request/);
  assert.match(c.prompt, /result/);
  assert.equal(c.title, "Проверка · request");
});
test("review title names the task, not the model", () => {
  assert.equal(
    reviewTitle("повтор миграции сотрёт строки", "code"),
    "Код · повтор миграции сотрёт строки",
  );
  assert.equal(
    reviewTitle("лицензия не совпадает с версией", "pr"),
    "PR · лицензия не совпадает с версией",
  );
  assert.equal(
    reviewTitle("фаворит не влезает в бюджет", "selection"),
    "Выбор · фаворит не влезает в бюджет",
  );
  assert.equal(
    reviewTitle("/ревью\nисследуй лицензию перед релизом", "research"),
    "Исследование · исследуй лицензию перед релизом",
  );
  assert.equal(
    reviewTitle("исследуй лицензию перед релизом /ревью", "research"),
    "Исследование · исследуй лицензию перед релизом",
  );
  const long = "слово ".repeat(30).trim();
  const title = reviewTitle(long, "design");
  assert.ok(title.startsWith("Архитектура · слово"));
  assert.ok(title.length < "Архитектура · ".length + long.length);
  assert.equal(title.endsWith(" "), false);
  assert.equal(reviewTitle("   ", "other"), "Проверка");
});
test("new composer sends explicit selection, next user task reuses it", async () => {
  const x = setup();
  await x.dispatch({
    experimental_submission: { pluginId: "second-opinion", data: review },
  });
  await x.idle();
  assert.deepEqual((await x.read()).review, review);
  x.message.messageSeq++;
  await x.dispatch();
  await x.idle();
  assert.equal(x.calls.length, 2);
});
test("no full access fallback, no substitution", async () => {
  const x = setup();
  await x.set(review);
  x.provider.capabilities.permissionModes = ["full"];
  await x.dispatch();
  await x.idle();
  assert.equal(x.calls.length, 0);
  assert.match((await x.read()).status, /недоступна/);
});
test("same provider can review; children and system notifications cannot", async () => {
  const x = setup();
  x.thread.providerId = review.providerId;
  await x.set(review);
  await x.dispatch({
    requestedExecution: { providerId: review.providerId, model: "main-model" },
    experimental_submission: { pluginId: "second-opinion", data: review },
  });
  await x.idle("Ответ основной модели");
  assert.equal(x.calls.length, 1);
  assert.equal(x.calls[0].providerId, review.providerId);
  assert.equal(x.calls[0].model, review.model);
  assert.match(x.calls[0].prompt, /Ответ основной модели/);
  const data = JSON.parse(x.calls[0].prompt.split("\n").at(-1));
  assert.equal(data.request, "request");
  assert.equal(data.answer, "Ответ основной модели");
  x.calls.length = 0;
  x.message.initiator = "system";
  x.message.messageSeq++;
  await x.dispatch({
    requestedExecution: { providerId: review.providerId },
  });
  await x.idle();
  x.thread.parentThreadId = "parent";
  await assert.rejects(x.set(review), /основном диалоге/);
  await x.dispatch({
    requestedExecution: { providerId: review.providerId },
  });
  await x.idle();
  assert.equal(x.calls.length, 0);
});
test("the same model can review without starting another review from the child", async () => {
  const x = setup();
  x.thread.providerId = review.providerId;
  const choice = { ...review, auto: true };
  await x.set(choice);
  assert.equal((await x.read()).review.model, review.model);
  await x.dispatch({
    requestedExecution: { providerId: review.providerId, model: review.model },
  });
  await x.idle("Ответ основной модели");
  assert.equal(x.calls.length, 1);
  assert.equal(x.calls[0].providerId, review.providerId);
  assert.equal(x.calls[0].model, review.model);
  assert.equal(x.calls[0].parentThreadId, "t");
  assert.equal(x.calls[0].parentNotifications, "auto");
  assert.equal(x.thread.providerId, review.providerId);
  await x.handlers["thread.idle"]({
    thread: {
      id: "child",
      parentThreadId: "t",
      originPluginId: "second-opinion",
    },
    lastAssistantText: "Повтор не нужен",
  });
  assert.equal(x.calls.length, 1);
});
test("autoreview wakes the parent once and does not review that wake", async () => {
  const x = setup();
  await x.set({ ...review, auto: true });
  x.message.text = "Исправь авторизацию";
  await x.dispatch({ attempt: "start-turn" });
  await x.idle("Готово: правка авторизации");
  assert.equal(x.calls.length, 1);
  assert.equal(x.calls[0].parentNotifications, "auto");
  const wake = {
    kind: "conversation",
    role: "user",
    initiator: "system",
    senderThreadId: null,
    systemMessageKind: "child-completed",
    text: "[bb system]\n\n@thread:child completed:\n\nИсправь миграцию и авторизацию заново",
    messageSeq: x.message.messageSeq + 1,
  };
  x.rows.push(wake);
  const notice = {
    initiator: "system",
    senderThreadId: null,
    attempt: "start-turn",
    queuedMessages: [
      { systemNotice: { kind: "child-completed", subject: null } },
    ],
  };
  await x.dispatch(notice);
  await Promise.all([
    x.idle("Внёс правки по ревью: новая реализация авторизации"),
    x.idle("Повтор того же хода"),
  ]);
  assert.equal(x.calls.length, 1);
  wake.initiator = "user";
  wake.messageSeq += 1;
  await x.dispatch({ ...notice, initiator: "user", senderThreadId: null });
  await x.idle("Ещё одна правка авторизации");
  await x.dispatch({
    initiator: "user",
    senderThreadId: null,
    attempt: "start-turn",
  });
  await x.idle("И ещё правка авторизации");
  assert.equal(x.calls.length, 1);
  x.rows.push({
    kind: "conversation",
    role: "user",
    initiator: "user",
    text: "Исправь биллинг",
    messageSeq: wake.messageSeq + 1,
  });
  await x.dispatch({ attempt: "start-turn" });
  await x.idle("Готово: биллинг");
  assert.equal(x.calls.length, 2);
  assert.equal(x.calls[1].parentNotifications, "auto");
});
test("a service row in the same turn does not hide the human request", async () => {
  const x = setup();
  await x.set({ ...review, auto: true });
  x.rows.length = 0;
  x.rows.push({
    kind: "turn",
    status: "completed",
    children: [
      {
        kind: "conversation",
        role: "user",
        initiator: "user",
        text: "Исправь авторизацию",
        messageSeq: 30,
      },
      {
        kind: "conversation",
        role: "user",
        initiator: "system",
        systemMessageKind: "child-completed",
        text: "[bb system]\n\nперепиши всё заново",
        messageSeq: 31,
      },
    ],
  });
  await x.dispatch({ attempt: "start-turn" });
  await x.idle("Готово: авторизация");
  assert.equal(x.calls.length, 1);
  const data = JSON.parse(x.calls[0].prompt.split("\n").at(-1));
  assert.equal(data.request, "Исправь авторизацию");
  assert.equal(data.answer, "Готово: авторизация");
});
test("a service start-turn does not cancel a newer request", async () => {
  const x = setup();
  await x.set({ ...review, auto: true });
  x.message.text = "Исправь авторизацию";
  await x.dispatch({ attempt: "start-turn" });
  await x.idle("Готово: авторизация");
  assert.equal(x.calls.length, 1);
  x.message.text = "Исправь биллинг";
  x.message.messageSeq++;
  await x.dispatch({ attempt: "start-turn" });
  await x.dispatch({
    initiator: "system",
    senderThreadId: null,
    attempt: "start-turn",
    queuedMessages: [
      { systemNotice: { kind: "child-completed", subject: null } },
    ],
  });
  await x.idle("Готово: биллинг");
  await x.idle("Готово: биллинг");
  assert.equal(x.calls.length, 2);
  const data = JSON.parse(x.calls[1].prompt.split("\n").at(-1));
  assert.equal(data.request, "Исправь биллинг");
});
test("a service turn keeps the arm until the human turn", async () => {
  const x = setup();
  await x.set({ ...review, auto: true });
  x.rows.length = 0;
  x.rows.push(
    {
      kind: "turn",
      status: "completed",
      children: [
        {
          kind: "conversation",
          role: "user",
          initiator: "user",
          text: "Исправь биллинг",
          messageSeq: 40,
        },
        {
          kind: "conversation",
          role: "assistant",
          text: "Готово: биллинг",
        },
      ],
    },
    {
      kind: "turn",
      status: "completed",
      children: [
        {
          kind: "conversation",
          role: "user",
          initiator: "system",
          systemMessageKind: "child-completed",
          text: "[bb system]\n\nисправь всё заново",
          messageSeq: 41,
        },
        {
          kind: "conversation",
          role: "assistant",
          text: "Применил замечания",
        },
      ],
    },
  );
  await x.dispatch({ attempt: "start-turn" });
  await x.idle("Применил замечания");
  assert.equal(x.calls.length, 0);
  await x.idle("Готово: биллинг");
  assert.equal(x.calls.length, 1);
  const data = JSON.parse(x.calls[0].prompt.split("\n").at(-1));
  assert.equal(data.request, "Исправь биллинг");
  assert.equal(data.answer, "Готово: биллинг");
});
test("two threads with the same message number each launch once", async () => {
  const x = setup();
  const choice = { ...review, auto: true };
  await x.set(choice);
  await x.handlers.set({ threadId: "t2", review: choice });
  x.message.text = "Исправь авторизацию";
  await x.dispatch({ attempt: "start-turn" });
  const t2 = { ...x.thread, id: "t2" };
  await x.handlers["message.dispatch"]({
    thread: t2,
    initiator: "user",
    attempt: "start-turn",
    requestedExecution: { providerId: "codex" },
  });
  await x.idle("Готово: авторизация");
  await x.handlers["thread.idle"]({
    thread: t2,
    lastAssistantText: "Готово: авторизация",
  });
  assert.equal(x.calls.length, 2);
  assert.equal(x.calls[0].parentThreadId, "t");
  assert.equal(x.calls[1].parentThreadId, "t2");
  assert.equal(x.saved.get("seq/t"), x.message.messageSeq);
  assert.equal(x.saved.get("seq/t2"), x.message.messageSeq);
});
test("an unavailable model is not replaced, even for the same provider", async () => {
  const x = setup();
  x.thread.providerId = review.providerId;
  await x.set({ ...review, model: "missing", auto: true });
  await x.dispatch({
    requestedExecution: { providerId: review.providerId, model: "main-model" },
  });
  await x.idle("Ответ");
  assert.equal(x.calls.length, 0);
  assert.match((await x.read()).status, /недоступна/);
});
test("automatic review waits for consent, and /review still runs", async () => {
  const x = setup();
  await x.set({ ...review, auto: false });
  x.message.text = "Исправь авторизацию";
  await x.dispatch();
  await x.idle("Готово");
  assert.equal(x.calls.length, 0);
  assert.match((await x.read()).status, /Autoreview выключен/);
  x.message.messageSeq++;
  x.message.text = "/review Исправь авторизацию";
  await x.dispatch();
  await x.idle("Готово");
  assert.equal(x.calls.length, 1);
  assert.equal(x.calls[0].providerId, review.providerId);
  assert.equal(x.calls[0].parentNotifications, "off");
});
test("Smart distinguishes the scope of work from mere keywords", () => {
  for (const [q, a, expected] of [
    ["Статус?", "Миграция ещё идёт", false],
    ["Что такое миграция?", "Это изменение схемы базы данных.", false],
    ["Переименуй иконку", "Обновил плагин и изменил иконку", false],
    ["Реализуй обработчик", "Обновил обработчик запросов.", true],
    [
      "Составь план миграции",
      "Перед запуском сделайте резервную копию. Затем выполните перенос.",
      true,
    ],
    ["Сверь сборку", "Тесты не прошли.", true],
    ["/review короткий вопрос", "Ок", true],
    ["/ревью Ок", "Ок", true],
    ["Выбери цвет /ревью", "Синий.", true],
    ["Выбери цвет\n/review", "Синий.", true],
    ["Короткий вопрос, см. /review в документации", "Ок", false],
    ["+ревью короткий вопрос", "Ок", false],
    ["-ревью Исправь авторизацию", "Тесты не прошли.", true],
    ["Без ревью исправь авторизацию", "Тесты не прошли.", true],
    [
      "Предложи архитектуру",
      "Решение со сравнением вариантов. ".repeat(10),
      true,
    ],
  ])
    assert.equal(decide("smart", q, a).run, expected, q);
  assert.equal(
    decide("smart", "делай", "Выполнено.", {
      previous: "Внедри миграцию базы данных",
    }).run,
    true,
  );
  assert.equal(
    decide("smart", "делай", "Выполнено.", {
      previous: "Измени только отступы",
    }).run,
    false,
  );
  assert.equal(
    decide("smart", "Посмотри", "Готово.", { files: 2, lines: 7 }).run,
    true,
  );
  assert.equal(
    decide("smart", "Поправь правило", "Обновил AGENTS.md.", { files: 1, lines: 4 })
      .run,
    true,
  );
  assert.equal(decide("smart", "Спасибо", "Готово.").run, false);
});
test("Custom uses shared defaults, overrides criteria and rejects invalid bounds", () => {
  const q = "Реализуй обработчик",
    a = "Обновил код.";
  assert.deepEqual(decide("smart", q, a), decide("custom", q, a, {}, smart));
  for (const diff of [{ threshold: 4 }, { code: 0 }, { change: 0 }]) {
    assert.equal(decide("custom", q, a, {}, { ...smart, ...diff }).run, false);
  }
  assert.equal(
    decide(
      "custom",
      "делай",
      "готово",
      { previous: "Внедри миграцию базы данных" },
      { ...smart, followUps: false },
    ).run,
    false,
  );
  for (const threshold of [0, 3.5, 36]) {
    assert.equal(
      rpcContract.set.input.safeParse({
        threadId: "t",
        review: { ...review, mode: "custom", custom: { ...smart, threshold } },
      }).success,
      false,
    );
  }
  assert.ok(
    rpcContract.set.input.safeParse({
      threadId: "t",
      review: { ...review, mode: "custom", custom: smart },
    }).success,
  );
});
test("no daily quota, identical repeat skipped, explicit request bypasses", async () => {
  const x = setup();
  await x.set(review);
  x.message.text = "Исправь авторизацию";
  for (let i = 0; i < 5; i++) {
    x.message.messageSeq++;
    await x.dispatch();
    await x.idle("Результат " + i);
  }
  assert.equal(x.calls.length, 5);
  assert.ok(x.calls.every((c) => c.parentNotifications === "auto"));
  x.message.messageSeq++;
  await x.dispatch();
  await x.idle("Результат 4");
  assert.equal(x.calls.length, 5);
  x.message.text = "/ревью Исправь авторизацию";
  x.message.messageSeq++;
  await x.dispatch();
  await x.idle("Результат 4");
  assert.equal(x.calls.length, 6);
});
test("reports only the provider cumulative value and never assumes zero", async () => {
  const x = setup();
  await x.set(review);
  await x.dispatch();
  await x.idle();
  assert.equal(x.calls[0].parentNotifications, "auto");
  assert.equal((await x.read()).last.usage, null);
  const total = {
    totalTokens: 620,
    inputTokens: 550,
    outputTokens: 70,
    cachedInputTokens: 400,
  };
  x.saved.set("events", [
    {
      type: "thread/tokenUsage/updated",
      data: { tokenUsage: { total, last: { totalTokens: 5 } } },
    },
  ]);
  assert.deepEqual((await x.read()).last.usage, total);
});
test("clipping preserves tail, no external history", () => {
  const prompt = reviewPrompt(
    "x".repeat(5000) + "END",
    "a".repeat(12000) + "DONE",
  );
  const { request, answer } = JSON.parse(prompt.split("\n").at(-1));
  assert.ok(request.endsWith("END") && request.length <= 1400);
  assert.ok(answer.endsWith("DONE") && answer.length <= 3400);
});

test("new signals are configurable, contextual and do not stack", async () => {
  for (const q of [
    "Объясни, что означает строка «выполните миграцию» в инструкции.",
    "Explain the phrase “deploy to production”.",
    "Проверь статус PR #04",
    "Что такое PR?",
    "Выбери цвет кнопки",
    "Открой PR #15",
    "Thanks!",
  ])
    assert.equal(decide("smart", q, "«Выполните миграцию»").run, false, q);
  assert.equal(
    decide("smart", "Что лучше для нагрузки 5000 RPS, A или B?", "A").run,
    true,
  );
  assert.equal(
    decide("custom", "Review PR #2", "OK", {}, { ...smart, pr: 0 }).run,
    false,
  );
  assert.equal(
    decide(
      "custom",
      "Проверь PR #15, сравни варианты с бюджетом 50",
      "OK",
      {},
      { ...smart, threshold: 5 },
    ).run,
    false,
  );
  const x = setup();
  const { pr, selection, research, ...old } = smart;
  x.saved.set("review/t", {
    ...review,
    mode: "custom",
    custom: { ...old, threshold: 5 },
  });
  assert.deepEqual((await x.read()).review.custom, { ...smart, threshold: 5 });
});

test("PR without diff and research without excerpts spend no automatic call", async () => {
  for (const [q, note] of [
    ["Проверь PR #148 на корректность", /Нужен diff/],
    [
      "Исследуй лицензии библиотек для коммерческого продукта https://example.org",
      /Источники не проверены/,
    ],
  ]) {
    const x = setup();
    await x.set(review);
    x.message.text = q;
    await x.dispatch();
    await x.idle("Можно");
    assert.equal(x.calls.length, 0);
    assert.match((await x.read()).status, note);
    x.message.messageSeq++;
    await x.dispatch({
      experimental_submission: {
        pluginId: "second-opinion",
        data: { once: "force" },
      },
    });
    await x.idle("Можно");
    assert.match(x.calls[0].prompt, /Только проверка логики/);
    assert.match(x.calls[0].prompt, note);
  }
});

test("blind briefs leave out the primary verdict and include the actual evidence", async () => {
  for (const [q, marker] of [
    ["Проверь PR #5\n" + "```diff\n@@ -1 +1 @@\n-false\n+true\n```", "+true"],
    [
      "Исследуй совместимость для выбора библиотеки\nhttps://example.org «Поддерживается начиная с версии 16»",
      "версии 16",
    ],
    ["Сравни A и B при нагрузке 1000 RPS", "1000 RPS"],
  ]) {
    const x = setup();
    x.message.text = q;
    await x.set(review);
    await x.dispatch();
    await x.idle("MAIN_VERDICT");
    assert.equal(x.calls.length, 1, q);
    assert.ok(!x.calls[0].prompt.includes("MAIN_VERDICT"));
    assert.ok(x.calls[0].prompt.includes(marker));
    const last = (await x.read()).last;
    assert.equal(last.text, "Review complete");
    assert.equal(last.seq, x.message.messageSeq);
    x.message.messageSeq++;
    x.message.text = q.replace(marker, marker + "2");
    await x.dispatch();
    await x.idle("MAIN_VERDICT");
    assert.equal(x.calls.length, 2);
  }
});

test("one-shot overrides expire and do not enable a thread", async () => {
  const x = setup();
  const once = (once) =>
    x.dispatch({
      experimental_submission: {
        pluginId: "second-opinion",
        data: { once },
      },
    });
  await once("force");
  await x.idle();
  assert.equal(x.calls.length, 0);
  await x.set(review);
  x.message.text = "Исправь авторизацию";
  await once("skip");
  await x.idle();
  assert.equal(x.calls.length, 0);
  await x.dispatch();
  await x.idle();
  assert.equal(x.calls.length, 1);
  x.message.messageSeq++;
  x.message.text = "Выбери цвет";
  await once("force");
  await x.idle();
  assert.equal(x.calls.length, 2);
  x.message.messageSeq++;
  await x.dispatch();
  await x.idle();
  assert.equal(x.calls.length, 2);
  x.message.messageSeq++;
  x.message.text = "/review Выбери цвет";
  await x.dispatch();
  await x.idle();
  assert.equal(x.calls.length, 3);
  x.message.messageSeq++;
  x.message.text = "Без ревью исправь авторизацию";
  await once("skip");
  await x.idle();
  assert.equal(x.calls.length, 3);
});

test("a missing response is not a successful review and can be retried", async () => {
  const x = setup();
  await x.set(review);
  x.message.text = "Исправь авторизацию";
  await x.dispatch();
  await x.idle();
  x.saved.set("results", []);
  assert.equal((await x.read()).last.phase, "нет результата");
  x.message.messageSeq++;
  await x.dispatch();
  await x.idle();
  assert.equal(x.calls.length, 2);
});
test("clipping prioritizes constraints in the middle and flags incomplete evidence", () => {
  const marker = "Исключение: возврат допускается только один раз.";
  const prompt = reviewPrompt(
    "Проверь",
    "Контекст. ".repeat(260) + marker + "Приложение. ".repeat(180),
  );
  const data = JSON.parse(prompt.split("\n").at(-1));
  assert.equal(data.partial, true);
  assert.ok(data.answer.includes(marker));
  assert.ok(data.answer.length <= 3400);
});

test("a generated comparison draft does not create a review loop", async () => {
  const x = setup();
  await x.set(review);
  x.message.text = "Сопоставь выводы по предыдущей задаче. Реализуй миграцию";
  await x.dispatch();
  await x.idle("Тесты не прошли");
  assert.equal(x.calls.length, 0);
  x.message.text =
    "Compare the conclusions on the previous task. Implement the migration";
  x.message.messageSeq++;
  await x.dispatch();
  await x.idle("Tests failed");
  assert.equal(x.calls.length, 0);
});
test("source excerpts can come from the answer without revealing the conclusion", async () => {
  const x = setup();
  x.message.text = "Исследуй совместимость для выбора библиотеки";
  await x.set(review);
  await x.dispatch();
  await x.idle(
    "MAIN_VERDICT. https://example.org «Минимальная версия системы 14»",
  );
  assert.match(x.calls[0].prompt, /версия системы 14/);
  assert.doesNotMatch(x.calls[0].prompt, /MAIN_VERDICT/);
});
test("a likely credential stops even a forced review", async () => {
  const x = setup();
  await x.set(review);
  await x.dispatch();
  await x.idle("Authorization: Bearer " + "X".repeat(24));
  assert.match((await x.read()).status, /секрет/);
  assert.equal(x.calls.length, 0);
});

test("RPC responses survive the bb JSON boundary in a fresh chat and during review", async () => {
  const x = setup();
  function check(value) {
    assert.deepEqual(JSON.parse(JSON.stringify(value)), value);
    assert.ok(rpcContract.read.output.safeParse(value).success);
  }
  check(await x.read());
  check(await x.set(review));
  await x.dispatch();
  await x.idle();
  x.saved.set("results", []);
  check(await x.read());
  const old = x.saved.get("last/t");
  delete old.seq;
  check(await x.read());
});

test("journal reports billed and estimated tokens separately and records one result", async () => {
  const x = setup();
  const act = (op, fields = {}) =>
    x.handlers.history({ threadId: "t", action: { op, ...fields } });
  await x.set(review);
  await act("diagnostics", { enabled: true });
  await x.dispatch({
    requestedExecution: { providerId: "codex", model: "test-main" },
  });
  await x.idle("sensitive-answer");
  const child = {
    id: "child",
    parentThreadId: "t",
    originPluginId: "second-opinion",
  };
  const { estimateText } = await import("../server.ts");
  await x.handlers["thread.idle"]({
    thread: child,
    lastAssistantText: "Review complete",
  });
  const data = await act("read");
  assert.equal(data.sharing, false);
  assert.equal(data.rows[0].main, "test-main");
  assert.equal(data.rows[0].outcome, "done");
  assert.equal(data.rows[0].usage, null);
  assert.equal(data.rows[0].estimate.input, estimateText(x.calls[0].prompt));
  assert.equal(data.rows[0].estimate.output, estimateText("Review complete"));
  assert.ok(
    data.rows[0].estimate.output > 0 && data.rows[0].estimate.input > 0,
  );
  assert.ok(data.rows[0].trace.includes("answerChars"));
  assert.doesNotMatch(JSON.stringify(data), /sensitive-answer|Review complete/);
  const rate = await act("rate", { id: data.rows[0].id, rating: "useful" });
  assert.equal(rate.rows[0].rating, "useful");
  await x.handlers["thread.failed"]({ thread: child });
  assert.equal((await act("read")).rows[0].outcome, "done");
  await act("clear");
  assert.equal((await act("read")).rows.length, 0);
  assert.equal((await x.read()).last, null);
  assert.deepEqual((await x.read()).review, review);
});
test("journal separates skip and failure, rejects bad ratings and stays off when disabled", async () => {
  const x = setup();
  const act = (op, fields = {}) =>
    x.handlers.history({ threadId: "t", action: { op, ...fields } });
  await x.set(review);
  x.message.text = "Проверь PR #19";
  await x.dispatch();
  await x.idle();
  x.message.text = "Реализуй миграцию базы";
  x.message.messageSeq++;
  x.provider.available = false;
  await x.dispatch();
  await x.idle();
  const data = await act("read");
  assert.deepEqual(
    data.rows.map((r) => r.reason),
    ["unavailable", "diff", "enabled"],
  );
  assert.equal(data.rows[1].task, "pr");
  assert.equal(data.rows[0].threshold, 3);
  await assert.rejects(act("rate", { id: data.rows[1].id, rating: "useful" }));
  await assert.rejects(act("consent", { origin: "http://127.0.0.1:47821" }));
  await act("history", { enabled: false });
  await x.dispatch();
  await x.idle();
  assert.deepEqual((await act("read")).rows, []);
});
test("token estimate uses complete visible response, no double counting when reported", async () => {
  const { summarize } = await import("../metrics.ts");
  const { estimateText } = await import("../server.ts");
  const x = setup();
  await x.set(review);
  await x.dispatch();
  await x.idle();
  const text = "Проверка API. ".repeat(400);
  x.saved.set("results", [{ kind: "conversation", role: "assistant", text }]);
  const total = {
    inputTokens: 4000,
    cachedInputTokens: 2000,
    outputTokens: 5000,
    totalTokens: 9000,
  };
  x.saved.set("events", [
    { type: "thread/tokenUsage/updated", data: { tokenUsage: { total } } },
  ]);
  await x.handlers["thread.idle"]({
    thread: {
      id: "child",
      parentThreadId: "t",
      originPluginId: "second-opinion",
    },
  });
  const last = (await x.read()).last;
  assert.ok(last.text.length < text.length);
  assert.equal(last.estimate.output, estimateText(text.trim()));
  const { rows } = await x.handlers.history({
    threadId: "t",
    action: { op: "read" },
  });
  const summary = summarize(rows);
  assert.equal(summary.tokens, 9000);
  assert.equal(summary.estimated, null);
});

test("first message and later turns honor the chosen review effort, without fallback", async () => {
  const x = setup();
  const data = { ...review, reasoningLevel: "high" };
  await x.dispatch({
    experimental_submission: { pluginId: "second-opinion", data },
  });
  await x.idle();
  assert.deepEqual((await x.read()).review, data);
  assert.equal(x.calls[0].reasoningLevel, "high");
  x.message.messageSeq++;
  await x.set({ ...review, reasoningLevel: "medium" });
  await x.dispatch();
  await x.idle();
  assert.equal(x.calls[1].reasoningLevel, "medium");
  x.message.messageSeq++;
  await x.set({ ...review, reasoningLevel: "unavailable" });
  await x.dispatch();
  await x.idle();
  assert.equal(x.calls.length, 2);
  assert.match((await x.read()).status, /Уровень рассуждения недоступен/);
});
