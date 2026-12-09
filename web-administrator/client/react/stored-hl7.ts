import { hl7Header } from '../core/content-highlight.js';

const ESCAPES: Record<string, string> = { b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' };

function decodeDelimiter(value: string) {
    if (value.startsWith('"') && value.endsWith('"') && value.length >= 2) return value.slice(1, -1);
    return value.replace(/\\([bfnrt])/g, (_, name: string) => ESCAPES[name])
        .replace(/0x([0-9a-fA-F]{2})/g, (_, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)));
}

interface Hl7Framing {
    segmentDelimiter?: string;
    convertLineBreaks?: boolean | string;
    useStrictParser?: boolean | string;
}

// A stored message has its datatype but no parser settings from the time it
// was processed. The version field gives us an anchor for detecting conflicting
// framing without treating punctuation in earlier fields as segment boundaries.
export function storedHl7Framing(body: string, settings?: object | null) {
    const text = body.trimStart();
    const header = hl7Header(text);
    if (!header && !/^[A-Z][A-Z0-9]{2}\|/.test(text)) return 'match';
    const separator = header?.fieldSeparator ?? '|';
    const encoding = header?.encodingCharacters ?? '^~\\&';
    let afterVersion = 4;
    if (header) {
        if (!/^MSH/i.test(text)) return 'match';
        let versionStart = header.fieldsStart;
        for (let field = 3; field < 12; field++) {
            const end = text.indexOf(separator, versionStart);
            if (end < 0) return 'match';
            versionStart = end + 1;
        }
        const version = /^\d+(?:\.\d+)+/.exec(text.slice(versionStart));
        if (!version || /[\r\n]/.test(text.slice(0, versionStart))) return 'match';
        afterVersion = versionStart + version[0].length;
    }

    // HAPI uses CR. The non-strict reader treats the configured delimiter
    // as a set of characters, and can normalize line endings first.
    const props = (settings ?? {}) as Hl7Framing;
    const strict = props.useStrictParser === true || props.useStrictParser === 'true';
    const convert = props.convertLineBreaks === undefined
        || props.convertLineBreaks === true || props.convertLineBreaks === 'true';
    const configured = strict ? '\r' : decodeDelimiter(props.segmentDelimiter ?? '\\r');
    const allowed = (delimiter: string) => [...delimiter].every(char =>
        configured.includes(char) || (convert && (char === '\r' || char === '\n')));

    let sawConfiguredBoundary = false;
    let sawOtherBoundary = false;
    for (let field = text.indexOf(separator, afterVersion); field >= 0; field = text.indexOf(separator, field + 1)) {
        const segmentStart = field - 3;
        if (segmentStart <= afterVersion || !/^[A-Z][A-Z0-9]{2}$/.test(text.slice(segmentStart, field))) continue;
        let boundaryStart = segmentStart;
        while (boundaryStart > afterVersion && !/[a-z0-9]/i.test(text[boundaryStart - 1])
            && text[boundaryStart - 1] !== separator && !encoding.includes(text[boundaryStart - 1])) {
            boundaryStart--;
        }
        const delimiter = text.slice(boundaryStart, segmentStart);
        if (!delimiter) continue;
        const matches = allowed(delimiter);
        // A segment directly after the version is strong evidence. A
        // conflicting split deeper in an otherwise framed message can be text.
        if (header && boundaryStart === afterVersion) return matches ? 'match' : 'mismatch';
        sawConfiguredBoundary ||= matches;
        sawOtherBoundary ||= !matches;
    }
    if (!sawOtherBoundary || sawConfiguredBoundary) return 'match';
    // A headerless single segment can contain a value like LAB-ABC. The
    // stored bytes alone cannot distinguish that value from an old boundary.
    return header ? 'mismatch' : 'uncertain';
}
