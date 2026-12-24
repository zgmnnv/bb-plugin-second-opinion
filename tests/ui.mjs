import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, unlinkSync } from "node:fs";
import ts from "typescript";
import { JSDOM } from "jsdom";
const dom = new JSDOM("<!doctype html><body></body>", {
  url: "https://localhost/",
});
for (const key of [
  "window",
  "document",
  "HTMLElement",
  "HTMLInputElement",
  "HTMLTextAreaElement",
  "HTMLSelectElement",
  "HTMLLabelElement",
  "HTMLButtonElement",
  "Element",
  "Node",
  "MutationObserver",
  "Event",
  "KeyboardEvent",
  "MouseEvent",
  "FocusEvent",
  "getComputedStyle",
])
  globalThis[key] = dom.window[key];
// jsdom has no animation frames. A timeout is enough to prove the
// sheet queues a composer focus before the host's own blur frame.
const animationFrames = new Map();
let animationFrameId = 0;
globalThis.requestAnimationFrame = (callback) => {
  const id = ++animationFrameId;
  animationFrames.set(
    id,
    setTimeout(() => {
      animationFrames.delete(id);
      callback(performance.now());
    }, 0),
  );
  return id;
};
globalThis.cancelAnimationFrame = (id) => {
  const handle = animationFrames.get(id);
  if (handle !== undefined) clearTimeout(handle);
  animationFrames.delete(id);
};
dom.window.innerWidth = 500;
const { loadPluginApp, renderSlot } = await import(
  "@get-bb/plugin-sdk/testing/app"
);
const { fireEvent, waitFor } = await import("@testing-library/react");
const file = new URL("../.ui-" + process.pid + ".mjs", import.meta.url);
const compiled = ts.transpileModule(readFileSync("app.tsx", "utf8"), {
  compilerOptions: {
    module: ts.ModuleKind.ESNext,
    jsx: ts.JsxEmit.ReactJSX,
    target: ts.ScriptTarget.ES2022,
  },
}).outputText;
writeFileSync(file, compiled);
const app = await loadPluginApp(() => import(file.href)).finally(() =>
  unlinkSync(file),
);
// The product default is English. These tests cover the Russian labels.
const { setLang } = await import("../i18n.ts");
setLang("ru");
const [ui] = app.composerCustomizations;
const selection = { providerId: "codex", model: "gpt-6" };
const review = { providerId: "claude", model: "opus" };
const sdk = {
  providers: {
    list: async () =>
      ["codex", "claude"].map((id) => ({
        id,
        displayName: id,
        available: true,
        capabilities: { permissionModes: ["accept-edits"] },
      })),
    models: async () => ({ models: [{ id: "opus", displayName: "Opus" }] }),
  },
};
for (const kind of ["thread", "new-thread"])
  test("picker in " + kind, async () => {
    const saved = [];
    const slot = renderSlot(
      ui.experimental_popups[0],
      {},
      {
        composer: {
          scope: {
            kind,
            projectId: "preselect",
            threadId: "t",
            environmentId: "e",
          },
          text: "Hello",
          selection,
        },
        sdk,
        rpc: {
          read: () => ({ review: null, status: "", child: false }),
          set: (input) => {
            saved.push(input);
            return { review, status: "", child: false };
          },
        },
      },
    );
    try {
      const codex = await slot.findByRole("tab", { name: "codex" });
      assert.equal(codex.getAttribute("aria-selected"), "true");
      const claude = slot.getByRole("tab", { name: "claude" });
      assert.ok(
        claude.querySelector(
          '[data-provider-kind="agent"][data-provider-id="claude"]',
        ),
      );
      const option = slot.getByRole("option", { name: "Opus" });
      assert.equal(slot.queryByRole("combobox"), null);
      fireEvent.click(option);
      assert.equal(option.getAttribute("aria-selected"), "true");
      assert.ok(option.querySelector('[data-icon="Check"]'));
      assert.equal(saved.length, 0);
      fireEvent.click(await slot.findByText("Сохранить"));
      if (kind === "thread")
        await waitFor(() =>
          assert.deepEqual(saved, [
            {
              threadId: "t",
              review: { providerId: "codex", model: "opus", auto: false },
            },
          ]),
        );
      else {
        assert.equal(slot.inspection.composer.draft.text, "Hello");
        assert.equal(saved.length, 0);
      }
      assert.deepEqual(slot.inspection.composer.submits, []);
    } finally {
      slot.lifecycle.unmount();
    }
  });

function renderReviewButton(h, options) {
  const Trigger = ui.actions[0].component;
  return renderSlot(
    {
      component: () =>
        h(
          "div",
          { "data-promptbox-action-row": "" },
          h(
            "div",
            {
              "data-promptbox-expanded-only": "",
              "data-promptbox-standard-actions": "",
            },
            h(
              "button",
              { "aria-label": "Модель" },
              h("span", { "data-promptbox-hide-compact": "" }, "high"),
            ),
            h("button", {}, "Auto"),
          ),
          h("div", {}, h(Trigger)),
        ),
    },
    {},
    options,
  );
}
test("saved review button uses the provider icon and catalog name, with effort in the tooltip", async () => {
  const { createElement: h } = await import("react");
  const slot = renderReviewButton(h, {
    composer: {
      scope: {
        kind: "thread",
        projectId: "p",
        threadId: "saved",
        environmentId: "e",
      },
      selection,
    },
    sdk,
    rpc: {
      read: () => ({
        review: { ...review, reasoningLevel: "high" },
        child: false,
        status: "",
      }),
    },
  });
  try {
    const button = await slot.findByRole("button", {
      name: /review model · Opus · High/,
    });
    assert.equal(button.textContent, "Opus");
    assert.ok(button.querySelector('[data-provider-id="claude"]'));
    assert.equal(button.querySelector('[data-icon="CircleCheck"]'), null);
    const consent = slot.getByRole("checkbox", {
      name: "Autoreview",
    });
    assert.equal(button.nextElementSibling, consent);
    assert.equal(consent.getAttribute("aria-checked"), "true");
    assert.ok(consent.querySelector('[data-icon="Check"]'));
    assert.deepEqual(slot.inspection.composer.submits, []);
  } finally {
    slot.lifecycle.unmount();
  }
});
test("the consent checkbox turns automatic review off without changing the model", async () => {
  const { createElement: h } = await import("react");
  const writes = [];
  const slot = renderReviewButton(h, {
    composer: {
      scope: {
        kind: "thread",
        projectId: "p",
        threadId: "saved",
        environmentId: "e",
      },
      selection,
    },
    sdk,
    rpc: {
      read: () => ({ review, status: "", child: false }),
      set: (input) => {
        writes.push(input);
        return { review: input.review, status: "", child: false };
      },
    },
  });
  try {
    const box = await slot.findByRole("checkbox", {
      name: "Autoreview",
    });
    assert.ok(box.querySelector('[data-icon="Check"]'));
    fireEvent.click(box);
    await waitFor(() => assert.equal(writes.length, 1));
    assert.equal(box.getAttribute("aria-checked"), "false");
    assert.equal(box.querySelector('[data-icon="Check"]'), null);
    assert.equal(writes[0].review.auto, false);
    assert.equal(writes[0].review.providerId, review.providerId);
    assert.equal(writes[0].review.model, review.model);
    assert.deepEqual(slot.inspection.composer.submits, []);
  } finally {
    slot.lifecycle.unmount();
  }
});
test("review button follows the main picker, including localized bb, and unmounts cleanly", async () => {
  const { createElement: h } = await import("react");
  const slot = renderReviewButton(h, {
    composer: { scope: { kind: "new-thread", projectId: "p" }, selection },
    sdk,
  });
  try {
    const picker = await slot.findByRole("button", { name: /review model/ });
    const consent = slot.getByRole("checkbox", {
      name: "Autoreview",
    });
    assert.equal(consent.disabled, true);
    assert.equal(consent.getAttribute("aria-checked"), "false");
    assert.equal(consent.querySelector('[data-icon="Check"]'), null);
    assert.equal(picker.nextElementSibling, consent);
    assert.ok(picker.querySelector('[data-icon="CircleCheck"]'));
    assert.ok(picker.querySelector('[data-icon="ChevronDown"]'));
    const main = slot.getByRole("button", { name: "Модель" });
    assert.equal(main.nextElementSibling.firstElementChild, picker);
    assert.equal(
      main.nextElementSibling.nextElementSibling.textContent,
      "Auto",
    );
  } finally {
    slot.lifecycle.unmount();
  }
  assert.equal(document.querySelector('[aria-label^="review model"]'), null);
});

test("disable uses an explicit action and never sends a prompt", async () => {
  const writes = [];
  const slot = renderSlot(
    ui.experimental_popups[0],
    {},
    {
      composer: {
        scope: {
          kind: "thread",
          threadId: "t",
          projectId: "p",
          environmentId: "e",
        },
        selection,
      },
      sdk,
      rpc: {
        read: () => ({
          review,
          status: "Включено для следующих сообщений",
          child: false,
        }),
        set: (input) => {
          writes.push(input);
          return { review: null, status: "", child: false };
        },
      },
    },
  );
  try {
    const select = await slot.findByRole("option", { name: "Opus" });
    assert.ok(!slot.queryByText("Включено для следующих сообщений"));

    assert.ok(
      document.activeElement === select,
      document.activeElement?.tagName,
    );
    const off = slot.getByRole("button", { name: "Выкл." });
    fireEvent.click(off);
    assert.equal(writes.length, 0);
    fireEvent.click(slot.getByText("Отключить"));
    await waitFor(() =>
      assert.deepEqual(writes, [{ threadId: "t", review: null }]),
    );
    assert.deepEqual(slot.inspection.composer.submits, []);
  } finally {
    slot.lifecycle.unmount();
  }
});

test("provider tabs support arrow keys, include the main provider and never save on navigation", async () => {
  const writes = [];
  const slot = renderSlot(
    ui.experimental_popups[0],
    {},
    {
      composer: {
        scope: {
          kind: "thread",
          threadId: "t",
          projectId: "p",
          environmentId: "e",
        },
        selection,
      },
      sdk: {
        providers: {
          list: async () => [
            ...(await sdk.providers.list()),
            {
              id: "acp-grok",
              displayName: "Grok Build",
              available: true,
              capabilities: { permissionModes: ["accept-edits"] },
            },
          ],
          models: async ({ providerId }) =>
            providerId === "acp-grok"
              ? { models: [{ id: "grok-4.7", displayName: "Grok 4.7" }] }
              : sdk.providers.models(),
        },
      },
      rpc: {
        read: () => ({ review, status: "", child: false }),
        set: (input) => {
          writes.push(input);
          return { review: input.review, status: "", child: false };
        },
      },
    },
  );
  try {
    const main = await slot.findByRole("tab", { name: "codex" });
    assert.equal(main.getAttribute("aria-selected"), "false");
    const first = slot.getByRole("tab", { name: "claude" });
    assert.equal(first.getAttribute("aria-selected"), "true");
    assert.equal(slot.getAllByRole("tab").length, 3);
    fireEvent.keyDown(first, { key: "ArrowRight" });
    assert.equal(
      document.activeElement,
      slot.getByRole("tab", { name: "Grok Build" }),
    );
    assert.equal(slot.queryByText("Opus"), null);
    assert.equal(slot.queryByText("Сохранить"), null);
    fireEvent.click(slot.getByText("Grok 4.7"));
    assert.deepEqual(writes, []);
    fireEvent.click(slot.getByText("Сохранить"));
    await waitFor(() =>
      assert.deepEqual(writes, [
        {
          threadId: "t",
          review: { providerId: "acp-grok", model: "grok-4.7", auto: true },
        },
      ]),
    );
  } finally {
    slot.lifecycle.unmount();
  }
});

test("Smart default, Custom edits, reset and save apply only in the selected dialog", async () => {
  const writes = [];
  const slot = renderSlot(
    ui.experimental_popups[0],
    {},
    {
      composer: {
        scope: {
          kind: "thread",
          threadId: "t",
          projectId: "p",
          environmentId: "e",
        },
        selection,
      },
      sdk,
      rpc: {
        read: () => ({ review, status: "", child: false }),
        set: (input) => {
          writes.push(input);
          return { review: input.review, status: "", child: false };
        },
      },
    },
  );
  try {
    const initial = await slot.findByRole("button", { name: "Smart" });
    assert.equal(initial.getAttribute("aria-pressed"), "true");
    fireEvent.click(slot.getByRole("button", { name: "Custom" }));
    const threshold = slot.getByRole("spinbutton", { name: "Порог запуска" });
    assert.equal(threshold.value, "3");
    fireEvent.change(threshold, { target: { value: "5" } });
    assert.equal(threshold.value, "5");
    fireEvent.click(slot.getByText("Сбросить к Smart"));
    assert.equal(threshold.value, "3");
    fireEvent.change(slot.getByLabelText("Изменение кода"), {
      target: { value: "4" },
    });
    assert.equal(slot.queryByRole("button", { name: "Готово" }), null);
    assert.equal(slot.getAllByRole("button", { name: "Сохранить" }).length, 1);
    fireEvent.click(slot.getByRole("button", { name: "Модели" }));
    assert.equal(writes.length, 0);
    assert.equal(slot.queryByLabelText("Изменение кода"), null);
    fireEvent.click(slot.getByRole("button", { name: "Custom" }));
    assert.equal(slot.getByLabelText("Изменение кода").value, "4");
    fireEvent.click(slot.getByText("Сигналы"));
    fireEvent.change(slot.getByLabelText("Сбой тестов или сборки"), {
      target: { value: "5" },
    });
    fireEvent.click(slot.getByText("Объём"));
    fireEvent.change(slot.getByLabelText("Файлов от"), {
      target: { value: "3" },
    });
    fireEvent.click(slot.getByText("Условия"));
    fireEvent.click(slot.getByLabelText("Пропускать статусы и уточнения"));
    assert.equal(writes.length, 0);
    fireEvent.click(slot.getByText("Сохранить"));
    await waitFor(() => assert.equal(writes.length, 1));
    assert.equal(writes[0].review.custom.failed, 5);
    assert.equal(writes[0].review.custom.files, 3);
    assert.equal(writes[0].review.custom.skipRoutine, false);
    assert.equal(writes[0].threadId, "t");
    assert.equal(writes[0].review.mode, "custom");
    assert.equal(writes[0].review.custom.code, 4);
    assert.equal("notify" in writes[0].review.custom, false);
  } finally {
    slot.lifecycle.unmount();
  }
});

test("last review usage and reason are visible without waking an agent", async () => {
  const slot = renderSlot(
    ui.experimental_popups[0],
    {},
    {
      composer: {
        scope: {
          kind: "thread",
          threadId: "t",
          projectId: "p",
          environmentId: "e",
        },
        selection,
      },
      sdk,
      rpc: {
        read: () => ({
          review,
          status: "Запуск · Баллы 4 · порог 3",
          child: false,
          last: {
            id: "child",
            model: "opus",
            phase: "завершено",
            usage: {
              totalTokens: 612,
              inputTokens: 512,
              cachedInputTokens: 300,
              outputTokens: 100,
            },
          },
        }),
      },
    },
  );
  try {
    fireEvent.click(await slot.findByText("Ревью · 612 ток."));
    assert.ok(slot.getByText(/Вход 512/));
    assert.deepEqual(slot.inspection.composer.submits, []);
  } finally {
    slot.lifecycle.unmount();
  }
});

function reviewMenu(text, state = {}) {
  return renderSlot(
    ui.experimental_popups[0],
    {},
    {
      composer: {
        scope: {
          kind: "thread",
          threadId: "t",
          projectId: "p",
          environmentId: "e",
        },
        selection,
        text,
      },
      sdk,
      rpc: { read: () => ({ review, status: "", child: false, ...state }) },
    },
  );
}
test("the review menu does not offer a one-off send", async () => {
  const slot = reviewMenu("Проверь функцию");
  try {
    await slot.findByRole("option", { name: "Opus" });
    assert.equal(slot.queryByText("Отправить с ревью"), null);
    assert.equal(slot.queryByText("Без ревью"), null);
    assert.equal(slot.queryByText(/\+ревью/), null);
    assert.deepEqual(slot.inspection.composer.submits, []);
  } finally {
    slot.lifecycle.unmount();
  }
});
test("comparison creates a draft without sending or replacing user input", async () => {
  for (const text of ["", "Мой черновик"]) {
    const slot = reviewMenu(text, {
      seq: 19,
      status: "Запуск · 3",
      last: {
        id: "child",
        seq: 19,
        model: "opus",
        phase: "завершено",
        text: "Нет теста на пустой список",
        usage: null,
      },
    });
    try {
      fireEvent.click(await slot.findByText("Ревью · завершено"));
      const button = slot.getByText(/Сопоставить выводы/);
      fireEvent.click(button);
      if (text) assert.equal(slot.inspection.composer.draft.text, text);
      else
        assert.match(
          slot.inspection.composer.draft.text,
          /Нет теста на пустой список/,
        );
      assert.deepEqual(slot.inspection.composer.submits, []);
    } finally {
      slot.lifecycle.unmount();
    }
  }
});

test("latest decision is attached only to the reviewed user message", async () => {
  const { createElement: h } = await import("react");
  const metadata = app.messageMetadata[0];
  assert.equal(metadata.placement, "actionRow");
  const row = (messageSeq) =>
    h(metadata.component, {
      message: { threadId: "t", role: "user", initiator: "user", messageSeq },
    });
  const slot = renderSlot(
    {
      component: () =>
        h("div", {}, h(ui.actions[0].component), row(12), row(14)),
    },
    {},
    {
      composer: {
        scope: {
          kind: "thread",
          threadId: "t",
          projectId: "p",
          environmentId: "e",
        },
        selection,
      },
      sdk,
      rpc: {
        read: () => ({
          seq: 14,
          review,
          status: "Пропуск · Нужен diff",
          child: false,
        }),
      },
    },
  );
  try {
    await slot.findByText("Нужен diff");
    assert.equal(slot.getAllByText("Нужен diff").length, 1);
  } finally {
    slot.lifecycle.unmount();
  }
});

test("history panel rates a review, previews consent and confirms deletion", async () => {
  const actions = [];
  const rpcState = {
    enabled: true,
    origin: "http://127.0.0.1:47821",
    connected: true,
    sharing: false,
    deleting: false,
    error: false,
    diagnostics: false,
    preview: { version: "0.4.0", events: [] },
    rows: [
      {
        id: "r1",
        at: Date.now(),
        task: "code",
        outcome: "done",
        detail: "OK",
        reason: "score",
        mode: "smart",
        rating: null,
        child: "child",
        seq: 1,
        main: "test",
        review: "opus",
        ms: 1000,
        estimate: { input: 50, output: 10 },
        usage: null,
      },
    ],
  };
  const slot = renderSlot(
    ui.experimental_popups[0],
    {},
    {
      composer: {
        scope: {
          kind: "thread",
          threadId: "t",
          projectId: "p",
          environmentId: "e",
        },
        selection,
      },
      sdk,
      rpc: {
        read: () => ({ review, status: "", child: false }),
        history: ({ action }) => {
          actions.push(action);
          if (action.op === "clear") return { ...rpcState, rows: [] };
          if (action.op === "rate")
            return {
              ...rpcState,
              rows: [{ ...rpcState.rows[0], rating: action.rating }],
            };
          return rpcState;
        },
      },
    },
  );
  try {
    fireEvent.click(await slot.findByText("История и статистика"));
    fireEvent.click(await slot.findByText("Полезно"));
    await waitFor(() =>
      assert.equal(
        slot.getByText("Полезно").getAttribute("aria-pressed"),
        "true",
      ),
    );
    fireEvent.click(slot.getByText(/Данные и диагностика/));
    fireEvent.click(slot.getByText("Очистить историю"));
    assert.deepEqual(
      actions.map((a) => a.op),
      ["read", "rate"],
    );
    fireEvent.click(slot.getByText("Удалить записи"));
    await slot.findByText("Событий пока нет");
    assert.deepEqual(
      actions.map((a) => a.op),
      ["read", "rate", "clear"],
    );
  } finally {
    slot.lifecycle.unmount();
  }
});

test("history and the skip reason stay beside the model list on a wide window", async () => {
  const previous = dom.window.innerWidth;
  dom.window.innerWidth = 1100;
  const slot = reviewMenu("", { status: "Пропуск · Нужен diff" });
  try {
    const reason = await slot.findByRole("button", { name: "Пропуск · причина" });
    fireEvent.click(reason);
    assert.equal(reason.getAttribute("aria-expanded"), "true");
    assert.equal(slot.queryByText("Пропуск · Нужен diff"), null);
    assert.ok(slot.getByRole("listbox", { name: "review model" }));
    const history = slot.getByRole("button", { name: "История и статистика" });
    fireEvent.click(history);
    assert.equal(history.getAttribute("aria-expanded"), "true");
    assert.equal(reason.getAttribute("aria-expanded"), "false");
    assert.equal(slot.queryByRole("button", { name: "Обновить" }), null);
    assert.equal(slot.queryByRole("button", { name: "Модели" }), null);
    assert.ok(slot.getByRole("listbox", { name: "review model" }));
  } finally {
    slot.lifecycle.unmount();
    dom.window.innerWidth = previous;
  }
});

const levelsSdk = {
  providers: {
    list: sdk.providers.list,
    models: async () => ({
      models: [
        {
          id: "opus",
          displayName: "Opus",
          defaultReasoningEffort: "medium",
          supportedReasoningEfforts: [
            { reasoningEffort: "medium" },
            { reasoningEffort: "high" },
            { reasoningEffort: "stronger", label: "Very High" },
          ],
        },
        { id: "other", displayName: "Other", supportedReasoningEfforts: [] },
      ],
    }),
  },
};
function draftPicker(projectId, text = "") {
  return renderSlot(
    ui.experimental_popups[0],
    {},
    {
      composer: { scope: { kind: "new-thread", projectId }, selection, text },
      sdk: levelsSdk,
    },
  );
}
test("effort is model-specific, and can be reset to the provider default", async () => {
  const slot = draftPicker("levels");
  try {
    const opus = await slot.findByRole("option", { name: "Opus" });
    fireEvent.click(opus);
    const effort = slot.getByRole("combobox", { name: "Уровень рассуждения" });
    assert.deepEqual(
      Array.from(effort.options, (o) => o.value),
      ["", "medium", "high", "stronger"],
    );
    fireEvent.change(effort, { target: { value: "stronger" } });
    assert.equal(effort.value, "stronger");
    fireEvent.click(slot.getByRole("option", { name: "Other" }));
    assert.equal(slot.queryByRole("combobox"), null);
    fireEvent.click(opus);
    assert.equal(slot.getByRole("combobox").value, "");
  } finally {
    slot.lifecycle.unmount();
  }
});
for (const method of ["Enter", "submit", "off"]) {
  test(
    "empty draft can save, reopen, and use review only for its own first send via " +
      method,
    async () => {
      const { createElement: h } = await import("react");
      const projectId = "new-" + method;
      let slot = draftPicker(projectId);
      try {
        fireEvent.click(await slot.findByRole("option", { name: "Opus" }));
        fireEvent.change(slot.getByRole("combobox"), {
          target: { value: "high" },
        });
        fireEvent.click(slot.getByText("Сохранить"));
        assert.deepEqual(slot.inspection.composer.submits, []);
        assert.equal(slot.inspection.composer.draft.text, "");
      } finally {
        slot.lifecycle.unmount();
      }
      slot = draftPicker(projectId + "-other");
      try {
        assert.equal(
          (await slot.findByRole("option", { name: "Opus" })).getAttribute(
            "aria-selected",
          ),
          "false",
        );
      } finally {
        slot.lifecycle.unmount();
      }
      slot = draftPicker(projectId);
      try {
        assert.equal(
          (await slot.findByRole("option", { name: "Opus" })).getAttribute(
            "aria-selected",
          ),
          "true",
        );
        assert.equal(slot.getByRole("combobox").value, "high");
        if (method === "off") {
          fireEvent.click(slot.getByRole("button", { name: "Выкл." }));
          fireEvent.click(slot.getByText("Отключить"));
        }
      } finally {
        slot.lifecycle.unmount();
      }
      const options = {
        composer: {
          scope: { kind: "new-thread", projectId },
          selection,
          text: "Do it",
        },
        sdk: levelsSdk,
      };
      slot = renderSlot(
        {
          component: () =>
            h(
              "div",
              {},
              h(ui.banners[0].component),
              h(
                "form",
                { "data-promptbox": "" },
                h(
                  "div",
                  { "data-promptbox-editor-content": "" },
                  h("div", { role: "textbox", contentEditable: true }),
                ),
              ),
            ),
        },
        {},
        options,
      );
      try {
        const editor = slot.getByRole("textbox");
        const form = editor.closest("form");
        for (const flag of [
          "shiftKey",
          "ctrlKey",
          "metaKey",
          "altKey",
          "isComposing",
        ]) {
          assert.equal(
            fireEvent.keyDown(editor, { key: "Enter", [flag]: true }),
            true,
          );
        }
        const typeahead = document.createElement("div");
        typeahead.dataset.promptboxTypeaheadMenu = "";
        form.append(typeahead);
        assert.equal(fireEvent.keyDown(editor, { key: "Enter" }), true);
        typeahead.remove();
        assert.deepEqual(slot.inspection.composer.submits, []);
        const native =
          method === "submit"
            ? fireEvent.submit(form)
            : fireEvent.keyDown(editor, { key: "Enter" });
        assert.equal(native, method === "off");
        assert.deepEqual(
          slot.inspection.composer.submits,
          method === "off"
            ? []
            : [
                {
                  experimental_data: {
                    providerId: "codex",
                    model: "opus",
                    reasoningLevel: "high",
                    auto: false,
                  },
                },
              ],
        );
      } finally {
        slot.lifecycle.unmount();
      }
      slot = draftPicker(projectId);
      try {
        assert.equal(
          (await slot.findByRole("option", { name: "Opus" })).getAttribute(
            "aria-selected",
          ),
          "false",
        );
      } finally {
        slot.lifecycle.unmount();
      }
    },
  );
}

test("a phone chooses a review model from the sheet, not the hidden row", async () => {
  const { createElement: h } = await import("react");
  const { within } = await import("@testing-library/react");
  const original = window.matchMedia;
  const previousViewport = dom.window.visualViewport;
  dom.window.visualViewport = {
    offsetTop: 140,
    offsetLeft: 0,
    width: 390,
    height: 420,
    addEventListener() {},
    removeEventListener() {},
  };
  window.matchMedia = (query) => ({
    matches: true,
    media: query,
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent() {
      return false;
    },
  });
  const Trigger = ui.actions[0].component;
  const slot = renderSlot(
    {
      component: () =>
        h(
          "form",
          { "data-promptbox": "" },
          h(
            "div",
            { "data-promptbox-action-row": "" },
            h(
              "div",
              {
                "data-promptbox-expanded-only": "",
                "data-promptbox-standard-actions": "",
              },
              h("button", { "aria-label": "Модель" }, "Main"),
            ),
            h(
              "div",
              { "data-promptbox-standard-actions": "" },
              h("button", { type: "submit" }, "Send"),
            ),
            h("div", {}, h(Trigger)),
          ),
        ),
    },
    {},
    {
      composer: {
        scope: {
          kind: "thread",
          projectId: "p",
          threadId: "phone",
          environmentId: "e",
        },
        selection,
      },
      sdk,
      rpc: { read: () => ({ review, status: "", child: false }) },
    },
  );
  try {
    const opener = await slot.findByRole("button", { name: /review model/ });
    const cluster = opener.parentElement?.parentElement;
    assert.equal(cluster?.hasAttribute("data-promptbox-expanded-only"), false);
    assert.equal(cluster?.firstElementChild?.contains(opener), true);
    assert.equal(opener.getAttribute("aria-expanded"), "false");
    assert.ok(opener.querySelector('[data-icon="ChevronDown"]'));
    assert.match(opener.textContent, /Ревью/);
    fireEvent.click(opener);
    const dialog = await waitFor(() => {
      const node = document.querySelector('[role="dialog"][aria-label="review model"]');
      assert.ok(node);
      return node;
    });
    const overlay = dialog.parentElement;
    assert.equal(overlay?.getAttribute("data-bb-plugin-sheet"), "dropdown");
    assert.equal(overlay?.style.top, "140px");
    assert.equal(overlay?.style.height, "420px");
    assert.equal(overlay?.style.width, "390px");
    assert.equal(dialog.classList.contains("rounded-t-2xl"), true);
    assert.equal(dialog.classList.contains("inset-0"), false);
    assert.equal(dialog.style.bottom, "0px");
    const height = Number.parseFloat(dialog.style.height);
    assert.ok(height >= 240 && height < 420);
    const view = within(dialog);
    assert.equal(view.getByRole("checkbox", { name: "Autoreview" }).getAttribute("aria-checked"), "true");
    const option = await view.findByRole("option", { name: "Opus" });
    fireEvent.click(option);
    assert.equal(option.getAttribute("aria-selected"), "true");
    const grab = dialog.querySelector("[data-sheet-grab]");
    assert.ok(grab);
    fireEvent.pointerDown(grab, { clientY: 8, pointerId: 1, button: 0 });
    fireEvent.pointerMove(grab, { clientY: 24, pointerId: 1 });
    fireEvent.pointerUp(grab, { clientY: 24, pointerId: 1 });
    assert.ok(document.querySelector('[role="dialog"]'));
    fireEvent.pointerDown(grab, { clientY: 8, pointerId: 1, button: 0 });
    fireEvent.pointerMove(grab, { clientY: 160, pointerId: 1 });
    fireEvent.pointerUp(grab, { clientY: 160, pointerId: 1 });
    await waitFor(() =>
      assert.equal(document.querySelector('[role="dialog"]'), null),
    );
  } finally {
    window.matchMedia = original;
    dom.window.visualViewport = previousViewport;
    slot.lifecycle.unmount();
  }
});

test("phone sheet keeps the draft through every control", async () => {
  const { createElement: h } = await import("react");
  const { createEvent, within } = await import("@testing-library/react");
  const originalMedia = window.matchMedia;
  const previousWidth = dom.window.innerWidth;
  // Wide enough that Custom and history used to open a side popover.
  dom.window.innerWidth = 820;
  window.matchMedia = (query) => ({
    matches: true,
    media: query,
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent() {
      return false;
    },
  });
  const createObjectURL = URL.createObjectURL;
  const revokeObjectURL = URL.revokeObjectURL;
  URL.createObjectURL = () => "blob:second-opinion";
  URL.revokeObjectURL = () => {};
  const anchorClick = dom.window.HTMLAnchorElement.prototype.click;
  dom.window.HTMLAnchorElement.prototype.click = function () {
    if (this.download) return;
    return anchorClick.call(this);
  };
  const writes = [];
  const actions = [];
  const base = {
    enabled: true,
    origin: "http://127.0.0.1:47821",
    connected: true,
    sharing: false,
    deleting: false,
    error: true,
    diagnostics: false,
    preview: { version: "0.4.0", events: [] },
    rows: Array.from({ length: 11 }, (_, index) => ({
      id: "r" + index,
      at: Date.now(),
      task: "code",
      outcome: index === 0 ? "done" : "skipped",
      detail: "OK",
      reason: "score",
      mode: "smart",
      rating: null,
      child: index === 0 ? "child" : null,
      seq: 1,
      main: "test",
      review: "opus",
      ms: 1000,
      estimate: null,
      usage: null,
    })),
  };
  let historyState = base;
  const phoneSdk = {
    providers: {
      list: async () =>
        ["codex", "claude"].map((id) => ({
          id,
          displayName: id,
          available: true,
          capabilities: { permissionModes: ["accept-edits"] },
        })),
      models: async ({ providerId }) =>
        providerId === "codex"
          ? { models: [{ id: "gpt", displayName: "GPT" }] }
          : {
              models: [
                {
                  id: "opus",
                  displayName: "Opus",
                  defaultReasoningEffort: "medium",
                  supportedReasoningEfforts: [
                    { reasoningEffort: "medium", label: "Medium" },
                    { reasoningEffort: "high", label: "High" },
                  ],
                },
                {
                  id: "sonnet",
                  displayName: "Sonnet",
                  supportedReasoningEfforts: [
                    { reasoningEffort: "low", label: "Low" },
                  ],
                },
              ],
            },
    },
  };
  const reviewState = {
    review: { providerId: "claude", model: "opus", auto: true, mode: "smart" },
    status: "Запуск · Баллы 4 · порог 3",
    seq: 4,
    child: false,
    last: {
      id: "child",
      model: "opus",
      phase: "завершено",
      text: "оценка",
      seq: 4,
      reason: "score",
      usage: {
        totalTokens: 10,
        inputTokens: 6,
        cachedInputTokens: 1,
        outputTokens: 3,
      },
    },
  };
  const Trigger = ui.actions[0].component;
  const slot = renderSlot(
    {
      component: () =>
        h(
          "form",
          { "data-promptbox": "" },
          h("textarea", { "aria-label": "Черновик" }),
          h(
            "div",
            { "data-promptbox-action-row": "" },
            h("div", { "data-promptbox-standard-actions": "" }),
            h("div", {}, h(Trigger)),
          ),
        ),
    },
    {},
    {
      composer: {
        scope: {
          kind: "thread",
          projectId: "p",
          threadId: "phone-walk",
          environmentId: "e",
        },
        selection,
        text: "",
      },
      sdk: phoneSdk,
      rpc: {
        read: () => reviewState,
        set: (input) => {
          writes.push(input);
          return { ...reviewState, review: input.review };
        },
        history: ({ action }) => {
          actions.push(action);
          if (action.op === "clear") historyState = { ...historyState, rows: [] };
          else if (action.op === "history")
            historyState = { ...historyState, enabled: action.enabled };
          else if (action.op === "diagnostics")
            historyState = { ...historyState, diagnostics: action.enabled };
          else if (action.op === "consent")
            historyState = { ...historyState, sharing: true, error: false };
          else if (action.op === "revoke")
            historyState = { ...historyState, sharing: false };
          else if (action.op === "rate")
            historyState = {
              ...historyState,
              rows: historyState.rows.map((row) =>
                row.id === action.id ? { ...row, rating: action.rating } : row,
              ),
            };
          else if (action.op === "retry")
            historyState = { ...historyState, error: false };
          return historyState;
        },
      },
    },
  );
  const sheet = () =>
    document.querySelector('[role="dialog"][aria-label="review model"]');
  const view = () => within(sheet());
  async function settle() {
    await waitFor(() => {
      for (const box of sheet().querySelectorAll("fieldset"))
        assert.equal(box.hasAttribute("disabled"), false);
    });
  }
  function press(node, what = node.textContent) {
    const down = createEvent.pointerDown(node, {
      pointerId: 4,
      button: 0,
      clientX: 16,
      clientY: 16,
      bubbles: true,
      cancelable: true,
    });
    fireEvent(node, down);
    assert.equal(down.defaultPrevented, true, what);
    fireEvent.pointerUp(node, {
      pointerId: 4,
      button: 0,
      clientX: 16,
      clientY: 16,
    });
    assert.notEqual(document.activeElement, node, "focus moved to " + what);
  }
  function tap(node, what = node.textContent) {
    press(node, what);
    assert.ok(sheet(), "sheet closed after " + what);
  }
  try {
    const field = slot.getByRole("textbox", { name: "Черновик" });
    const opener = await slot.findByRole("button", { name: /review model/ });
    fireEvent.click(opener);
    assert.equal(document.activeElement, opener);
    assert.ok(sheet());
    assert.equal(sheet().parentElement?.getAttribute("data-bb-plugin-sheet"), "dropdown");
    const opus = await view().findByRole("option", { name: "Opus" });
    assert.equal(opus.getAttribute("aria-selected"), "true");
    assert.equal(view().getByRole("checkbox", { name: "Autoreview" }).getAttribute("aria-checked"), "true");
    assert.equal(view().getByRole("tab", { name: "claude" }).getAttribute("aria-selected"), "true");

    function blank(node, what) {
      const down = createEvent.pointerDown(node, {
        pointerId: 7,
        button: 0,
        clientX: 16,
        clientY: 16,
        bubbles: true,
        cancelable: true,
      });
      fireEvent(node, down);
      assert.equal(down.defaultPrevented, true, what);
      fireEvent.pointerUp(node, {
        pointerId: 7,
        button: 0,
        clientX: 16,
        clientY: 16,
      });
      assert.ok(sheet(), "sheet closed after " + what);
      assert.equal(
        view().getByRole("option", { name: "Opus" }).getAttribute("aria-selected"),
        "true",
        what,
      );
      assert.equal(document.activeElement, opener, what);
    }
    blank(sheet(), "dialog surface");
    blank(view().getByRole("listbox", { name: "review model" }), "model list");
    blank(view().getByText("Модель ревью"), "title");
    const scroller = view().getByRole("listbox", { name: "review model" }).parentElement;
    const previousOverflow = scroller.style.overflowY;
    scroller.style.overflowY = "auto";
    scroller.setAttribute("data-sheet-overflows", "");
    // jsdom spins if the focused composer button receives an uncancelled
    // pointerdown. Moving the caret into the draft stays inside the form,
    // so the sheet does not pull focus back before the gesture.
    field.focus();
    const scrolling = createEvent.pointerDown(scroller, {
      pointerId: 7,
      button: 0,
      clientX: 16,
      clientY: 16,
      bubbles: true,
      cancelable: true,
    });
    fireEvent(scroller, scrolling);
    scroller.style.overflowY = previousOverflow;
    scroller.removeAttribute("data-sheet-overflows");
    assert.equal(scrolling.defaultPrevented, false, "scrolling list");
    fireEvent.pointerUp(scroller, {
      pointerId: 7,
      button: 0,
      clientX: 16,
      clientY: 16,
    });
    assert.ok(sheet(), "sheet closed after scrolling list");
    assert.equal(document.activeElement, field);
    const focused = slot.inspection.composer.focusCount;
    field.focus();
    field.dispatchEvent(new dom.window.FocusEvent("focusout", { bubbles: true }));
    // waitFor observes DOM mutations and spins once focus returns to the button.
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(document.activeElement, opener);
    assert.equal(slot.inspection.composer.focusCount, focused);
    assert.ok(sheet());
    assert.equal(
      view().getByRole("option", { name: "Opus" }).getAttribute("aria-selected"),
      "true",
    );
    assert.equal(document.activeElement, opener);
    assert.equal(view().queryByRole("button", { name: "Ревью · 10 ток." }), null);
    assert.equal(view().queryByRole("button", { name: "История и оценка ревью" }), null);
    assert.equal(view().queryByRole("button", { name: "Выкл." }), null);
    assert.ok(view().getByRole("button", { name: "Режимы" }));

    tap(view().getByRole("button", { name: "Режимы" }));
    tap(view().getByRole("button", { name: "Ревью · 10 ток." }));
    assert.ok(view().getByText(/Вход 6/));
    assert.equal(view().queryByRole("listbox"), null);
    assert.equal(document.querySelector('[aria-label="Решение о ревью"]'), null);
    tap(view().getByRole("button", { name: "Модели" }));
    assert.equal(view().getByRole("option", { name: "Opus" }).getAttribute("aria-selected"), "true");

    tap(view().getByRole("button", { name: "Режимы" }));
    tap(view().getByRole("button", { name: "История и оценка ревью" }));
    assert.equal(view().queryByRole("listbox"), null);
    assert.equal(document.querySelector('[aria-label="История чата"]'), null);
    const refresh = await view().findByRole("button", { name: "Обновить" });
    await settle();
    tap(refresh);
    await settle();
    assert.equal(view().getAllByRole("button", { name: "К задаче" }).length, 10);
    tap(view().getByRole("button", { name: "Показать ещё" }));
    assert.equal(view().getAllByRole("button", { name: "К задаче" }).length, 11);
    tap(await view().findByRole("button", { name: "Полезно" }));
    await waitFor(() =>
      assert.equal(view().getByRole("button", { name: "Полезно" }).getAttribute("aria-pressed"), "true"),
    );
    await settle();
    tap(view().getByRole("button", { name: "Не помогло" }));
    await settle();
    tap(view().getByRole("button", { name: "Ошибка модели" }));
    await settle();
    const diagnostics = view().getByText(/Данные и диагностика/);
    tap(diagnostics);
    assert.equal(diagnostics.closest("details").open, true);
    tap(view().getByRole("checkbox", { name: "Расширенная диагностика" }));
    await waitFor(() => assert.equal(view().getByRole("checkbox", { name: "Расширенная диагностика" }).checked, true));
    await settle();
    tap(view().getByRole("button", { name: "Повторить" }));
    await settle();
    tap(view().getByRole("button", { name: "Разрешить отправку для этого чата" }));
    await waitFor(() => view().getByRole("button", { name: "Отключить и удалить на сервере" }));
    await settle();
    tap(view().getByRole("button", { name: "Отключить и удалить на сервере" }));
    await settle();
    tap(view().getByRole("button", { name: "Экспорт JSON" }));
    tap(view().getByRole("checkbox", { name: "Локальная история · 100 событий" }));
    assert.ok(view().getByText(/Отключить историю и удалить записи/));
    tap(view().getByRole("button", { name: "Отмена" }));
    assert.equal(view().queryByText("Отключить историю и удалить записи?"), null);
    tap(view().getByRole("button", { name: "Очистить историю" }));
    tap(view().getByRole("button", { name: "Отмена" }));
    assert.equal(view().queryByText("Очистить журнал и отключить отправку?"), null);
    tap(view().getByRole("button", { name: "Модели" }));
    assert.equal(view().getByRole("option", { name: "Opus" }).getAttribute("aria-selected"), "true");
    assert.equal(document.activeElement, opener);

    tap(view().getByRole("checkbox", { name: "Autoreview" }));
    await waitFor(() =>
      assert.equal(view().getByRole("checkbox", { name: "Autoreview" }).getAttribute("aria-checked"), "false"),
    );
    tap(view().getByRole("checkbox", { name: "Autoreview" }));
    await waitFor(() =>
      assert.equal(view().getByRole("checkbox", { name: "Autoreview" }).getAttribute("aria-checked"), "true"),
    );
    assert.deepEqual(
      writes.map((item) => item.review.auto),
      [false, true],
    );
    assert.equal(writes[0].review.model, "opus");

    tap(view().getByRole("tab", { name: "codex" }));
    assert.equal(view().getByRole("option", { name: "GPT" }).getAttribute("aria-selected"), "false");
    tap(view().getByRole("tab", { name: "claude" }));
    assert.equal(view().getByRole("option", { name: "Opus" }).getAttribute("aria-selected"), "true");
    tap(view().getByRole("button", { name: "High" }));
    assert.equal(view().getByRole("button", { name: "High" }).getAttribute("aria-pressed"), "true");
    tap(view().getByRole("tab", { name: "codex" }));
    assert.equal(view().getByRole("button", { name: "High" }).getAttribute("aria-pressed"), "true");
    tap(view().getByRole("tab", { name: "claude" }));
    assert.equal(view().getByRole("option", { name: "Opus" }).getAttribute("aria-selected"), "true");
    tap(view().getByRole("option", { name: "Sonnet" }));
    assert.equal(view().getByRole("option", { name: "Sonnet" }).getAttribute("aria-selected"), "true");
    tap(view().getByRole("button", { name: "Low" }));
    assert.equal(view().getByRole("button", { name: "Low" }).getAttribute("aria-pressed"), "true");

    tap(view().getByRole("button", { name: "Режимы" }));
    tap(view().getByRole("button", { name: "Custom" }));
    assert.equal(view().queryByRole("listbox"), null);
    assert.equal(document.querySelector('[aria-label="Критерии Custom"]'), null);
    assert.equal(view().getByLabelText("Порог запуска").textContent, "3");
    tap(view().getByRole("button", { name: "Увеличить Порог запуска" }));
    assert.equal(view().getByLabelText("Порог запуска").textContent, "4");
    for (const section of ["Сигналы", "Объём", "Условия", "Задачи"])
      tap(view().getByRole("button", { name: section }));
    assert.equal(view().getByLabelText("Порог запуска").textContent, "4");
    tap(view().getByRole("button", { name: "Условия" }));
    const routine = view().getByRole("checkbox", { name: "Пропускать статусы и уточнения" });
    assert.equal(routine.checked, true);
    tap(routine);
    assert.equal(routine.checked, false);
    tap(view().getByRole("button", { name: "Задачи" }));
    assert.equal(view().getByLabelText("Порог запуска").textContent, "4");
    tap(view().getByRole("button", { name: "Условия" }));
    assert.equal(view().getByRole("checkbox", { name: "Пропускать статусы и уточнения" }).checked, false);
    tap(view().getByRole("button", { name: "Сбросить к Smart" }));
    tap(view().getByRole("button", { name: "Задачи" }));
    assert.equal(view().getByLabelText("Порог запуска").textContent, "3");
    tap(view().getByRole("button", { name: "Увеличить Порог запуска" }));
    tap(view().getByRole("button", { name: "Увеличить Порог запуска" }));
    tap(view().getByRole("button", { name: "Модели" }));
    assert.equal(view().getByRole("option", { name: "Sonnet" }).getAttribute("aria-selected"), "true");
    assert.equal(view().getByRole("button", { name: "Low" }).getAttribute("aria-pressed"), "true");
    tap(view().getByRole("button", { name: "Режимы" }));
    assert.equal(view().getByRole("button", { name: "Custom" }).getAttribute("aria-pressed"), "true");
    tap(view().getByRole("button", { name: "Custom" }));
    assert.equal(view().getByLabelText("Порог запуска").textContent, "5");
    tap(view().getByRole("button", { name: "Модели" }));

    tap(view().getByRole("button", { name: "Режимы" }));
    tap(view().getByRole("button", { name: "Smart" }));
    assert.equal(view().getByRole("button", { name: "Smart" }).getAttribute("aria-pressed"), "true");
    tap(view().getByRole("button", { name: "Модели" }));
    assert.equal(view().getByRole("option", { name: "Sonnet" }).getAttribute("aria-selected"), "true");
    tap(view().getByRole("button", { name: "Режимы" }));
    tap(view().getByRole("button", { name: "Выкл." }));
    tap(view().getByRole("button", { name: "Модели" }));
    assert.equal(view().getByRole("option", { name: "Sonnet" }).getAttribute("aria-selected"), "false");
    assert.ok(sheet());
    tap(view().getByRole("option", { name: "Opus" }));
    tap(view().getByRole("button", { name: "High" }));
    const title = view().getByText("Модель ревью");
    fireEvent.pointerDown(title, { pointerId: 4, button: 0, clientY: 8, clientX: 8 });
    fireEvent.pointerMove(title, { pointerId: 4, clientY: 24, clientX: 8 });
    fireEvent.pointerUp(title, { pointerId: 4, clientY: 24, clientX: 8 });
    assert.ok(sheet());
    assert.equal(view().getByRole("button", { name: "High" }).getAttribute("aria-pressed"), "true");

    const saved = writes.length;
    tap(view().getByRole("button", { name: "Режимы" }));
    tap(view().getByRole("button", { name: "Custom" }));
    tap(view().getByRole("button", { name: "Сохранить" }));
    await waitFor(() => assert.equal(writes.length, saved + 1));
    assert.equal(writes.at(-1).review.model, "opus");
    assert.equal(writes.at(-1).review.reasoningLevel, "high");
    assert.equal(writes.at(-1).review.mode, "custom");
    assert.equal(writes.at(-1).review.custom.threshold, 5);
    assert.equal(sheet(), null);

    fireEvent.click(await slot.findByRole("button", { name: /review model/ }));
    tap(await view().findByRole("button", { name: "Режимы" }));
    tap(await view().findByRole("button", { name: "Ревью · 10 ток." }));
    press(view().getByRole("button", { name: "Сопоставить выводы · в черновик" }));
    assert.equal(sheet(), null);
    assert.match(slot.inspection.composer.draft.text, /Сопоставь выводы по предыдущей задаче/);

    fireEvent.click(await slot.findByRole("button", { name: /review model/ }));
    tap(await view().findByRole("button", { name: "Режимы" }));
    tap(await view().findByRole("button", { name: "История и оценка ревью" }));
    press(await view().findByRole("button", { name: "Открыть ревью" }));
    assert.equal(sheet(), null);
    assert.equal(slot.inspection.navigateCalls.at(-1).method, "toThread");
    assert.equal(slot.inspection.navigateCalls.at(-1).threadId, "child");

    fireEvent.click(await slot.findByRole("button", { name: /review model/ }));
    tap(await view().findByRole("button", { name: "Режимы" }));
    tap(await view().findByRole("button", { name: "История и оценка ревью" }));
    press((await view().findAllByRole("button", { name: "К задаче" }))[0]);
    assert.equal(sheet(), null);
    assert.equal(slot.inspection.navigateCalls.at(-1).options.messageSeq, 1);

    fireEvent.click(await slot.findByRole("button", { name: /review model/ }));
    tap(await view().findByRole("button", { name: "Режимы" }));
    tap(await view().findByRole("button", { name: "История и оценка ревью" }));
    tap(await view().findByRole("button", { name: "Очистить историю" }));
    tap(view().getByRole("button", { name: "Удалить записи" }));
    await view().findByText("Событий пока нет");
    assert.ok(sheet());
    tap(view().getByRole("button", { name: "Модели" }));
    assert.equal(view().getByRole("option", { name: "Opus" }).getAttribute("aria-selected"), "true");
    await view().findByRole("option", { name: "Opus" });
    const beforeClose = slot.inspection.composer.focusCount;
    fireEvent.click(sheet().parentElement.querySelector('button[aria-label="Закрыть"]'));
    await waitFor(() => {
      assert.equal(sheet(), null);
      assert.equal(slot.inspection.composer.focusCount, beforeClose + 1);
    });

    fireEvent.click(await slot.findByRole("button", { name: /review model/ }));
    const grab = (await waitFor(() => sheet())).querySelectorAll("[data-sheet-grab]")[0];
    fireEvent.pointerDown(grab, { pointerId: 4, button: 0, clientY: 8 });
    fireEvent.pointerMove(grab, { pointerId: 4, clientY: 160 });
    fireEvent.pointerUp(grab, { pointerId: 4, clientY: 160 });
    await waitFor(() => assert.equal(sheet(), null));
  } finally {
    URL.createObjectURL = createObjectURL;
    URL.revokeObjectURL = revokeObjectURL;
    dom.window.HTMLAnchorElement.prototype.click = anchorClick;
    window.matchMedia = originalMedia;
    dom.window.innerWidth = previousWidth;
    slot.lifecycle.unmount();
  }
});

test("the review menu switches between Russian and English", async () => {
  const { setLang } = await import("../i18n.ts");
  const previous = dom.window.innerWidth;
  dom.window.innerWidth = 500;
  setLang("en");
  const slot = renderSlot(
    ui.experimental_popups[0],
    {},
    {
      composer: {
        scope: {
          kind: "thread",
          threadId: "t",
          projectId: "p",
          environmentId: "e",
        },
        selection,
      },
      sdk,
      rpc: {
        read: () => ({
          review,
          status: "Запуск · Баллы 4 · порог 3",
          child: false,
          last: {
            id: "child",
            model: "opus",
            phase: "завершено",
            usage: {
              totalTokens: 612,
              inputTokens: 512,
              cachedInputTokens: 300,
              outputTokens: 100,
            },
          },
        }),
      },
    },
  );
  try {
    assert.equal(
      (await slot.findByRole("button", { name: "English" })).getAttribute(
        "aria-pressed",
      ),
      "true",
    );
    fireEvent.click(
      await slot.findByRole("button", { name: "Review · 612 tok." }),
    );
    assert.ok(slot.getByText(/Input 512/));
    assert.ok(slot.getByText(/Score 4/));
    fireEvent.click(slot.getByRole("button", { name: "Models" }));
    fireEvent.click(slot.getByRole("button", { name: "Custom" }));
    assert.ok(slot.getByRole("spinbutton", { name: "Launch threshold" }));
    fireEvent.click(slot.getByRole("button", { name: "Русский" }));
    assert.ok(slot.getByRole("spinbutton", { name: "Порог запуска" }));
    assert.equal(slot.queryByText("Save"), null);
  } finally {
    setLang("ru");
    dom.window.innerWidth = previous;
    slot.lifecycle.unmount();
  }
});
