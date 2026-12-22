// A single source of truth for the UI, validation and the local scorer.
export const smart = {
  threshold: 3,
  failed: 3,
  risk: 3,
  pr: 3,
  research: 3,
  selection: 2,
  code: 2,
  scale: 1,
  design: 2,
  change: 1,
  uncertain: 1,
  files: 2,
  lines: 30,
  designLength: 220,
  snippet: 100,
  followUps: true,
  cosmetic: true,
  skipRoutine: true,
  notify: false,
};
export type Criteria = typeof smart;
export const weights = {
  pr: "Ревью PR или diff",
  research: "Исследование для решения",
  selection: "Выбор с ограничениями",
  risk: "Данные, доступ, выпуск",
  failed: "Сбой тестов или сборки",
  code: "Изменение кода",
  design: "Техническое решение",
  change: "Задача на изменение или оценку",
  scale: "Масштаб правок",
  uncertain: "Пробел в проверке",
};
export const bounds = {
  threshold: ["Порог запуска", 1, 35],
  files: ["Файлов от", 1, 30],
  lines: ["Изменённых строк от", 1, 1000],
  designLength: ["Знаков в решении от", 0, 4000],
  snippet: ["Знаков в блоке кода от", 1, 4000],
} as const;
export const flags = {
  followUps: "Учитывать задачу при «делай»",
  cosmetic: "Снижать вес мелких правок оформления",
  skipRoutine: "Пропускать статусы и уточнения",
  notify: "Вызывать main model после ревью",
};
export function settingsKey(c: Criteria) {
  return Object.keys(smart)
    .map((k) => c[k as keyof Criteria])
    .join("|");
}
