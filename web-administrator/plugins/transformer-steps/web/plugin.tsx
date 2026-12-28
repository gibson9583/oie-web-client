/*
 * Built-in transformer step and filter rule editors — web admin plugin (React).
 * (TransformerStepPlugin / FilterRulePlugin equivalent). Bundled steps/rules
 * are registered through the plugin loader, exactly like a third-party step or
 * rule plugin would be.
 *
 * React port of the imperative plugin.js: each step/rule def's render(host, ctx)
 * editor becomes a `component` (a React function component) that receives the
 * SAME ctx as PROPS ({ element, platform, onChange }) and RETURNS JSX instead of
 * appending to a host. All data/serialization logic (XStream list helpers, the
 * Iterator children model, the exact editor fields/labels/placeholders/hints) is
 * preserved VERBATIM; only the rendering layer is React/JSX. The imperative code
 * editor (platform.createCodeEditor) is still an imperative DOM island, mounted
 * into a ref'd <div> via useEffect (an imperative helper called from a handler).
 *
 * Field names mirror the engine's Java model exactly (XStream round-trip):
 *   FilterTransformerElement: name, sequenceNumber, enabled
 *   Rule (filter base):       operator (AND | OR | NONE)
 *   JavaScriptStep:           script
 *   MapperStep:               variable, mapping, defaultValue, replacements, scope
 *   MessageBuilderStep:       messageSegment, mapping, defaultValue, replacements
 *   XsltStep:                 sourceXml, resultVariable, template, useCustomFactory, customFactory
 *   DestinationSetFilterStep: behavior, metaDataIds, field, condition, values
 *   JavaScriptRule:           script
 *   RuleBuilderRule:          field, condition, values
 *   ExternalScriptStep/Rule:  scriptPath
 *   IteratorStep/Rule:        properties { target, indexVariable,
 *                                 prefixSubstitutions (List<String>),
 *                                 children (polymorphic element list) }
 */

import { ElementType } from '/core/element-types.js';
import { platform } from '@oie/web-shell';
import type { Platform } from '@oie/web-shell';
import { isJavaBlank, iteratorName } from '/core/oie.js';
import { replacementPairs, replacementsToWire } from '/core/step-replacements.js';
import type { Replacement } from '/core/step-replacements.js';
const React: typeof import('react') = platform.React;

const SCOPES = [
    { value: 'CHANNEL', label: 'Channel Map' },
    { value: 'CONNECTOR', label: 'Connector Map' },
    { value: 'GLOBAL_CHANNEL', label: 'Global Channel Map' },
    { value: 'GLOBAL', label: 'Global Map' },
    { value: 'RESPONSE', label: 'Response Map' }
];

const CONDITIONS = [
    { value: 'EXISTS', label: 'Exists', presentTense: 'exists' },
    { value: 'NOT_EXIST', label: 'Not Exist', presentTense: 'does not exist' },
    { value: 'EQUALS', label: 'Equals', presentTense: 'equals' },
    { value: 'NOT_EQUAL', label: 'Not Equal', presentTense: 'does not equal' },
    { value: 'CONTAINS', label: 'Contains', presentTense: 'contains' },
    { value: 'NOT_CONTAIN', label: 'Not Contain', presentTense: 'does not contain' }
];

const BEHAVIORS = [
    { value: 'REMOVE', label: 'Remove the following' },
    { value: 'REMOVE_ALL_EXCEPT', label: 'Remove all except the following' },
    { value: 'REMOVE_ALL', label: 'Remove all' }
];

/* Conditions that actually consume the Values list (the Swing DestinationSetFilter
   / RuleBuilder dialog greys the values table for EXISTS / NOT_EXIST). */
const CONDITION_USES_VALUES = new Set(['EQUALS', 'NOT_EQUAL', 'CONTAINS', 'NOT_CONTAIN']);

/* Per-element field validation — the web-admin port of each type plugin's
   checkProperties(properties, highlight). Each validator returns an error
   message ('' = valid), mirroring StringUtils.isBlank checks in the Swing
   client. The editor's validateAll runs these before returning to the channel.
   (JavaScript step/rule have no field check — their script is syntax-validated
   through the engine's Rhino compiler instead.) */
const isBlank = (v: any) => v == null || String(v).trim() === '';

/* ---- XStream list helpers ----------------------------------------------------
 * List<String>  round-trips as { string: [...] }  ('' when empty — an empty
 * XML element — so the server deserializes an empty list, not null).
 * List<Integer> round-trips as { int: [...] }.
 */

type WireStrings = '' | { string: string[] };

function stringListValues(value: unknown): string[] {
    if (!value || typeof value !== 'object') return [];
    const list = Array.isArray(value) ? value : 'string' in value ? value.string : null;
    if (list == null) return [];
    return (Array.isArray(list) ? list : [list]).map(item => String(item ?? ''));
}

function comparisonName(prefix: string, element: { field?: string; condition?: string; values?: unknown }): string {
    const condition = CONDITIONS.find(option => option.value === element.condition) ?? CONDITIONS[0];
    const field = `${prefix} "${element.field ?? ''}"`;
    if (!CONDITION_USES_VALUES.has(condition.value)) return `${field} ${condition.presentTense}`;
    const values = stringListValues(element.values).filter(value => !isJavaBlank(value));
    if (values.length) return `${field} ${condition.presentTense} ${values.join(' or ')}`;
    if (condition.value === 'EQUALS') return `${field} is blank`;
    if (condition.value === 'NOT_EQUAL') return `${field} is not blank`;
    return `${field} ${condition.presentTense} ""`;
}

/* DestinationSetFilter metaDataIds <-> the set of checked destination ids.
   Reads the List<Integer> shape ({ int: [...] } | '' | array); writes it back
   ordered by the destination list so the model round-trips deterministically
   (and stays compatible with step-script's reader). */
function checkedIdSet(value: any) {
    if (!value || typeof value !== 'object') return new Set();
    const list = value.int;
    if (list === null || list === undefined) return new Set();
    return new Set((Array.isArray(list) ? list : [list]).map(v => String(v)));
}

function idSetToMetaData(set: any, destinations: any) {
    const ordered = destinations.map((d: any) => String(d.metaDataId)).filter((id: any) => set.has(id));
    // Preserve any checked ids that aren't in the current destination list.
    for (const id of set) if (!ordered.includes(id)) ordered.push(id);
    return ordered.length ? { int: ordered } : '';
}

/* ---- JSX form helpers --------------------------------------------------------
 * JSX equivalents of core/ui.js field()/select() so the rendered DOM (and CSS
 * classes) match the imperative editors exactly:
 *   field(label, control, hint) -> <div class="field"><label/>{control}{hint}</div>
 *   select(options, value, ...) -> <select>{<option/>...}</select>
 */

function Field({ label, hint, children }: any) {
    const id = React.useId();
        return (
        <div className="field" ref={(host: HTMLElement | null) => {
                const input = host?.querySelector('input,textarea,select');
                if (input && !input.closest('label') && !input.matches('[aria-label],[aria-labelledby]')) {
                    input.setAttribute('aria-labelledby', id);
                }
            }}>
            <label id={id}>{label}</label>
            {children}
            {hint ? <div className="hint">{hint}</div> : null}
        </div>
    );
}

function Select({ options, value, onChange }: any) {
    return (
        <select value={value} onChange={onChange}>
            {options.map((opt: any) => {
                const o = typeof opt === 'object' ? opt : { value: opt, label: String(opt) };
                return <option key={String(o.value)} value={o.value}>{o.label}</option>;
            })}
        </select>
    );
}

// Keep Delete immediately before the selected row's fields in tab order.
// Crossing another row on the way to a toolbar button would select it instead.
function useRowActions({ selected, add, remove, label, disabled = false }: {
    selected: number; add: () => void; remove: () => void; label?: string; disabled?: boolean;
}) {
    // Only deletion renumbers fields and must detach remembered insertion targets.
    const [rowRevision, invalidateRows] = React.useReducer((revision: number) => revision + 1, 0);
    const newButton = React.useRef<HTMLButtonElement>(null);
    const selectedRow = React.useRef<HTMLTableRowElement>(null);
    const pending = React.useRef<'add' | 'remove' | null>(null);
    React.useLayoutEffect(() => {
        if (!pending.current) return;
        const selector = pending.current === 'add' ? 'textarea,input' : 'button';
        pending.current = null;
        (selectedRow.current?.querySelector<HTMLElement>(selector) ?? newButton.current)?.focus();
    });
    const deleteButton = <button type="button" className="btn btn-sm btn-danger" disabled={disabled || selected < 0}
        aria-label={label && `Delete ${label}`} aria-description={selected >= 0 ? `Row ${selected + 1}` : undefined}
        onClick={event => {
            event.stopPropagation(); // A row click must not restore the deleted selection.
            pending.current = 'remove';
            invalidateRows();
            remove();
        }}>Delete</button>;
    const toolbar = <div className="flex gap-2 mb-1.5">
        <button type="button" className="btn btn-sm" ref={newButton} disabled={disabled}
            aria-label={label && `New ${label}`} onClick={() => {
                pending.current = 'add';
                add();
            }}>New</button>
        {selected < 0 && deleteButton}
    </div>;
    return { rowRevision, selectedRow, deleteButton, toolbar };
}

// One Swing table cell is one expression. A computed XML key or a comparison
// can contain newlines of its own, including when the iterator wizard prints it.
function ExpressionTable({ label, value, condition, keep = Boolean, onChange }: {
    label: string; value: unknown; condition?: string;
    keep?: (text: string) => boolean; onChange: (value: WireStrings) => void;
}) {
    // The model owns saved expressions. Keep only the rows omitted from that list as local drafts.
    const draftRows = (rows: string[]) => rows.flatMap((text, index) => keep(text) ? [] : [{ index, text }]);
    const [drafts, setDrafts] = React.useState(() => draftRows(stringListValues(value)));
    const rows = stringListValues(value).filter(keep);
    for (const { index, text } of drafts) rows.splice(index, 0, text);
    const [selected, setSelected] = React.useState(-1);
    const disabled = condition !== undefined && !CONDITION_USES_VALUES.has(condition);
    React.useEffect(() => { setSelected(-1); }, [condition]);
    const change = (next: string[]) => {
        setDrafts(draftRows(next));
        const saved = next.filter(keep);
        onChange(saved.length ? { string: saved } : '');
    };
    const { rowRevision, selectedRow, deleteButton, toolbar } = useRowActions({
        selected: selected < rows.length ? selected : -1, disabled, label: label.toLowerCase(),
        add: () => {
            setSelected(rows.length);
            change([...rows, '']);
        },
        remove: () => {
            change(rows.filter((_, i) => i !== selected));
            setSelected(Math.min(selected, rows.length - 2));
        }
    });
    return <>
        {toolbar}
        <div className="dt-wrap border border-line rounded max-h-[162px]">
            <table className="dt">
                <thead><tr><th className="w-[76px]" scope="col">Action</th><th scope="col">{label}</th></tr></thead>
                <tbody key={rowRevision}>{rows.map((text, i) => (
                    <tr key={i} className={i === selected ? 'selected' : undefined} ref={i === selected ? selectedRow : null}>
                        <td>{i === selected && deleteButton}</td>
                        <td><textarea rows={1} spellCheck={false} disabled={disabled}
                            aria-label={`${label} ${i + 1}`} value={text} onFocus={() => setSelected(i)}
                            onChange={e => change(rows.map((entry, index) => index === i ? e.target.value : entry))} /></td>
                    </tr>
                ))}</tbody>
            </table>
        </div>
    </>;
}

/* A small force-update hook: the editors mutate the shared `element` object in
 * place (matching the imperative plugin), then call the host's onChange(); this
 * tick makes the controlled inputs reflect the mutation immediately. */
function useRerender() {
    const [, force] = React.useReducer((x: any) => x + 1, 0);
    return force;
}

/* Imperative code-editor island: platform.createCodeEditor builds a DOM editor;
 * we mount it once into a ref'd host and let its own onChange write through to
 * `element` + call the host onChange — the same wiring as the original. */
function CodeEditorIsland({ value, minHeight, fill, onChange }: any) {
    const hostRef = React.useRef(null as any);
    const editorRef = React.useRef(null as any);

    React.useEffect(() => {
        const editor = platform.createCodeEditor({
            value: value ?? '',
            minHeight,
            popoutable: true,   // full-screen code view; the transformer editor moves its
            popoutTitle: 'JavaScript',   // Reference/Templates/Trees panel in (oie:code-view)
            onChange
        });
        editorRef.current = editor;
        // In fill mode the editor grows to fill the (flex:1) field instead of
        // sitting at minHeight — minHeight stays as the floor.
        if (fill) { editor.el.style.flex = '1'; editor.el.style.minHeight = '0'; }
        hostRef.current.appendChild(editor.el);
        return () => {
            if (editor.el && editor.el.parentNode) editor.el.parentNode.removeChild(editor.el);
            editorRef.current = null;
        };
        // Mount once per element editor instance (the host remounts this when the
        // selected step/rule changes); the editor owns its value thereafter.
    }, []); // eslint-disable-line react-hooks/exhaustive-deps

    return <div ref={hostRef} style={fill ? { flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' } : undefined} />;
}

/* Shared editors for the script/scriptPath step+rule types. */

function ScriptEditor({ element, onChange }: any) {
    return (
        <Field label="Script">
            <CodeEditorIsland
                value={element.script ?? ''}
                minHeight="260px"
                fill
                onChange={(value: any) => { element.script = value; onChange(); }}
            />
        </Field>
    );
}

function ScriptPathEditor({ element, onChange }: any) {
    const force = useRerender();
    return (
        <Field
            label="Script Path"
            hint="Path to a JavaScript file on the server — its contents are loaded when the channel is deployed"
        >
            <input
                type="text"
                placeholder="/opt/scripts/example.js"
                value={element.scriptPath ?? ''}
                onChange={(e: any) => { element.scriptPath = e.target.value; onChange(); force(); }}
            />
        </Field>
    );
}

/* ---- Iterator (step + rule) ---------------------------------------------------
 * IteratorStep/IteratorRule wrap a polymorphic list of child elements:
 *   properties { target, indexVariable, prefixSubstitutions, children }
 * The children container round-trips through the same shape as a filter or
 * transformer 'elements' map (mirth.elementsToArray / arrayToElements), with
 * '' standing in for an empty list so the server deserializes an empty
 * collection instead of null.
 */

function emptyIteratorProperties(newFilter = false) {
    return { target: '', indexVariable: 'i', prefixSubstitutions: '', children: '',
        ...(newFilter ? { intersectIterations: false, breakEarly: true } : {}) };
}

function makeIteratorEditor(isRule: boolean) {
    const type = isRule ? ElementType.IteratorRule : ElementType.IteratorStep;
    const childNoun = isRule ? 'rule' : 'step';

    function IteratorEditor({ element, onChange, onRenameIteratorIndex }: any) {
        const force = useRerender();
        if (!element.properties || typeof element.properties !== 'object') {
            element.properties = emptyIteratorProperties();
        }
        const props = element.properties;
        const [index, setIndex] = React.useState(() => props.indexVariable ?? 'i');
        const [indexError, setIndexError] = React.useState('');
        const updateName = () => {
            element.name = iteratorName(element, isJavaBlank(props.target) ? '...' : props.target);
            onChange();
            force();
        };

        return (
            <>
                <div className="form-grid">
                    <Field
                        label="Iterate On (target)"
                        hint="E4X XML node list or JavaScript array to iterate over"
                    >
                        <input
                            type="text"
                            placeholder="msg['OBX']"
                            value={props.target ?? ''}
                            onChange={(e: any) => { props.target = e.target.value; updateName(); }}
                        />
                    </Field>
                    <Field label="Index Variable"
                        hint={indexError || 'Press Enter or leave this field to apply the change.'}>
                        <input
                            type="text"
                            value={index}
                            aria-invalid={!!indexError}
                            onChange={e => {
                                setIndex(e.target.value);
                                setIndexError('');
                            }}
                            onBlur={e => {
                                setIndexError(onRenameIteratorIndex(element, e.target.value));
                                force();
                            }}
                            onKeyDown={e => {
                                if (e.key === 'Enter') {
                                    e.preventDefault();
                                    e.currentTarget.blur();
                                }
                            }}
                        />
                    </Field>
                    {isRule && <>
                        <Field label="Accept Message If">
                            <select aria-label="Accept Message If" value={String(props.intersectIterations ?? false)}
                                onChange={e => { props.intersectIterations = e.target.value === 'true'; updateName(); }}>
                                <option value="false">At least one of the iterations returns true</option>
                                <option value="true">All of the iterations return true</option>
                            </select>
                        </Field>
                        <Field label="Break Early">
                            <select aria-label="Break Early" value={String(props.breakEarly ?? false)}
                                onChange={e => { props.breakEarly = e.target.value === 'true'; onChange(); force(); }}>
                                <option value="true">Yes</option>
                                <option value="false">No</option>
                            </select>
                        </Field>
                    </>}
                    <div className="span-2">
                        <Field
                            label="Prefix Substitutions"
                            hint="Dragging a field into a child inserts the index variable after a matching prefix."
                        >
                            <ExpressionTable label="Prefix" value={props.prefixSubstitutions} keep={prefix => !isJavaBlank(prefix)}
                                onChange={value => { props.prefixSubstitutions = value; onChange(); force(); }} />
                        </Field>
                    </div>
                </div>

                {/* Children are managed in the main element list (nested under this
                    Iterator), matching the Swing tree-table — not edited here. */}
                <div className="text-text-faint pt-2.5 px-0 pb-0 text-[10px]">
                    {`Child ${childNoun}s appear nested under this Iterator in the ${childNoun} list. `
                        + `Add a ${childNoun} while a child is selected, or right-click a ${childNoun} and choose "Assign To Iterator".`}
                </div>
            </>
        );
    }

    return {
        label: 'Iterator',
        nameEditable: false,
        create: () => ({
            __type: type,
            name: iteratorName({ __type: type }, '...'), enabled: true,
            ...(isRule ? { operator: 'AND' } : null),
            properties: emptyIteratorProperties(isRule)
        }),
        validate: (el: any) => {
            const p = el.properties || {};
            let m = '';
            if (isBlank(p.target)) m += 'The iteration target expression cannot be blank.\n';
            if (isBlank(p.indexVariable)) m += 'The iteration index variable cannot be blank.\n';
            return m.trim();
        },
        component: IteratorEditor
    };
}

/* ---- per-type editor components ---------------------------------------------- */

function StringReplacementEditor({ element, onChange }: any) {
    const [rows, setRows] = React.useState(() => replacementPairs(element));
    const [selected, setSelected] = React.useState(-1);
    const commit = (next: Replacement[]) => {
        element.replacements = replacementsToWire(next);
        setRows(next);
        onChange();
    };
    const edit = (index: number, side: number, value: string) => {
        const next = rows.map((row: Replacement) => [...row] as Replacement);
        next[index][side] = value;
        commit(next);
    };
    const { rowRevision, selectedRow, deleteButton, toolbar } = useRowActions({
        selected: selected < rows.length ? selected : -1,
        add: () => {
            commit([...rows, ['', '']]);
            setSelected(rows.length);
        },
        remove: () => {
            const next = rows.filter((_: Replacement, i: number) => i !== selected);
            commit(next);
            setSelected(Math.min(selected, next.length - 1));
        }
    });
    return (
        <div className="span-2 mt-2 min-w-0" role="group" aria-label="String Replacement">
            <Field label="String Replacement">
                {toolbar}
                <div className="dt-wrap border border-line rounded max-h-[260px]">
                    <table className="dt w-full table-fixed" aria-label="String replacements">
                        <thead><tr>
                            <th className="w-[76px]" scope="col">Action</th>
                            <th scope="col">Regular Expression</th><th scope="col">Replace With</th>
                        </tr></thead>
                        <tbody key={rowRevision}>
                            {rows.length ? rows.map((row: Replacement, i: number) => (
                                <tr key={i} className={selected === i ? 'selected' : undefined}
                                    ref={selected === i ? selectedRow : null} onClick={() => setSelected(i)}>
                                    <td>{selected === i && deleteButton}</td>
                                    {row.map((value: string, side: number) => (
                                        <td key={side}>
                                            <input type="text" spellCheck={false} aria-label={`${side === 0 ? 'Regular Expression' : 'Replace With'} ${i + 1}`}
                                                value={value} onFocus={() => setSelected(i)}
                                                onChange={(e: any) => edit(i, side, e.target.value)} />
                                        </td>
                                    ))}
                                </tr>
                            )) : <tr><td colSpan={3}><span className="text-text-faint">No replacements — use New</span></td></tr>}
                        </tbody>
                    </table>
                </div>
            </Field>
        </div>
    );
}

function MapperEditor({ element, onChange }: any) {
    const force = useRerender();
    return (
        <div className="form-grid">
            <Field label="Variable">
                <input
                    type="text"
                    value={element.variable ?? ''}
                    onChange={(e: any) => {
                        element.variable = e.target.value;
                        element.name = element.variable;
                        onChange();
                        force();
                    }}
                />
            </Field>
            <Field label="Add to">
                <Select
                    options={SCOPES}
                    value={element.scope || 'CHANNEL'}
                    onChange={(e: any) => { element.scope = e.target.value; onChange(); force(); }}
                />
            </Field>
            <div className="span-2">
                <Field label="Mapping">
                    <input
                        type="text"
                        value={element.mapping ?? ''}
                        onChange={(e: any) => { element.mapping = e.target.value; onChange(); force(); }}
                    />
                </Field>
            </div>
            <div className="span-2 mt-2">
                <Field label="Default Value">
                    <input
                        type="text"
                        value={element.defaultValue ?? ''}
                        onChange={(e: any) => { element.defaultValue = e.target.value; onChange(); force(); }}
                    />
                </Field>
            </div>
            <StringReplacementEditor element={element} onChange={onChange} />
        </div>
    );
}

function MessageBuilderEditor({ element, onChange }: any) {
    const force = useRerender();
    return (
        <div className="form-grid">
            <div className="span-2">
                <Field label="Message Segment">
                    <input
                        data-message-segment
                        type="text"
                        placeholder="tmp['MSH']['MSH.3']['MSH.3.1']"
                        value={element.messageSegment ?? ''}
                        onChange={(e: any) => { element.messageSegment = e.target.value; onChange(); force(); }}
                    />
                </Field>
            </div>
            <div className="span-2">
                <Field label="Mapping">
                    <input
                        type="text"
                        value={element.mapping ?? ''}
                        onChange={(e: any) => { element.mapping = e.target.value; onChange(); force(); }}
                    />
                </Field>
            </div>
            <div className="span-2">
                <Field label="Default Value">
                    <input
                        type="text"
                        value={element.defaultValue ?? ''}
                        onChange={(e: any) => { element.defaultValue = e.target.value; onChange(); force(); }}
                    />
                </Field>
            </div>
            <StringReplacementEditor element={element} onChange={onChange} />
        </div>
    );
}

function XsltEditor({ element, onChange }: any) {
    const force = useRerender();
    return (
        <>
            <div className="form-grid">
                <Field label="Source XML String">
                    <input
                        type="text"
                        placeholder="msg"
                        value={element.sourceXml ?? ''}
                        onChange={(e: any) => { element.sourceXml = e.target.value; onChange(); force(); }}
                    />
                </Field>
                <Field label="Result Variable">
                    <input
                        type="text"
                        value={element.resultVariable ?? ''}
                        onChange={(e: any) => { element.resultVariable = e.target.value; onChange(); force(); }}
                    />
                </Field>
            </div>
            <Field label="XSLT Template">
                <CodeEditorIsland
                    value={element.template ?? ''}
                    minHeight="220px"
                    onChange={(value: any) => { element.template = value; onChange(); }}
                />
            </Field>
        </>
    );
}

/* Destination Set Filter — Swing-parity editor. The channel's destinations are
   threaded in as the `destinations` prop ([{metaDataId, name}, …]) by the
   filter/transformer view; other step editors ignore it, so it's backward
   compatible. metaDataIds is stored as the List<Integer> of CHECKED ids and
   values as a List<String>, in the same wire shape the model loaded with — a
   loaded element keeps its name until a comparison changes. */
let dsfUid = 0;

function DestinationSetFilterEditor({ element, onChange, destinations }: any) {
    const force = useRerender();
    // Per-INSTANCE radio-group name: keying on the element class collides when
    // two Destination Set Filter steps are on screen at once (same class), and
    // colliding names let one step's Condition radios uncheck the other's.
    const uid = React.useMemo(() => ++dsfUid, []);

    const dests = Array.isArray(destinations) ? destinations : [];
    const behavior = element.behavior || 'REMOVE';
    const condition = element.condition || 'EXISTS';
    const checked = checkedIdSet(element.metaDataIds);
    const updateName = () => {
        element.name = comparisonName('Filter destination(s) if', element);
        onChange();
        force();
    };

    const listDisabled = behavior === 'REMOVE_ALL';   // REMOVE_ALL takes no ids

    // ---- destination checkbox list ----
    const setChecked = (next: any) => { element.metaDataIds = idSetToMetaData(next, dests); onChange(); force(); };
    const toggleId = (id: any, on: any) => {
        const next = new Set(checked);
        if (on) next.add(String(id)); else next.delete(String(id));
        setChecked(next);
    };
    const selectAll = () => setChecked(new Set(dests.map(d => String(d.metaDataId))));
    const deselectAll = () => setChecked(new Set());

    return (
        <div className="form-grid">
            <Field label="Behavior">
                <Select
                    options={BEHAVIORS}
                    value={behavior}
                    onChange={(e: any) => { element.behavior = e.target.value; onChange(); force(); }}
                />
            </Field>
            <Field label="Field">
                <input
                    type="text"
                    placeholder="msg['PID']['PID.3']['PID.3.1'].toString()"
                    value={element.field ?? ''}
                    onChange={(e: any) => { element.field = e.target.value; updateName(); }}
                />
            </Field>

            <div className="span-2 mt-2">
                <Field label="Destinations">
                    <div className="flex gap-2 mb-1.5">
                        <button type="button" className="btn btn-sm" disabled={listDisabled} onClick={selectAll}>Select All</button>
                        <button type="button" className="btn btn-sm" disabled={listDisabled} onClick={deselectAll}>Deselect All</button>
                    </div>
                    <div
                        className="dt-wrap border border-line rounded max-h-[162px]"
                        style={listDisabled ? { opacity: 0.5, pointerEvents: 'none' } : undefined}
                    >
                        <table className="dt">
                            <thead>
                                <tr>
                                    <th className="w-[38px]"></th>
                                    <th>Name</th>
                                    <th className="w-[63px]">Id</th>
                                </tr>
                            </thead>
                            <tbody>
                                {dests.length ? dests.map((d: any) => {
                                    const id = String(d.metaDataId);
                                    return (
                                        <tr key={id}>
                                            <td className="text-center">
                                                <input
                                                    type="checkbox"
                                                    checked={checked.has(id)}
                                                    disabled={listDisabled}
                                                    onChange={(e: any) => toggleId(id, e.target.checked)}
                                                />
                                            </td>
                                            <td>{d.name || `Destination ${id}`}</td>
                                            <td className="num">{id}</td>
                                        </tr>
                                    );
                                }) : (
                                    <tr><td colSpan={3}><span className="text-text-faint">No destinations on this channel</span></td></tr>
                                )}
                            </tbody>
                        </table>
                    </div>
                </Field>
            </div>

            <div className="span-2 mt-2">
                <Field label="Condition">
                    <div className="radio-group inline-row">
                        {CONDITIONS.map((opt: any) => (
                            <label className="check" key={opt.value}>
                                <input
                                    type="radio"
                                    name={`dsf-condition-${uid}`}
                                    checked={condition === opt.value}
                                    onChange={() => { element.condition = opt.value; updateName(); }}
                                />
                                {opt.label}
                            </label>
                        ))}
                    </div>
                </Field>
            </div>

            <div className="span-2 mt-2">
                <Field label="Values">
                    <ExpressionTable label="Value" value={element.values} condition={condition}
                        onChange={value => { element.values = value; updateName(); }} />
                </Field>
            </div>
        </div>
    );
}

function RuleBuilderEditor({ element, onChange }: any) {
    const force = useRerender();
    const updateName = () => {
        element.name = comparisonName('Accept message if', element);
        onChange();
        force();
    };
    return (
        <div className="form-grid">
            <Field label="Field">
                <input
                    type="text"
                    placeholder="msg['MSH']['MSH.9']['MSH.9.1'].toString()"
                    value={element.field ?? ''}
                    onChange={(e: any) => { element.field = e.target.value; updateName(); }}
                />
            </Field>
            <Field label="Condition">
                <Select
                    options={CONDITIONS}
                    value={element.condition || 'EXISTS'}
                    onChange={(e: any) => { element.condition = e.target.value; updateName(); }}
                />
            </Field>
            <div className="span-2">
                <Field label="Values">
                    <ExpressionTable label="Value" value={element.values} condition={element.condition || 'EXISTS'}
                        onChange={value => { element.values = value; updateName(); }} />
                </Field>
            </div>
        </div>
    );
}

/* ---- registration ----------------------------------------------------------- */

export function register(platform: Platform) {

    /* ---- transformer steps ---- */

    platform.registerStepType(ElementType.JavaScriptStep, {
        label: 'JavaScript',
        create: () => ({
            __type: ElementType.JavaScriptStep,
            name: '', enabled: true,
            script: '// Write your JavaScript here\n'
        }),
        component: ScriptEditor
    });

    platform.registerStepType(ElementType.Mapper, {
        label: 'Mapper',
        nameEditable: false,
        create: () => ({
            __type: ElementType.Mapper,
            name: '', enabled: true,
            variable: '', mapping: '', defaultValue: '', replacements: '', scope: 'CHANNEL'
        }),
        validate: (el: any) => isBlank(el.variable) ? 'The variable name cannot be blank.' : '',
        component: MapperEditor
    });

    platform.registerStepType(ElementType.MessageBuilder, {
        label: 'Message Builder',
        create: () => ({
            __type: ElementType.MessageBuilder,
            name: '', enabled: true,
            messageSegment: '', mapping: '', defaultValue: '', replacements: ''
        }),
        validate: (el: any) => isBlank(el.messageSegment) ? 'The message segment value cannot be blank.' : '',
        component: MessageBuilderEditor
    });

    platform.registerStepType(ElementType.Xslt, {
        label: 'XSLT Step',
        create: () => ({
            __type: ElementType.Xslt,
            name: '', enabled: true,
            sourceXml: '', resultVariable: '', template: '',
            useCustomFactory: false, customFactory: ''
        }),
        validate: (el: any) => {
            let m = '';
            if (isBlank(el.sourceXml)) m += 'The source XML string cannot be blank.\n';
            if (isBlank(el.resultVariable)) m += 'The result variable cannot be blank.\n';
            return m.trim();
        },
        component: XsltEditor
    });

    platform.registerStepType(ElementType.DestinationSetFilter, {
        label: 'Destination Set Filter',
        nameEditable: false,
        // Only available on the source transformer (DestinationSetFilterPlugin
        // .onlySourceConnector()); destinations/response transformers exclude it.
        onlySource: true,
        create: () => ({
            __type: ElementType.DestinationSetFilter,
            name: '', enabled: true,
            behavior: 'REMOVE', metaDataIds: '', field: '', condition: 'EXISTS', values: ''
        }),
        validate: (el: any) => isBlank(el.field) ? 'The field cannot be blank.' : '',
        component: DestinationSetFilterEditor
    });

    platform.registerStepType(ElementType.ExternalScriptStep, {
        label: 'External Script',
        create: () => ({
            __type: ElementType.ExternalScriptStep,
            name: '', enabled: true,
            scriptPath: ''
        }),
        validate: (el: any) => isBlank(el.scriptPath) ? 'The script path cannot be blank.' : '',
        component: ScriptPathEditor
    });

    platform.registerStepType(ElementType.IteratorStep, makeIteratorEditor(false));

    /* ---- filter rules ---- */

    platform.registerRuleType(ElementType.JavaScriptRule, {
        label: 'JavaScript',
        create: () => ({
            __type: ElementType.JavaScriptRule,
            name: '', enabled: true, operator: 'AND',
            script: '// Return true to accept the message, false to filter it\nreturn true;'
        }),
        component: ScriptEditor
    });

    platform.registerRuleType(ElementType.RuleBuilder, {
        label: 'Rule Builder',
        nameEditable: false,
        create: () => ({
            __type: ElementType.RuleBuilder,
            name: '', enabled: true, operator: 'AND',
            field: '', condition: 'EXISTS', values: ''
        }),
        validate: (el: any) => isBlank(el.field) ? 'The field cannot be blank.' : '',
        component: RuleBuilderEditor
    });

    platform.registerRuleType(ElementType.ExternalScriptRule, {
        label: 'External Script',
        create: () => ({
            __type: ElementType.ExternalScriptRule,
            name: '', enabled: true, operator: 'AND',
            scriptPath: ''
        }),
        validate: (el: any) => isBlank(el.scriptPath) ? 'The script path cannot be blank.' : '',
        component: ScriptPathEditor
    });

    platform.registerRuleType(ElementType.IteratorRule, makeIteratorEditor(true));
}
