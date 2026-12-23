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
  "Element",
  "Node",
  "MutationObserver",
  "Event",
  "KeyboardEvent",
  "MouseEvent",
  "getComputedStyle",
])
  globalThis[key] = dom.window[key];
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
for (const [once, label] of [
  ["force", "Отправить с ревью"],
  ["skip", "Без ревью"],
]) {
  test("UI sends only this draft with override " + once, async () => {
    const slot = reviewMenu("Проверь функцию");
    try {
      const button = await slot.findByText(label);
      await slot.findByRole("option", { name: "Opus" });
      assert.equal(slot.queryByText(/\+ревью/), null);
      fireEvent.click(button);
      await waitFor(() =>
        assert.deepEqual(slot.inspection.composer.submits, [
          { experimental_data: { once } },
        ]),
      );
    } finally {
      slot.lifecycle.unmount();
    }
  });
}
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
