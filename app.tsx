import { createPortal } from "react-dom";
import * as Popover from "@radix-ui/react-popover";
import {
  useEffect,
  useSyncExternalStore,
  useState,
  useCallback,
  useLayoutEffect,
  useRef,
  type ReactNode,
} from "react";
import {
  definePluginApp,
  useBbNavigate,
  experimental_Icon as Icon,
  experimental_ProviderIcon as ProviderIcon,
  experimental_useProviders as useProviders,
  useComposer,
  useRpc,
  useSdk,
  useRealtime,
} from "@get-bb/plugin-sdk/app";
import type { HistoryView, Action } from "./journal.ts";
import { approximate, summarize, ratings } from "./metrics.ts";
import { compareRequest, compareRequestEn } from "./brief.ts";
import type { rpcContract } from "./server";

import {
  smart,
  bounds,
  settingsKey,
  type Criteria,
} from "./criteria.ts";
import {
  boundLabel,
  copy,
  flagLabel,
  outcomeLabel,
  ratingLabel,
  reasonLabel,
  setLang,
  surface,
  taskLabel,
  useLang,
  weightLabel,
} from "./i18n.ts";
type Mode = "smart" | "custom";
type Choice = {
  providerId: string;
  model: string;
  reasoningLevel?: string;
  mode?: Mode;
  custom?: Criteria;
  // Absent on older saved choices: those already opted into automatic review.
  auto?: boolean;
};
type Model = Choice & {
  levels: { id: string; label: string; description: string }[];
  defaultLevel?: string;
  label: string;
  name: string;
  logoUrl?: string | null;
};
type State = {
  review: Choice | null;
  status: string;
  seq?: number;
  child: boolean;
  last?: {
    id: string;
    model: string;
    phase: string;
    text?: string;
    seq?: number;
    reason: string;
    estimate?: { input: number | null; output: number | null } | null;
    usage: {
      totalTokens: number;
      inputTokens: number;
      cachedInputTokens: number;
      outputTokens: number;
    } | null;
  } | null;
};
const levelName = (id: string) => id.charAt(0).toUpperCase() + id.slice(1);
const popup = "select-reviewer";
const openMenus = new WeakMap<object, () => void>();
// Only the first submission carries the choice to the server. Keep it local to
// this window, project and draft. Never arm "the next thread" on the server.
const drafts = new Map<string, Choice>();
const draftListeners = new Set<() => void>();
function watchDraft(fn: () => void) {
  draftListeners.add(fn);
  return () => {
    draftListeners.delete(fn);
  };
}
function remember(key: string, choice: Choice | null) {
  if (choice) drafts.set(key, choice);
  else if (!drafts.delete(key)) return;
  draftListeners.forEach((fn) => fn());
}
function useDraft() {
  const c = useComposer();
  const key =
    c.scope.kind === "new-thread"
      ? JSON.stringify([c.scope.projectId, c.key])
      : null;
  const review = useSyncExternalStore(watchDraft, () =>
    key ? drafts.get(key) : undefined,
  );
  return { key, review };
}

// bb 0.52 only accepts plugin submission data via composer.submit. Use its
// regular send path, scoped to the originating form while a choice is armed.
// The banner stays mounted even if bb folds the action row into its overflow.
function DraftSubmission() {
  const c = useComposer();
  const t = copy[useLang()];
  const { key, review } = useDraft();
  const anchor = useRef<HTMLSpanElement>(null);
  const sending = useRef(false);
  const [error, setError] = useState(false);
  useEffect(() => setError(false), [key, review]);
  useLayoutEffect(() => {
    if (!key || !review) return;
    const clear = () => {
      if (drafts.get(key) === review) remember(key, null);
    };
    const unsubscribe = c.onSubmitted(clear);
    let node = anchor.current?.parentElement;
    // Banners can be siblings of the form. Never bind across composers.
    while (
      node &&
      node !== document.body &&
      !node.matches("form[data-promptbox]") &&
      !node.querySelector("form[data-promptbox]")
    )
      node = node.parentElement;
    const forms = node?.matches("form[data-promptbox]")
      ? [node]
      : node && node !== document.body
        ? node.querySelectorAll<HTMLElement>("form[data-promptbox]")
        : [];
    if (forms.length !== 1) return unsubscribe;
    const form = forms[0];
    const send = (e: Event) => {
      if (e.defaultPrevented || drafts.get(key) !== review) return;
      if (c.isEmpty || c.isSubmittingBlocked || c.isSubmitting) return;
      e.preventDefault();
      e.stopPropagation();
      if (sending.current) return;
      sending.current = true;
      setError(false);
      c.submit({ experimental_data: review })
        .then(clear, () => setError(true))
        .finally(() => {
          sending.current = false;
        });
    };
    // On touch bb normally sends on pointerup before the native submit.
    // Let a tap generate the ordinary form submit, keeping drag/cancel native.
    function touch(e: PointerEvent) {
      if (
        e.pointerType === "touch" &&
        e.target instanceof Element &&
        e.target.closest('button[type="submit"][data-promptbox-submit-action]')
      )
        e.stopPropagation();
    }
    function enter(e: KeyboardEvent) {
      if (
        e.key !== "Enter" ||
        e.isComposing ||
        e.keyCode === 229 ||
        e.shiftKey ||
        e.altKey ||
        e.metaKey ||
        e.ctrlKey ||
        !(e.target instanceof Element) ||
        !e.target.closest(
          '[data-promptbox-editor-content] [contenteditable="true"]',
        ) ||
        form.querySelector(
          '[data-promptbox-typeahead-menu], [aria-expanded="true"]',
        ) ||
        window.matchMedia?.("(pointer: coarse)").matches
      )
        return;
      if (e.repeat) {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      send(e);
    }
    form.addEventListener("pointerdown", touch, true);
    form.addEventListener("submit", send, true);
    form.addEventListener("keydown", enter, true);
    return () => {
      unsubscribe();
      form.removeEventListener("pointerdown", touch, true);
      form.removeEventListener("submit", send, true);
      form.removeEventListener("keydown", enter, true);
    };
  }, [c, key, review]);
  if (!key || !review) return null;
  return (
    <span
      ref={anchor}
      hidden={!error}
      role="alert"
      className="text-xs text-destructive"
    >
      {t.sendFailed}
    </span>
  );
}

function useReview() {
  const draft = useDraft();
  const { scope } = useComposer();
  const threadId = scope.kind === "thread" ? scope.threadId : null;
  const rpc = useRpc<typeof rpcContract>();
  const [data, setData] = useState<{ id: string; state: State }>();
  const [version, setVersion] = useState(0);
  useRealtime(
    "changed",
    useCallback(() => setVersion((v) => v + 1), []),
  );
  useEffect(() => {
    let live = true;
    if (threadId)
      rpc.call("read", { threadId }).then(
        (state) => {
          if (live) setData({ id: threadId, state });
        },
        () => {
          if (live)
            setData({
              id: threadId,
              state: {
                review: null,
                status: "Не удалось прочитать настройки",
                child: false,
              },
            });
        },
      );
    return () => {
      live = false;
    };
  }, [threadId, version, rpc]);
  return {
    threadId,
    rpc,
    draftKey: draft.key,
    setData,
    state:
      data?.id === threadId
        ? data?.state
        : draft.review
          ? ({ review: draft.review, status: "", child: false } as State)
          : undefined,
  };
}

// A phone-width bb, or a coarse pointer in a tablet-width window.
// jsdom's matchMedia does not follow innerWidth, so tests stay on the desktop path.
function usePhone() {
  const read = () => {
    const narrow = window.matchMedia?.("(max-width: 767px)").matches ?? false;
    const coarse = window.matchMedia?.("(pointer: coarse)").matches ?? false;
    const mid = window.matchMedia?.("(max-width: 1024px)").matches ?? false;
    return narrow || (coarse && mid);
  };
  const [phone, setPhone] = useState(read);
  useEffect(() => {
    const sync = () => setPhone(read());
    const lists = [
      "(max-width: 767px)",
      "(pointer: coarse)",
      "(max-width: 1024px)",
    ]
      .map((query) => window.matchMedia?.(query))
      .filter((list) => !!list);
    for (const list of lists) list.addEventListener?.("change", sync);
    sync();
    return () => {
      for (const list of lists) list.removeEventListener?.("change", sync);
    };
  }, []);
  return phone;
}

// bb 0.52 puts plugin actions in the trailing group. Keep the SDK slot
// for its composer context and portal only our own button into this row.
// The slot is a real box: display:contents is not hit-tested on mobile WebKit,
// so a tap landed on the composer and was cancelled.
function useModelPosition(phone: boolean) {
  const origin = useRef<HTMLSpanElement>(null);
  const [target, setTarget] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const row = origin.current?.closest("[data-promptbox-action-row]");
    if (!row) return;
    const slot = document.createElement("span");
    slot.dataset.bbPlugin = "second-opinion";
    const sync = () => {
      // On a phone the expanded row is hidden until the composer grows, and
      // the visible cluster is only the mic and send. Park a real button there.
      const cluster = phone
        ? row.querySelector<HTMLElement>(
            "[data-promptbox-standard-actions]:not([data-promptbox-expanded-only])",
          )
        : null;
      if (cluster) {
        slot.style.cssText =
          "display:inline-flex;align-items:center;flex:0 1 auto;min-width:0;max-width:100%;touch-action:manipulation";
        if (cluster.firstElementChild !== slot) cluster.prepend(slot);
        setTarget(slot);
        return;
      }
      const group = row.querySelector<HTMLElement>(
        "[data-promptbox-expanded-only][data-promptbox-standard-actions]",
      );
      if (!group) {
        slot.remove();
        setTarget(null);
        return;
      }
      // The Russian translation plugin can change aria-label. Match the
      // model's structural markers too, without depending on the model name.
      const model =
        group.querySelector<HTMLElement>(
          'button[aria-label^="Provider, model and reasoning"]',
        ) ??
        group
          .querySelector(
            "[data-promptbox-hide-compact],[data-model-loading-placeholder],span[title] > span.truncate",
          )
          ?.closest("button");
      let anchor: Element | null = model ?? null;
      while (
        anchor &&
        anchor.parentElement !== group &&
        anchor.parentElement &&
        !["flex", "inline-flex"].includes(
          getComputedStyle(anchor.parentElement).display,
        )
      )
        anchor = anchor.parentElement;
      // A phone with no separate cluster still needs its own row. The shared
      // action group shrinks and paints our controls under Send.
      slot.style.cssText = phone
        ? "display:flex;align-items:center;flex:1 0 100%;min-width:0;touch-action:manipulation"
        : "display:inline-flex;align-items:center;min-width:0;max-width:100%;flex:0 1 auto;touch-action:manipulation";
      if (phone) {
        if (slot.parentElement !== row) row.append(slot);
      } else if (anchor && anchor.nextElementSibling !== slot) anchor.after(slot);
      else if (!anchor && slot.parentElement !== group) group.append(slot);
      setTarget(slot);
    };
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(row, { childList: true, subtree: true });
    const queries = ["(max-width: 767px)", "(pointer: coarse)", "(max-width: 1024px)"]
      .map((query) => window.matchMedia?.(query))
      .filter((list) => !!list);
    for (const list of queries) list.addEventListener?.("change", sync);
    return () => {
      observer.disconnect();
      for (const list of queries) list.removeEventListener?.("change", sync);
      slot.remove();
    };
  }, [phone]);
  return { target, origin };
}

// Share the composer's latest decision with the timeline without one RPC per row.
const decisions = new Map<string, State>();
const listeners = new Set<() => void>();
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
function Decision({ threadId, seq }: { threadId: string; seq: number }) {
  const state = useSyncExternalStore(subscribe, () => decisions.get(threadId));
  const lang = useLang();
  const t = copy[lang];
  const nav = useBbNavigate();
  if (state?.seq !== seq || !state.status || !state.review) return null;
  const last =
    state.last?.seq === seq && state.status.startsWith("Запуск")
      ? state.last
      : null;
  const label = last
    ? t.reviewDot + surface(last.phase, lang)
    : state.status.includes("Нужен diff")
      ? t.needDiff
      : state.status.includes("Источники")
        ? t.needSources
        : state.status.startsWith("Пропуск")
          ? t.noReview
          : t.reviewUnavailable;
  return last ? (
    <button
      type="button"
      className="text-xs text-muted-foreground hover:underline"
      title={surface(state.status, lang)}
      onClick={() => nav.toThread(last.id)}
    >
      {label}
    </button>
  ) : (
    <span className="text-xs text-muted-foreground" title={surface(state.status, lang)}>
      {label}
    </span>
  );
}
function Trigger() {
  const composer = useComposer();
  const lang = useLang();
  const t = copy[lang];
  const { state, threadId, setData, draftKey, rpc } = useReview();
  const [autoSaving, setAutoSaving] = useState(false);
  const [preview, setPreview] = useState<Model | null>();
  const [catalog, setCatalog] = useState<{
    providerId: string;
    model: string;
    label: string;
  }>();
  const sdk = useSdk();
  const saved = state?.review;
  const providerId = saved?.providerId;
  const modelId = saved?.model;
  const env =
    composer.scope.kind === "thread" ? composer.scope.environmentId : null;
  const projectId = composer.scope.projectId;
  const label =
    catalog && catalog.providerId === providerId && catalog.model === modelId
      ? catalog.label
      : undefined;
  // Older chats only contain the provider and wire id. Resolve the display
  // name once from bb, without loading every provider or changing settings.
  useEffect(() => {
    if (!providerId || !modelId || label) return;
    let live = true;
    const location = env
      ? { environmentId: env }
      : { projectId: projectId ?? undefined };
    sdk.providers.models({ ...location, providerId }).then(
      ({ models }) => {
        const result = models.find((m) => m.id === modelId);
        if (live && result?.displayName)
          setCatalog({ providerId, model: modelId, label: result.displayName });
      },
      () => {
        /* Keep the wire id visible if the catalog is offline. */
      },
    );
    return () => {
      live = false;
    };
  }, [sdk, providerId, modelId, label, env, projectId]);
  const [open, setOpen] = useState(false);
  const phone = usePhone();
  const { origin, target } = useModelPosition(phone);
  const button = useRef<HTMLButtonElement>(null);
  // True only while the phone sheet should keep the keyboard down. Close
  // clears it immediately, so a blur scheduled earlier cannot focus the
  // trigger again after the caret is restored.
  const sheetLive = useRef(false);
  sheetLive.current = phone && open;
  function holdComposer() {
    if (!sheetLive.current) return;
    const node = button.current;
    if (!node) {
      composer.focus();
      return;
    }
    if (document.activeElement !== node) node.focus({ preventScroll: true });
  }
  function openSheet() {
    sheetLive.current = true;
    setOpen(true);
    // Inside the tap, so iOS accepts the focus move and hides the keyboard.
    // The trigger is portaled into the composer, so bb does not collapse it.
    button.current?.focus({ preventScroll: true });
  }
  function releaseSheet() {
    sheetLive.current = false;
    setOpen(false);
    requestAnimationFrame(() => {
      if (sheetLive.current) return;
      composer.focus();
    });
  }
  const [inline, setInline] = useState(false);
  const [layout, setLayout] = useState({
    above: false,
    offset: 6,
    spaceLeft: false,
    wide: false,
  });
  useLayoutEffect(() => {
    if (!open) return;
    const field = button.current?.closest("form[data-promptbox]");
    function measure() {
      const rect = button.current?.getBoundingClientRect();
      if (!rect) return;
      const { innerWidth: w, innerHeight: h } = window;
      const box = field?.getBoundingClientRect() ?? rect;
      const above = box.top + box.bottom > h;
      const room = above ? rect.top : h - rect.bottom;
      // In a very short window allow the popup to cover the trigger, leaving
      // room for the controls and at least one full row of models.
      const needed = Math.min(inline ? 500 : 286, h - 16);
      setLayout({
        above,
        offset: Math.min(6, room - needed - 8),
        wide: w >= 708,
        spaceLeft: rect.left + 338 + 348 > w && rect.left >= 348,
      });
    }
    measure();
    const observer =
      typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    if (field) observer?.observe(field);
    window.addEventListener("resize", measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [open, inline]);
  useEffect(() => {
    if (!open) {
      setInline(false);
      setPreview(undefined);
    }
  }, [open]);
  useLayoutEffect(() => {
    if (!phone || !open) return;
    const node = button.current;
    if (node && document.activeElement !== node) node.focus({ preventScroll: true });
  }, [phone, open]);
  useEffect(() => {
    if (!threadId || !state) return;
    decisions.set(threadId, state);
    listeners.forEach((fn) => fn());
    return () => {
      if (decisions.get(threadId) === state) {
        decisions.delete(threadId);
        listeners.forEach((fn) => fn());
      }
    };
  }, [threadId, state]);
  useEffect(() => {
    if (!target || state?.child) return;
    openMenus.set(composer, openSheet);
    return () => {
      openMenus.delete(composer);
    };
  }, [composer, target, state?.child]);
  const { providers } = useProviders();
  const pending = open && preview !== undefined;
  const selected = pending ? preview : saved;
  const value =
    (pending ? preview?.label : label) ??
    selected?.model
      .replace(
        /^grok-([0-9.]+)(-build-fast)?$/,
        (_, version, fast) => "Grok " + version + (fast ? " Fast" : ""),
      )
      .replace(/^cc\/claude-/, "")
      .replace(
        /^(sonnet|opus|fable)-(\d+)-(\d+)$/,
        (_, family, major, minor) =>
          family[0].toUpperCase() + family.slice(1) + " " + major + "." + minor,
      ) ??
    (threadId && !state ? "…" : t.off);
  const title =
    "review model · " +
    value +
    (selected
      ? " · " +
        (selected.reasoningLevel
          ? levelName(selected.reasoningLevel) + " · "
          : "") +
        (selected.mode === "custom" ? "Custom" : "Smart") +
        (pending
          ? " · " + t.preview
          : state?.status
            ? " · " + surface(state.status, lang)
            : "")
      : "");
  const face = (
    <>
      {selected ? (
        <ProviderIcon
          providerKind="agent"
          provider={
            providers.find((p) => p.id === selected.providerId) ?? {
              id: selected.providerId,
              logoUrl: pending ? preview?.logoUrl : undefined,
            }
          }
          className="size-4 shrink-0"
          aria-hidden
        />
      ) : (
        <Icon
          name="CircleCheck"
          className="size-4 shrink-0 text-muted-foreground"
          aria-hidden
        />
      )}
      <span className={"min-w-0 truncate " + (phone ? "max-w-[7.5rem]" : "")}>
        {phone
          ? selected
            ? t.reviewDot + value
            : t.reviewWord
          : selected
            ? value
            : "review model"}
      </span>
      <Icon
        name="ChevronDown"
        className="size-3.5 shrink-0 text-muted-foreground"
        aria-hidden
      />
    </>
  );
  // Same chrome as bb's model button: icon, name, chevron, h-8, no border.
  const triggerClass =
    "inline-flex h-8 w-fit min-w-0 cursor-pointer items-center justify-start gap-1 whitespace-nowrap rounded-md border-none bg-transparent px-1 text-xs font-medium leading-tight shadow-none transition-colors duration-150 hover:bg-state-hover hover:text-foreground hover:duration-0 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring data-[state=open]:bg-state-active data-[state=open]:text-foreground " +
    (phone ? "max-w-full touch-manipulation" : "max-w-44");
  const picker = (
    <Picker
      dismiss={() => {
        if (phone) releaseSheet();
        else setOpen(false);
      }}
      sheet={phone}
      wide={layout.wide}
      onInline={setInline}
      onPreview={setPreview}
      onSaved={(model, next) => {
        if (model) setCatalog(model);
        if (threadId && next) setData({ id: threadId, state: next });
      }}
    />
  );
  const control = phone ? (
    <button
      ref={button}
      type="button"
      aria-label={title}
      title={title}
      aria-expanded={open}
      className={triggerClass}
      // A tap focuses before click. Keep that focus off the button until the
      // sheet is opening, then move it here so the keyboard hides.
      onMouseDown={(e) => {
        e.preventDefault();
        e.stopPropagation();
      }}
      onClick={() => {
        if (open) releaseSheet();
        else openSheet();
      }}
    >
      {face}
    </button>
  ) : (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger
        ref={button}
        type="button"
        aria-label={title}
        title={title}
        className={triggerClass}
      >
        {face}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          aria-label="review model"
          side={layout.above ? "top" : "bottom"}
          align="start"
          sideOffset={layout.offset}
          collisionPadding={
            layout.wide
              ? {
                  top: 8,
                  bottom: 8,
                  left: layout.spaceLeft ? 348 : 8,
                  right: layout.spaceLeft ? 8 : 348,
                }
              : 8
          }
          data-bb-plugin="second-opinion"
          data-bb-plugin-root=""
          data-bb-portaled-overlay=""
          className="z-50 flex flex-col overflow-hidden rounded-md border bg-popover text-popover-foreground shadow-md data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95 data-[side=top]:slide-in-from-bottom-2 data-[side=bottom]:slide-in-from-top-2"
          style={{
            maxHeight:
              "min(calc(100dvh - 16px), var(--radix-popover-content-available-height, 100dvh))",
          }}
          onCloseAutoFocus={(e) => {
            if (!threadId) {
              e.preventDefault();
              composer.focus();
            }
          }}
          onKeyDown={(e) => e.stopPropagation()}
        >
          {picker}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
  const agreed = !!saved && saved.auto !== false;
  async function toggle(on: boolean) {
    if (!saved || !state || autoSaving) return;
    const review = { ...saved, auto: on };
    const previous = state;
    setAutoSaving(true);
    // The composer cancels mousedown on a label, so this control is a button.
    // Show the next mark immediately; the saved choice confirms it.
    if (threadId) setData({ id: threadId, state: { ...state, review } });
    else if (draftKey) remember(draftKey, review);
    try {
      if (threadId) {
        const next = await rpc.call("set", { threadId, review });
        setData({ id: threadId, state: next });
      }
    } catch {
      if (threadId) setData({ id: threadId, state: previous });
      else if (draftKey) remember(draftKey, saved);
    } finally {
      setAutoSaving(false);
    }
  }
  const consent = (
    <button
      type="button"
      role="checkbox"
      aria-checked={agreed}
      title="Autoreview"
      disabled={!saved || autoSaving}
      className={
        "inline-flex h-8 cursor-pointer items-center gap-1 px-1 text-xs touch-manipulation disabled:opacity-50 " +
        (phone ? "min-h-11 px-2 " : "") +
        (agreed ? "text-foreground" : "text-muted-foreground")
      }
      onClick={() => void toggle(!agreed)}
    >
      <span
        aria-hidden
        className={
          "inline-flex size-3.5 shrink-0 items-center justify-center rounded-sm border " +
          (agreed
            ? "border-foreground bg-foreground text-background"
            : "border-input bg-transparent")
        }
      >
        {agreed ? (
          <Icon name="Check" className="size-3 shrink-0" aria-hidden />
        ) : null}
      </span>
      Autoreview
    </button>
  );
  return (
    <>
      <span hidden ref={origin} />
      {!state?.child &&
        target &&
        createPortal(
          <>
            {control}
            {phone ? null : consent}
          </>,
          target,
        )}
      {phone && open && !state?.child && (
        <PhoneSheet onClose={releaseSheet} restoreFocus={holdComposer}>
          <div
            data-sheet-grab=""
            className="flex shrink-0 items-center justify-between gap-2 border-b border-border px-3 py-1"
          >
            <span className="min-w-0 truncate text-xs font-medium">
              {t.reviewModel}
            </span>
            {consent}
          </div>
          {picker}
        </PhoneSheet>
      )}
    </>
  );
}

function visibleFrame() {
  const view = window.visualViewport;
  return {
    top: view?.offsetTop ?? 0,
    left: view?.offsetLeft ?? 0,
    width: view?.width ?? window.innerWidth,
    height: view?.height ?? window.innerHeight,
  };
}

// A bottom sheet in the visual viewport. Anchoring it above the composer
// button pushes the window up and leaves the keyboard covering the footer.
function placeSheet(frameHeight: number) {
  const peek = Math.max(28, Math.round(frameHeight * 0.1));
  return { height: Math.max(240, frameHeight - peek) };
}

function PhoneSheet({
  onClose,
  children,
  restoreFocus,
}: {
  onClose: () => void;
  children: ReactNode;
  restoreFocus?: () => void;
}) {
  const drag = useRef<{ id: number; y: number; t: number } | null>(null);
  const press = useRef<{
    id: number;
    x: number;
    y: number;
    control: HTMLElement;
  } | null>(null);
  // A real tap also delivers a trusted click after pointerup. The synthesized
  // click is the one that counts; the trusted one would toggle twice.
  const swallowTrustedClick = useRef(0);
  const [offset, setOffset] = useState(0);
  const [dragging, setDragging] = useState(false);
  function editable(target: EventTarget | null) {
    if (!(target instanceof Element)) return false;
    const field = target.closest("input, textarea, select");
    if (field instanceof HTMLInputElement)
      return field.type !== "checkbox" && field.type !== "radio";
    return field instanceof HTMLTextAreaElement || field instanceof HTMLSelectElement;
  }
  // Only an overflowing sheet scroller should keep the native gesture.
  // The page behind the sheet often overflows too, and must not count.
  function scrolls(target: EventTarget | null) {
    if (!(target instanceof Element)) return false;
    const limit = target.closest("[data-bb-plugin-sheet]")?.parentElement;
    for (let node: Element | null = target; node && node !== limit; node = node.parentElement) {
      // jsdom reports 0 for both dimensions, so tests mark the scroller.
      // Overriding clientHeight there makes a later focus() spin.
      const overflows =
        node.scrollHeight > node.clientHeight + 1 ||
        node.hasAttribute("data-sheet-overflows");
      if (!overflows) continue;
      const y = getComputedStyle(node).overflowY;
      if (y === "auto" || y === "scroll" || y === "overlay") return true;
    }
    return false;
  }
  function tappable(target: EventTarget | null) {
    if (!(target instanceof Element)) return null;
    // A focused control outside the composer makes bb collapse the one-line
    // field. Plugin actions unmount with it, so the sheet and its draft vanish.
    // Text fields still need a real focus for the keyboard.
    const field = target.closest("input, textarea, select");
    if (field instanceof HTMLInputElement) {
      if (field.type === "checkbox" || field.type === "radio") return field;
      return null;
    }
    if (field) return null;
    const label = target.closest("label");
    if (label instanceof HTMLLabelElement) {
      const control = label.control;
      if (
        control instanceof HTMLInputElement &&
        (control.type === "checkbox" || control.type === "radio")
      )
        return control;
      if (control) return null;
    }
    const node = target.closest(
      "button, a, summary, [role='option'], [role='tab'], [role='checkbox']",
    );
    if (!(node instanceof HTMLElement)) return null;
    return node;
  }
  function finish(e: React.PointerEvent<HTMLDivElement>) {
    const active = drag.current;
    if (!active || active.id !== e.pointerId) return;
    const dy = Math.max(0, e.clientY - active.y);
    const velocity = dy / Math.max(performance.now() - active.t, 1);
    drag.current = null;
    setDragging(false);
    // A pull on the curtain closes the sheet. A short nudge snaps back.
    if (dy > 72 || (dy > 36 && velocity > 0.65)) onClose();
    else setOffset(0);
  }
  const restore = useRef(restoreFocus);
  restore.current = restoreFocus;
  useEffect(() => {
    function keep(event: FocusEvent) {
      const target = event.target;
      if (!(target instanceof Element)) return;
      const form = target.closest("form[data-promptbox]");
      if (!form) return;
      const next = event.relatedTarget;
      if (next instanceof Node && form.contains(next)) return;
      if (
        next instanceof Element &&
        editable(next) &&
        next.closest("[data-bb-plugin-sheet]")
      )
        return;
      // Registered during capture, so this runs before bb's own blur frame.
      requestAnimationFrame(() => restore.current?.());
    }
    document.addEventListener("focusout", keep, true);
    return () => document.removeEventListener("focusout", keep, true);
  }, []);
  const [frame, setFrame] = useState(visibleFrame);
  useLayoutEffect(() => {
    function read() {
      setFrame(visibleFrame());
    }
    read();
    const view = window.visualViewport;
    view?.addEventListener("resize", read);
    view?.addEventListener("scroll", read);
    window.addEventListener("resize", read);
    return () => {
      view?.removeEventListener("resize", read);
      view?.removeEventListener("scroll", read);
      window.removeEventListener("resize", read);
    };
  }, []);
  const sheetBox = placeSheet(frame.height);
  const dialogStyle = {
    left: 0,
    right: 0,
    bottom: 0,
    height: sheetBox.height,
    transform: offset ? `translate3d(0, ${offset}px, 0)` : undefined,
    transition: dragging ? "none" : "transform 160ms ease-out",
  };
  return createPortal(
    <div
      data-bb-plugin="second-opinion"
      data-bb-plugin-root=""
      data-bb-portaled-overlay=""
      data-bb-plugin-sheet="dropdown"
      className="fixed z-[80]"
      style={{
        top: frame.top,
        left: frame.left,
        width: frame.width,
        height: frame.height,
      }}
    >
      <button
        type="button"
        aria-label={copy[useLang()].close}
        className="absolute inset-0 bg-black/40"
        onClick={onClose}
      />
      <div
        role="dialog"
        aria-label="review model"
        className="absolute flex min-h-0 flex-col overflow-hidden rounded-t-2xl border border-b-0 bg-popover text-popover-foreground shadow-md"
        style={dialogStyle}
        onMouseDown={(e) => e.stopPropagation()}
        onClickCapture={(e) => {
          if (
            e.nativeEvent.isTrusted &&
            performance.now() < swallowTrustedClick.current
          ) {
            e.preventDefault();
            e.stopPropagation();
          }
        }}
        onPointerDownCapture={(e) => {
          if (e.button !== 0) return;
          if (editable(e.target)) return;
          const control = tappable(e.target);
          // Capture runs before the picker stops the bubble. An empty tap
          // must not blur the composer either, or bb collapses the field.
          if (!control && scrolls(e.target)) return;
          e.preventDefault();
          if (!control) return;
          press.current = {
            id: e.pointerId,
            x: e.clientX,
            y: e.clientY,
            control,
          };
        }}
        onPointerDown={(e) => {
          e.stopPropagation();
          if (e.button !== 0) return;
          if (press.current?.id === e.pointerId) return;
          const control = tappable(e.target);
          if (control) {
            e.preventDefault();
            press.current = {
              id: e.pointerId,
              x: e.clientX,
              y: e.clientY,
              control,
            };
            return;
          }
          if (!(e.target instanceof Element)) return;
          if (e.target.closest("input, textarea, select, [role='listbox']"))
            return;
          if (!e.target.closest("[data-sheet-grab]")) return;
          e.preventDefault();
          drag.current = { id: e.pointerId, y: e.clientY, t: performance.now() };
          setDragging(true);
          try {
            e.currentTarget.setPointerCapture?.(e.pointerId);
          } catch {
            /* jsdom has no pointer capture. */
          }
        }}
        onPointerMove={(e) => {
          const active = drag.current;
          if (!active || active.id !== e.pointerId) return;
          setOffset(Math.max(0, e.clientY - active.y));
        }}
        onPointerUp={(e) => {
          const pressed = press.current;
          if (pressed && pressed.id === e.pointerId) {
            press.current = null;
            const moved = Math.hypot(e.clientX - pressed.x, e.clientY - pressed.y);
            if (moved < 10 && !pressed.control.hasAttribute("disabled")) {
              swallowTrustedClick.current = performance.now() + 400;
              pressed.control.click();
              // click() can still focus a control in the body portal. Blur it
              // and return to the in-composer trigger before bb's next frame.
              if (document.activeElement === pressed.control) {
                pressed.control.blur();
                restoreFocus?.();
              }
            }
            return;
          }
          finish(e);
        }}
        onPointerCancel={(e) => {
          if (press.current?.id === e.pointerId) press.current = null;
          finish(e);
        }}
      >
        <div
          data-sheet-grab=""
          className="flex shrink-0 touch-none justify-center py-2"
        >
          <div className="h-1.5 w-10 rounded-full bg-muted-foreground/50" />
        </div>
        {children}
      </div>
    </div>,
    document.body,
  );
}
function Rules({
  values,
  onChange,
  disabled,
}: {
  values: Criteria;
  onChange: (next: Criteria) => void;
  disabled: boolean;
}) {
  const lang = useLang();
  const t = copy[lang];
  const [section, setSection] = useState<keyof typeof t.section>("tasks");
  const phone = usePhone();
  const tasks = ["pr", "research", "selection", "code", "design"] as const;
  const signals = ["risk", "failed", "change", "scale", "uncertain"] as const;
  function numeric(
    key: keyof Criteria,
    label: string,
    min: number,
    max: number,
  ) {
    const value = Number(values[key]);
    function commit(next: number) {
      onChange({
        ...values,
        [key]: Math.max(min, Math.min(max, Math.round(next))),
      });
    }
    // A focused number field sits outside the composer, so bb collapses the
    // one-line field and the sheet closes. Steppers stay buttons.
    if (phone) {
      return (
        <div key={key} className="flex min-h-11 items-center justify-between gap-2">
          <span className="min-w-0">{label}</span>
          <span className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              aria-label={t.decrease(label)}
              disabled={disabled || value <= min}
              onClick={() => commit(value - 1)}
              className="inline-flex size-11 items-center justify-center rounded-sm text-base hover:bg-state-hover disabled:opacity-40"
            >
              −
            </button>
            <span className="w-8 text-center tabular-nums" aria-label={label}>
              {value}
            </span>
            <button
              type="button"
              aria-label={t.increase(label)}
              disabled={disabled || value >= max}
              onClick={() => commit(value + 1)}
              className="inline-flex size-11 items-center justify-center rounded-sm text-base hover:bg-state-hover disabled:opacity-40"
            >
              +
            </button>
          </span>
        </div>
      );
    }
    return (
      <label
        key={key}
        className="flex min-h-7 items-center justify-between gap-2"
      >
        <span>{label}</span>
        <input
          type="number"
          aria-label={label}
          min={min}
          max={max}
          step={1}
          className="h-7 w-14 rounded-sm border border-input bg-background px-1 text-right text-xs tabular-nums focus-visible:ring-1 focus-visible:ring-ring"
          value={value}
          onFocus={(e) => e.currentTarget.select()}
          onChange={(e) => {
            const n = e.currentTarget.valueAsNumber;
            if (Number.isFinite(n))
              onChange({
                ...values,
                [key]: Math.max(min, Math.min(max, Math.round(n))),
              });
          }}
        />
      </label>
    );
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center gap-1 p-1">
        {(Object.keys(t.section) as (keyof typeof t.section)[]).map((id) => (
          <button
            type="button"
            key={id}
            aria-pressed={section === id}
            onClick={() => setSection(id)}
            className="h-7 flex-1 rounded-sm hover:bg-state-hover aria-pressed:bg-state-active"
          >
            {t.section[id]}
          </button>
        ))}
      </div>
      <div
        key={section}
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 pb-1"
      >
        <fieldset disabled={disabled} className="min-w-0">
          {section === "tasks" || section === "signals" ? (
            <>
              {numeric(
                "threshold",
                boundLabel("threshold", lang),
                bounds.threshold[1],
                bounds.threshold[2],
              )}
              <p className="py-0.5 text-muted-foreground">{t.weightHint}</p>
              {(section === "tasks" ? tasks : signals).map((k) =>
                numeric(k, weightLabel(k, lang), 0, 5),
              )}
            </>
          ) : section === "volume" ? (
            <>
              {(Object.keys(bounds) as (keyof typeof bounds)[])
                .filter((k) => k !== "threshold")
                .map((k) =>
                  numeric(k, boundLabel(k, lang), bounds[k][1], bounds[k][2]),
                )}
            </>
          ) : (
            <>
              {(
                ["followUps", "cosmetic", "skipRoutine"] as const
              ).map((k) => (
                <label key={k} className="flex min-h-7 items-center gap-2">
                  <input
                    type="checkbox"
                    className="size-3.5 shrink-0"
                    checked={values[k]}
                    onChange={(e) =>
                      onChange({ ...values, [k]: e.target.checked })
                    }
                  />
                  {flagLabel(k, lang)}
                </label>
              ))}
            </>
          )}
        </fieldset>
      </div>
    </div>
  );
}

function decisionLabel(state: State, lang: ReturnType<typeof useLang>) {
  const t = copy[lang];
  const { last, status } = state;
  if (!last && (!status || status === "Включено для следующих сообщений"))
    return null;
  const u = last?.usage;
  const estimate = approximate(last?.estimate ?? null);
  const fmt = (value: number) => value.toLocaleString(t.locale);
  if (status.startsWith("Пропуск")) return t.skipReason;
  if (!last) return t.decision;
  return (
    t.reviewDot +
    (u
      ? fmt(u.totalTokens) + t.tok
      : estimate !== null
        ? "≈ " + fmt(estimate) + t.tok
        : surface(last.phase, lang))
  );
}

const smallButton =
  "inline-flex h-7 cursor-pointer items-center gap-1 rounded-sm px-2 text-xs font-medium hover:bg-state-hover aria-pressed:bg-state-active disabled:opacity-50";
const iconButton =
  "inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-sm text-muted-foreground hover:bg-state-hover hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring";
const menuRow =
  "flex h-7 w-full cursor-pointer items-center justify-between gap-2 rounded-sm px-2 text-left text-xs hover:bg-state-hover focus-visible:ring-1 focus-visible:ring-ring aria-expanded:bg-state-active";

function PanelTitle({
  side,
  title,
  onBack,
  children,
}: {
  side: boolean;
  title: string;
  onBack: () => void;
  children?: ReactNode;
}) {
  const t = copy[useLang()];
  return (
    <div className="flex shrink-0 items-center gap-1 border-b border-border p-1">
      {side ? (
        <span className="min-w-0 truncate pl-1.5 font-medium">{title}</span>
      ) : (
        <button type="button" className={smallButton} onClick={onBack}>
          <Icon name="ChevronLeft" className="size-3.5 shrink-0" aria-hidden />
          {t.models}
        </button>
      )}
      {children}
      {side && (
        <Popover.Close
          type="button"
          aria-label={t.close}
          title={t.close}
          className={iconButton + (children ? "" : " ml-auto")}
        >
          <Icon name="X" className="size-3.5" aria-hidden />
        </Popover.Close>
      )}
    </div>
  );
}

function Disclosure({
  title,
  children,
  className = "",
}: {
  title: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <details className={"group " + className}>
      <summary className="flex h-7 cursor-pointer list-none items-center gap-1.5 rounded-sm px-2 font-medium hover:bg-state-hover [&::-webkit-details-marker]:hidden">
        <Icon
          name="ChevronRight"
          className="size-3.5 shrink-0 text-muted-foreground transition-transform group-open:rotate-90"
          aria-hidden
        />
        <span className="min-w-0 truncate">{title}</span>
      </summary>
      <div className="px-2 pb-2">{children}</div>
    </details>
  );
}

function DecisionBody({ state, close }: { state: State; close: () => void }) {
  const nav = useBbNavigate();
  const lang = useLang();
  const t = copy[lang];
  const { last, status } = state;
  const composer = useComposer();
  const sameTurn =
    last?.seq !== undefined &&
    last.seq === state.seq &&
    status.startsWith("Запуск");
  const u = last?.usage;
  const estimate = approximate(last?.estimate ?? null);
  const fmt = (value: number) => value.toLocaleString(t.locale);
  return (
    <div className="space-y-1 px-2 py-1 text-muted-foreground">
      {status && <p>{surface(status, lang)}</p>}
      {last && (
        <>
          <button
            type="button"
            className={smallButton + " text-foreground"}
            onClick={() => {
              close();
              nav.toThread(last.id);
            }}
          >
            {t.openReviewModel(last.model)}
          </button>
          <p>
            {surface(last.phase, lang)} ·{" "}
            {u ? t.providerUsage(fmt(u.totalTokens)) : t.noUsage}
          </p>
          {u && (
            <p>
              {t.usageSplit(
                fmt(u.inputTokens),
                fmt(u.cachedInputTokens),
                fmt(u.outputTokens),
              )}
            </p>
          )}
          {last.estimate && (
            <p>
              {t.visibleText(
                (estimate === null ? t.estimateWord : "≈ " + fmt(estimate) + t.tok) +
                  " · " +
                  t.inOut(
                    String(last.estimate.input ?? "—"),
                    String(last.estimate.output ?? "—"),
                  ),
              )}
            </p>
          )}
          {last.text && (
            <p className="whitespace-pre-wrap break-words text-foreground">
              {last.text}
            </p>
          )}
          {sameTurn && last.text && last.phase === "завершено" && (
            <button
              type="button"
              className={smallButton + " text-foreground"}
              disabled={!composer.isEmpty || composer.isRunning}
              title={t.compareTitle}
              onClick={() => {
                if (!composer.isEmpty || composer.isRunning) return;
                composer.insert(
                  (lang === "en" ? compareRequestEn : compareRequest) +
                    t.compareRest +
                    JSON.stringify(last.text),
                  { at: "end" },
                );
                close();
              }}
            >
              {t.compareButton}
            </button>
          )}
          <p>{t.onlyLatest}</p>
        </>
      )}
    </div>
  );
}

function HistoryPanel({
  threadId,
  onBack,
  close,
  side,
}: {
  threadId: string;
  onBack: () => void;
  close: () => void;
  side: boolean;
}) {
  const rpc = useRpc<typeof rpcContract>();
  const nav = useBbNavigate();
  const lang = useLang();
  const t = copy[lang];
  const [data, set] = useState<HistoryView>();
  const [busy, wait] = useState(false);
  const [error, fail] = useState(false);
  const [confirm, ask] = useState<"clear" | "history" | null>(null);
  const [limit, more] = useState(10);
  const latest = useRef(0);
  const act = useCallback(
    async (action: Action) => {
      const n = ++latest.current;
      wait(true);
      fail(false);
      try {
        const result = await rpc.call("history", { threadId, action });
        if (n === latest.current) set(result);
      } catch {
        if (n === latest.current) fail(true);
      } finally {
        if (n === latest.current) wait(false);
      }
    },
    [threadId, rpc],
  );
  useEffect(() => {
    void act({ op: "read" });
  }, [act]);
  useRealtime(
    "changed",
    useCallback(
      (event: unknown) => {
        if (!busy && (event as { threadId?: string })?.threadId === threadId)
          void act({ op: "read" });
      },
      [threadId, busy, act],
    ),
  );
  const stats = summarize(data?.rows ?? []);
  const fmt = (v: number) => v.toLocaleString(t.locale);
  function download() {
    if (!data) return;
    const body = {
      version: "0.4.0",
      events: data.rows.map(
        ({
          at,
          task,
          outcome,
          reason,
          mode,
          score,
          threshold,
          usage,
          estimate,
          rating,
          ms,
          trace,
        }) => ({
          at,
          task,
          outcome,
          reason,
          mode,
          score,
          threshold,
          usage,
          estimate,
          rating,
          ms,
          trace,
        }),
      ),
    };
    const url = URL.createObjectURL(
      new Blob([JSON.stringify(body, null, 2)], { type: "application/json" }),
    );
    const link = document.createElement("a");
    link.href = url;
    link.download = "second-opinion.json";
    link.click();
    const release = setTimeout(() => URL.revokeObjectURL(url), 5000);
    release.unref?.();
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col text-xs">
      <PanelTitle side={side} title={t.historyTitle} onBack={onBack}>
        <button
          type="button"
          className={smallButton + " ml-auto"}
          disabled={busy}
          onClick={() => act({ op: "read" })}
        >
          {t.refresh}
        </button>
      </PanelTitle>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
      {error && (
        <p role="alert" className="p-2 text-destructive">
          {t.historyFailed}
        </p>
      )}
      {!data && busy && <p className="p-2">{t.loading}</p>}
      {data && (
        <fieldset disabled={busy} className="min-w-0">
          <div className="space-y-1 px-3 py-2 tabular-nums">
            <p>{t.doneLine(stats.done, stats.skipped, stats.failed)}</p>
            <p className="text-muted-foreground">
              {stats.tokens === null
                ? t.noTokens
                : t.tokenLine(fmt(stats.tokens), stats.measured)}
              {" · "}
              {stats.rated
                ? t.usefulLine(stats.useful, stats.rated)
                : t.noRatings}
            </p>
            {stats.estimated !== null && (
              <p title={t.estimateTitle}>{t.noProvider(fmt(stats.estimated))}</p>
            )}
          </div>
          <Disclosure
            className="border-t border-border"
            title={t.dataTitle(data.sharing)}
          >
            <div className="space-y-2">
              <label className="flex h-7 items-center gap-2">
                <input
                  type="checkbox"
                  className="size-3.5 shrink-0"
                  checked={data.enabled}
                  onChange={(e) =>
                    e.target.checked
                      ? act({ op: "history", enabled: true })
                      : ask("history")
                  }
                />
                {t.localHistory}
              </label>
              <label className="flex h-7 items-center gap-2">
                <input
                  type="checkbox"
                  className="size-3.5 shrink-0"
                  disabled={!data.enabled}
                  checked={data.diagnostics}
                  onChange={(e) =>
                    act({ op: "diagnostics", enabled: e.target.checked })
                  }
                />
                {t.extendedDiagnostics}
              </label>
              <p className="text-muted-foreground">{t.diagnosticsNote}</p>
              <div className="border-t border-border pt-2">
                <p className="break-all font-medium">
                  {t.server(data.origin || t.notConfigured)}
                </p>
                <p className="mt-1 text-muted-foreground">{t.privacy}</p>
                <Disclosure title={t.payload(data.sharing)}>
                  <pre className="whitespace-pre-wrap break-all text-xs">
                    {JSON.stringify(data.preview, null, 2)}
                  </pre>
                </Disclosure>
                {data.error && (
                  <p role="alert" className="text-destructive">
                    {data.deleting ? t.deleteUnconfirmed : t.noServer}
                  </p>
                )}
                {data.error && (
                  <button
                    type="button"
                    className={smallButton}
                    onClick={() => act({ op: "retry" })}
                  >
                    {t.retry}
                  </button>
                )}
                {data.sharing ? (
                  <button
                    className={smallButton}
                    type="button"
                    onClick={() => act({ op: "revoke" })}
                  >
                    {t.revoke}
                  </button>
                ) : data.deleting ? (
                  <span>{t.deletePending}</span>
                ) : data.connected ? (
                  <button
                    type="button"
                    className={smallButton}
                    disabled={!data.enabled}
                    onClick={() => act({ op: "consent", origin: data.origin })}
                  >
                    {t.allowSend}
                  </button>
                ) : (
                  <span className="text-muted-foreground">{t.setServer}</span>
                )}
              </div>
              {confirm ? (
                <div>
                  <p>
                    {confirm === "history" ? t.confirmHistory : t.confirmClear}{" "}
                    {t.confirmNote}
                  </p>
                  <button
                    type="button"
                    className={smallButton}
                    onClick={() => ask(null)}
                  >
                    {t.cancel}
                  </button>
                  <button
                    type="button"
                    className={smallButton + " text-destructive"}
                    onClick={() => {
                      void act(
                        confirm === "history"
                          ? { op: "history", enabled: false }
                          : { op: "clear" },
                      );
                      ask(null);
                    }}
                  >
                    {t.deleteRecords}
                  </button>
                </div>
              ) : (
                <div className="flex justify-between">
                  <button
                    type="button"
                    className={smallButton}
                    onClick={download}
                  >
                    {t.exportJson}
                  </button>
                  <button
                    type="button"
                    className={smallButton}
                    onClick={() => ask("clear")}
                  >
                    {t.clearHistory}
                  </button>
                </div>
              )}
            </div>
          </Disclosure>
          {!data.rows.length && (
            <p className="border-t border-border p-3 text-muted-foreground">
              {data.enabled ? t.noEvents : t.historyOff}
            </p>
          )}
          <div>
            {data.rows.slice(0, limit).map((row) => (
              <div
                key={row.id}
                className="space-y-1 border-t border-border px-3 py-2"
              >
                <div className="flex items-center justify-between gap-1">
                  <strong>
                    {row.outcome === "settings"
                      ? reasonLabel(row.reason, lang)
                      : taskLabel(row.task, lang) +
                        " · " +
                        outcomeLabel(row.outcome, lang)}
                  </strong>
                  <span className="text-muted-foreground">
                    {new Date(row.at).toLocaleString(t.locale, {
                      day: "numeric",
                      month: "short",
                      hour: "2-digit",
                      minute: "2-digit",
                    })}
                  </span>
                </div>
                <p className="break-all text-muted-foreground">
                  {row.mode === "custom" ? "Custom" : "Smart"} ·{" "}
                  {row.main && row.main + " → "}
                  {row.review}
                </p>
                {row.outcome !== "settings" && (
                  <p>
                    {row.outcome === "failed"
                      ? reasonLabel(row.reason, lang)
                      : surface(row.detail, lang)}
                  </p>
                )}
                {row.child && (
                  <button
                    type="button"
                    className={smallButton}
                    onClick={() => {
                      close();
                      nav.toThread(row.child!);
                    }}
                  >
                    {t.openReview}
                  </button>
                )}
                {row.seq !== null && (
                  <button
                    className={smallButton}
                    type="button"
                    onClick={() => {
                      close();
                      nav.toThread(threadId, { messageSeq: row.seq! });
                    }}
                  >
                    {t.toTask}
                  </button>
                )}
                {row.ms !== null && (
                  <p className="text-muted-foreground">
                    {(row.ms / 1000).toFixed(1) + t.sec}
                    {row.usage
                      ? t.tokCache(
                          fmt(row.usage.totalTokens),
                          fmt(row.usage.cachedInputTokens),
                        )
                      : approximate(row.estimate) !== null
                        ? t.visibleTok(fmt(approximate(row.estimate)!))
                        : t.noTokens}
                  </p>
                )}
                {row.trace && (
                  <Disclosure title={t.diagnostics}>
                    <code className="break-all">{row.trace}</code>
                  </Disclosure>
                )}
                {row.outcome === "done" && (
                  <div
                    role="group"
                    aria-label={t.rateReview}
                    className="flex flex-wrap gap-1"
                  >
                    {(Object.keys(ratings) as (keyof typeof ratings)[]).map(
                      (key) => (
                        <button
                          key={key}
                          type="button"
                          className={smallButton}
                          aria-pressed={row.rating === key}
                          onClick={() =>
                            act({
                              op: "rate",
                              id: row.id,
                              rating: row.rating === key ? null : key,
                            })
                          }
                        >
                          {ratingLabel(key, lang)}
                        </button>
                      ),
                    )}
                  </div>
                )}
              </div>
            ))}
            {data.rows.length > limit && (
              <button
                type="button"
                className={smallButton}
                onClick={() => more(limit + 10)}
              >
                {t.showMore}
              </button>
            )}
          </div>
        </fieldset>
      )}
      </div>
    </div>
  );
}

function LanguageSwitch() {
  const lang = useLang();
  const t = copy[lang];
  return (
    <div
      role="group"
      aria-label={t.language}
      className="flex shrink-0 items-center gap-1 px-1 py-1"
    >
      <span className="min-w-0 flex-1 truncate px-1 text-muted-foreground">
        {t.language}
      </span>
      {(
        [
          ["ru", t.langRu],
          ["en", t.langEn],
        ] as const
      ).map(([id, label]) => (
        <button
          key={id}
          type="button"
          aria-pressed={lang === id}
          className={smallButton}
          onClick={() => setLang(id)}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

function Picker({
  dismiss,
  wide = false,
  sheet = false,
  onInline,
  onPreview,
  onSaved,
}: {
  dismiss?: () => void;
  wide?: boolean;
  sheet?: boolean;
  onInline?: (inline: boolean) => void;
  onPreview?: (model: Model | null | undefined) => void;
  onSaved?: (model: Model | undefined, next?: State) => void;
}) {
  const c = useComposer();
  const lang = useLang();
  const t = copy[lang];
  const list = useRef<HTMLDivElement>(null);
  const focused = useRef(false);
  const [tab, setTab] = useState<string>();
  const { threadId, rpc, state, draftKey } = useReview();
  const [modeOverride, setMode] = useState<Mode>();
  const [draft, setConfig] = useState<Criteria>();
  const [panel, setPanel] = useState<
    "custom" | "history" | "decision" | "modes" | null
  >(
    null,
  );
  const [viewportWide, setViewportWide] = useState(false);
  useLayoutEffect(() => {
    const sync = () => setViewportWide(window.innerWidth >= 708);
    sync();
    window.addEventListener("resize", sync);
    return () => window.removeEventListener("resize", sync);
  }, []);
  // The review-model button measures the window. The popup entry does not,
  // so a wide window still opens the neighbor panel.
  // A full-screen sheet keeps every page inside itself. A side popover
  // treats the next tap as an outside click and closes.
  const side = !sheet && (wide || viewportWide);
  const narrowPanel = panel !== null && !side;
  const inlineCustom = panel === "custom" && !side;
  useLayoutEffect(() => onInline?.(narrowPanel), [narrowPanel, onInline]);
  const mode = modeOverride ?? state?.review?.mode ?? "smart";
  const config = draft ?? state?.review?.custom ?? smart;
  const sdk = useSdk();
  const env = c.scope.kind === "thread" ? c.scope.environmentId : null;
  const projectId = c.scope.projectId;
  const [models, setModels] = useState<Model[]>();
  const [choice, setChoice] = useState<Choice | null | undefined>();
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const selected = choice === undefined ? state?.review : choice;
  const current =
    models?.findIndex(
      (m) =>
        m.providerId === selected?.providerId && m.model === selected?.model,
    ) ?? -1;
  useEffect(() => {
    let live = true;
    setTab(undefined);
    setError("");
    focused.current = false;
    setModels(undefined);
    setChoice(undefined);
    async function load() {
      const providers = await sdk.providers.list(
        env ? { environmentId: env } : {},
      );
      const lists = await Promise.all(
        providers
          .filter(
            (p) =>
              p.available &&
              p.capabilities.permissionModes.includes("accept-edits"),
          )
          .map(async (p) => {
            try {
              const location = env
                ? { environmentId: env }
                : { projectId: projectId ?? undefined };
              const data = await sdk.providers.models({
                ...location,
                providerId: p.id,
              });
              return data.models.map((m) => ({
                providerId: p.id,
                model: m.id,
                label: m.displayName || m.id,
                name: p.displayName,
                logoUrl: p.logoUrl,
                levels: (m.supportedReasoningEfforts ?? []).map((level) => ({
                  id: level.reasoningEffort,
                  label: level.label || levelName(level.reasoningEffort),
                  description: level.description,
                })),
                defaultLevel: m.defaultReasoningEffort,
              }));
            } catch {
              return [];
            }
          }),
      );
      if (live) setModels(lists.flat());
    }
    load().catch(() => {
      if (live) setError("Не удалось получить каталог bb.");
    });
    return () => {
      live = false;
    };
  }, [sdk, env, projectId]);
  useEffect(() => {
    setMode(undefined);
    setConfig(undefined);
    setPanel(null);
    setChoice(undefined);
  }, [threadId, draftKey]);
  const groups = Array.from(
    new Map(models?.map((m) => [m.providerId, m])).values(),
  );
  const active =
    tab ??
    (current >= 0 ? selected?.providerId : undefined) ??
    groups[0]?.providerId;
  const visible = models?.filter((m) => m.providerId === active);
  const grid = !sheet && (visible?.length ?? 0) > 5;
  useLayoutEffect(() => {
    // scrollIntoView moves the page under a fixed sheet on iOS, so the tap misses.
    if (sheet) return;
    list.current
      ?.querySelector('[aria-selected="true"]')
      ?.scrollIntoView?.({ block: "nearest" });
  }, [active, inlineCustom, sheet]);
  const ready = !threadId || !!state;
  useEffect(() => {
    // Focusing a row on open makes the next tap on iOS only move focus.
    if (sheet) {
      focused.current = true;
      return;
    }
    if (!ready || focused.current || !list.current || !models) return;
    const first =
      list.current.querySelector<HTMLButtonElement>('[aria-selected="true"]') ??
      list.current.querySelector<HTMLButtonElement>('[role="option"]');
    if (first) {
      first.focus({ preventScroll: true });
      if (selected) first.scrollIntoView?.({ block: "nearest" });
      focused.current = true;
    }
  }, [ready, models, sheet]);
  const model = models?.[current];
  useLayoutEffect(() => {
    onPreview?.(
      choice === undefined
        ? undefined
        : choice && model
          ? { ...model, ...choice, mode }
          : null,
    );
  }, [onPreview, choice, model, mode]);
  const close = dismiss ?? (() => c.experimental_closePopup());
  async function apply() {
    if (saving) return;
    if (unchanged) {
      close();
      return;
    }
    setSaving(true);
    setError("");
    try {
      const review = selected
        ? {
            providerId: selected.providerId,
            model: selected.model,
            ...(selected.reasoningLevel
              ? { reasoningLevel: selected.reasoningLevel }
              : {}),
            ...(mode === "custom"
              ? { mode, custom: config }
              : state?.review?.custom
                ? { custom: config }
                : {}),
            // A newly chosen model stays manual until the row checkbox is set.
            auto: !!state?.review && state.review.auto !== false,
          }
        : null;
      const next = threadId
        ? await rpc.call("set", { threadId, review })
        : undefined;
      if (draftKey) remember(draftKey, review);
      onSaved?.(model, next);
      close();
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "Не удалось сохранить выбор.",
      );
    } finally {
      setSaving(false);
    }
  }
  if (state?.child)
    return <p className="p-3 text-sm">{t.mainThreadOnly}</p>;
  const frame = {
    width: sheet ? "100%" : "min(336px, calc(100vw - 24px))",
    maxWidth: "100%",
    maxHeight: sheet
      ? "100%"
      : dismiss
        ? undefined
        : "min(490px, 80dvh, var(--promptbox-typeahead-max-height, 100dvh))",
  };
  if (!side && panel === "history" && threadId)
    return (
      <div style={frame} className="flex min-h-0 flex-col text-xs">
        <HistoryPanel
          key={threadId}
          threadId={threadId}
          close={close}
          side={false}
          onBack={() => setPanel(null)}
        />
      </div>
    );
  if (!side && panel === "decision" && state && decisionLabel(state, lang))
    return (
      <div style={frame} className="flex min-h-0 flex-col text-xs">
        <PanelTitle
          side={false}
          title={decisionLabel(state, lang) ?? ""}
          onBack={() => setPanel(null)}
        />
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
          <DecisionBody state={state} close={close} />
        </div>
      </div>
    );
  const invalidLevel =
    !!selected?.reasoningLevel &&
    !!model &&
    !model.levels.some((l) => l.id === selected.reasoningLevel);
  const blocked =
    saving ||
    invalidLevel ||
    (!!threadId && !state) ||
    (!!selected && current < 0);
  const warning =
    state?.status && /не удалось|пропущено/i.test(state.status)
      ? state.status
      : null;
  const unchanged =
    state?.review?.reasoningLevel === selected?.reasoningLevel &&
    state?.review?.model === selected?.model &&
    state?.review?.providerId === selected?.providerId &&
    (!selected ||
      ((state?.review?.mode ?? "smart") === mode &&
        settingsKey(config) === settingsKey(state?.review?.custom ?? smart)));
  function navigate(e: React.KeyboardEvent<HTMLDivElement>, tabs = false) {
    const items = Array.from(
      e.currentTarget.querySelectorAll<HTMLButtonElement>(
        "button:not(:disabled)",
      ),
    );
    if (!items.length) return;
    const index = items.indexOf(e.target as HTMLButtonElement);
    let next: number;
    if (e.key === "Home") next = 0;
    else if (e.key === "End") next = items.length - 1;
    else if (
      !tabs &&
      grid &&
      ["ArrowLeft", "ArrowRight", "ArrowDown", "ArrowUp"].includes(e.key)
    ) {
      const delta =
        e.key === "ArrowDown"
          ? 2
          : e.key === "ArrowUp"
            ? -2
            : e.key === "ArrowLeft"
              ? -1
              : 1;
      next = (index + delta + items.length) % items.length;
    } else if (e.key === (tabs ? "ArrowRight" : "ArrowDown"))
      next = (index + 1) % items.length;
    else if (e.key === (tabs ? "ArrowLeft" : "ArrowUp"))
      next = (index - 1 + items.length) % items.length;
    else return;
    e.preventDefault();
    items[next].focus();
    if (tabs) items[next].click();
  }
  function option(item: Model) {
    const checked =
      item.providerId === selected?.providerId && item.model === selected.model;
    return (
      <button
        key={item.model}
        type="button"
        role="option"
        aria-selected={checked}
        title={item.name + " · " + item.label + " · " + item.model}
        tabIndex={
          checked ||
          (item === visible?.[0] &&
            (!selected || selected.providerId !== active || !model))
            ? 0
            : -1
        }
        disabled={saving || !ready}
        onClick={() => {
          setError("");
          if (!checked)
            setChoice({ providerId: item.providerId, model: item.model });
          setPanel(null);
        }}
        className="relative flex h-7 w-full cursor-default select-none items-center justify-between gap-1 rounded-sm px-2 aria-selected:bg-state-active text-left text-xs outline-none transition-colors hover:bg-state-hover hover:text-foreground focus-visible:bg-state-hover focus-visible:text-foreground active:bg-state-active disabled:opacity-50 max-md:pointer-coarse:h-9"
      >
        <span className="truncate">{item.label}</span>
        {checked && (
          <Icon name="Check" className="size-3.5 shrink-0" aria-hidden />
        )}
      </button>
    );
  }
  const changed = !unchanged;
  const segment =
    "inline-flex h-7 min-w-0 flex-1 cursor-pointer items-center justify-center gap-1 rounded-sm text-xs font-medium text-muted-foreground hover:bg-state-hover hover:text-foreground aria-pressed:bg-state-active aria-pressed:text-foreground disabled:opacity-50";
  const rules = (
    <div className="flex min-h-0 flex-1 flex-col">
      <PanelTitle
        side={!inlineCustom}
        title={t.customSettings}
        onBack={() => setPanel(null)}
      >
        <button
          type="button"
          disabled={saving}
          onClick={() => setConfig({ ...smart })}
          className={smallButton + " ml-auto text-muted-foreground"}
        >
          {t.resetSmart}
        </button>
      </PanelTitle>
      <Rules values={config} onChange={setConfig} disabled={saving} />
      {inlineCustom && <LanguageSwitch />}
    </div>
  );
  const level = model?.levels.find((l) => l.id === model.defaultLevel);
  const pill =
    "shrink-0 rounded-md px-3 py-1.5 text-xs text-muted-foreground aria-pressed:bg-state-active aria-pressed:text-foreground disabled:opacity-40";
  const modeControls = (
    <div
      className="flex shrink-0 items-center gap-1 p-1"
      role="group"
      aria-label={t.reviewMode}
    >
      <button
        type="button"
        aria-pressed={!selected}
        className={segment}
        disabled={!ready || saving}
        onClick={() => {
          setChoice(null);
          setError("");
          if (!sheet) setPanel(null);
        }}
      >
        <Icon name="EyeOff" className="size-3.5 shrink-0" aria-hidden /> {t.off}
      </button>
      <button
        type="button"
        aria-pressed={!!selected && mode === "smart"}
        className={segment}
        disabled={!selected || saving}
        title="Autoreview"
        onClick={() => {
          setMode("smart");
          if (!sheet) setPanel(null);
        }}
      >
        Smart
      </button>
      <button
        type="button"
        aria-pressed={!!selected && mode === "custom"}
        aria-expanded={panel === "custom"}
        disabled={!selected || saving}
        className={segment}
        title={t.editCriteria}
        onClick={() => {
          setMode("custom");
          setPanel((current) => (current === "custom" ? null : "custom"));
        }}
      >
        Custom
        <Icon name="ChevronRight" className="size-3.5 shrink-0" aria-hidden />
      </button>
    </div>
  );
  const extraLinks = (
    <>
      {state && threadId && decisionLabel(state, lang) && (
        <button
          type="button"
          className={menuRow}
          aria-expanded={panel === "decision"}
          onClick={() =>
            setPanel((current) => (current === "decision" ? null : "decision"))
          }
        >
          <span className="min-w-0 truncate">{decisionLabel(state, lang)}</span>
          <Icon
            name="ChevronRight"
            className="size-3.5 shrink-0 text-muted-foreground"
            aria-hidden
          />
        </button>
      )}
      {threadId && !changed && (
        <button
          type="button"
          className={menuRow}
          aria-expanded={panel === "history"}
          onClick={() =>
            setPanel((current) => (current === "history" ? null : "history"))
          }
        >
          <span className="min-w-0 truncate">
            {state?.last?.phase === "завершено" ? t.historyRate : t.historyStats}
          </span>
          <Icon
            name="ChevronRight"
            className="size-3.5 shrink-0 text-muted-foreground"
            aria-hidden
          />
        </button>
      )}
    </>
  );
  return (
    <Popover.Root
      open={panel !== null && wide}
      onOpenChange={(show) => {
        if (!show) setPanel(null);
      }}
    >
      <Popover.Anchor asChild>
        <div
          style={{
            width: sheet ? "100%" : "min(336px, calc(100vw - 24px))",
            maxWidth: "100%",
            minHeight:
              side && panel
                ? "min(267px, calc(var(--radix-popover-content-available-height, 100dvh) - 2px))"
                : undefined,
            maxHeight: sheet
              ? "100%"
              : dismiss
                ? undefined
                : "min(490px, 80dvh, var(--promptbox-typeahead-max-height, 100dvh))",
          }}
          className={
            "flex min-h-0 flex-col text-xs" +
            (sheet
              ? " min-h-0 flex-1 [&_button]:min-h-9 [&_button]:touch-manipulation"
              : "")
          }
          onMouseDown={(e) => e.stopPropagation()}
          onPointerDown={(e) => e.stopPropagation()}
        >
          {inlineCustom ? (
            rules
          ) : sheet && panel === "modes" ? (
            <div className="flex min-h-0 flex-1 flex-col">
              <PanelTitle
                side={false}
                title={t.modes}
                onBack={() => setPanel(null)}
              />
              <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
                {modeControls}
                <LanguageSwitch />
                <div className="flex flex-col gap-1 border-t border-border p-1">
                  {extraLinks}
                </div>
              </div>
            </div>
          ) : (
            <>
              {groups.length > 0 && (
                <div
                  role="tablist"
                  aria-label={t.reviewProvider}
                  onKeyDown={(e) => navigate(e, true)}
                  className="flex shrink-0 items-center gap-0.5 overflow-x-auto border-b border-border bg-background px-2 pt-1"
                >
                  {groups.map((p) => (
                    <button
                      type="button"
                      key={p.providerId}
                      title={p.name}
                      role="tab"
                      aria-label={p.name.split(" · ")[0]}
                      aria-selected={active === p.providerId}
                      tabIndex={active === p.providerId ? 0 : -1}
                      className="inline-flex h-8 min-w-0 flex-1 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap border-b-2 border-transparent px-1 text-xs font-medium text-muted-foreground outline-none hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring aria-selected:border-foreground aria-selected:text-foreground"
                      onClick={() => {
                        setTab(p.providerId);
                        setPanel(null);
                        setError("");
                      }}
                      disabled={saving}
                    >
                      <ProviderIcon
                        providerKind="agent"
                        provider={{ id: p.providerId, logoUrl: p.logoUrl }}
                        className="size-4 shrink-0"
                        aria-hidden
                      />
                      {sheet ? null : (
                        <span className="min-w-0 truncate">
                          {p.name.split(" · ")[0]}
                        </span>
                      )}
                    </button>
                  ))}
                </div>
              )}

              <div
                ref={list}
                className="min-h-0 grow touch-pan-y overflow-y-auto overscroll-contain"
                style={sheet ? undefined : { maxHeight: "min(310px, 48dvh)" }}
              >
                {!models && !error && (
                  <div
                    role="status"
                    className="px-3 py-2 text-muted-foreground"
                  >
                    {t.loadingModels}
                  </div>
                )}
                {models?.length === 0 && (
                  <div className="px-3 py-2 text-muted-foreground">
                    {t.noModels}
                  </div>
                )}
                <div
                  role="listbox"
                  aria-label="review model"
                  onKeyDown={(e) => navigate(e)}
                  className="grid p-1"
                  style={{
                    gridTemplateColumns: grid
                      ? "repeat(2,minmax(0,1fr))"
                      : "minmax(0,1fr)",
                  }}
                >
                  {visible?.map(option)}
                </div>
              </div>
              {sheet &&
              selected &&
              model &&
              (model.levels.length > 0 || invalidLevel) ? (
                <div className="shrink-0 border-t border-border px-3 py-2">
                  <div className="mb-1.5 text-muted-foreground">{t.depth}</div>
                  <div
                    role="group"
                    aria-label={t.reasoningLevel}
                    className="flex gap-1 overflow-x-auto overscroll-x-contain"
                  >
                    <button
                      type="button"
                      aria-pressed={!selected.reasoningLevel}
                      disabled={saving}
                      className={pill}
                      onClick={() => {
                        const { providerId, model: id } = selected;
                        setChoice({ providerId, model: id });
                      }}
                    >
                      {t.autoLevel(level?.label)}
                    </button>
                    {invalidLevel && (
                      <button type="button" disabled className={pill}>
                        {selected.reasoningLevel}
                      </button>
                    )}
                    {model.levels.map((l) => (
                      <button
                        key={l.id}
                        type="button"
                        aria-pressed={selected.reasoningLevel === l.id}
                        title={l.description}
                        disabled={saving}
                        className={pill}
                        onClick={() => {
                          const { providerId, model: id } = selected;
                          setChoice({
                            providerId,
                            model: id,
                            reasoningLevel: l.id,
                          });
                        }}
                      >
                        {l.label}
                      </button>
                    ))}
                  </div>
                </div>
              ) : null}
              {sheet ? (
                <button
                  type="button"
                  className={menuRow + " shrink-0 rounded-none border-t border-border px-3"}
                  onClick={() => setPanel("modes")}
                >
                  <span className="min-w-0 truncate">{t.modes}</span>
                  <Icon
                    name="ChevronRight"
                    className="size-3.5 shrink-0 text-muted-foreground"
                    aria-hidden
                  />
                </button>
              ) : (
                <>
                  {(threadId && !changed) ||
                  (state && threadId && decisionLabel(state, lang)) ? (
                    <div className="flex shrink-0 flex-col gap-1 border-t border-border p-1">
                      {extraLinks}
                    </div>
                  ) : null}
                  {modeControls}
                  <LanguageSwitch />
                </>
              )}
            </>
          )}
          {(error ||
            warning ||
            invalidLevel ||
            (selected && models && !model)) && (
            <div
              role="alert"
              className="shrink-0 truncate px-2 py-1 text-destructive"
              title={
                surface(error, lang) ||
                (warning ? surface(warning, lang) : undefined)
              }
            >
              {surface(error, lang) ||
                (invalidLevel
                  ? t.levelUnavailable
                  : selected && models && !model
                    ? t.modelUnavailable(selected.model)
                    : warning && surface(warning, lang))}
            </div>
          )}
          {sheet && changed ? (
            <div className="shrink-0 border-t border-border p-2">
              <button
                type="button"
                disabled={blocked}
                onClick={apply}
                className="inline-flex h-9 w-full cursor-pointer items-center justify-center rounded-md bg-foreground px-2 text-xs font-medium text-background outline-none hover:bg-foreground/90 focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-50"
              >
                {saving ? "…" : selected ? t.save : t.disable}
              </button>
            </div>
          ) : null}
          {!sheet &&
          (changed || (selected && model?.levels.length) || invalidLevel) ? (
            <div className="shrink-0 border-t border-border px-2 py-1">
              <div className="flex min-h-7 items-center justify-between gap-2">
                {selected && model && (model.levels.length || invalidLevel) ? (
                  <label className="flex min-w-0 items-center gap-1 text-muted-foreground">
                    <span>{t.depth}</span>
                    <select
                      aria-label={t.reasoningLevel}
                      className="h-7 min-w-0 cursor-pointer rounded-sm bg-transparent px-1 text-xs font-medium text-foreground hover:bg-state-hover"
                      value={selected.reasoningLevel ?? ""}
                      title={
                        model.levels.find(
                          (l) => l.id === selected.reasoningLevel,
                        )?.description || t.defaultFor(model.label)
                      }
                      disabled={saving}
                      onChange={(e) => {
                        const { providerId, model } = selected;
                        setChoice({
                          providerId,
                          model,
                          ...(e.target.value
                            ? { reasoningLevel: e.target.value }
                            : {}),
                        });
                      }}
                    >
                      <option value="">
                        {t.autoLevel(level?.label)}
                      </option>
                      {invalidLevel && (
                        <option disabled value={selected.reasoningLevel}>
                          {selected.reasoningLevel}
                        </option>
                      )}
                      {model.levels.map((l) => (
                        <option key={l.id} value={l.id} title={l.description}>
                          {l.label}
                        </option>
                      ))}
                    </select>
                  </label>
                ) : (
                  <span className="min-w-0 truncate text-muted-foreground">
                    {selected ? model?.label : t.nextRequest}
                  </span>
                )}
                {changed ? (
                  <button
                    type="button"
                    disabled={blocked}
                    onClick={apply}
                    className="inline-flex h-7 shrink-0 cursor-pointer items-center justify-center rounded-md bg-foreground px-2 text-xs font-medium text-background outline-none hover:bg-foreground/90 focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-50"
                  >
                    {saving ? "…" : selected ? t.save : t.disable}
                  </button>
                ) : (
                  <span className="truncate text-muted-foreground">
                    {model?.label}
                  </span>
                )}
              </div>
              {changed && selected && (
                <p className="mt-2 mb-1 text-muted-foreground">
                  {t.charges}
                </p>
              )}
            </div>
          ) : null}
        </div>
      </Popover.Anchor>
      {panel && side && (
        <Popover.Portal>
          <Popover.Content
            aria-label={
              panel === "history"
                ? t.historyTitle
                : panel === "decision"
                  ? t.decision
                  : t.customCriteria
            }
            data-bb-plugin="second-opinion"
            data-bb-plugin-root=""
            data-bb-portaled-overlay=""
            side="right"
            align="center"
            collisionPadding={8}
            sideOffset={6}
            className="z-50 flex flex-col overflow-hidden rounded-md border bg-popover text-xs text-popover-foreground shadow-md"
            // The anchor is the inner picker, without the two 1px borders.
            style={{
              width: "332px",
              height: "calc(var(--radix-popover-trigger-height) + 2px)",
              maxHeight: "calc(100dvh - 16px)",
            }}
            onKeyDown={(e) => e.stopPropagation()}
          >
            {panel === "custom" && rules}
            {panel === "history" && threadId && (
              <HistoryPanel
                key={threadId}
                threadId={threadId}
                close={close}
                side
                onBack={() => setPanel(null)}
              />
            )}
            {panel === "decision" && state && (
              <div className="flex min-h-0 flex-1 flex-col">
                <PanelTitle
                  side
                  title={decisionLabel(state, lang) ?? t.decision}
                  onBack={() => setPanel(null)}
                />
                <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
                  <DecisionBody state={state} close={close} />
                </div>
              </div>
            )}
          </Popover.Content>
        </Popover.Portal>
      )}
    </Popover.Root>
  );
}
export default definePluginApp((app) => {
  app.slots.experimental_messageMetadata({
    id: "review-decision",
    placement: "actionRow",
    component: ({ message }) =>
      message.role === "user" && message.initiator === "user" ? (
        <Decision threadId={message.threadId} seq={message.messageSeq} />
      ) : null,
  });
  app.composer.customize({
    id: "second-opinion",
    scopes: ["thread", "new-thread"],
    actions: [{ id: "review", component: Trigger }],
    banners: [
      { id: "first-submit", chrome: "bare", component: DraftSubmission },
    ],
    experimental_popups: [
      { id: popup, label: "review model", component: () => <Picker /> },
    ],
    plusMenu: [
      {
        id: "review-picker",
        label: "review model",
        icon: "CircleCheck",
        run: ({ composer }) => {
          const open = openMenus.get(composer);
          if (open) open();
          else composer.experimental_openPopup(popup);
        },
      },
    ],
  });
});
