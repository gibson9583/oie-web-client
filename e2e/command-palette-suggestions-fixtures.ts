import { DEFAULT_FIXTURES } from './fixtures.js';
import { makeChannel } from './connector-fixtures.js';

const baseLibrary = DEFAULT_FIXTURES['GET /codeTemplateLibraries'].list.codeTemplateLibrary[0];
export const baseTemplate = baseLibrary.codeTemplates.codeTemplate[0];
export const library = (id: string, name: string, extra: Record<string, any> = {}) => ({
    ...baseLibrary, id, name, enabledChannelIds: { string: 'c-started' },
    codeTemplates: { codeTemplate: [{ ...baseTemplate, id: id + '-template', name: name + ' Helper' }] },
    ...extra,
});
export const explicit = library('explicit', 'Explicit Library');
export const defaultLibrary = library('default', 'Default Library', { includeNewChannels: true, enabledChannelIds: '' });
const excluded = library('excluded', 'Excluded Library', {
    includeNewChannels: true, enabledChannelIds: '', disabledChannelIds: { string: 'c-started' },
});
const unrelated = library('unrelated', 'Unrelated Library', { enabledChannelIds: { string: 'c-stopped' } });
export const catalog = (...libraries: any[]) => ({ list: { codeTemplateLibrary: libraries } });
export const channelNames = { map: { entry: [
    { string: ['c-started', 'Demo Started'] }, { string: ['c-stopped', 'Demo Stopped'] },
] } };
export const fixtures = {
    'GET /channels/idsAndNames': channelNames,
    'GET /channels/c-started': { channel: { ...makeChannel('c-started'), name: 'Demo Started' } },
    'GET /channels/c-stopped': { channel: { ...makeChannel('c-stopped'), name: 'Demo Stopped' } },
    'GET /codeTemplateLibraries': catalog(explicit, defaultLibrary, excluded, unrelated),
};
