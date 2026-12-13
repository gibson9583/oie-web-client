// plugins/attachment-textviewer/web/plugin.tsx
import { platform } from "@oie/web-shell";
var React = platform.React;
var TEXT_RE = /^text\/|xml|json|hl7|html|csv|plain|x-www-form/i;
function typeOf(att) {
  const t = att && att.type;
  return String(typeof t === "string" ? t : t && (t._ || t.$) || "").trim();
}
function register(platform2) {
  function TextViewer({ attachment, channelId, messageId, platform: platform3, manual }) {
    const key = JSON.stringify([channelId, messageId, attachment.id, manual]);
    const [state, setState] = React.useState({ status: "loading", key });
    const [attempt, retry] = React.useReducer((value) => value + 1, 0);
    React.useEffect(() => {
      let cancelled = false;
      setState({ status: "loading", key });
      (async () => {
        try {
          const full = await platform3.api.messages.attachment(channelId, messageId, attachment.id);
          if (cancelled) return;
          if (manual && typeof full?.content !== "string") throw new Error("attachment content is missing");
          let content = full?.content ?? full;
          if (typeof content !== "string") content = String(content ?? "");
          let text = content;
          try {
            const bin = atob(content.replace(/\s+/g, ""));
            const bytes = new Uint8Array(bin.length);
            for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
            text = new TextDecoder().decode(bytes);
          } catch {
            if (manual) throw new Error("invalid Base64 attachment content");
          }
          setState({ status: "ready", key, text });
        } catch (e) {
          if (cancelled) return;
          setState({ status: "error", key, message: e.message });
        }
      })();
      return () => {
        cancelled = true;
      };
    }, [channelId, messageId, attachment.id, key, platform3.api.messages, attempt, manual]);
    if (state.key !== key || state.status === "loading") {
      return /* @__PURE__ */ React.createElement("div", { className: "mt-[13px]" }, /* @__PURE__ */ React.createElement("div", { className: "text-text-faint text-[10px] mb-1" }, "Loading text\u2026"));
    }
    if (state.status === "error") {
      return /* @__PURE__ */ React.createElement("div", { className: "mt-[13px]" }, /* @__PURE__ */ React.createElement("div", { role: "alert", className: "text-text-dim" }, `Could not load text: ${state.message}`), /* @__PURE__ */ React.createElement("button", { type: "button", className: "btn", onClick: () => retry() }, "Retry"));
    }
    return /* @__PURE__ */ React.createElement("div", { className: "mt-[13px]" }, /* @__PURE__ */ React.createElement(
      "pre",
      {
        className: "m-0 whitespace-pre-wrap [word-break:break-word] max-h-[540px] overflow-x-hidden overflow-y-auto text-[11px] bg-bg0 text-text border border-[var(--bg3)] p-2 rounded-[4px]"
      },
      state.text
    ));
  }
  platform2.registerAttachmentViewer({
    id: "textviewer",
    manualLabel: "Text Viewer",
    canHandle: (att) => TEXT_RE.test(typeOf(att)),
    component: TextViewer
  });
}
export {
  register
};
