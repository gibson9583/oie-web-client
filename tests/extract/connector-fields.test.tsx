// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { fireEvent, isInaccessible, render } from '@testing-library/react';
import { platform } from '@oie/web-shell';
import { register as database } from '../../web-administrator/plugins/connector-database/web/plugin.js';
import { register as dicom } from '../../web-administrator/plugins/connector-dicom/web/plugin.js';
import { register as doc } from '../../web-administrator/plugins/connector-document/web/plugin.js';
import { register as file } from '../../web-administrator/plugins/connector-file/web/plugin.js';
import { register as http } from '../../web-administrator/plugins/connector-http/web/plugin.js';
import { register as jms } from '../../web-administrator/plugins/connector-jms/web/plugin.js';
import { register as smtp } from '../../web-administrator/plugins/connector-smtp/web/plugin.js';
import { register as tcp } from '../../web-administrator/plugins/connector-tcp/web/plugin.js';
import { register as ws } from '../../web-administrator/plugins/connector-ws/web/plugin.js';
import { ConnectorMappingProvider } from '../../web-administrator/client/connectors/react-forms.js';
import { PluginSlot } from '../../web-administrator/client/react/plugin-slot.js';
import { loadChannelForEdit, saveChannelModel } from '../../web-administrator/client/core/channel-save.js';
import * as monaco from '../../web-administrator/client/core/monaco.js';
import { CASES, fixtureDestinations, makeChannel } from '../../e2e/connector-fixtures.js';
import { installEngine, type EngineRequest } from '../engine.js';

beforeEach(() => {
    vi.spyOn(monaco, 'ensureMonaco').mockResolvedValue(null);
    for (const register of [database, dicom, doc, file, http, jms, smtp, tcp, ws]) register(platform);
});

afterEach(() => { platform.connectorPanels().clear(); });

async function setup(c: typeof CASES[number]) {
    const source = c.mode === 'SOURCE';
    const id = 'panel';
    let saved = makeChannel(id, {
        [source ? 'source' : 'destination']: { transportName: c.name, properties: c.properties() }
    });
    const writes: any[] = [];
    await installEngine({
        'GET /channels/panel': () => ({ channel: saved }),
        'PUT /channels/panel': (req: EngineRequest) => {
            saved = req.postDataJSON().channel;
            writes.push(saved);
            return true;
        }
    });
    const pick = (channel: any) => source ? channel.sourceConnector : fixtureDestinations(channel)[0];
    const mount = async () => {
        const channel = await loadChannelForEdit(id);
        const connector = pick(channel);
        const def = platform.connectorPanel(connector.transportName, c.mode);
        const onChange = vi.fn();
        const { container, unmount } = render(
            <ConnectorMappingProvider channel={channel} connector={connector}>
                <PluginSlot def={def} ctx={{ properties: connector.properties, connector, channel, platform, onChange }} />
            </ConnectorMappingProvider>
        );
        const field = (key: string) => container.querySelector<HTMLInputElement>(`[data-fkey="${key}"]`)!;
        const save = async () => {
            expect(onChange).toHaveBeenCalled();
            expect(await saveChannelModel(channel, { confirmConflict: async () => false })).toBe(true);
            expect(writes).toHaveLength(1);
            return pick(writes[0]).properties;
        };
        return { field, save, unmount };
    };
    return mount;
}

// The nested TCP port and File Writer retain native edit round-trips too.
for (const c of CASES.filter(c => c.edit)) {
    test(`${c.name} (${c.mode}) round-trips an edited panel field`, async () => {
        const mount = await setup(c);
        const { field, save } = await mount();
        const { key, value } = c.edit!;
        const input = field(key);
        // fireEvent can change a field even when a user cannot edit it.
        expect(isInaccessible(input)).toBe(false);
        expect(input.closest('[inert], [aria-disabled="true"]')).toBeNull();
        expect(input.matches(':disabled')).toBe(false);
        expect(input.readOnly).toBe(false);
        fireEvent.change(input, { target: { value } });
        const expected: any = c.properties();
        const path = key.split('.');
        const leaf = path.pop()!;
        path.reduce((object, part) => object[part], expected)[leaf] = value;
        expect(await save()).toEqual(expected);
    });
}

for (const [w, h] of [['8.5d', '11f'], ['+85e-1F', '1.1e+1d'], ['.85e1', '11.'], [' 8.5D ', ' 11D ']]) {
    test(`Document Writer recognizes Java decimal dimensions without changing saved text: ${JSON.stringify(w)}`, async () => {
        const mount = await setup(CASES.find(c => c.name === 'Document Writer')!);
        const { field, save, unmount } = await mount();
        const preset = () => field('pageWidth').parentElement!.querySelectorAll('select')[1].value;
        fireEvent.input(field('pageWidth'), { target: { value: '${SavedValue}' } });
        expect(preset()).toBe('CUSTOM');
        fireEvent.input(field('pageWidth'), { target: { value: w } });
        fireEvent.input(field('pageHeight'), { target: { value: h } });
        expect(preset()).toBe('Letter');
        expect(await save()).toMatchObject({ pageWidth: w, pageHeight: h, pageUnit: 'INCHES' });
        unmount();
        const reloaded = await mount();
        expect(reloaded.field('pageWidth').value).toBe(w);
        expect(reloaded.field('pageHeight').value).toBe(h);
        expect(reloaded.field('pageWidth').parentElement!.querySelectorAll('select')[1].value).toBe('Letter');
    });
}
