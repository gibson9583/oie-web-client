// plugins/attachment-imageviewer/web/plugin.tsx
import { platform } from "@oie/web-shell";
var React = platform.React;
var IMAGE_RE = /^image\/|(^|[^a-z])(png|jpe?g|gif|bmp|webp|svg|tiff?)([^a-z]|$)/i;
function typeOf(att) {
  const t = att && att.type;
  return String(typeof t === "string" ? t : t && (t._ || t.$) || "").trim();
}
function manualImageData(b64) {
  const bytes = atob(b64);
  return /^[A-Za-z0-9+/=\s]+$/.test(bytes) ? bytes.replace(/\s+/g, "") : b64;
}
function register(platform2) {
  function ImageViewer({ attachment, channelId, messageId, platform: platform3, manual }) {
    const key = JSON.stringify([channelId, messageId, attachment.id, manual]);
    const [state, setState] = React.useState({ status: "loading", key });
    const [attempt, retry] = React.useReducer((value) => value + 1, 0);
    const fallbackType = typeOf(attachment);
    React.useEffect(() => {
      let cancelled = false;
      setState({ status: "loading", key });
      (async () => {
        try {
          const full = await platform3.api.messages.attachment(channelId, messageId, attachment.id);
          if (cancelled) return;
          const b64 = String(full?.content ?? "").replace(/\s+/g, "");
          if (manual) {
            setState({ status: "ready", key, mime: "image/png", b64: manualImageData(b64) });
            return;
          }
          let mime = typeOf(full) || fallbackType || "image/png";
          if (!mime.includes("/")) mime = "image/" + (mime.toLowerCase() === "jpg" ? "jpeg" : mime.toLowerCase());
          setState({ status: "ready", key, mime, b64 });
        } catch (e) {
          if (cancelled) return;
          setState({ status: "error", key, message: e.message });
        }
      })();
      return () => {
        cancelled = true;
      };
    }, [channelId, messageId, attachment.id, key, platform3.api.messages, attempt, fallbackType, manual]);
    if (state.key !== key || state.status === "loading") {
      return /* @__PURE__ */ React.createElement("div", { className: "mt-[13px]" }, /* @__PURE__ */ React.createElement("div", { className: "text-text-faint text-[10px] mb-1" }, "Loading image\u2026"));
    }
    if (state.status === "error") {
      return /* @__PURE__ */ React.createElement("div", { className: "mt-[13px]" }, /* @__PURE__ */ React.createElement("div", { role: "alert", className: "text-text-dim" }, `Could not load image: ${state.message}`), /* @__PURE__ */ React.createElement("button", { type: "button", className: "btn", onClick: () => retry() }, "Retry"));
    }
    return /* @__PURE__ */ React.createElement("div", { className: "mt-[13px]" }, /* @__PURE__ */ React.createElement(
      "img",
      {
        key: state.mime,
        alt: "Message attachment",
        src: `data:${state.mime};base64,${state.b64}`,
        onError: manual ? () => {
          if (state.mime === "image/png") setState({ ...state, mime: "image/svg+xml" });
          else setState({ status: "error", key, message: "the browser could not decode this image" });
        } : void 0,
        className: "max-w-full max-h-[540px] border border-[var(--bg3)] rounded-[4px]"
      }
    ));
  }
  platform2.registerAttachmentViewer({
    id: "imageviewer",
    manualLabel: "Image Viewer",
    canHandle: (att) => IMAGE_RE.test(typeOf(att)),
    component: ImageViewer
  });
}
export {
  register
};
