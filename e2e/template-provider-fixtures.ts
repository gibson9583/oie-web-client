export type Model = Record<string, any>;
const BASIC_CLASS = 'com.mirth.connect.model.codetemplates.BasicCodeTemplateProperties';
const CUSTOM_CLASS = 'com.example.templates.SampleCodeTemplateProperties';
export const SOURCE = 'command invoke(value)\n    emit value\n';
export const EDITED = 'command invoke(value)\n    emit "001" + value\n';
export const clone = <T>(value: T): T => structuredClone(value);
const array = <T>(value: T | T[] | undefined): T[] => value === undefined ? [] : Array.isArray(value) ? value : [value];

// A synthetic plugin stores opaque source and settings outside the host model.
// Its non-JavaScript source must survive editing, switching, and serialization
// without leaking into JavaScript validation or completion services.
export function sampleProperties() {
    return { '@class': CUSTOM_CLASS, '@version': '4.6.0', type: 'FUNCTION', functionName: 'sample_function',
        customSource: SOURCE, profileId: '232030e4-aa0d-39fc-a889-fed1318ef412',
        profileName: 'Sample execution profile', timeoutMillis: 30000,
        contextInputs: { string: ['message.encodedData'] }, contractVersion: 1 };
}
export function template(id: string, name: string, properties: Model): Model {
    return { '@version': '4.6.0', id, name, revision: 3,
        contextSet: { delegate: { contextType: ['SOURCE_FILTER_TRANSFORMER'] } }, properties };
}
export function fixtures(): Model[] {
    return [{ '@version': '4.6.0', id: 'library', name: 'Shared Functions', revision: 4, description: 'Original description',
        includeNewChannels: false, enabledChannelIds: '', disabledChannelIds: '',
        codeTemplates: { codeTemplate: [
            template('sample-1', 'Sample Helper', sampleProperties()),
            template('js-1', 'JavaScript Helper', { '@class': BASIC_CLASS, '@version': '4.6.0', type: 'FUNCTION', code: 'function js_helper() { return "original"; }' })
        ] } }];
}

export const pluginSource = `
export function register(platform) {
    const React = platform.React;
    platform.registerCodeTemplateType('sample-function-test', {
        label: 'Sample Function', propertiesClass: ${JSON.stringify(CUSTOM_CLASS)},
        contexts: ['SOURCE_FILTER_TRANSFORMER', 'DESTINATION_FILTER_TRANSFORMER', 'DESTINATION_RESPONSE_TRANSFORMER'],
        create: ({version}) => ({ ...${JSON.stringify(sampleProperties())}, '@version': version }),
        component: ({ properties, onChange, readOnly }) => React.createElement('div', {className:'flex flex-col flex-1'},
            React.createElement('label', null, 'Function name', React.createElement('input', {
                'aria-label': 'Sample function name', value: properties.functionName, readOnly,
                onChange: event => { if (!readOnly) { properties.functionName = event.target.value; onChange(); } }
            })),
            React.createElement('label', null, 'Sample source', React.createElement('textarea', {
                'aria-label': 'Sample source', value: properties.customSource, readOnly, rows: 12,
                onChange: event => { if (!readOnly) { properties.customSource = event.target.value; onChange(); } }
            }))
        ),
        validateSave: ({properties}) => /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(properties.functionName) ? null : 'Enter a valid function name',
        getCompletionCode: ({properties}) => /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(properties.functionName)
            ? 'function ' + properties.functionName + '(value) {}' : null,
        validate: async ({properties}) => {
            window.__templateValidationStarted = (window.__templateValidationStarted || 0) + 1;
            window.__templateValidationSnapshot = properties;
            window.__templateValidationSettled = false;
            const result = await new Promise(resolve => { window.__finishTemplateValidation = resolve; });
            window.__templateValidationSettled = true;
            return result;
        }
    });
    window.__templateProviderReady = true;
}`;


export function templateEngine(libraries: Model[], enabled: boolean, read: (request: any) => Promise<Model>) {
    const state = { libraries, writes: [] as Model[], jsValidations: 0 };
    const stored = new Map(state.libraries.flatMap(lib => lib.codeTemplates.codeTemplate).map((tpl: Model) => [tpl.id, clone(tpl)]));
    const routes = {
        'GET /webplugins': enabled ? ['template-test'] : [],
        'GET /webplugins/template-test/plugin.json': {
            id: 'template-test', name: 'Code Template Contract Test', version: '1.0.0', oie: { apiMin: '4.10' }, client: { entry: 'web/plugin.js' }
        },
        'GET /codeTemplateLibraries': () => ({ list: { codeTemplateLibrary: clone(state.libraries) } }),
        'POST /javascript/_validate': () => { state.jsValidations++; return { error: null }; },
        'POST /codeTemplateLibraries/_bulkUpdate': async (request: any) => {
            const payload = await read(request);
            state.writes.push(payload);
            const results: Model = {};
            for (const updated of array<Model>(payload.updatedCodeTemplates.list.codeTemplate)) {
                const saved: Model = { ...clone(updated), revision: updated.revision + 1 };
                stored.set(saved.id, saved);
                results[saved.id] = { success: true, newRevision: saved.revision };
            }
            state.libraries = array<Model>(payload.libraries.list.codeTemplateLibrary).map(library => ({ ...clone(library),
                codeTemplates: { codeTemplate: array<Model>(library.codeTemplates?.codeTemplate).map(ref => clone(stored.get(ref.id))) }
            }));
            return { codeTemplateLibrarySaveResult: { librariesSuccess: true, overrideNeeded: false, codeTemplateResults: results } };
        }
    };
    return { state, routes };
}
