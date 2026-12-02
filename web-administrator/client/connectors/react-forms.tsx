/*
 * React form layer for connector property panels.
 *
 * This is the React counterpart of the imperative buildForm/pollSettingsPanel/
 * transmissionModePanel helpers in ./forms.js. The field SCHEMA shape and every
 * data helper (getPath/setPath, mapEntries/writeMapEntries, default*Properties,
 * postConnectorProperties, CHARSETS, YES_NO, asBool, frameMode* …) are reused
 * VERBATIM from ./forms.js — only the rendering layer becomes React/JSX.
 *
 * The connector `def.component(ctx)` builds the SAME field arrays the old
 * `def.render(host, ctx)` did and hands them to <ConnectorForm>. Edits mutate
 * `properties` in place (preserving '@class'/'@version'/nested sub-objects for
 * the XStream round-trip), then call ctx.onChange() and bump a local tick so the
 * form repaints — matching the imperative builder's mutate-then-onChange model.
 *
 * Imperative helpers (modal/toast/createCodeEditor/the connector test + ports
 * servlets) are still CALLED from handlers; the buttons that opened modals are
 * provided here as small React components (PortsInUseButton/ConnectorTestButton).
 */

import { React, useReducer, useRef, useEffect, useLayoutEffect, useMemo, useState } from './react-platform.js';
import { platform } from '@oie/web-shell';
// Import UI helpers from the core modules directly (NOT @oie/web-ui): pkg-ui
// re-exports this module, so importing pkg-ui here would be a cycle.
import { h, modal, toast, taskButton, icon } from '../core/ui.js';
import { destinationMappingsFor } from '../core/mappings.js';
import { createCodeEditor } from '../core/codeeditor.js';
import { registerUnsavedCheck } from '../core/unsaved.js';
import * as api from '../core/api.js';
import {
    getPath, setPath, mapEntries, writeMapEntries, asBool,
    postConnectorProperties, successToast, apiErrorMessage
} from './forms.js';
import type { FormField } from './forms.js';
import type { CodeEditor } from '../core/codeeditor.js';
import type { OieObject } from '../core/wire-types.js';

// Connector panels are independent React roots. Provide their live channel
// inside that root so all ConnectorForm code views, including plugin panels,
// resolve mappings without relying on whichever channel is globally active.
// Lazy creation is required: raw-served modules can load before React boots.
type MappingContext = { channel: OieObject; connector: OieObject } | null;
let mappingContext: import('react').Context<MappingContext> | undefined;
const getMappingContext = () => mappingContext ??= React.createContext<MappingContext>(null);

export function ConnectorMappingProvider({ channel, connector, children }: {
    channel: OieObject; connector: OieObject; children: import('react').ReactNode;
}) {
    const Context = getMappingContext();
    return <Context.Provider value={{ channel, connector }}>{children}</Context.Provider>;
}

/* Inline icon — raw-served modules can't import the bundled React <Icon> from
   ../react/bridges.jsx. icon() returns a trusted SVG node; mount it directly
   (no innerHTML, so no HTML-injection surface even if a name were ever dynamic). */
function Icon({ name }: { name: string }) {
    const ref = useRef<HTMLSpanElement | null>(null);
    useEffect(() => { const el = ref.current; if (el) el.replaceChildren(icon(name)); }, [name]);
    return <span ref={ref} className="inline-flex" />;
}

/* Re-export the pure data helpers + transmission-mode dialog so connector
   modules import everything from one place (this React form module). */
export * from './forms.js';

/* ---- code editor island (wraps createCodeEditor; mutate-in-place onChange) --- */

const DEFAULT_WIDTHS: Record<string, string> = {
    number: '110px',
    text: '320px',
    password: '320px',
    select: '220px'
};

let cformUid = 0;

interface NumericTemplatableInputProps {
    value: any;
    disabled?: boolean;
    placeholder?: string;
    style?: React.CSSProperties;
    dataFkey?: string;
    templatable?: boolean;
    numeric?: boolean;
    step?: number;
    min?: number;
    max?: number;
    width?: string;
    textWidth?: string;
    onChange: (value: string | number) => void;
}

function NumericTemplatableInput({
    value,
    disabled,
    placeholder,
    style,
    dataFkey,
    templatable = false,
    numeric = false,
    step = 1,
    min,
    max,
    width = DEFAULT_WIDTHS.number,
    textWidth = DEFAULT_WIDTHS.text,
    onChange,
}: NumericTemplatableInputProps) {
    // Text being typed; the model only receives values that can be saved
    const [draft, setDraft] = useState<string | null>(null);
    const rawStr = draft ?? (value === null || value === undefined ? '' : String(value));
    const isEmpty = rawStr.trim() === '';
    const isNumeric = !isEmpty && Number.isFinite(Number(rawStr));
    const containsTemplates = rawStr.includes("$")

    // Use textWidth if it contains a template
    const currentWidth = containsTemplates ? textWidth : width;
    
    // Only show arrows if not disabled and the field currently holds a numeric value
    const showStepArrows = !disabled && isNumeric;

    function getDecimalPlaces(val: string | number): number {
        const str = String(val);
        if (str.includes('e-')) {
            const [, exp] = str.split('e-');
            return parseInt(exp, 10);
        }
        const dot = str.indexOf('.');
        return dot === -1 ? 0 : str.length - dot - 1;
    };

    const handleStep = (direction: 1 | -1) => {
        // Numeric-only fields step from the integer that is saved
        const current = numeric ? (parseInt(rawStr, 10) || 0) : Number(rawStr);
        let next = current + direction * step;

        if (min !== undefined && next < min) next = min;
        if (max !== undefined && next > max) next = max;

        const precision = Math.max(getDecimalPlaces(rawStr), getDecimalPlaces(step));
        let formatted = next.toFixed(precision);

        if (Number(formatted) === 0) {
            formatted = (0).toFixed(precision);
        }

        setDraft(null);
        onChange(numeric ? Number(formatted) : formatted);
    };

    const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
        if (showStepArrows) {
            if (e.key === 'ArrowUp') {
                e.preventDefault();
                handleStep(1);
            } else if (e.key === 'ArrowDown') {
                e.preventDefault();
                handleStep(-1);
            }
        }
        
    };

    const handleBlur = () => {
        // Show the saved value
        setDraft(null);
    };

    const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        const val = e.target.value;
        // Allow any text if templatable is enabled, otherwise only numeric input
        // (supports negative numbers and decimals)
        if (!templatable && !/^-?\d*\.?\d*$/.test(val)) return;

        setDraft(val);
        if (templatable) {
            onChange(val);
        } else if (numeric) {
            // Numeric-only fields hold integers and fall back to 0
            onChange(parseInt(val, 10) || 0);
        } else {
            // Incomplete numbers like "-" or "." are saved as blank
            onChange(val.trim() !== '' && Number.isFinite(Number(val)) ? val : '');
        }
    };

    return (
        <div
            style={{
                position: 'relative',
                display: 'inline-flex',
                alignItems: 'center',
                width: currentWidth,
                transition: 'width 0.15s ease-out',
                ...style,
            }}
        >
            <input
                type="text"
                data-fkey={dataFkey}
                value={rawStr}
                placeholder={placeholder}
                disabled={disabled}
                onChange={handleChange}
                onBlur={handleBlur}
                onKeyDown={handleKeyDown}
                style={{
                    width: '100%',
                    boxSizing: 'border-box',
                    paddingRight: showStepArrows ? '20px' : undefined,
                }}
            />

            {showStepArrows && (
                <div
                    style={{
                        position: 'absolute',
                        right: 1,
                        top: 1,
                        bottom: 1,
                        width: '18px',
                        display: 'flex',
                        flexDirection: 'column',
                        borderLeft: '1px solid var(--line)',
                        backgroundColor: 'var(--bg3)',
                        userSelect: 'none',
                    }}
                >
                    <button
                        type="button"
                        tabIndex={-1}
                        onClick={() => handleStep(1)}
                        style={{
                            flex: 1,
                            padding: 0,
                            margin: 0,
                            border: 'none',
                            background: 'transparent',
                            color: 'var(--text)',
                            cursor: 'pointer',
                            fontSize: '7px',
                            lineHeight: 1,
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                        }}
                    >
                        ▲
                    </button>
                    <button
                        type="button"
                        tabIndex={-1}
                        onClick={() => handleStep(-1)}
                        style={{
                            flex: 1,
                            padding: 0,
                            margin: 0,
                            border: 'none',
                            borderTop: '1px solid var(--line)',
                            background: 'transparent',
                            color: 'var(--text)',
                            cursor: 'pointer',
                            fontSize: '7px',
                            lineHeight: 1,
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                        }}
                    >
                        ▼
                    </button>
                </div>
            )}
        </div>
    );
}

/* Monaco/textarea editor created ONCE; value flows in via initial value, edits
   flow out through onChange (which mutates properties + bumps the form). When the
   value is reassigned PROGRAMMATICALLY (e.g. WS "Generate Envelope" rewrites the
   SOAP envelope, then repaints), the editor is updated to the new value — but
   only when it differs, so normal typing never clobbers the cursor. */
function CodeField({ value, language, minHeight, placeholder, onChange, disabled, label, fkey, completionScope, properties }: {
    value: any; language?: string; minHeight?: string; placeholder?: string;
    onChange: (v: string) => void; disabled?: boolean; label?: string; fkey?: string;
    completionScope?: { channelId?: string; context: string };
    properties: any;
}) {
    const hostRef = useRef<HTMLDivElement | null>(null);
    const edRef = useRef<CodeEditor | null>(null);
    const onChangeRef = useRef(onChange);
    onChangeRef.current = onChange;
    const mapping = React.useContext(getMappingContext());
    const mappingRef = useRef(mapping);
    mappingRef.current = mapping;
    const propertiesRef = useRef(properties);
    propertiesRef.current = properties;
    // The newest value from either side. The editor's own edits land here at
    // once, so a render captured before later keystrokes cannot revert them.
    const latestRef = useRef(value);
    latestRef.current = value;
    useEffect(() => {
        const host = hostRef.current!;
        const editor = createCodeEditor({
            value: value === null || value === undefined ? '' : String(value),
            language: language || 'text',
            minHeight: minHeight || '300px',
            placeholder,
            readOnly: !!disabled,
            maximizable: true,   // connector code fields (incl. JavaScript Writer) can go full-screen
            popoutTitle: label,
            popoutVars: () => destinationMappingsFor(propertiesRef.current, mappingRef.current?.channel, mappingRef.current?.connector),
            completionScope,
            onChange: (v: string) => { latestRef.current = v; if (onChangeRef.current) onChangeRef.current(v); }
        });
        edRef.current = editor;
        host.appendChild(editor.el);
        return () => { try { editor.dispose && editor.dispose(); } catch { /* baseline no-op */ } edRef.current = null; if (host) host.replaceChildren(); };
        // Rebuilt when the language changes (e.g. SQL <-> JavaScript on the DB
        // reader's Use JavaScript toggle); value changes reconcile via the effect
        // below, so they don't rebuild.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [language]);
    useEffect(() => {
        const ed = edRef.current;
        if (!ed) return;
        const latest = latestRef.current;
        const next = latest === null || latest === undefined ? '' : String(latest);
        if (ed.getValue() !== next) ed.setValue(next);
    }, [value]);
    // Reflect disabled (Swing setEnabled) onto the editor: the baseline textarea
    // honours readOnly; a richer registry editor reads opts.readOnly on edit.
    useEffect(() => {
        const ed = edRef.current;
        if (ed && ed.opts) ed.opts.readOnly = !!disabled;
        if (ed && ed.area) ed.area.readOnly = !!disabled;
    }, [disabled]);
    // Keep the marker outside either editor implementation so validation reaches
    // Monaco and the fallback textarea without depending on their internals.
    return <div ref={hostRef} data-fkey={fkey} className="cform-code" style={disabled ? { opacity: 0.6 } : undefined} />;
}

/* Mounts a DOM Node (returned by a field's custom render() or an `append`
   helper) into the React tree. */
function DomNode({ node }: { node: Node | null }) {
    const ref = useRef<HTMLSpanElement | null>(null);
    useEffect(() => {
        const host = ref.current!;
        if (node) host.appendChild(node);
        return () => { if (host) host.replaceChildren(); };
    }, [node]);
    return <span ref={ref} className="[display:contents]" />;
}

/* ---- key/value (XStream linked-hash-map) editor ----------------------------- */

// Java equalsIgnoreCase folds each code point separately. A Java char mapping
// cannot expand sharp S into "SS", and dotted/dotless I both fold to i.
function propertyNameKey(name: string): string {
    return Array.from(name, ch => {
        const upper = ch.toUpperCase();
        if (upper === 'İ') return 'i';
        return (Array.from(upper).length === 1 ? upper : ch).toLowerCase();
    }).join('');
}

type PropertyRow = [string, string];
type PropertyColumn = 0 | 1;
type PropertyDraft = { name: string; column: PropertyColumn; text: string };

const propertyDrafts = new WeakMap<object, PropertyDraft>();

/** Selecting a different destination replaces the property table in Swing. */
export function discardJmsPropertyDraft(properties: OieObject | undefined): void {
    const map = properties?.connectionProperties;
    if (map && typeof map === 'object') propertyDrafts.delete(map);
}

function changedDraftRow(rows: PropertyRow[], draft: PropertyDraft | undefined) {
    if (!draft) return undefined;
    const row = rows.find(([name]) => name === draft.name);
    if (!row || row[draft.column] === draft.text) return undefined;
    if (draft.column === 0) {
        // Swing checks all committed names, including this row's original name.
        const key = propertyNameKey(draft.text);
        if (!key || rows.some(([existing]) => propertyNameKey(existing) === key)) return undefined;
    }
    return row;
}

function KeyValueEditor({ properties, field, onChange, disabled }: { properties: any; field: FormField; onChange: () => void; disabled?: boolean }) {
    const [, tick] = useReducer((n) => n + 1, 0);
    const tabNavigation = useRef<KeyboardEvent | null>(null);
    // rows live in a ref so edits mutate the same array across renders, exactly
    // like the imperative keyValueEditor's closure-captured `rows`.
    const rowsRef = useRef<PropertyRow[] | null>(null);
    // Re-read from the property when the map is REPLACED externally (e.g. loading
    // a JMS connection template) — detected by identity vs. our own last write.
    const lastMapRef = useRef<any>(undefined);
    const currentMap = getPath(properties, field.key!);
    if (rowsRef.current === null || currentMap !== lastMapRef.current) {
        const entries = mapEntries(currentMap);
        rowsRef.current = field.uniquePropertyNames ? Array.from(new Map(entries)) : entries;
        lastMapRef.current = currentMap;
    }
    const rows = rowsRef.current!;
    const owner = currentMap && typeof currentMap === 'object' ? currentMap : rows;
    const commit = () => {
        const written = writeMapEntries(getPath(properties, field.key!), rows, field.mapShape || 'string', field.uniquePropertyNames);
        setPath(properties, field.key!, written);
        lastMapRef.current = written;
        onChange();
    };
    // A loaded template can replace the map before its new rows render.
    const currentDraft = () => field.uniquePropertyNames && getPath(properties, field.key!) === currentMap
        ? propertyDrafts.get(owner) : undefined;
    const draft = currentDraft();
    const hasDraftChanges = () => !!changedDraftRow(rows, currentDraft());
    const finishDraft = (accept: boolean) => {
        const pending = currentDraft();
        if (!pending) return;
        propertyDrafts.delete(owner);
        const row = accept ? changedDraftRow(rows, pending) : undefined;
        if (row) {
            row[pending.column] = pending.text;
            commit();
        }
        tick();
    };
    useLayoutEffect(() => {
        if (draft && !disabled && hasDraftChanges()) return registerUnsavedCheck(hasDraftChanges);
    });
    // Swing accepts a cell on Enter, Tab, or when editing another cell.
    // Clicking a control outside the table leaves the edit pending.
    const renderCell = (row: PropertyRow, column: PropertyColumn) => {
        const label = column === 0 ? 'Name' : 'Value';
        const matches = (pending: PropertyDraft | undefined) => pending?.name === row[0] && pending.column === column;
        const beginDraft = () => {
            if (matches(currentDraft())) return;
            finishDraft(true);
            propertyDrafts.set(owner, { name: row[0], column, text: row[column] });
            tick();
        };
        return <input type="text" value={draft && matches(draft) ? draft.text : row[column]} placeholder={label}
            className={column === 0 ? 'flex-1' : 'flex-[2]'} disabled={disabled}
            onChange={e => {
                if (field.uniquePropertyNames) {
                    // A mapping drop can send input to the next cell before it receives focus.
                    if (!matches(currentDraft())) finishDraft(true);
                    propertyDrafts.set(owner, { name: row[0], column, text: e.target.value });
                } else {
                    row[column] = e.target.value;
                    commit();
                }
                tick();
            }}
            onFocus={field.uniquePropertyNames ? beginDraft : undefined}
            onClick={field.uniquePropertyNames ? beginDraft : undefined}
            onBlur={field.uniquePropertyNames ? e => {
                const tab = tabNavigation.current;
                tabNavigation.current = null;
                // Wait for the browser to choose its focus target before commit re-enables Remove.
                if (tab?.target === e.currentTarget && !tab.defaultPrevented && matches(currentDraft())) {
                    finishDraft(true);
                }
            } : undefined}
            onKeyDown={field.uniquePropertyNames ? e => {
                if (!matches(currentDraft()) || e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
                if (e.key === 'Tab' && !e.altKey && !e.ctrlKey && !e.metaKey) {
                    tabNavigation.current = e.nativeEvent;
                } else if (e.key === 'Enter' || e.key === 'Escape') {
                    e.preventDefault();
                    finishDraft(e.key === 'Enter');
                }
            } : undefined} />;
    };
    return (
        <div style={disabled ? { opacity: 0.6 } : undefined}>
            {rows.map((row, i) => (
                <div key={i} className="flex gap-1.5 mb-1.5">
                    {renderCell(row, 0)}
                    {renderCell(row, 1)}
                    <button type="button" className="icon-btn" title="Remove" disabled={disabled || !!draft}
                        onClick={() => {
                            if (currentDraft()) return;
                            rows.splice(i, 1);
                            commit();
                            tick();
                        }}><Icon name="x" /></button>
                </div>
            ))}
            <button type="button" className="btn" disabled={disabled} onClick={() => {
                if (field.uniquePropertyNames) {
                    const used = new Set(rows.map(([key]) => propertyNameKey(key)));
                    let index = 1;
                    while (used.has(`property ${index}`)) index++;
                    rows.push([`Property ${index}`, '']);
                    commit();
                } else rows.push(['', '']);
                tick();
            }}>Add</button>
        </div>
    );
}

/* ---- one form row (control + label), React port of renderRow ---------------- */

function FieldRow({ properties, field, onChange, repaint }: { properties: any; field: FormField; onChange: () => void; repaint: (() => void) | null }) {
    const f = field;
    const value = f.key === undefined ? undefined : getPath(properties, f.key);
    // Swing greys (disables) fields that don't apply to the current selection;
    // `disabled: (p) => bool` mirrors that (the control stays visible but inert).
    const disabled = typeof f.disabled === 'function' ? f.disabled(properties) : !!f.disabled;
    // Labels may be dynamic (Swing relabels some fields per selection); a function
    // label is re-evaluated on every repaint.
    const labelText = typeof f.label === 'function' ? f.label(properties) : f.label;
    const set = (v: any) => {
        if (f.key !== undefined) setPath(properties, f.key, v);
        if (f.onSet) f.onSet(properties, v, value);
        onChange();
        if (repaint) repaint();
    };

    let control: any = null;
    let wide = f.span === true;

    // Width handling mirrors forms.js renderRow: wide controls keep the full
    // column; otherwise width = f.width || the per-type default and is applied
    // to the input/select control (or always when f.width is explicit).
    const isWideType = f.type === 'textarea' || f.type === 'code' || f.type === 'keyvalue';
    const baseWide = wide || isWideType;
    const width = !baseWide ? (f.width || DEFAULT_WIDTHS[f.type || 'text']) : undefined;
    // INPUT/SELECT get the per-type default; non-input controls (radio/display)
    // only get a width when f.width is set explicitly.
    const isInputType = f.type === undefined || f.type === 'text' || f.type === 'password' || f.type === 'number' || f.type === 'select';
    const inputStyle = width && (f.width || isInputType) ? { width } : undefined;

    switch (f.type) {
        case 'checkbox':
            control = (
                <label className="check">
                    <input type="checkbox" checked={asBool(value)} disabled={disabled} onChange={(e) => set(e.target.checked)} />
                    {f.checkLabel || ''}
                </label>
            );
            break;
        case 'radio': {
            const name = `cform-radio-${++cformUid}`;
            // options may be a function of the live properties — Swing relabels
            // some radios per state (e.g. the DB post-process options under
            // Aggregate Results). data-fkey exposes the group for e2e targeting.
            const radioOpts = typeof f.options === 'function' ? (f.options(properties) || []) : (f.options || []);
            control = (
                <div className="radio-group inline-row" data-fkey={f.key} style={f.width ? { width: f.width } : undefined}>
                    {radioOpts.map((opt, i) => {
                        const o = typeof opt === 'object' ? opt : { value: opt, label: String(opt) };
                        return (
                            <label className="check" key={i}>
                                <input type="radio" name={name} disabled={disabled}
                                    checked={String(o.value) === String(value ?? '')}
                                    onChange={() => set(o.value)} />
                                {o.label}
                            </label>
                        );
                    })}
                </div>
            );
            break;
        }
        case 'display': {
            // Read-only computed text; refreshed whenever the form repaints.
            const text = f.compute ? f.compute(properties) : getPath(properties, f.key!);
            control = <span className="cform-display" style={f.width ? { width: f.width } : undefined}>{text === null || text === undefined ? '' : String(text)}</span>;
            break;
        }
        case 'number':
            control = (
                <NumericTemplatableInput
                    value={value}
                    dataFkey={f.key}
                    placeholder={f.placeholder}
                    width={f.width || DEFAULT_WIDTHS.number}
                    textWidth={f.textWidth || DEFAULT_WIDTHS.text}
                    disabled={disabled}
                    templatable={f.templatable}
                    numeric={f.numeric}
                    step={f.step}
                    min={f.min}
                    max={f.max}
                    onChange={(v) => set(v)}
                />
            );
            break;
        case 'select':
            control = (
                <select value={value ?? ''} data-fkey={f.key} style={inputStyle} disabled={disabled}
                    onChange={(e) => set(f.numeric ? parseInt(e.target.value, 10) : e.target.value)}>
                    {(typeof f.options === 'function' ? f.options(properties) : f.options || []).map((opt, i) => {
                        const o = typeof opt === 'object' ? opt : { value: opt, label: String(opt) };
                        return <option key={i} value={o.value}>{o.label}</option>;
                    })}
                </select>
            );
            break;
        case 'textarea':
            control = <textarea rows={f.rows || 5} data-fkey={f.key} placeholder={f.placeholder} disabled={disabled}
                value={value === null || value === undefined ? '' : String(value)}
                onChange={(e) => set(e.target.value)} />;
            wide = true;
            break;
        case 'code':
            control = <CodeField value={value} label={typeof f.label === 'function' ? f.label(properties) : f.label} language={typeof f.language === 'function' ? f.language(properties) : f.language} minHeight={f.minHeight}
                placeholder={f.placeholder} onChange={(v) => set(v)} disabled={disabled} fkey={f.key} completionScope={f.completionScope} properties={properties} />;
            wide = true;
            break;
        case 'keyvalue':
            control = <KeyValueEditor properties={properties} field={f} onChange={onChange} disabled={disabled} />;
            wide = true;
            break;
        case 'custom': {
            // The field's render() returns a DOM Node (verbatim connector logic);
            // mount it. repaint mirrors the imperative builder's repaint.
            const node = f.render!(properties, { onChange, repaint: repaint || (() => {}) });
            if (node && f.width && node.style) node.style.width = f.width;
            control = <DomNode node={node} />;
            break;
        }
        default:
            // 'text' and 'password' (and any unknown type) render as a plain
            // input — password just swaps the input type, matching forms.js.
            // data-fkey exposes the field's property key for e2e targeting.
            // autoComplete off: these are CONNECTOR credentials (destination
            // databases, SMTP relays…) — the browser must not offer to save
            // them as the user's own login or autofill a saved one here (#24).
            control = <input type={f.type === 'password' ? 'password' : 'text'} data-fkey={f.key} value={value ?? ''} disabled={disabled}
                autoComplete={f.type === 'password' ? 'off' : undefined}
                placeholder={f.placeholder} style={inputStyle} onChange={(e) => set(e.target.value)} />;
    }

    const appendNode = f.append ? f.append(properties, { onChange, repaint: repaint || (() => {}) }) : null;

    // `full` fields occupy the whole row (both grid columns, no label cell) — for
    // self-laid-out custom blocks that bring their own label column.
    if (f.full) {
        return (
            <div className="cform-control col-span-full">
                {control}
                {appendNode ? <DomNode node={appendNode} /> : null}
            </div>
        );
    }

    return (
        <>
            <label className={'cform-label' + (wide ? ' top' : '')} title={f.tooltip || undefined}
                style={disabled ? { opacity: 0.5 } : undefined}>
                {labelText ? `${labelText}:` : ''}
            </label>
            <div className={'cform-control' + (wide ? ' wide' : '')} title={f.tooltip || undefined}>
                {control}
                {appendNode ? <DomNode node={appendNode} /> : null}
            </div>
        </>
    );
}

/* ---- schema-driven form (React port of buildForm) ---------------------------
 * Same fields contract as forms.js buildForm: `section` opens a fieldset block;
 * fields render as label:control rows in a `.cform-grid`. `refresh`/`custom`
 * fields repaint the form (here, a state tick re-renders the whole component).
 */
export function ConnectorForm({ properties, fields, onChange }: { properties: any; fields: FormField[]; onChange: () => void }) {
    const [, repaint] = useReducer((n) => n + 1, 0);
    const notify = () => { onChange(); /* displays + visibility refresh on re-render */ repaint(); };

    // Group fields into sections exactly like buildForm's paint(): a `section`
    // entry opens a new grid; leading fields with no section open an untitled one.
    const sections: Array<{ title: string | null | undefined; rows: FormField[] }> = [];
    let current: { title: string | null | undefined; rows: FormField[] } | null = null;
    for (const f of fields) {
        if (f.section !== undefined) {
            if (f.visible && !f.visible(properties)) { current = null; continue; }
            current = { title: f.section, rows: [] };
            sections.push(current);
            continue;
        }
        if (f.visible && !f.visible(properties)) continue;
        if (!current) { current = { title: null, rows: [] }; sections.push(current); }
        current.rows.push(f);
    }

    return (
        <div className="cform">
            {sections.map((section, si) => (
                <div className="cform-section" key={si}>
                    {section.title ? <div className="cform-section-title">{section.title}</div> : null}
                    <div className="cform-grid">
                        {section.rows.map((f, ri) => (
                            <FieldRow key={f.key || (typeof f.label === 'string' ? f.label : '') || `row-${si}-${ri}`} properties={properties} field={f}
                                onChange={notify}
                                repaint={(f.refresh || f.type === 'custom') ? repaint : null} />
                        ))}
                    </div>
                </div>
            ))}
        </div>
    );
}

/* ---- 'Ports in Use' button (opens the imperative modal) --------------------- */

export function PortsInUseButton() {
    const ref = useRef<HTMLSpanElement | null>(null);
    useEffect(() => {
        const host = ref.current!;
        const btn = taskButton('Ports in Use', 'search', async () => {
            btn.disabled = true;
            try {
                const ports = await api.channels.portsInUse();
                const rows = ports
                    .filter((p: any) => p && typeof p === 'object')
                    .map((p: any) => h('tr', h('td.num', String(p.port ?? '')), h('td', String(p.name ?? ''))));
                modal({
                    title: 'Ports in Use',
                    body: h('table.dt',
                        h('thead', h('tr', h('th', 'Port'), h('th', 'Channel Name'))),
                        h('tbody', rows.length ? rows : h('tr', h('td', { colSpan: 2 }, 'No listener ports in use')))),
                    buttons: [{ label: 'Close', primary: true }]
                });
            } catch (e) {
                toast(apiErrorMessage(e), 'error');
            } finally {
                btn.disabled = false;
            }
        }) as HTMLButtonElement;   // never null: no RBAC task ref is passed
        host.appendChild(btn);
        return () => { if (host) host.replaceChildren(); };
    }, []);
    return <span ref={ref} className="[display:contents]" />;
}

/* ---- 'Test Connection' style button ----------------------------------------- */

export function ConnectorTestButton({ label = 'Test Connection', icon: iconName = 'link', path, channel, properties }: { label?: string; icon?: string; path: string; channel: any; properties: any }) {
    const ref = useRef<HTMLSpanElement | null>(null);
    // Latest props captured by ref so the button (built once) always POSTs the
    // current mutated properties.
    const stateRef = useRef({ label, iconName, path, channel, properties });
    stateRef.current = { label, iconName, path, channel, properties };
    useEffect(() => {
        const host = ref.current!;
        const btn = taskButton(stateRef.current.label, stateRef.current.iconName, async () => {
            const s = stateRef.current;
            btn.disabled = true;
            try {
                const result = await postConnectorProperties(s.path, s.properties, s.channel);
                const type = result && typeof result === 'object' ? String(result.type ?? '') : '';
                const message = (result && typeof result === 'object' && result.message) || type || 'No response received';
                if (type === 'SUCCESS') successToast(message);
                else toast(message, 'error');
            } catch (e) {
                toast(apiErrorMessage(e), 'error');
            } finally {
                btn.disabled = false;
            }
        }) as HTMLButtonElement;   // never null: no RBAC task ref is passed
        host.appendChild(btn);
        return () => { if (host) host.replaceChildren(); };
    }, []);
    return <span ref={ref} className="[display:contents]" />;
}

/* ---- polling schedule (PollConnectorProperties), React port ----------------- */

export function PollSection({ properties, onChange }: { properties: any; onChange: () => void }) {
    return (
        <div className="cform-section mt-4">
            <div className="cform-section-title">Polling Settings</div>
            <PollSettings properties={properties} onChange={onChange} />
        </div>
    );
}

/* Interval unit dropdown (Swing PollingSettingsPanel). The model stores
   pollingFrequency in MILLISECONDS; the UI shows value × unit. On load the unit
   is the largest one the stored ms divides into evenly (so 18000000 → 5 hours,
   5000 → 5 seconds), defaulting to milliseconds. */
const FREQ_UNITS: Array<{ value: string; label: string; ms: number }> = [
    { value: 'ms', label: 'milliseconds', ms: 1 },
    { value: 's', label: 'seconds', ms: 1000 },
    { value: 'm', label: 'minutes', ms: 60000 },
    { value: 'h', label: 'hours', ms: 3600000 }
];
function deriveFreqUnit(freq: any): string {
    const f = Number(freq) || 0;
    for (let i = FREQ_UNITS.length - 1; i >= 1; i--) {
        if (f !== 0 && f % FREQ_UNITS[i].ms === 0) return FREQ_UNITS[i].value;
    }
    return 'ms';
}
const unitMs = (u: string) => (FREQ_UNITS.find((x) => x.value === u) || FREQ_UNITS[0]).ms;

function PollSettings({ properties, onChange }: { properties: any; onChange: () => void }) {
    const [, tick] = useReducer((n) => n + 1, 0);
    const notify = () => { onChange(); tick(); };
    const p = properties.pollConnectorProperties;
    const [freqUnit, setFreqUnit] = useState(() => deriveFreqUnit(p.pollingFrequency ?? 5000));

    function cronRows() {
        const jobs = p.cronJobs;
        let list = jobs && typeof jobs === 'object' ? jobs.cronProperty : null;
        if (list === null || list === undefined || list === '') return [];
        return Array.isArray(list) ? list : [list];
    }

    // Cron rows mutate in a ref, committed back into p.cronJobs on each edit.
    const cronRef = useRef<Array<{ expression: string; description: string }> | null>(null);
    if (cronRef.current === null) cronRef.current = cronRows().map((job: any) => ({ expression: job.expression ?? '', description: job.description ?? '' }));
    const cron = cronRef.current!;
    const commitCron = () => {
        p.cronJobs = cron.length ? { cronProperty: cron.map((r) => ({ description: r.description, expression: r.expression })) } : null;
        onChange();
    };

    return (
        <div className="form-grid">
            <div className="field">
                <label>Schedule Type</label>
                <select value={p.pollingType} onChange={(e) => { p.pollingType = e.target.value; notify(); }}>
                    <option value="INTERVAL">Interval</option>
                    <option value="TIME">Time</option>
                    <option value="CRON">Cron</option>
                </select>
            </div>

            {p.pollingType === 'INTERVAL' && (
                <div className="field">
                    <label>Polling Frequency</label>
                    <div className="flex items-center gap-2">
                        <input type="number" min={0} className="w-[99px]"
                            value={Math.round((Number(p.pollingFrequency ?? 5000)) / unitMs(freqUnit))}
                            onChange={(e) => { p.pollingFrequency = (parseInt(e.target.value, 10) || 0) * unitMs(freqUnit); notify(); }} />
                        <select value={freqUnit} onChange={(e) => {
                            // Keep the displayed NUMBER the same; reinterpret it in the
                            // new unit (5 seconds -> 5 hours), so pollingFrequency (ms)
                            // is recomputed rather than the value being converted to 0.
                            const newUnit = e.target.value;
                            const value = Math.round((Number(p.pollingFrequency ?? 5000)) / unitMs(freqUnit));
                            p.pollingFrequency = value * unitMs(newUnit);
                            setFreqUnit(newUnit);
                            notify();
                        }}>
                            {FREQ_UNITS.map((u) => <option key={u.value} value={u.value}>{u.label}</option>)}
                        </select>
                    </div>
                </div>
            )}

            {p.pollingType === 'TIME' && (
                <>
                    <div className="field">
                        <label>Hour (0-23)</label>
                        <input type="number" min={0} max={23} value={p.pollingHour ?? 0}
                            onChange={(e) => { p.pollingHour = parseInt(e.target.value, 10) || 0; notify(); }} />
                    </div>
                    <div className="field">
                        <label>Minute (0-59)</label>
                        <input type="number" min={0} max={59} value={p.pollingMinute ?? 0}
                            onChange={(e) => { p.pollingMinute = parseInt(e.target.value, 10) || 0; notify(); }} />
                    </div>
                </>
            )}

            {p.pollingType === 'CRON' && (
                <div className="field">
                    <label>Cron Jobs</label>
                    <div className="span-2">
                        {cron.map((row, i) => (
                            <div key={i} className="flex gap-1.5 mb-1.5">
                                <input type="text" value={row.expression} placeholder="Cron expression (e.g. 0 */5 * ? * *)" className="flex-[2]"
                                    onChange={(e) => { row.expression = e.target.value; tick(); commitCron(); }} />
                                <input type="text" value={row.description} placeholder="Description" className="flex-1"
                                    onChange={(e) => { row.description = e.target.value; tick(); commitCron(); }} />
                                <button type="button" className="icon-btn" title="Remove"
                                    onClick={() => { cron.splice(i, 1); commitCron(); tick(); }}><Icon name="x" /></button>
                            </div>
                        ))}
                        <button type="button" className="btn" onClick={() => { cron.push({ expression: '', description: '' }); tick(); }}>Add Cron Job</button>
                    </div>
                </div>
            )}

            <div className="field">
                {/* Empty label spacer so the checkbox drops to the control row,
                    aligning with the Schedule Type / Frequency inputs alongside. */}
                <label>&nbsp;</label>
                <div className="min-h-[31px] flex items-center">
                    <label className="check">
                        <input type="checkbox" checked={asBool(p.pollOnStart)}
                            onChange={(e) => { p.pollOnStart = e.target.checked; notify(); }} />
                        Poll Once on Start
                    </label>
                </div>
            </div>

            {/* Advanced active-days / active-time editor. Swing hides its wrench
                button for Cron (advancedSettingsButton.setVisible(!CRON)); mirror
                that by only offering the editor for Interval and Time. */}
            {p.pollingType !== 'CRON' && (
                <PollAdvancedSettings p={p} pollingType={p.pollingType} onChange={onChange} />
            )}
        </div>
    );
}

/* Day-of-week checkboxes, ordered S M T W Th F S to match Swing's dialog. `idx`
   is the java.util.Calendar constant used to index the inactiveDays boolean[8]
   (SUNDAY=1 … SATURDAY=7; element 0 is unused). */
const POLL_DAYS: Array<{ label: string; idx: number; title: string }> = [
    { label: 'S', idx: 1, title: 'Sunday' },
    { label: 'M', idx: 2, title: 'Monday' },
    { label: 'T', idx: 3, title: 'Tuesday' },
    { label: 'W', idx: 4, title: 'Wednesday' },
    { label: 'Th', idx: 5, title: 'Thursday' },
    { label: 'F', idx: 6, title: 'Friday' },
    { label: 'S', idx: 7, title: 'Saturday' }
];

/* Port of AdvancedPollingSettingsDialog. Binds the existing
   pollConnectorPropertiesAdvanced sub-object (weekly / inactiveDays /
   dayOfMonth / allDay / starting|ending Hour|Minute) — the serialization shape
   is left untouched. A day CHECKBOX means the day is ACTIVE, but the model
   stores INACTIVE days, so checked === !inactiveDays[idx] (and writing back
   inverts: inactiveDays[idx] = !checked). Active Time is only configurable for
   Interval polling, matching Swing's enableComponents(). */
function PollAdvancedSettings({ p, pollingType, onChange }: { p: any; pollingType: string; onChange: () => void }) {
    const [, tick] = useReducer((n) => n + 1, 0);
    const [open, setOpen] = useState(false);
    const uid = useMemo(() => ++cformUid, []);
    const notify = () => { onChange(); tick(); };

    // Defensively seed the sub-object so legacy properties without it still edit
    // and round-trip; matches defaultPollProperties() in ./forms.js.
    if (!p.pollConnectorPropertiesAdvanced || typeof p.pollConnectorPropertiesAdvanced !== 'object') {
        p.pollConnectorPropertiesAdvanced = {
            weekly: true,
            inactiveDays: { boolean: [false, false, false, false, false, false, false, false] },
            dayOfMonth: 1, allDay: true, startingHour: 8, startingMinute: 0, endingHour: 17, endingMinute: 0
        };
    }
    const adv = p.pollConnectorPropertiesAdvanced;
    if (!adv.inactiveDays || typeof adv.inactiveDays !== 'object') adv.inactiveDays = { boolean: [] };
    if (!Array.isArray(adv.inactiveDays.boolean)) adv.inactiveDays.boolean = [];
    while (adv.inactiveDays.boolean.length < 8) adv.inactiveDays.boolean.push(false);
    const inactive = adv.inactiveDays.boolean;

    const weekly = asBool(adv.weekly);
    const allDay = asBool(adv.allDay);
    const timeEnabled = pollingType === 'INTERVAL';   // Swing disables Active Time for Time/Cron
    const rangeEnabled = timeEnabled && !allDay;

    // Clamps to [min, max] on change — the native min/max attributes only
    // constrain the spinners, not typed input, and an out-of-range hour/minute
    // round-trips to the engine as an invalid cron window.
    const numField = (value: any, min: number, max: number, apply: (v: number) => void) => (
        <input type="number" min={min} max={max} className="w-[63px]" value={value}
            onChange={(e) => { apply(Math.min(max, Math.max(min, parseInt(e.target.value, 10) || 0))); notify(); }} />
    );

    return (
        <div className="span-2 my-2.5">
            <button type="button" className="btn" onClick={() => setOpen((o) => !o)}>
                {open ? 'Hide Advanced Settings' : 'Advanced Settings'}
            </button>

            {open && (
                <div className="cform-section mt-2">
                    <div className="cform-section-title">Advanced Settings</div>
                    <div className="form-grid">
                        <div className="field">
                            <label>Active Days</label>
                            <div className="radio-group inline-row">
                                <label className="check">
                                    <input type="radio" name={`poll-days-${uid}`} checked={weekly}
                                        onChange={() => { adv.weekly = true; notify(); }} />
                                    Weekly
                                </label>
                                <label className="check">
                                    <input type="radio" name={`poll-days-${uid}`} checked={!weekly}
                                        onChange={() => { adv.weekly = false; notify(); }} />
                                    Monthly
                                </label>
                            </div>
                        </div>

                        {weekly ? (
                            <div className="field">
                                <label>Days of Week</label>
                                <div className="radio-group inline-row min-h-[31px] items-center">
                                    {POLL_DAYS.map((d) => (
                                        <label className="check" key={d.idx} title={d.title}>
                                            <input type="checkbox" checked={!asBool(inactive[d.idx])}
                                                onChange={(e) => { inactive[d.idx] = !e.target.checked; notify(); }} />
                                            {d.label}
                                        </label>
                                    ))}
                                </div>
                            </div>
                        ) : (
                            <div className="field">
                                <label>Day of Month (1-31)</label>
                                {numField(adv.dayOfMonth ?? 1, 1, 31, (v) => { adv.dayOfMonth = Math.min(31, Math.max(1, v || 1)); })}
                            </div>
                        )}

                        <div className="field">
                            <label>Active Time</label>
                            <div className="radio-group inline-row">
                                <label className="check">
                                    <input type="radio" name={`poll-time-${uid}`} disabled={!timeEnabled}
                                        checked={allDay} onChange={() => { adv.allDay = true; notify(); }} />
                                    All Day
                                </label>
                                <label className="check">
                                    <input type="radio" name={`poll-time-${uid}`} disabled={!timeEnabled}
                                        checked={!allDay} onChange={() => { adv.allDay = false; notify(); }} />
                                    Range
                                </label>
                            </div>
                        </div>

                        {rangeEnabled && (
                            <div className="field span-2">
                                <label>Time Range (Start - End, H:M 24h)</label>
                                <div className="flex gap-1.5 items-center">
                                    {numField(adv.startingHour ?? 0, 0, 23, (v) => { adv.startingHour = v; })}
                                    <span>:</span>
                                    {numField(adv.startingMinute ?? 0, 0, 59, (v) => { adv.startingMinute = v; })}
                                    <span className="mx-1">-</span>
                                    {numField(adv.endingHour ?? 0, 0, 23, (v) => { adv.endingHour = v; })}
                                    <span>:</span>
                                    {numField(adv.endingMinute ?? 0, 0, 59, (v) => { adv.endingMinute = v; })}
                                </div>
                            </div>
                        )}
                    </div>
                </div>
            )}
        </div>
    );
}

/* ---- Transmission Mode panel (TCP), React port ------------------------------ */

function defaultFrameMode() {
    return {
        '@class': 'com.mirth.connect.model.transmission.framemode.FrameModeProperties',
        pluginPointName: 'MLLP',
        startOfMessageBytes: '0B',
        endOfMessageBytes: '1C0D'
    };
}

export function TransmissionModePanel({ properties, onChange }: { properties: any; onChange: () => void }) {
    const [, tick] = useReducer((n) => n + 1, 0);
    if (!properties.transmissionModeProperties || typeof properties.transmissionModeProperties !== 'object') {
        properties.transmissionModeProperties = defaultFrameMode();
    }
    const tm = properties.transmissionModeProperties;
    const modes = useMemo(() => platform.transmissionModes(), []);
    if (!tm.pluginPointName && modes[0]) tm.pluginPointName = modes[0].name;
    const mode = modes.find((m) => m.name === tm.pluginPointName);
    const sample = mode && mode.sampleFrame ? mode.sampleFrame(tm) : '<Message Data>';

    const selectMode = (name: string) => {
        const selected = modes.find((m) => m.name === name);
        if (!selected || name === tm.pluginPointName) return;
        // The engine deserializes these fields against the selected Java class.
        // Initialize separately so a failed plugin cannot partially change the channel.
        const next: OieObject = { pluginPointName: name };
        if (tm['@version'] !== undefined) next['@version'] = tm['@version'];
        try {
            selected.apply(next);
            if (!next['@class']) {
                // Older plugins following the SDK example supplied only framing bytes.
                const frame = defaultFrameMode();
                if (typeof next.startOfMessageBytes !== 'string' || typeof next.endOfMessageBytes !== 'string' ||
                    Object.keys(next).some(key => key !== '@version' && !Object.hasOwn(frame, key))) {
                    throw new Error('The transmission mode must set @class.');
                }
                next['@class'] = frame['@class'];
            }
        } catch (e) {
            toast(`Cannot select ${selected.label}: ${apiErrorMessage(e)}`, 'error');
            return;
        }
        properties.transmissionModeProperties = next;
        onChange();
        tick();
    };

    return (
        <div className="mb-4">
            <div className="cform">
                <div className="cform-section">
                    <div className="cform-section-title">Transmission Mode</div>
                    <div className="cform-grid">
                        <label className="cform-label">Transmission Mode:</label>
                        <div className="cform-control">
                            <div className="flex gap-1.5 items-center">
                                <select value={tm.pluginPointName} className="w-[162px]"
                                    onChange={(e) => selectMode(e.target.value)}>
                                    {!mode && tm.pluginPointName && (
                                        <option value={tm.pluginPointName} disabled>{tm.pluginPointName} (unavailable)</option>
                                    )}
                                    {modes.map((m) => <option key={m.name} value={m.name}>{m.label}</option>)}
                                </select>
                                {mode && mode.openSettings && (
                                    <button type="button" className="icon-btn" title="Transmission Mode Settings"
                                        onClick={() => mode.openSettings?.(tm, () => { onChange(); tick(); })}><Icon name="settings" /></button>
                                )}
                            </div>
                        </div>
                        <label className="cform-label">Sample Frame:</label>
                        <div className="cform-control"><span className="mono text-text-faint text-[11px]">{sample}</span></div>
                    </div>
                </div>
            </div>
        </div>
    );
}
