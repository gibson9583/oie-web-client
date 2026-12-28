import assert from 'node:assert/strict';

export type Model = Record<string, any>;
export type BulkParts = {
    libraries: { list: { codeTemplateLibrary: Model[] } };
    updatedCodeTemplates: { list: { codeTemplate: Model[] } };
    removedLibraryIds: { set: { string: string[] } };
    removedCodeTemplateIds: { set: { string: string[] } };
};
export type Write = { override: string | null; parts: BulkParts };

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value));
const list = <T>(value: T | T[] | undefined | null): T[] => value == null ? [] : Array.isArray(value) ? value : [value];
export const members = (library: Model): Model[] => list(library.codeTemplates?.codeTemplate);
export const memberIds = (library: Model) => members(library).map(template => template.id).sort();
export const channelIds = (value: any): string[] => list<string>(value?.string).sort();

export function template(id: string, name: string, code = `function ${id.replace(/-/g, '_')}() { return 'original'; }`): Model {
    return {
        '@version': '4.6.0', id, name, revision: 3,
        contextSet: { delegate: { contextType: ['SOURCE_FILTER_TRANSFORMER'] } },
        properties: {
            '@class': 'com.mirth.connect.model.codetemplates.BasicCodeTemplateProperties',
            '@version': '4.6.0', type: 'FUNCTION', code
        }
    };
}

export function library(id: string, name: string, templates: Model[] = []): Model {
    return {
        '@version': '4.6.0', id, name, revision: 4, description: `${name} description`,
        includeNewChannels: false, enabledChannelIds: '', disabledChannelIds: '',
        codeTemplates: { codeTemplate: templates }
    };
}

export const alpha = () => library('lib-a', 'Alpha Library', [template('tpl-a', 'Alpha Function')]);
export const beta = () => library('lib-b', 'Beta Library', [template('tpl-b', 'Beta Function')]);
export const gamma = () => library('lib-c', 'Gamma Library', [template('tpl-c', 'Gamma Function')]);

function escapeXml(value: unknown): string {
    return String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export function xmlElement(tag: string, value: any): string {
    if (Array.isArray(value)) return value.map(item => xmlElement(tag, item)).join('');
    if (value == null) return `<${tag}/>`;
    if (typeof value !== 'object') return `<${tag}>${escapeXml(value)}</${tag}>`;
    const attributes = Object.entries(value).filter(([key]) => key.startsWith('@'))
        .map(([key, child]) => ` ${key.slice(1)}="${escapeXml(child)}"`).join('');
    const content = Object.entries(value).filter(([key]) => !key.startsWith('@'))
        .map(([key, child]) => xmlElement(key, child)).join('');
    return `<${tag}${attributes}>${content}</${tag}>`;
}

export function libraryXml(libraries: Model[]): string {
    return `<list>${libraries.map(value => xmlElement('codeTemplateLibrary', value)).join('')}</list>`;
}

export function assertAttributesFirst(value: any): void {
    if (!value || typeof value !== 'object') return;
    if (Array.isArray(value)) return value.forEach(assertAttributesFirst);
    let hasContent = false;
    for (const [key, child] of Object.entries(value)) {
        if (key.startsWith('@')) assert(!hasContent, `${key} must precede XML element content`);
        else hasContent = true;
        assertAttributesFirst(child);
    }
}

export function assertAdditiveWrite(write: Write): void {
    assert.equal(write.override, 'false');
    assert.deepEqual(write.parts.removedLibraryIds, { set: { string: [] } });
    assert.deepEqual(write.parts.removedCodeTemplateIds, { set: { string: [] } });
    for (const value of write.parts.libraries.list.codeTemplateLibrary) assert.equal(value['@version'], '4.6.0');
    for (const value of write.parts.updatedCodeTemplates.list.codeTemplate) {
        assert.equal(value['@version'], '4.6.0');
        assert.equal(value.properties['@version'], '4.6.0');
        assert.equal(value.properties['@class'], 'com.mirth.connect.model.codetemplates.BasicCodeTemplateProperties');
    }
}

/** Model the engine's whole-list replacement, so a missing library is truly lost
 * in the mock and cannot be hidden by a static successful GET fixture. */
export function libraryEngine<T>(initial: Model[], parseBulk: (request: T) => Promise<Write>) {
    const state = {
        libraries: clone(initial), writes: [] as Write[], reads: 0,
        failReads: false, result: undefined as Model | ((write: Write) => Model) | undefined
    };
    const storedTemplates = new Map(initial.flatMap(members).map(value => [value.id, clone(value)]));
    const fixtures = {
        'GET /server/version': '4.6.0',
        'GET /codeTemplateLibraries': () => {
            state.reads++;
            if (state.failReads) return { __status: 503, body: { message: 'Library read unavailable' } };
            // Tests can model a concurrent administrator adding complete
            // libraries between the rendered snapshot and the import read.
            for (const value of state.libraries.flatMap(members)) {
                if (value.properties) storedTemplates.set(value.id, clone(value));
            }
            return { list: { codeTemplateLibrary: clone(state.libraries) } };
        },
        'POST /codeTemplateLibraries/_bulkUpdate': async (request: T) => {
            const write = await parseBulk(request);
            state.writes.push(write);
            const result = typeof state.result === 'function' ? state.result(write)
                : state.result ?? { overrideNeeded: false, librariesSuccess: true, codeTemplateResults: {} };
            if (result.overrideNeeded || result.librariesSuccess === false) {
                return { codeTemplateLibrarySaveResult: clone(result) };
            }
            for (const updated of write.parts.updatedCodeTemplates.list.codeTemplate) {
                if (result.codeTemplateResults?.[updated.id]?.success !== false) {
                    storedTemplates.set(updated.id, clone(updated));
                }
            }
            for (const id of write.parts.removedCodeTemplateIds.set.string) storedTemplates.delete(id);
            // This deliberately does not merge the request with existing libraries:
            // the production engine drops every omitted library.
            state.libraries = write.parts.libraries.list.codeTemplateLibrary.map(value => ({
                ...clone(value),
                // The engine's full-template GET omits references whose template
                // failed to save; it does not return a visible skeleton entry.
                codeTemplates: { codeTemplate: members(value).filter(ref => storedTemplates.has(ref.id))
                    .map(ref => clone(storedTemplates.get(ref.id)!)) }
            }));
            return { codeTemplateLibrarySaveResult: clone(result) };
        }
    };
    return { fixtures, state };
}
