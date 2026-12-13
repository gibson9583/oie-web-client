/*
 * Text attachment viewer — web admin plugin (AttachmentViewer equivalent, React).
 * XStream encodes all attachments. Binary handlers such as Identity can
 * also store Base64 text inside that envelope.
 */
import { platform } from '@oie/web-shell';
import type { Platform } from '@oie/web-shell';
const React = platform.React;

const TEXT_RE = /^text\/|xml|json|hl7|html|csv|plain|x-www-form/i;

function typeOf(att: any) {
    const t = att && att.type;
    return String(typeof t === 'string' ? t : (t && (t._ || t.$)) || '').trim();
}

function utf8(binary: string) {
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return new TextDecoder().decode(bytes);
}

// Java's Base64 encoder can wrap lines. Keep the exact stored string for
// toggling back and reject noncanonical padding bits accepted by atob.
function decodeStoredBase64(text: string) {
    const encoded = text.replace(/[ \t\r\n]+/g, '');
    if (!encoded) return;
    let binary: string;
    try { binary = atob(encoded); } catch { return; }
    if (btoa(binary).replace(/=+$/, '') !== encoded.replace(/=+$/, '')) return;
    return utf8(binary);
}

export function register(platform: Platform) {

    function TextViewer({ attachment, channelId, messageId, platform, manual }: any) {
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
                    if (manual && typeof full?.content !== 'string') throw new Error('attachment content is missing');
                    let content = full?.content ?? full;
                    if (typeof content !== 'string') content = String(content ?? '');
                    let text = content;
                    try {
                        text = utf8(atob(content.replace(/\s+/g, '')));
                    } catch {
                        if (manual) throw new Error('invalid Base64 attachment content');
                        // Automatic viewing has historically shown plain content as-is.
                    }
                    const decoded = manual ? decodeStoredBase64(text) : undefined;
                    // Ordinary words like "test" also pass Base64 validation.
                    // Default to decoded text only when it looks readable.
                    const decode = !!decoded && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\ufffd]/.test(decoded);
                    setState({ status: 'ready', key, text, decoded, decode });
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
                    <div className="text-text-faint text-[10px] mb-1">Loading text…</div>
                </div>
            );
        }
        if (state.status === 'error') {
            return (
                <div className="mt-[13px]">
                    <div role="alert" className="text-text-dim">{`Could not load text: ${state.message}`}</div>
                    <button type="button" className="btn" onClick={() => retry()}>Retry</button>
                </div>
            );
        }
        return (
            <div className="mt-[13px]">
                {state.decoded !== undefined && (
                    <label className="check mb-2">
                        <input type="checkbox" checked={state.decode}
                            onChange={(e: any) => setState({ ...state, decode: e.target.checked })} />
                        Decode Base64 Data
                    </label>
                )}
                <pre
                    className="m-0 whitespace-pre-wrap [word-break:break-word] max-h-[540px] overflow-x-hidden overflow-y-auto text-[11px] bg-bg0 text-text border border-[var(--bg3)] p-2 rounded-[4px]"
                >{state.decode ? state.decoded : state.text}</pre>
            </div>
        );
    }

    platform.registerAttachmentViewer({
        id: 'textviewer',
        manualLabel: 'Text Viewer',
        canHandle: (att: any) => TEXT_RE.test(typeOf(att)),
        component: TextViewer
    });
}
