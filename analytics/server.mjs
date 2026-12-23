import { createServer } from "node:http";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { readFileSync, mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  packetSchema,
  summarize,
  reasons,
  tasks,
  ratings,
} from "../metrics.ts";

const ttl = 30 * 24 * 3600_000;
function matches(value, expected) {
  const a = Buffer.from(value ?? ""),
    b = Buffer.from("Bearer " + expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

function counts(rows, key) {
  const result = new Map();
  for (const item of rows) {
    const label = key(item);
    result.set(label, (result.get(label) ?? 0) + 1);
  }
  return [...result].sort((a, b) => b[1] - a[1]);
}

export function collector({ file, writeKey, adminKey, now = Date.now }) {
  if (!writeKey || !adminKey || writeKey === adminKey)
    throw new Error("Use separate access keys");
  const db = new DatabaseSync(file);
  db.exec(
    "PRAGMA secure_delete=ON; CREATE TABLE IF NOT EXISTS streams (id TEXT PRIMARY KEY, updated INTEGER NOT NULL, payload TEXT NOT NULL) STRICT;",
  );
  const trim = db.prepare("DELETE FROM streams WHERE updated <= ?");
  function current(events) {
    return events.filter((e) => {
      const day = Date.parse(e.day);
      return day > now() - ttl && day <= now() + 86400_000;
    });
  }
  function prune() {
    trim.run(now() - ttl);
    const replace = db.prepare("UPDATE streams SET payload=? WHERE id=?");
    for (const row of db.prepare("SELECT id,payload FROM streams").all()) {
      const old = JSON.parse(row.payload),
        fresh = current(old);
      if (old.length !== fresh.length)
        replace.run(JSON.stringify(fresh), row.id);
    }
  }
  prune();
  const sweep = setInterval(prune, 3600_000);
  sweep.unref();
  const server = createServer(
    { requestTimeout: 10000, headersTimeout: 5000 },
    async (req, res) => {
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader(
        "Content-Security-Policy",
        "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
      );
      const end = (code, body = "", type = "text/plain") => {
        res.writeHead(code, { "Content-Type": type + "; charset=utf-8" });
        res.end(body);
      };
      try {
        if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(req.headers.host ?? ""))
          return end(403);
        if (req.method === "GET") {
          const assets = new Map([
            ["/", ["index.html", "text/html"]],
            ["/dashboard.js", ["dashboard.js", "text/javascript"]],
            ["/dashboard.css", ["dashboard.css", "text/css"]],
          ]);
          const asset = assets.get(req.url);
          if (asset)
            return end(
              200,
              readFileSync(new URL(asset[0], import.meta.url)),
              asset[1],
            );
          if (req.url !== "/v1/summary") return end(404);
          if (!matches(req.headers.authorization, adminKey)) return end(401);
          const streams = db
            .prepare("SELECT payload FROM streams WHERE updated>?")
            .all(now() - ttl)
            .map((r) => current(JSON.parse(r.payload)))
            .filter((s) => s.length);
          const events = streams.flat(),
            rows = events.filter((r) => r.outcome !== "settings");
          const done = rows.filter((r) => r.outcome === "done");
          const times = done
            .map((r) => r.seconds)
            .filter((n) => n !== null)
            .sort((a, b) => a - b);
          const sum = summarize(rows);
          return end(
            200,
            JSON.stringify({
              ...sum,
              streams: streams.length,
              decisions: rows.length,
              returning: streams.filter(
                (s) => new Set(s.map((e) => e.day)).size > 1,
              ).length,
              median: times.length ? times[Math.floor(times.length / 2)] : null,
              cached: sum.measured
                ? rows.reduce(
                    (a, r) => a + (r.usage?.cachedInputTokens ?? 0),
                    0,
                  )
                : null,
              tasks: counts(rows, (r) => tasks[r.task]),
              ratings: counts(
                done.filter((r) => r.rating),
                (r) => ratings[r.rating],
              ),
              pairs: counts(done, (r) => r.main + " → " + r.review),
              modes: counts(rows, (r) =>
                r.mode === "smart" ? "Smart" : "Custom",
              ),
              reasons: counts(events, (r) => reasons[r.reason]),
              errors: counts(
                rows.filter((r) => r.outcome === "failed"),
                (r) => reasons[r.reason],
              ),
              days: counts(rows, (r) => r.day).sort((a, b) =>
                b[0].localeCompare(a[0]),
              ),
            }),
            "application/json",
          );
        }
        if (req.url !== "/v1/events" || !["PUT", "DELETE"].includes(req.method))
          return end(404);
        if (!matches(req.headers.authorization, writeKey)) return end(401);
        const stream = req.headers["x-stream"] ?? "";
        if (
          !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(
            stream,
          )
        )
          return end(400);
        const id = createHash("sha256").update(stream).digest("hex");
        if (req.method === "DELETE") {
          db.prepare("DELETE FROM streams WHERE id=?").run(id);
          return end(204);
        }
        if (req.headers["content-type"]?.split(";")[0] !== "application/json")
          return end(415);
        if (Number(req.headers["content-length"]) > 65536) return end(413);
        let length = 0;
        const chunks = [];
        for await (const chunk of req) {
          length += chunk.length;
          if (length > 65536) return end(413);
          chunks.push(chunk);
        }
        let data;
        try {
          data = JSON.parse(Buffer.concat(chunks).toString());
        } catch {
          return end(400);
        }
        const packet = packetSchema.safeParse(data);
        if (!packet.success) return end(422);
        db.prepare(
          "INSERT INTO streams VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET updated=excluded.updated,payload=excluded.payload",
        ).run(id, now(), JSON.stringify(current(packet.data.events)));
        end(204);
      } catch {
        end(500);
      }
    },
  );
  server.on("close", () => {
    clearInterval(sweep);
    db.close();
  });
  return server;
}

if (import.meta.main) {
  process.umask(0o077);
  const dir = join(
    homedir(),
    "Library",
    "Application Support",
    "SecondOpinion",
    "data",
  );
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  function key(name) {
    const file = join(dir, name + ".key");
    try {
      writeFileSync(file, randomBytes(32).toString("hex"), {
        mode: 0o600,
        flag: "wx",
      });
    } catch (e) {
      if (e.code !== "EEXIST") throw e;
    }
    return readFileSync(file, "utf8").trim();
  }
  const server = collector({
    file: join(dir, "events.sqlite"),
    writeKey: key("ingest"),
    adminKey: key("dashboard"),
  });
  server.listen(47821, "127.0.0.1");
  process.once("SIGTERM", () => server.close());
}
