import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { collector } from "./server.mjs";
import { JSDOM } from "jsdom";
import { packet } from "../metrics.ts";
import { journal, localOrigin } from "../journal.ts";

const entry = {
  task: "code",
  mode: "smart",
  outcome: "done",
  reason: "score",
  score: 4,
  threshold: 3,
  main: "secret-internal-id",
  review: "cc/claude-opus-5-5",
  at: Date.now(),
  ms: 5051,
  child: "PRIVATE",
  detail: "PRIVATE",
  trace: "PRIVATE",
  seq: 203,
  id: "test",
  usage: null,
  rating: "useful",
  estimate: { input: 100, output: 5 },
};
async function harness(t) {
  let now = Date.now();
  const server = collector({
    file: ":memory:",
    writeKey: "test-write",
    adminKey: "test-admin",
    now: () => now,
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const url = "http://127.0.0.1:" + server.address().port;
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const stream = randomUUID();
  const write = (data, token = "test-write") =>
    fetch(url + "/v1/events", {
      method: data ? "PUT" : "DELETE",
      body: data && JSON.stringify(data),
      headers: {
        "Content-Type": "application/json",
        "X-Stream": stream,
        Authorization: "Bearer " + token,
      },
    });
  const read = async () =>
    await (
      await fetch(url + "/v1/summary", {
        headers: { Authorization: "Bearer test-admin" },
      })
    ).json();
  return {
    read,
    write,
    url,
    expire: () => {
      now += 31 * 86400000;
    },
  };
}
test("collector rejects private fields, scopes access and replaces submissions idempotently", async (t) => {
  const { write, read, url, expire } = await harness(t);
  const data = packet([entry]);
  assert.doesNotMatch(JSON.stringify(data), /PRIVATE|secret-internal-id/);
  assert.equal((await write(data, "test-admin")).status, 401);
  assert.equal(
    (
      await fetch(url + "/v1/summary", {
        headers: { Authorization: "Bearer test-write" },
      })
    ).status,
    401,
  );
  for (const extra of [
    { text: "private" },
    { main: "internal" },
    { usage: { prompt: "private" } },
    { score: 100 },
  ]) {
    assert.equal(
      (await write({ ...data, events: [{ ...data.events[0], ...extra }] }))
        .status,
      422,
    );
  }
  for (let i = 0; i < 2; i++) assert.equal((await write(data)).status, 204);
  const report = await read();
  assert.equal(report.done, 1);
  assert.equal(report.estimated, 105);
  assert.equal(report.tokens, null);
  assert.equal(report.useful, 1);
  assert.equal(report.median, 5);
  assert.equal((await write(null)).status, 204);
  assert.equal((await read()).done, 0);
  await write(data);
  expire();
  assert.equal((await read()).streams, 0);
});
test("dashboard renders protected results, no access key in markup", async (t) => {
  const { write, url } = await harness(t);
  await write(packet([entry]));
  const page = await (await fetch(url)).text();
  assert.doesNotMatch(page, /test-admin|test-write/);
  const { window } = new JSDOM(page, { url, runScripts: "outside-only" });
  t.after(() => window.close());
  window.fetch = (path, init) => fetch(url + path, init);
  window.eval(await (await fetch(url + "/dashboard.js")).text());
  const doc = window.document;
  doc.querySelector("input").value = "test-admin";
  doc
    .querySelector("form")
    .dispatchEvent(new window.Event("submit", { cancelable: true }));
  for (let i = 0; i < 50 && doc.querySelector("#summary").hidden; i++)
    await new Promise((r) => setTimeout(r, 10));
  assert.match(doc.querySelector("#charts").textContent, /Claude Opus/);
  assert.match(doc.querySelector("#totals").textContent, /≈ 105/);
  assert.equal(doc.querySelector("input").value, "");
});
test("journal to real API with synthetic data only, including opt-out and retry", async (t) => {
  const { url, read } = await harness(t);
  let offline = false,
    requests = 0;
  const native = globalThis.fetch;
  t.mock.method(globalThis, "fetch", (path, init) => {
    if (path.startsWith(localOrigin + "/")) {
      requests++;
      assert.doesNotMatch(init.body ?? "", /PRIVATE|secret-internal-id/);
      if (offline) return Promise.reject(new Error("unavailable"));
      return native(path.replace(localOrigin, url), init);
    }
    return native(path, init);
  });
  const history = journal({
    storage: { kv: new Map() },
    settings: {
      define: () => ({
        get: async () => ({
          analyticsOrigin: localOrigin,
          analyticsKey: "test-write",
        }),
      }),
    },
  });
  await history.add("chat", entry);
  const call = (op, fields = {}) => history.control("chat", { op, ...fields });
  const older = (await call("read")).rows[0];
  assert.equal(older.trace, null);
  assert.equal(requests, 0);
  await call("diagnostics", { enabled: true });
  await call("consent", { origin: localOrigin });
  await history.add("chat", { ...entry, outcome: "pending" });
  await history.finish("chat", entry.child, "done", null, undefined, 12);
  const saved = await call("retry");
  assert.equal((await read()).done, 1);
  assert.equal(saved.rows[0].trace, "PRIVATE");
  await call("rate", { id: saved.rows[0].id, rating: "useful" });
  assert.equal((await read()).useful, 1);
  offline = true;
  assert.equal((await call("revoke")).deleting, true);
  offline = false;
  assert.equal((await call("retry")).deleting, false);
  assert.equal((await read()).streams, 0);
  const count = requests;
  await history.add("chat", entry);
  assert.equal((await call("clear")).rows.length, 0);
  assert.equal(requests, count);
});
