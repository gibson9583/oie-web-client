// plugins/server-log/web/plugin.tsx
import { editorRows, sortableHeader } from "/core/editor-rows.js";
import { platform } from "@oie/web-shell";

// plugins/server-log/web/session.ts
var POLL_MS = 5e3;
var DEFAULT_LOG_SIZE = 100;
var RETAINED = 100;
function fingerprint(item) {
  return JSON.stringify([item.serverId, item.id, item.date, item.level, item.category, item.message]);
}
function newestFirst(items) {
  return items.filter((item) => Number.isFinite(Number(item.id))).sort((a, b) => Number(b.id) - Number(a.id));
}
var ServerLogSession = class {
  constructor(fetchLogs) {
    this.fetchLogs = fetchLogs;
  }
  fetchLogs;
  snapshot = { items: [], paused: false, logSize: DEFAULT_LOG_SIZE, error: null, resetting: false };
  listeners = /* @__PURE__ */ new Set();
  lastItem = null;
  lastId = null;
  baselinePending = false;
  restartProven = false;
  restartRows = [];
  recoveryVersion = 0;
  resetVersion = 0;
  resetPending = false;
  disposed = false;
  timer = null;
  flight = null;
  getSnapshot = () => this.snapshot;
  subscribe = (listener) => {
    this.listeners.add(listener);
    if (this.listeners.size === 1) void this.poll();
    return () => {
      this.listeners.delete(listener);
      if (!this.listeners.size) this.stopTimer();
    };
  };
  publish(patch) {
    this.snapshot = { ...this.snapshot, ...patch };
    this.listeners.forEach((listener) => listener());
  }
  stopTimer() {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }
  clear() {
    if (this.disposed) return;
    this.resetPending = false;
    this.baselinePending = this.baselinePending || this.lastId === null || this.flight !== null || this.restartProven;
    this.discardRestartRows();
    this.publish({ items: [], error: null, resetting: false });
  }
  /** Restore the engine's retained history without changing display settings. */
  reset() {
    if (this.disposed || this.resetPending && this.snapshot.resetting) return;
    this.resetVersion++;
    this.discardRestartRows();
    this.resetPending = true;
    this.baselinePending = false;
    this.publish({ error: null, resetting: true });
    void this.poll();
  }
  togglePause() {
    if (this.disposed) return;
    this.publish({ paused: !this.snapshot.paused });
    this.stopTimer();
    if (!this.snapshot.paused) void this.poll();
  }
  setSize(value) {
    if (this.disposed) return;
    const logSize = Math.max(1, Math.min(99999, Math.trunc(value) || DEFAULT_LOG_SIZE));
    this.restartRows = this.restartRows.slice(0, logSize);
    this.publish({ logSize, items: this.snapshot.items.slice(0, logSize) });
  }
  dispose() {
    this.disposed = true;
    this.restartProven = false;
    this.discardRestartRows();
    this.stopTimer();
    this.lastId = null;
    this.lastItem = null;
    this.resetPending = false;
    this.publish({ items: [], error: null, paused: false, logSize: DEFAULT_LOG_SIZE, resetting: false });
  }
  discardRestartRows() {
    this.recoveryVersion++;
    this.restartRows = [];
  }
  /** Retain received rows until restart recovery commits. A later observation
   * with changed overlapping identities or a lower head belongs to a new run. */
  rememberRestartRows(rows, version) {
    if (this.disposed || version !== this.recoveryVersion) return rows;
    const previous = new Map(this.restartRows.map((item) => [String(item.id), item]));
    const changed = rows.some((item) => {
      const old = previous.get(String(item.id));
      return old && fingerprint(old) !== fingerprint(item);
    });
    const lower = rows.length && this.restartRows.length && Number(rows[0].id) < Number(this.restartRows[0].id);
    const merged = changed || lower ? rows : rows.concat(this.restartRows);
    const byId = /* @__PURE__ */ new Map();
    for (const item of newestFirst(merged)) {
      if (!byId.has(String(item.id))) byId.set(String(item.id), item);
    }
    this.restartRows = [...byId.values()].slice(0, this.snapshot.logSize);
    return this.restartRows;
  }
  /** Read newer rows directly; only empty reads or a changed cursor need
   * full-history verification. Preserve observations while recovering. */
  async read(resetting) {
    const cursor = this.lastId, last = this.lastItem;
    if (resetting || !cursor || !last) return { history: newestFirst(await this.fetchLogs()), restarted: false };
    const resetVersion = this.resetVersion, recoveryVersion = this.recoveryVersion;
    const obsolete = () => this.disposed || this.resetPending && resetVersion !== this.resetVersion;
    const same = (item) => !!item && fingerprint(item) === fingerprint(last);
    if (!this.restartProven) {
      const recent = newestFirst(await this.fetchLogs(cursor - 1));
      if (obsolete()) return { history: [], restarted: false };
      const anchor2 = recent.find((item) => Number(item.id) === cursor);
      if (anchor2 ? same(anchor2) : recent.length > 0) return { history: recent, restarted: false };
      if (anchor2) {
        this.restartProven = true;
        this.rememberRestartRows(recent, recoveryVersion);
      }
    }
    let history = newestFirst(await this.fetchLogs());
    if (obsolete()) return { history: [], restarted: false };
    const anchor = history.find((item) => Number(item.id) === cursor);
    const oldest = history.at(-1);
    if (anchor ? !same(anchor) : !!oldest && Number(oldest.id) < cursor) this.restartProven = true;
    if (this.restartProven && history.length) history = this.rememberRestartRows(history, recoveryVersion);
    return { history, restarted: this.restartProven && history.length > 0 };
  }
  async receive() {
    const resetVersion = this.resetVersion;
    const resetting = this.resetPending;
    const { history, restarted } = await this.read(resetting);
    if (this.disposed || this.resetPending && resetVersion !== this.resetVersion) return;
    const suppress = this.baselinePending;
    if (this.snapshot.paused && !suppress && !resetting) return;
    if (suppress && this.restartProven && !history.length) {
      this.publish({ error: null, resetting: false });
      return;
    }
    const newest = history[0];
    const cursor = this.lastId;
    const replace = resetting || restarted;
    if (replace) this.restartProven = false;
    if (replace || suppress) this.discardRestartRows();
    const fresh = replace || cursor === null ? history : history.filter((item) => Number(item.id) > cursor);
    if (newest) {
      this.lastId = Number(newest.id);
      this.lastItem = newest;
    } else if (this.resetPending || this.lastId === null) {
      this.lastId = 0;
      this.lastItem = null;
    }
    this.baselinePending = false;
    this.resetPending = false;
    const byId = /* @__PURE__ */ new Map();
    const previous = replace ? [] : this.snapshot.items;
    for (const item of suppress ? previous : fresh.concat(previous)) {
      if (!byId.has(String(item.id))) byId.set(String(item.id), item);
    }
    this.publish({ items: [...byId.values()].slice(0, this.snapshot.logSize), error: null, resetting: false });
  }
  poll() {
    this.stopTimer();
    if (this.disposed || !this.listeners.size || this.snapshot.paused && !this.resetPending) return Promise.resolve();
    if (this.flight) return this.flight;
    const resetVersion = this.resetVersion;
    if (this.resetPending) this.publish({ resetting: true });
    this.flight = this.receive().catch((error) => {
      if (this.disposed) return;
      if (error?.status === 403) {
        this.discardRestartRows();
        this.publish({ items: [] });
      }
      if (!this.resetPending || resetVersion === this.resetVersion) this.publish({
        ...this.resetPending || !this.snapshot.items.length ? { error: error instanceof Error ? error.message : String(error) } : {},
        resetting: false
      });
    }).finally(() => {
      this.flight = null;
      if (!this.disposed && this.listeners.size) {
        if (this.resetPending && resetVersion !== this.resetVersion) {
          void this.poll();
        } else if (!this.snapshot.paused) {
          this.timer = setTimeout(() => {
            void this.poll();
          }, POLL_MS);
        }
      }
    });
    return this.flight;
  }
};

// plugins/server-log/web/plugin.tsx
var React = platform.React;
var DEFAULT_LOG_SIZE2 = 100;
var api = platform.api;
var { h, modal, toast } = platform.ui;
function createSession() {
  return new ServerLogSession(async (lastLogId) => api.asList(await api.get("/extensions/serverlog", { fetchSize: RETAINED, lastLogId }), "serverLogItem"));
}
var logSession = createSession();
var userKey = (user) => user ? String(user.id ?? user.username) : null;
var currentUser = userKey(platform.store.getState("user"));
platform.store.subscribe("user", (user) => {
  const next = userKey(user);
  if (next !== currentUser) {
    logSession.dispose();
    logSession = createSession();
  }
  currentUser = next;
});
function formatLogDate(value) {
  if (value === null || value === void 0 || value === "") return "";
  let millis = value;
  if (typeof value === "object") millis = value.time ?? value.timestamp ?? null;
  const d = millis !== null && !isNaN(Number(millis)) ? new Date(Number(millis)) : new Date(String(value));
  if (isNaN(d.getTime())) return String(value);
  const p = (x, n = 2) => String(x).padStart(n, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}.${p(d.getMilliseconds(), 3)}`;
}
function levelColor(level) {
  const lvl = String(level || "").toUpperCase();
  return lvl === "ERROR" || lvl === "FATAL" ? "var(--err)" : lvl === "WARN" ? "var(--warn)" : lvl === "INFO" ? "var(--accent)" : "var(--text-dim)";
}
function LevelTag({ level, style }) {
  const lvl = String(level || "").toUpperCase();
  const color = levelColor(level);
  return /* @__PURE__ */ React.createElement("span", { className: "tag font-[650]", style: { color, borderColor: color, ...style } }, lvl || "\u2014");
}
function levelTagDom(level) {
  const lvl = String(level || "").toUpperCase();
  const color = levelColor(level);
  return h("span.tag", { class: "font-[650]", style: { color, borderColor: color } }, lvl || "\u2014");
}
function scopeLabel(item) {
  const cat = String(item.category ?? "").trim();
  const line = String(item.lineNumber ?? "").trim();
  if (!cat) return "";
  return `(${cat}${line ? ":" + line : ""})`;
}
function logDateMillis(value) {
  if (value === null || value === void 0 || value === "") return 0;
  let millis = value;
  if (typeof value === "object") millis = value.time ?? value.timestamp ?? null;
  if (millis !== null && !isNaN(Number(millis))) return Number(millis);
  const d = new Date(String(value));
  return isNaN(d.getTime()) ? 0 : d.getTime();
}
var LEVEL_RANK = { FATAL: 5, ERROR: 4, WARN: 3, INFO: 2, DEBUG: 1, TRACE: 0 };
function restText(item) {
  const stack = item.throwableInformation && String(item.throwableInformation).trim();
  return (`${scopeLabel(item)}: ${item.message ?? ""}` + (stack ? "  " + stack : "")).replace(/\s+/g, " ").trim();
}
function fullText(item) {
  let s = `[${formatLogDate(item.date)}]  ${String(item.level || "").toUpperCase()}  (${String(item.category ?? "")}`;
  const line = String(item.lineNumber ?? "").trim();
  if (line) s += ":" + line;
  s += `): ${item.message ?? ""}`;
  if (item.throwableInformation && String(item.throwableInformation).trim()) {
    s += "\n" + item.throwableInformation;
  }
  return s;
}
function copyText(text) {
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text);
      toast("Copied to clipboard");
      return;
    }
  } catch (e) {
  }
  toast("Clipboard unavailable", "warn");
}
function showDetail(item) {
  const stack = item.throwableInformation && String(item.throwableInformation).trim();
  const preClass = "m-0 whitespace-pre-wrap [word-break:break-word] overflow-x-hidden overflow-y-auto bg-bg0 text-text border border-[var(--bg3)] p-2 rounded-[4px]";
  modal({
    title: "Server Log Entry",
    size: "wide",
    body: h(
      "div",
      { class: "flex flex-col gap-2 min-w-[558px]" },
      h(
        "div",
        { class: "flex gap-[13px] items-center flex-wrap" },
        levelTagDom(item.level),
        h("span.mono.text-text-faint", formatLogDate(item.date)),
        h("span.mono", scopeLabel(item))
      ),
      h("div", { class: "font-semibold" }, "Message"),
      h("pre", { class: preClass + " max-h-[30vh]" }, String(item.message ?? "")),
      stack ? h("div", { class: "font-semibold" }, "Stack Trace") : null,
      stack ? h("pre", { class: preClass + " max-h-[60vh] text-[11px]" }, String(item.throwableInformation)) : null
    ),
    buttons: [
      { label: "Copy", onClick: () => {
        copyText(fullText(item));
        return false;
      } },
      { label: "Close", primary: true }
    ]
  });
}
function LogRow({ item }) {
  return /* @__PURE__ */ React.createElement(
    "tr",
    {
      className: "cursor-pointer",
      title: "Enter or double-click for the full entry",
      onDoubleClick: () => showDetail(item)
    },
    /* @__PURE__ */ React.createElement("td", { className: "mono text-text-faint whitespace-nowrap text-[11px] w-[160px]" }, formatLogDate(item.date)),
    /* @__PURE__ */ React.createElement("td", { className: "whitespace-nowrap w-[76px]" }, /* @__PURE__ */ React.createElement(LevelTag, { level: item.level, style: { verticalAlign: "middle" } })),
    /* @__PURE__ */ React.createElement("td", { className: "max-w-0 truncate text-[11px]" }, restText(item))
  );
}
function ServerLogTab() {
  const [session] = React.useState(() => logSession);
  const { items, paused, logSize, error, resetting } = React.useSyncExternalStore(session.subscribe, session.getSnapshot);
  const [sizeText, setSizeText] = React.useState(() => String(logSize));
  const [sort, setSort] = React.useState({ key: "timestamp", dir: -1 });
  function applySize() {
    const n = Math.max(1, Math.min(99999, parseInt(sizeText, 10) || DEFAULT_LOG_SIZE2));
    session.setSize(n);
    setSizeText(String(n));
  }
  const btnClass = "py-[1px] px-1.5 h-[20px] leading-none";
  function handleSort(key) {
    setSort((s) => s.key === key ? { key, dir: -s.dir } : { key, dir: 1 });
  }
  const sortedItems = React.useMemo(() => {
    const val = (item) => sort.key === "timestamp" ? logDateMillis(item.date) : sort.key === "level" ? LEVEL_RANK[String(item.level || "").toUpperCase()] ?? -1 : restText(item).toLowerCase();
    return [...items].sort((a, b) => {
      const va = val(a), vb = val(b);
      const cmp = typeof va === "number" && typeof vb === "number" ? va - vb : String(va).localeCompare(String(vb));
      return (cmp || Number(a.id) - Number(b.id)) * sort.dir;
    });
  }, [items, sort]);
  const tableBody = React.useRef(null);
  const [attach] = React.useState(editorRows);
  React.useLayoutEffect(() => {
    const host = tableBody.current;
    if (!host) return;
    const detach = attach(host, sortedItems.map((item, i) => ({
      key: String(item.id),
      element: host.rows[i + (error ? 1 : 0)],
      inspect: () => showDetail(item)
    })));
    host.querySelector("tr:focus")?.scrollIntoView({ block: "nearest", inline: "nearest" });
    return detach;
  }, [attach, sortedItems, error]);
  const headerTh = (key, label, extra = "") => /* @__PURE__ */ React.createElement("th", { className: "sortable sticky top-0 z-[1] bg-bg2 text-left " + extra, ...sortableHeader(key, sort, handleSort) }, label, sort.key === key ? /* @__PURE__ */ React.createElement("span", { className: "sort-arrow", "aria-hidden": "true" }, sort.dir > 0 ? "\u25B2" : "\u25BC") : null);
  return /* @__PURE__ */ React.createElement("div", { className: "flex flex-col h-full min-h-0" }, /* @__PURE__ */ React.createElement("div", { className: "flex-1 min-h-0 overflow-y-auto overflow-x-hidden" }, /* @__PURE__ */ React.createElement("table", { className: "dt server-log w-full", "aria-busy": resetting }, /* @__PURE__ */ React.createElement("thead", null, /* @__PURE__ */ React.createElement("tr", null, headerTh("timestamp", "Timestamp", "w-[160px]"), headerTh("level", "Level", "w-[76px]"), headerTh("message", "Message"))), /* @__PURE__ */ React.createElement("tbody", { ref: tableBody }, error && /* @__PURE__ */ React.createElement("tr", null, /* @__PURE__ */ React.createElement("td", { colSpan: 3, className: "text-text-faint p-3" }, `Server Log unavailable: ${error}`)), items.length ? sortedItems.map((item) => /* @__PURE__ */ React.createElement(LogRow, { key: item.id, item })) : !error && /* @__PURE__ */ React.createElement("tr", null, /* @__PURE__ */ React.createElement("td", { colSpan: 3, className: "text-text-faint p-3" }, resetting ? "Loading recent server log entries\u2026" : "No server log entries yet."))))), /* @__PURE__ */ React.createElement("div", { className: "taskbar flex items-center gap-1.5 py-[3px] px-2 flex-none text-[11px] z-[2] bg-bg2 border-t border-[var(--bg3)]" }, /* @__PURE__ */ React.createElement("button", { className: "icon-btn " + btnClass, title: "Pause or resume the live log", "aria-label": "Pause or resume the live log", onClick: () => session.togglePause() }, /* @__PURE__ */ React.createElement("span", { className: "text-[11.5px] leading-none" }, paused ? "\u23F5" : "\u23F8")), /* @__PURE__ */ React.createElement("button", { className: "icon-btn " + btnClass, title: "Clear the displayed log", "aria-label": "Clear the displayed log", onClick: () => session.clear() }, /* @__PURE__ */ React.createElement("span", { className: "text-err font-bold" }, "\u2715")), /* @__PURE__ */ React.createElement(
    "button",
    {
      className: "icon-btn " + btnClass + " disabled:opacity-40 disabled:cursor-wait",
      "aria-label": "Reset",
      disabled: resetting,
      title: resetting ? "Resetting displayed log\u2026" : "Reset displayed log: reload the entries the server retains (up to 100)",
      onClick: () => session.reset()
    },
    /* @__PURE__ */ React.createElement("span", { className: "inline-flex", "aria-hidden": "true", ref: (el) => {
      if (el && !el.firstChild) el.appendChild(platform.ui.icon("undo", 14));
    } })
  ), /* @__PURE__ */ React.createElement("span", { className: "flex-1" }), /* @__PURE__ */ React.createElement("label", { className: "text-text-faint mr-0.5" }, "Log Size:"), /* @__PURE__ */ React.createElement(
    "input",
    {
      type: "number",
      "aria-label": "Log Size",
      min: "1",
      max: "99999",
      value: sizeText,
      className: "w-[54px] h-[20px] py-0 px-1 text-[11px]",
      onChange: (e) => setSizeText(e.target.value),
      onBlur: applySize,
      onKeyDown: (e) => {
        if (e.key === "Enter") applySize();
      }
    }
  ), /* @__PURE__ */ React.createElement("button", { className: "icon-btn " + btnClass, title: "Apply log size", "aria-label": "Apply log size", onClick: applySize }, /* @__PURE__ */ React.createElement("span", { className: "text-ok font-bold" }, "\u2713"))));
}
function register(platform2) {
  platform2.registerDashboardTab({
    id: "server-log",
    label: "Server Log",
    order: 10,
    component: ServerLogTab
  });
}
export {
  register
};
