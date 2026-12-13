// plugins/attachment-pdfviewer/web/plugin.tsx
import { platform } from "@oie/web-shell";
var React = platform.React;
function typeOf(att) {
  const t = att && att.type;
  return String(typeof t === "string" ? t : t && (t._ || t.$) || "").trim();
}
function manualPdf(b64) {
  const isPdf = (bytes2) => /%PDF-\d\.\d/.test(bytes2.slice(0, 1024)) && bytes2.includes("%%EOF");
  const bytes = atob(b64);
  if (isPdf(bytes)) return b64;
  const nested = bytes.replace(/\s+/g, "");
  if (/^[A-Za-z0-9+/]+={0,2}$/.test(nested) && isPdf(atob(nested))) return nested;
  throw new Error("the attachment does not contain a PDF");
}
function register(platform2) {
  function PdfViewer({ attachment, channelId, messageId, platform: platform3, manual }) {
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
          const content = String(full?.content ?? "").replace(/\s+/g, "");
          const b64 = manual ? manualPdf(content) : content;
          setState({ status: "ready", key, src: `data:application/pdf;base64,${b64}` });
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
      return /* @__PURE__ */ React.createElement("div", { className: "mt-[13px]" }, /* @__PURE__ */ React.createElement("div", { className: "text-text-faint text-[10px] mb-1" }, "Loading PDF\u2026"));
    }
    if (state.status === "error") {
      return /* @__PURE__ */ React.createElement("div", { className: "mt-[13px]" }, /* @__PURE__ */ React.createElement("div", { role: "alert", className: "text-text-dim" }, `Could not load PDF: ${state.message}`), /* @__PURE__ */ React.createElement("button", { type: "button", className: "btn", onClick: () => retry() }, "Retry"));
    }
    return /* @__PURE__ */ React.createElement("div", { className: "mt-[13px]" }, /* @__PURE__ */ React.createElement(
      "iframe",
      {
        title: "PDF attachment",
        sandbox: "allow-same-origin",
        src: state.src,
        className: "w-full h-[576px] border border-[var(--bg3)] rounded-[4px]"
      }
    ));
  }
  platform2.registerAttachmentViewer({
    id: "pdfviewer",
    manualLabel: "PDF Viewer",
    canHandle: (att) => /pdf/i.test(typeOf(att)),
    component: PdfViewer
  });
}
export {
  register
};
