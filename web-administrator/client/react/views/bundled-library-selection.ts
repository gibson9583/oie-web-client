import { h, modal, icon } from '@oie/web-ui';
import api, { uuid } from '@oie/web-api';
import { optionYesNo } from '../channel-dialogs.js';
import { prepareLibraryImport, validateImported } from './code-template-import.js';

type Model = Record<string, any>;
type Row = {
    model: Model; id: string; key: string; name: string; selected: boolean; overwrite: boolean;
    match?: Model; owner?: Model; parent?: Row;
};

const templates = (library: Model) => api.asList(library.codeTemplates, 'codeTemplate') as Model[];
function canOverwrite(row: Row) {
    if (!row.match || !row.parent) return !!row.match;
    // An existing template can only be replaced in its current library.
    // Deselecting the parent keeps that library; importing it as a copy does not.
    return row.owner?.id === row.parent.id && (!row.parent.selected || row.parent.overwrite);
}

// CodeTemplateImportDialog shows full definitions only. Selection is independent
// for a library and each child, with both enabled initially and overwrite off.
function selectionRows(current: Model[], imported: Model[], ids: Map<string, string>) {
    const libraries = new Map(current.map(lib => [lib.id, lib]));
    const owners = new Map(current.flatMap(lib => templates(lib).map(template => [template.id, lib] as const)));
    const rows: Row[] = [];
    function add(model: Model, index: number, parent?: Row) {
        const key = JSON.stringify(['bundled', parent?.key, model.id || index]);
        // Use the position in the original file, before selection filters out
        // any rows. A retry after a partial save must surface its existing ID.
        const newKey = key + ':new';
        if (!model.id && !ids.has(newKey)) ids.set(newKey, uuid());
        const previousCopy = ids.get(key);
        const id = previousCopy && (parent ? owners : libraries).has(previousCopy) ? previousCopy : model.id || ids.get(newKey)!;
        const owner = parent ? owners.get(id) : undefined;
        const match = parent ? owner && templates(owner).find(template => template.id === id) : libraries.get(id);
        const row: Row = { model, id, key, name: String(model.name ?? ''), selected: true, overwrite: false, parent, match, owner };
        rows.push(row);
        return row;
    }
    for (const [index, library] of imported.entries()) {
        const row = add(library, index);
        for (const [position, template] of templates(library).entries()) {
            if (template.properties && typeof template.properties === 'object') add(template, position, row);
        }
    }
    return rows;
}

function conflicts(rows: Row[], current: Model[]) {
    // Swing compares against the names that will remain after all selected
    // overwrites, including other rows the operator renamed in this dialog.
    const effectiveNames = new Map<string, Map<string, string>>();
    function add(scope: string, id: string, name: string) {
        if (!effectiveNames.has(scope)) effectiveNames.set(scope, new Map());
        effectiveNames.get(scope)!.set(id, name.toLowerCase());
    }
    for (const lib of current) {
        add('', lib.id, String(lib.name ?? ''));
        for (const template of templates(lib)) add(lib.id, template.id, String(template.name ?? ''));
    }
    const identity = (row: Row) => row.match && !row.overwrite ? 'copy:' + row.key : row.id;
    const scope = (row: Row) => row.parent ? (row.parent.selected ? identity(row.parent) : row.parent.id) : '';
    for (const row of rows) if (row.selected) add(scope(row), identity(row), row.name.trim());
    return rows.map(row => {
        let error = '', warning = '';
        if (row.selected) {
            const name = row.name.trim();
            const kind = row.parent ? 'code template' : 'library';
            const occupied = effectiveNames.get(scope(row));
            if (!name || [...(occupied || [])].some(([id, other]) => id !== identity(row) && name.toLowerCase() === other)) {
                error = String(row.match?.name ?? '').toLowerCase() === name.toLowerCase() && !row.overwrite
                    ? 'The selected ' + kind + ' already exists. Edit its name, or select overwrite.'
                    : 'Another ' + kind + ' (with a different ID) is already using the name "' + name + '". Please enter a new name.';
            } else if (row.parent && !row.parent.selected && !(canOverwrite(row) && row.overwrite)) {
                error = 'The parent library "' + row.parent.name + '" does not currently exist, so it must be imported in order to import the selected code template.';
            }
            if (row.parent && row.match) warning = 'The selected code template already exists in library "' + row.owner!.name + '".';
        }
        return { error, warning };
    });
}

async function selectRows(rows: Row[], current: Model[], assertSession: () => void): Promise<boolean> {
    let active = -1;
    const confirmSkip = () => {
        assertSession();
        return optionYesNo('Select an Option', 'Are you sure you wish to continue without importing any code templates / libraries?');
    };
    for (;;) {
        assertSession();
        const action = await new Promise<'import' | 'skip' | 'dismiss'>((resolve, reject) => {
            const errors = h('div', { class: 'mt-2 text-err', role: 'status' });
            const warnings = h('div', { class: 'mt-2 text-warn', role: 'status' });
            const submit = h('button.btn.btn-primary', { type: 'button', onClick: () => finish('import') }, 'Import') as HTMLButtonElement;
            const controls = rows.map((row, index) => {
                const label = String(row.model.name || row.id);
                const selected = h('input', { type: 'checkbox', 'aria-label': 'Select ' + label }) as HTMLInputElement;
                const name = h('input', { type: 'text', value: row.name, 'aria-label': 'Name for ' + label,
                    class: 'w-full min-w-28' }) as HTMLInputElement;
                const overwrite = h('input', { type: 'checkbox', 'aria-label': 'Overwrite ' + label }) as HTMLInputElement;
                const status = h('td');
                selected.onchange = () => { row.selected = selected.checked; update(); };
                overwrite.onchange = () => { row.overwrite = overwrite.checked; update(); };
                name.oninput = () => { row.name = name.value; update(); };
                // Swing commits trimmed, non-blank names. Reject an empty edit.
                let original = row.name;
                name.onfocus = () => { original = row.name; };
                name.onblur = () => {
                    const changed = name.value.trim();
                    row.name = changed && !rows.some(other => other !== row && other.name === changed) ? changed : original;
                    name.value = row.name;
                    update();
                };
                const focus = () => {
                    if (active === index) return;
                    active = index;
                    showMessages(conflicts(rows, current));
                };
                // An early focus event can resize a centered dialog between pointer down and up.
                const tr = h('tr', { onKeyup: focus, onClick: focus },
                    h('td', selected), h('td', { class: row.parent ? 'pl-5' : '' }, name),
                    h('td', overwrite), status, h('td', row.id));
                return { tr, selected, name, overwrite, status };
            });
            function update() {
                for (const row of rows) if (!canOverwrite(row)) row.overwrite = false;
                const results = conflicts(rows, current);
                for (const [index, row] of rows.entries()) {
                    const control = controls[index];
                    control.selected.checked = row.selected;
                    control.name.disabled = !row.selected;
                    control.overwrite.hidden = !canOverwrite(row);
                    control.overwrite.disabled = !row.selected || control.overwrite.hidden;
                    control.overwrite.checked = row.overwrite;
                    const severity = results[index].error ? 'Error' : results[index].warning ? 'Warning' : '';
                    control.status.textContent = '';
                    if (severity) control.status.append(h('span', { role: 'img', 'aria-label': severity, title: results[index].error || results[index].warning },
                        icon(severity === 'Error' ? 'x' : 'warning')));
                }
                submit.disabled = results.some(item => item.error) || !rows.some(row => row.selected);
                showMessages(results);
            }
            // Selecting a row only changes its diagnostic. A checkbox's click bubbles
            // before its change event commits the new value to the row model.
            function showMessages(results: ReturnType<typeof conflicts>) {
                const hasErrors = results.some(item => item.error);
                const hasWarnings = results.some(item => item.warning);
                errors.textContent = active >= 0 ? results[active].error : hasErrors
                    ? 'One or more libraries / code templates have name conflicts. Edit their names, or select overwrite.' : '';
                warnings.textContent = active >= 0 ? results[active].warning : !hasErrors && hasWarnings
                    ? 'One or more libraries / code templates have warnings.' : '';
            }
            function bulk(label: 'Select' | 'Overwrite', value: boolean) {
                const text = value ? 'All' : 'None';
                return h('button', { type: 'button', class: 'underline', 'aria-label': label + ' ' + text, onClick: () => {
                    for (const row of rows) {
                        if (label === 'Select') row.selected = value;
                        else if (canOverwrite(row)) row.overwrite = value;
                    }
                    active = -1;
                    update();
                } }, text);
            }
            const group = (label: 'Select' | 'Overwrite') => h('div', label + ': ', bulk(label, true), ' | ', bulk(label, false));
            const table = h('table', { class: 'w-full text-left' },
                h('thead', h('tr', ['', 'Name', 'Overwrite', 'Conflicts', 'Id'].map(title => h('th', { scope: 'col' }, title)))),
                h('tbody', controls.map(control => control.tr)));
            const body = h('div', h('div', { class: 'flex justify-between mb-2' }, group('Select'), group('Overwrite')),
                h('div', { class: 'max-h-80 overflow-auto border border-line' }, table),
                h('div', { class: 'h-20 overflow-auto' }, errors, warnings),
                h('div.modal-foot', submit, h('button.btn', { type: 'button', onClick: () => finish('skip') }, 'Cancel')));
            update();
            const dialog = modal({ title: 'Import Code Templates / Libraries', size: 'wide', body, onClose: () => resolve('dismiss') });
            let confirming = false;
            async function finish(choice: 'import' | 'skip') {
                if (confirming) return;
                confirming = true;
                try {
                    assertSession();
                    if (choice === 'skip' && !await confirmSkip()) return;
                    if (choice === 'import' && rows.some(row => row.selected && row.parent && row.match) &&
                        !await optionYesNo('Select an Option', 'Some selected rows have warnings. Are you sure you wish to continue?')) return;
                    assertSession();
                    resolve(choice);
                    dialog.close();
                } catch (error) {
                    reject(error);
                    dialog.close();
                } finally { confirming = false; }
            }
        });
        assertSession();
        if (action !== 'dismiss') return action === 'import';
        if (await confirmSkip()) return false;
    }
}

export async function prepareBundledLibraryImport(current: Model[], imported: Model[], version: string, ids: Map<string, string>, assertSession: () => void) {
    validateImported(imported);
    const rows = selectionRows(current, imported, ids);
    if (!await selectRows(rows, current, assertSession)) return null;
    assertSession();
    const occupied = new Set(current.flatMap(lib => [lib.id, ...templates(lib).map(template => template.id)]));
    function target(row: Row, overwrite: boolean) {
        if (!row.match || overwrite) return row.id;
        let id = ids.get(row.key);
        if (!id || occupied.has(id)) {
            do { id = uuid(); } while (occupied.has(id));
            ids.set(row.key, id);
        }
        occupied.add(id);
        return id;
    }
    const selected: Model[] = [];
    for (const lib of rows.filter(row => !row.parent)) {
        const children = rows.filter(row => row.parent === lib && row.selected);
        if (!lib.selected && !children.length) continue;
        const id = lib.selected ? target(lib, lib.overwrite) : lib.id;
        const model = lib.selected ? { ...lib.model, name: lib.name.trim() } : lib.match!;
        const selectedTemplates = children.map(row => ({ ...row.model, name: row.name.trim(),
            id: target(row, row.overwrite && row.owner?.id === id) }));
        selected.push({ ...model, id, codeTemplates: { codeTemplate: selectedTemplates } });
    }
    // Conflict decisions and names already refer to the same full snapshot used
    // by the selection table. Keep the shared revision, reference and XML rules.
    return prepareLibraryImport(current, selected, version, {
        resolveConflict: async () => 'overwrite',
        rename: async () => { throw new Error('The selected import names conflict. Review the libraries and import again.'); },
        newId: uuid
    }, true);
}
