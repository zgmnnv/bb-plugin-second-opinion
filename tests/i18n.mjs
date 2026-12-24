import { test } from "node:test";
import assert from "node:assert/strict";
import { getLang, surface } from "../i18n.ts";

test("english is the interface language until a choice is stored", () => {
  assert.equal(getLang(), "en");
});

test("english display translates stored review status without changing the source", () => {
  const status =
    "Запуск · Баллы 4 · порог 3 · Продолжение · Ревью PR или diff +3, Изменение файла";
  assert.equal(
    surface(status, "en"),
    "Launch · Score 4 · threshold 3 · Continuation · PR or diff review +3, File change",
  );
  assert.equal(surface(status, "ru"), status);
  assert.equal(
    surface("Пропуск · Нужен diff. Вставьте изменения в запрос.", "en"),
    "Skip · A diff is required. Paste the changes into the request.",
  );
  assert.equal(surface("завершено", "en"), "done");
});
