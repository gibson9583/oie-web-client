/*
 * Image attachment viewer — web admin plugin (AttachmentViewer equivalent, React).
 * Renders image attachments inline from their Base64 content.
 *
 * Authored in JSX against the host's React (platform.React) so the plugin
 * component shares the app's single React instance. The data-fetch /
 * normalization logic is the same as the original imperative plugin; only the
 * rendering became React/JSX. The registry now holds a `component` that receives
 * the same ctx the old render(host, ctx) got — { attachment, channelId,
 * messageId, platform } — as props and returns JSX.
 */
import { platform } from '@oie/web-shell';
import type { Platform } from '@oie/web-shell';
const React = platform.React;

const IMAGE_RE = /^image\/|(^|[^a-z])(png|jpe?g|gif|bmp|webp|svg|tiff?)([^a-z]|$)/i;

function typeOf(att: any) {
    const t = att && att.type;
    return String(typeof t === 'string' ? t : (t && (t._ || t.$)) || '').trim();
}

// Ignore the reported MIME type for Open with. Identity stores binary input
// as Base64, while other handlers may store the original bytes.
function manualImageData(b64: string) {
    const bytes = atob(b64);
    return /^[A-Za-z0-9+/=\s]+$/.test(bytes) ? bytes.replace(/\s+/g, '') : b64;
}

export function register(platform: Platform) {

    function ImageViewer({ attachment, channelId, messageId, platform, manual }: any) {
        const key = JSON.stringify([channelId, messageId, attachment.id, manual]);
        const [state, setState] = React.useState({ status: 'loading', key });
        const [attempt, retry] = React.useReducer((value: number) => value + 1, 0);
        const fallbackType = typeOf(attachment);

        React.useEffect(() => {
            let cancelled = false;
            setState({ status: 'loading', key });
            (async () => {
                try {
                    const full = await platform.api.messages.attachment(channelId, messageId, attachment.id);
                    if (cancelled) return;
                    const b64 = String(full?.content ?? '').replace(/\s+/g, '');
                    if (manual) {
                        setState({ status: 'ready', key, mime: 'image/png', b64: manualImageData(b64) });
                        return;
                    }
                    let mime = typeOf(full) || fallbackType || 'image/png';
                    if (!mime.includes('/')) mime = 'image/' + (mime.toLowerCase() === 'jpg' ? 'jpeg' : mime.toLowerCase());
                    setState({ status: 'ready', key, mime, b64 });
                } catch (e: any) {
                    if (cancelled) return;
                    setState({ status: 'error', key, message: e.message });
                }
            })();
            return () => { cancelled = true; };
        }, [channelId, messageId, attachment.id, key, platform.api.messages, attempt, fallbackType, manual]);

        if (state.key !== key || state.status === 'loading') {
            return (
                <div className="mt-[13px]">
                    <div className="text-text-faint text-[10px] mb-1">Loading image…</div>
                </div>
            );
        }
        if (state.status === 'error') {
            return (
                <div className="mt-[13px]">
                    <div role="alert" className="text-text-dim">{`Could not load image: ${state.message}`}</div>
                    <button type="button" className="btn" onClick={() => retry()}>Retry</button>
                </div>
            );
        }
        return (
            <div className="mt-[13px]">
                <img
                    key={state.mime}
                    alt="Message attachment"
                    src={`data:${state.mime};base64,${state.b64}`}
                    onError={manual ? () => {
                        // Browsers recognize raster signatures but SVG needs its own MIME type.
                        // Let the image decoder try SVG once, including prefixed roots and long XML prologs.
                        if (state.mime === 'image/png') setState({ ...state, mime: 'image/svg+xml' });
                        else setState({ status: 'error', key, message: 'the browser could not decode this image' });
                    } : undefined}
                    className="max-w-full max-h-[540px] border border-[var(--bg3)] rounded-[4px]"
                />
            </div>
        );
    }

    platform.registerAttachmentViewer({
        id: 'imageviewer',
        manualLabel: 'Image Viewer',
        canHandle: (att: any) => IMAGE_RE.test(typeOf(att)),
        component: ImageViewer
    });
}
