import { randomUUID } from "node:crypto";
import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { packet, type Entry } from "./metrics.ts";

export const localOrigin = "http://127.0.0.1:47821";
export const actions = z.discriminatedUnion("op", [
  z.object({ op: z.literal("read") }),
  z.object({
    op: z.literal("rate"),
    id: z.string(),
    rating: z.enum(["useful", "unhelpful", "incorrect"]).nullable(),
  }),
  z.object({ op: z.literal("diagnostics"), enabled: z.boolean() }),
  z.object({ op: z.literal("history"), enabled: z.boolean() }),
  z.object({ op: z.literal("consent"), origin: z.string() }),
  z.object({ op: z.literal("revoke") }),
  z.object({ op: z.literal("retry") }),
  z.object({ op: z.literal("clear") }),
]);
export type Action = z.infer<typeof actions>;
type Consent = {
  origin: string;
  key: string;
  since: string;
  deleting: boolean;
};
type Book = {
  rows: Entry[];
  enabled: boolean;
  diagnostics: boolean;
  consent: Consent | null;
  error: boolean;
};
type Config = { analyticsOrigin: string; analyticsKey?: string };
export type HistoryView = {
  rows: Entry[];
  enabled: boolean;
  diagnostics: boolean;
  origin: string;
  connected: boolean;
  sharing: boolean;
  deleting: boolean;
  error: boolean;
  preview: ReturnType<typeof packet>;
};
export type RecordInput = Pick<
  Entry,
  | "task"
  | "outcome"
  | "reason"
  | "mode"
  | "main"
  | "review"
  | "score"
  | "threshold"
  | "child"
  | "seq"
  | "detail"
  | "trace"
> & { estimate?: Entry["estimate"] };
const empty = (): Book => ({
  rows: [],
  enabled: true,
  diagnostics: false,
  consent: null,
  error: false,
});
function origin(value: string) {
  try {
    const url = new URL(value);
    if (
      url.href === url.origin + "/" &&
      (url.protocol === "https:" || url.origin === localOrigin)
    )
      return url.origin;
  } catch {}
  return "";
}

// Serialize local read/modify/write per chat. Network operations have their
// own queue so a collector outage cannot block a model call or chat dispatch.
function serial() {
  const queue = new Map<string, Promise<unknown>>();
  return function run<T>(id: string, work: () => Promise<T>) {
    const next = (queue.get(id) ?? Promise.resolve()).then(work, work);
    queue.set(id, next);
    const release = () => {
      if (queue.get(id) === next) queue.delete(id);
    };
    next.then(release, release);
    return next;
  };
}
export function journal(bb: BbPluginApi) {
  const config = bb.settings?.define({
    analyticsOrigin: {
      type: "string",
      label: "Адрес сервера статистики",
      default: localOrigin,
    },
    analyticsKey: {
      type: "string",
      label: "Ключ отправки статистики",
      secret: true,
    },
  });
  const settings = async (): Promise<Config> =>
    config ? await config.get() : { analyticsOrigin: localOrigin };
  const store = bb.storage.kv,
    local = serial(),
    network = serial();
  const load = async (id: string) =>
    (await store.get<Book>("history/" + id)) ?? empty();
  const save = async (id: string, book: Book) => {
    await store.set("history/" + id, book);
  };
  const eligible = (book: Book) => {
    if (!book.consent || book.consent.deleting) return [];
    // Only rows recorded after consent have the current epoch prefix.
    return book.rows.filter((row) =>
      row.id.startsWith(book.consent!.since + "."),
    );
  };
  const send = (id: string) =>
    network(id, async () => {
      const cfg = await settings();
      const book = await local(id, () => load(id));
      const consent = book.consent;
      if (!consent) return;
      const rows = eligible(book);
      if (!consent.deleting && !rows.some((r) => r.outcome !== "pending"))
        return;
      let ok = false;
      if (cfg.analyticsKey && origin(cfg.analyticsOrigin) === consent.origin) {
        try {
          const res = await fetch(consent.origin + "/v1/events", {
            method: consent.deleting ? "DELETE" : "PUT",
            redirect: "error",
            headers: {
              "Content-Type": "application/json",
              Authorization: "Bearer " + cfg.analyticsKey,
              "X-Stream": consent.key,
            },
            signal: AbortSignal.timeout(3000),
            ...(consent.deleting ? {} : { body: JSON.stringify(packet(rows)) }),
          });
          ok = res.status === 204;
          await res.body?.cancel();
        } catch {
          /* Never log the URL, headers or response. */
        }
      }
      await local(id, async () => {
        const current = await load(id);
        if (
          current.consent?.key !== consent.key ||
          current.consent.deleting !== consent.deleting
        )
          return;
        if (ok && consent.deleting) current.consent = null;
        current.error = !ok;
        await save(id, current);
      });
    });
  function schedule(id: string) {
    void send(id).catch(() => bb.log.warn("Analytics delivery unavailable"));
  }
  const view = async (id: string): Promise<HistoryView> => {
    const cfg = await settings(),
      book = await load(id),
      url = origin(cfg.analyticsOrigin);
    const consent = book.consent;
    const connected = !!(cfg.analyticsKey && url);
    const sharing = !!(consent && !consent.deleting);
    return {
      rows: book.rows,
      enabled: book.enabled,
      diagnostics: book.diagnostics,
      origin: consent?.origin ?? url,
      connected,
      sharing,
      deleting: !!consent?.deleting,
      error:
        book.error || !!(consent && (!connected || consent.origin !== url)),
      preview: packet(sharing ? eligible(book) : book.rows.slice(0, 1)),
    };
  };
  async function control(id: string, a: Action) {
    if (a.op === "read") return local(id, () => view(id));
    const sync = await local(id, async () => {
      const b = await load(id);
      let flush = false;
      if (a.op === "rate") {
        const row = b.rows.find((r) => r.id === a.id && r.outcome === "done");
        if (!row) throw new Error("Проверка недоступна");
        row.rating = a.rating;
        flush = eligible(b).includes(row);
      } else if (a.op === "consent") {
        const cfg = await settings(),
          url = origin(cfg.analyticsOrigin);
        if (
          !b.enabled ||
          !url ||
          !cfg.analyticsKey ||
          a.origin !== url ||
          b.consent
        )
          throw new Error("Проверьте адрес и ключ статистики");
        b.consent = {
          origin: url,
          key: randomUUID(),
          since: randomUUID(),
          deleting: false,
        };
        b.error = false;
      } else if (a.op === "diagnostics") {
        b.diagnostics = b.enabled && a.enabled;
        if (!b.diagnostics) b.rows.forEach((r) => (r.trace = null));
      } else if (a.op === "history" && a.enabled) b.enabled = true;
      else if (a.op === "retry") flush = true;
      else {
        if (a.op === "history") {
          b.enabled = false;
          b.diagnostics = false;
        }
        if (a.op === "clear" || !b.enabled) b.rows = [];
        if (b.consent) {
          b.consent.deleting = true;
          flush = true;
        }
      }
      await save(id, b);
      return flush;
    });
    if (sync) await send(id);
    return local(id, () => view(id));
  }
  async function write(id: string, edit: (book: Book) => boolean) {
    try {
      const sync = await local(id, async () => {
        const b = await load(id);
        if (!b.enabled || !edit(b)) return false;
        await save(id, b);
        return !!b.consent && !b.consent.deleting;
      });
      if (sync) schedule(id);
    } catch {
      bb.log.warn("Local review history unavailable");
    }
  }
  return {
    control,
    add: (id: string, item: RecordInput) =>
      write(id, (b) => {
        const prefix =
          b.consent && !b.consent.deleting ? b.consent.since + "." : "";
        b.rows.unshift({
          estimate: null,
          ...item,
          id: prefix + randomUUID(),
          at: Date.now(),
          main: item.main.slice(0, 90),
          review: item.review.slice(0, 90),
          detail: item.detail.slice(0, 320),
          trace: b.diagnostics ? item.trace : null,
          usage: null,
          rating: null,
          ms: null,
        });
        b.rows.length = Math.min(b.rows.length, 100);
        return true;
      }),
    finish: (
      id: string,
      child: string,
      outcome: "done" | "failed",
      usage: Entry["usage"],
      reason?: Entry["reason"],
      output: number | null = null,
    ) =>
      write(id, (b) => {
        const row = b.rows.find((r) => r.child === child);
        if (!row) return false;
        if (row.outcome !== "pending") {
          if (row.outcome === "done" && !row.usage && usage) {
            row.usage = usage;
            return true;
          }
          return false;
        }
        if (row.estimate) row.estimate.output = output;
        row.outcome = outcome;
        row.usage = usage;
        row.ms = Math.max(0, Date.now() - row.at);
        if (reason) row.reason = reason;
        return true;
      }),
    pending: async (id: string) =>
      local(id, async () =>
        (await load(id)).rows
          .filter((r) => r.child && r.outcome === "pending")
          .slice(0, 5),
      ),
    async remove(id: string) {
      try {
        const book = await load(id);
        if (book.consent) await control(id, { op: "clear" });
      } finally {
        await local(id, async () => {
          await store.delete("history/" + id);
        });
      }
    },
  };
}
