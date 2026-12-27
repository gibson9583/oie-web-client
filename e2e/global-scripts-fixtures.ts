import { DEFAULT_FIXTURES } from './fixtures.js';

export const SCRIPT_KEYS = ['Deploy', 'Undeploy', 'Preprocessor', 'Postprocessor'];
export const xmlScripts = (values: Record<string, string>) => '<map>' + Object.entries(values).map(([key, value]) =>
    `<entry><string>${key}</string><string>${value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')}</string></entry>`).join('') + '</map>';
export const DEFAULT_SCRIPTS_XML = xmlScripts(Object.fromEntries(DEFAULT_FIXTURES['GET /server/globalScripts'].map.entry.map(entry => entry.string)));
