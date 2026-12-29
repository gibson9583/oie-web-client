// plugins/global-maps/web/plugin.tsx
import { editorRows, sortableHeader } from "/core/editor-rows.js";
import { platform } from "@oie/web-shell";
import { toDisplayString } from "@oie/web-api";
var React = platform.React;
var GLOBAL_MAP_LABEL = "<Global Map>";
function register(platform2) {
  const { h, modal } = platform2.ui;
  const api = platform2.api;
  function mapEntries(value) {
    const out = [];
    for (const entry of api.asList(value?.entry)) {
      if (entry === null || typeof entry !== "object") continue;
      const keys = Object.keys(entry);
      if (keys.length === 1 && Array.isArray(entry[keys[0]])) {
        const pair = entry[keys[0]];
        out.push([pair[0], pair.length > 1 ? pair[1] : null]);
        continue;
      }
      const values = Object.values(entry);
      if (values.length >= 1) out.push([values[0], values.length > 1 ? values[1] : null]);
    }
    return out;
  }
  function displayValue(value) {
    if (value === null || value === void 0) return "";
    const s = String(value);
    const root = /^\s*<([^\s/>]+)/.exec(s);
    if (root) {
      try {
        const parsed = api.parseBody(s);
        if (parsed !== null && parsed !== void 0) return toDisplayString({ [root[1]]: parsed });
      } catch (e) {
      }
    }
    return s;
  }
  function showValue(row) {
    modal({
      title: "Global Map Value",
      size: "wide",
      body: h(
        "div",
        { class: "flex flex-col gap-2 min-w-[558px]" },
        h(
          "div",
          { class: "flex gap-[13px] flex-wrap text-[11px]" },
          h("span.mono.text-text-faint", `Server ${row.serverId}`),
          h("span.mono", row.channel),
          h("span.mono", { class: "font-[650]" }, row.key)
        ),
        h("pre", {
          class: "m-0 whitespace-pre-wrap [word-break:break-word] max-h-[60vh] overflow-x-hidden overflow-y-auto bg-bg0 text-text border border-[var(--bg3)] p-2 rounded-[4px]"
        }, row.value)
      ),
      buttons: [{ label: "Close", primary: true }]
    });
  }
  async function fetchRows() {
    const idPairs = mapEntries(await api.channels.idsAndNames().catch(() => null));
    const idsAndNames = new Map(idPairs.map(([id, name]) => [String(id), String(name)]));
    const channelIds = [...idsAndNames.keys()];
    const all = await api.post(
      "/extensions/globalmapviewer/maps/_getAllMaps",
      { set: { string: channelIds } },
      { params: { includeGlobalMap: true } }
    );
    const rows = [];
    for (const [serverId, serverMaps] of mapEntries(all)) {
      for (const [channelId, map] of mapEntries(serverMaps)) {
        const isGlobal = channelId === null || channelId === void 0 || channelId === "null";
        const chId = isGlobal ? null : String(channelId);
        const channel = isGlobal ? GLOBAL_MAP_LABEL : idsAndNames.get(chId) || chId;
        for (const [k, v] of mapEntries(map)) {
          rows.push({ serverId: String(serverId), channelId: chId, channel, key: String(k), value: displayValue(v) });
        }
      }
    }
    return rows;
  }
  function GlobalMapsTab({ selection }) {
    const [rows, setRows] = React.useState([]);
    const [error, setError] = React.useState(null);
    const mountedRef = React.useRef(true);
    const selectedIds = React.useMemo(
      () => new Set((selection || []).map((s) => String(s.channelId))),
      [selection]
    );
    React.useEffect(() => {
      mountedRef.current = true;
      let timer = null;
      const refresh = async () => {
        try {
          const next = await fetchRows();
          if (!mountedRef.current) return;
          setRows(next);
          setError(null);
        } catch (e) {
          if (!mountedRef.current) return;
          setError(e.message);
        }
        if (mountedRef.current) timer = setTimeout(refresh, 1e4);
      };
      refresh();
      return () => {
        mountedRef.current = false;
        if (timer) clearTimeout(timer);
      };
    }, []);
    const filtered = rows.filter((r) => r.channelId === null || !selectedIds.size || selectedIds.has(String(r.channelId)));
    const [sort, setSort] = React.useState({ key: null, dir: 1 });
    const sorted = React.useMemo(() => {
      if (!sort.key) return filtered;
      const val = (r) => String((sort.key === "channel" ? r.channel : r[sort.key]) ?? "").toLowerCase();
      return [...filtered].sort((a, b) => val(a).localeCompare(val(b)) * sort.dir);
    }, [filtered, sort]);
    const toggleSort = (key) => setSort((s) => s.key === key ? { key, dir: -s.dir } : { key, dir: 1 });
    const arrow = (key) => sort.key === key ? sort.dir > 0 ? " \u25B2" : " \u25BC" : "";
    const rowId = (r) => JSON.stringify([r.serverId, r.channelId, r.key]);
    const tableBody = React.useRef(null);
    const [attach] = React.useState(editorRows);
    React.useLayoutEffect(() => {
      const host = tableBody.current;
      if (host) return attach(host, error ? [] : sorted.map((r, i) => ({
        key: rowId(r),
        element: host.rows[i],
        inspect: () => showValue(r)
      })));
    });
    let body;
    if (error) {
      body = /* @__PURE__ */ React.createElement("tr", null, /* @__PURE__ */ React.createElement("td", { colSpan: 4, className: "text-text-faint p-3" }, `Global maps unavailable: ${error}`));
    } else if (!filtered.length) {
      body = /* @__PURE__ */ React.createElement("tr", null, /* @__PURE__ */ React.createElement("td", { colSpan: 4, className: "text-text-faint p-3" }, "No global map variables are set."));
    } else {
      body = sorted.map((r) => {
        const value = r.value.replace(/\s+/g, " ").trim();
        return /* @__PURE__ */ React.createElement(
          "tr",
          {
            key: rowId(r),
            className: "cursor-pointer",
            title: "Enter or double-click for the full value",
            onDoubleClick: () => showValue(r)
          },
          /* @__PURE__ */ React.createElement("td", { className: "mono text-text-faint" }, r.serverId),
          /* @__PURE__ */ React.createElement("td", null, r.channel),
          /* @__PURE__ */ React.createElement("td", { className: "mono font-semibold" }, r.key),
          /* @__PURE__ */ React.createElement("td", { className: "mono text-[11px]" }, value)
        );
      });
    }
    return /* @__PURE__ */ React.createElement("div", { className: "dt-wrap min-h-0" }, /* @__PURE__ */ React.createElement("table", { className: "dt global-maps" }, /* @__PURE__ */ React.createElement("thead", null, /* @__PURE__ */ React.createElement("tr", null, /* @__PURE__ */ React.createElement("th", { className: "sortable", style: { cursor: "pointer" }, ...sortableHeader("serverId", sort, toggleSort) }, "Server Id", /* @__PURE__ */ React.createElement("span", { className: "sort-arrow", "aria-hidden": "true" }, arrow("serverId"))), /* @__PURE__ */ React.createElement("th", { className: "sortable", style: { cursor: "pointer" }, ...sortableHeader("channel", sort, toggleSort) }, "Channel", /* @__PURE__ */ React.createElement("span", { className: "sort-arrow", "aria-hidden": "true" }, arrow("channel"))), /* @__PURE__ */ React.createElement("th", { className: "sortable", style: { cursor: "pointer" }, ...sortableHeader("key", sort, toggleSort) }, "Key", /* @__PURE__ */ React.createElement("span", { className: "sort-arrow", "aria-hidden": "true" }, arrow("key"))), /* @__PURE__ */ React.createElement("th", { className: "sortable", style: { cursor: "pointer" }, ...sortableHeader("value", sort, toggleSort) }, "Value", /* @__PURE__ */ React.createElement("span", { className: "sort-arrow", "aria-hidden": "true" }, arrow("value"))))), /* @__PURE__ */ React.createElement("tbody", { ref: tableBody }, body)));
  }
  platform2.registerDashboardTab({
    id: "global-maps",
    label: "Global Maps",
    order: 30,
    component: GlobalMapsTab
  });
}
export {
  register
};
