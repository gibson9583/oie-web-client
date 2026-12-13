/*
 * PDF attachment viewer — web admin plugin (AttachmentViewer equivalent, React).
 * Renders PDF attachments inline in an iframe from their Base64 content.
 *
 * Authored in JSX against the host's React (platform.React) so the plugin
 * component shares the app's single React instance. The data-fetch logic is the
 * same as the original imperative plugin; only the rendering became React/JSX.
 * The registry now holds a `component` that receives the same ctx the old
 * render(host, ctx) got — { attachment, channelId, messageId, platform } — as
 * props and returns JSX.
 */
import { platform } from '@oie/web-shell';
import type { Platform } from '@oie/web-shell';
const React = platform.React;

function typeOf(att: any) {
    const t = att && att.type;
    return String(typeof t === 'string' ? t : (t && (t._ || t.$)) || '').trim();
}

// XStream encodes the byte array. The Identity handler also encodes binary
// input before storing it, so a PDF can have one or two Base64 layers.
function manualPdf(b64: string) {
    const isPdf = (bytes: string) => /%PDF-\d\.\d/.test(bytes.slice(0, 1024)) && bytes.includes('%%EOF');
    const bytes = atob(b64);
    if (isPdf(bytes)) return b64;
    const nested = bytes.replace(/\s+/g, '');
    if (/^[A-Za-z0-9+/]+={0,2}$/.test(nested) && isPdf(atob(nested))) return nested;
    throw new Error('the attachment does not contain a PDF');
}

export function register(platform: Platform) {

    function PdfViewer({ attachment, channelId, messageId, platform, manual }: any) {
        const key = JSON.stringify([channelId, messageId, attachment.id, manual]);
        const [state, setState] = React.useState({ status: 'loading', key });
        const [attempt, retry] = React.useReducer((value: number) => value + 1, 0);

        React.useEffect(() => {
            let cancelled = false;
            setState({ status: 'loading', key });
            (async () => {
                try {
                    const full = await platform.api.messages.attachment(channelId, messageId, attachment.id);
                    if (cancelled) return;
                    const content = String(full?.content ?? '').replace(/\s+/g, '');
                    const b64 = manual ? manualPdf(content) : content;
                    setState({ status: 'ready', key, src: `data:application/pdf;base64,${b64}` });
                } catch (e: any) {
                    if (cancelled) return;
                    setState({ status: 'error', key, message: e.message });
                }
            })();
            return () => { cancelled = true; };
        }, [channelId, messageId, attachment.id, key, platform.api.messages, attempt, manual]);

        if (state.key !== key || state.status === 'loading') {
            return (
                <div className="mt-[13px]">
                    <div className="text-text-faint text-[10px] mb-1">Loading PDF…</div>
                </div>
            );
        }
        if (state.status === 'error') {
            return (
                <div className="mt-[13px]">
                    <div role="alert" className="text-text-dim">{`Could not load PDF: ${state.message}`}</div>
                    <button type="button" className="btn" onClick={() => retry()}>Retry</button>
                </div>
            );
        }
        // Sandbox the attacker-controlled PDF: scripts, top-frame navigation,
        // popups and forms all stay blocked. allow-same-origin (and nothing
        // else) is deliberate: a fully-empty sandbox disables Chromium's
        // built-in PDF plugin, leaving a blank frame (#25) — and it grants the
        // document nothing here, because a data: URL is opaque-origin anyway.
        return (
            <div className="mt-[13px]">
                <iframe
                    title="PDF attachment"
                    sandbox="allow-same-origin"
                    src={state.src}
                    className="w-full h-[576px] border border-[var(--bg3)] rounded-[4px]"
                />
            </div>
        );
    }

    platform.registerAttachmentViewer({
        id: 'pdfviewer',
        manualLabel: 'PDF Viewer',
        canHandle: (att: any) => /pdf/i.test(typeOf(att)),
        component: PdfViewer
    });
}
