const el = (id) => document.getElementById(id);
const num = (n) => (n === null ? "—" : n.toLocaleString("ru-RU"));
let token = "";
function node(tag, content) {
  const n = document.createElement(tag);
  if (content !== undefined) n.textContent = content;
  return n;
}
function draw(data) {
  el("summary").hidden = false;
  el("login").hidden = true;
  el("subtitle").textContent = data.decisions
    ? num(data.decisions) +
      " решений · " +
      num(data.streams) +
      " ключей чатов · активны в разные дни " +
      num(data.returning)
    : "Пока нет проверок. Здесь появятся события чатов с включённой отправкой.";
  el("totals").replaceChildren(
    ...[
      ["Готово", num(data.done)],
      ["Пропущено", num(data.skipped)],
      ["Ошибки", num(data.failed)],
      [
        "Полезно среди оценённых",
        data.rated ? data.useful + " из " + data.rated : "—",
      ],
      ["Токены провайдера", num(data.tokens)],
      ["Кэш провайдера", num(data.cached)],
      [
        "Без данных провайдера",
        data.estimated === null ? "—" : "≈ " + num(data.estimated) + " ток.",
      ],
      ["Медиана времени", data.median === null ? "—" : num(data.median) + " с"],
    ].map(([name, value]) => {
      const card = node("article");
      card.append(node("label", name), node("strong", value));
      return card;
    }),
  );
  el("charts").replaceChildren(
    ...[
      ["Задачи", data.tasks],
      ["Пары моделей", data.pairs],
      ["Оценки", data.ratings],
      ["Причины и настройки", data.reasons],
      ["Ошибки", data.errors],
      ["Режимы", data.modes],
      ["Решения по дням", data.days],
    ].map(([name, values]) => {
      const card = node("article");
      card.append(node("h2", name));
      if (!values.length) card.append(node("p", "Нет данных"));
      const total = values.reduce((sum, [, v]) => sum + v, 0);
      for (const [title, value] of values) {
        const bar = node("div");
        bar.className = "bar";
        const label = node("label", title);
        label.append(node("b", num(value)));
        const meter = node("meter");
        meter.max = total;
        meter.value = value;
        meter.setAttribute("aria-label", title);
        bar.append(label, meter);
        card.append(bar);
      }
      return card;
    }),
  );
}
async function refresh() {
  const current = token;
  el("error").textContent = "";
  try {
    const r = await fetch("/v1/summary", {
      headers: { Authorization: "Bearer " + current },
      redirect: "error",
    });
    if (!r.ok) throw new Error();
    const data = await r.json();
    if (current === token) draw(data);
  } catch {
    el("error").textContent = "Проверьте ключ просмотра и доступность сервера.";
  }
}
document.querySelector("form").onsubmit = (e) => {
  e.preventDefault();
  token = el("key").value.trim();
  el("key").value = "";
  refresh();
};
el("refresh").onclick = refresh;
el("exit").onclick = () => location.reload();
