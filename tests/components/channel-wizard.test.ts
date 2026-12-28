// @vitest-environment jsdom
import { describe, expect, test } from 'vitest';
import { isInaccessible, screen, within } from '@testing-library/react';
import { mountApp } from './app.jsx';
import { change, click, modal, plugins, press, route, shown, tab, visibleField } from './channel-controls.js';

const extensions = plugins('connector-vm', 'connector-http', 'transformer-steps', 'datatype-hl7v2', 'datatype-raw', 'datatype-xml');

async function wizard(name: string, advances = 0, fixtures: Record<string, unknown> = {}) {
    await mountApp('/channels/new/guided', { fixtures, plugins: extensions });
    change(await visibleField('.view-body input'), name);
    for (let i = 0; i < advances; i++) await click('Next');
}

describe('channel wizard', () => {
    test('New Channel chooser offers classic and wizard, and routes to it', async () => {
        await mountApp('/channels');
        await screen.findByText('Demo Started');

        await click('New Channel');
        await shown('Wizard');
        await shown('Classic editor');

        await press(await shown('Wizard'));
        await route(/\/channels\/new\/guided/);
        await shown('Basics');
    });

    test('surfaces failures loading dependency choices instead of showing empty pickers', async () => {
        const fixtures = {
            'GET /server/channelDependencies': { __status: 500, body: { error: 'dependency service unavailable' } }
        };
        await wizard('Dependency Error', 1, fixtures);
        expect((await modal('Error')).textContent).toContain('dependency service unavailable');
        expect(screen.queryByText('No code template libraries on this engine.')).toBeNull();
    });

    test('lets you jump back to any visited step via the stepper', async () => {
        await wizard('Nav Channel', 3);
        await shown(/Connector type/);

        await click('Basics');
        expect((await visibleField('.view-body input')).value).toBe('Nav Channel');
        await click('Source');
        await shown(/Connector type/);
    });

    test('dependencies step has all three tabs, and a Classic-editor switch is offered', async () => {
        await wizard('Deps Channel', 1);
        await screen.findByRole('button', { name: 'Classic editor' });
        await screen.findByRole('tab', { name: 'Code Template Libraries' });
        await screen.findByRole('tab', { name: 'Library Resources' });
        await screen.findByRole('tab', { name: 'Deploy/Start Dependencies' });
    });

    test('channel options expose the attachment handler and tags', async () => {
        await wizard('Opt Channel', 2);

        await shown('Tags');

        await shown('Attachment handler');

        change(await visibleField('select:has(option[value="DICOM"])'), 'Regex');
        await screen.findByRole('button', { name: /Add pattern/ });
    });

    test('deploy dependencies use a filterable modal picker', async () => {
        const fixtures = {
            'GET /channels/idsAndNames': { map: { entry: [
                { string: ['id-a', 'Alpha Channel'] },
                { string: ['id-b', 'Beta Channel'] },
            ] } },
        };
        await wizard('Dep Picker', 1, fixtures);
        await tab('Deploy/Start Dependencies');
        await click(/Add channel/);

        const picker = await screen.findByRole('dialog');
        change(within(picker).getByPlaceholderText('Filter…'), 'Beta');
        expect(within(picker).queryByText('Alpha Channel')).toBeNull();
        await press(await shown('Beta Channel', picker));
        await click(/^Add/, picker);

        await shown('Beta Channel');
    });

    test('the transformer tab embeds the full editor (steps + message trees)', async () => {
        await wizard('Tx Channel', 3);

        await tab('Transformer');
        await screen.findByRole('tab', { name: 'Message Trees' });
        await screen.findByRole('tab', { name: 'Message Templates' });

        await click(/Add Step/);
        expect(Array.from(document.querySelectorAll<HTMLSelectElement>('tr[data-path].selected select')).at(-1)?.value).toBe('com.mirth.connect.plugins.mapper.MapperStep');
    });

    test('tab labels and destination cards carry live rule/step counts', async () => {
        await wizard('Count Channel', 3);

        await tab('Transformer');
        await click(/Add Step/);
        await screen.findByRole('tab', { name: 'Transformer (1)' });
        await screen.findByRole('tab', { name: 'Filter' });

        await click('Next');   // Destinations
        await tab('Filter');
        await click(/Add Rule/);
        await screen.findByRole('tab', { name: 'Filter (1)' });
        expect(screen.getAllByText('1', { selector: '.step-list .dest-badge' })).toHaveLength(1);
    });

    test('data types are settable on the connector Settings tab', async () => {
        await wizard('DT Channel', 3);

        await shown('Data Types');
        await shown('Inbound');
        await shown('Outbound');
    });

    test('validates the connector before advancing', async () => {
        await wizard('Val Channel', 4);

        await click('HTTP Sender');
        await click('Next');   // attempt to advance — should be blocked

        expect(screen.getByText('Response', { selector: '.tabs .tab' }).hidden).toBe(false);
        await shown(/required/, await screen.findByRole('dialog'));
    });

    // The embedded filter/transformer editor shares the single navGuard store
    // slot with the wizard. Its mount/unmount must leave the wizard's guard in
    // place — regressed, leaving the wizard after touching the Transformer tab
    // skips the unsaved-changes prompt and silently discards the channel.
    test('leave prompt survives mounting the embedded transformer editor', async () => {
        await wizard('Guarded Channel', 3);

        await tab('Transformer');
        await screen.findByRole('tab', { name: 'Message Trees' });

        await click('Dashboard');
        await shown(/before leaving/);
        await click('Cancel');
        expect(document.querySelectorAll('.modal')).toHaveLength(0);
        await route(/\/channels\/new\/guided/);
    });

    test('leave prompt survives unmounting the embedded transformer editor', async () => {
        await wizard('Guarded Channel', 3);
        await tab('Transformer');
        await screen.findByRole('tab', { name: 'Message Trees' });

        await click('Basics');
        expect((await visibleField('.view-body input')).value).toBe('Guarded Channel');

        await click('Dashboard');
        await shown(/before leaving/);
        await click('Discard');
        await route(/\/dashboard/);
        await shown('Demo Started');
    });

    test('prompts to save when leaving with unsaved changes', async () => {
        await wizard('Leave Me');

        await click('Back to Channels');
        await shown(/before leaving/);
        await click('Discard');
        await route(/\/channels$/);
        await shown('Demo Started');
    });

    async function openExisting(id: string, name: string) {
        const dt = (io: any) => ({ '@version': '4.6.0', elements: null, inboundDataType: io, outboundDataType: io, inboundProperties: {}, outboundProperties: {} });
        const existing = {
            '@version': '4.6.0', id, name, nextMetaDataId: 2,
            sourceConnector: {
                metaDataId: 0, name: 'sourceConnector', transportName: 'Channel Reader', mode: 'SOURCE', enabled: true,
                properties: { '@class': 'com.mirth.connect.connectors.vm.VmReceiverProperties', '@version': '4.6.0', pluginProperties: null, sourceConnectorProperties: {} },
                transformer: dt('HL7V2'), filter: { '@version': '4.6.0', elements: null }
            },
            destinationConnectors: { connector: [{
                metaDataId: 1, name: 'Destination 1', transportName: 'Channel Writer', mode: 'DESTINATION', enabled: true, waitForPrevious: true,
                properties: { '@class': 'com.mirth.connect.connectors.vm.VmDispatcherProperties', '@version': '4.6.0', pluginProperties: null, destinationConnectorProperties: {} },
                transformer: dt('HL7V2'), responseTransformer: dt('RAW'), filter: { '@version': '4.6.0', elements: null }
            }] },
            properties: { '@version': '4.6.0', initialState: 'STARTED', messageStorageMode: 'DEVELOPMENT', metaDataColumns: {} },
            exportData: { metadata: { enabled: true, pruningSettings: {} } }
        };
        return mountApp(`/channels/${id}/guided`, { plugins: extensions, fixtures: { [`GET /channels/${id}`]: { channel: existing } } });
    }

    test('editing an existing channel transformer marks it dirty (regression: embedded edit → Save)', async () => {
        const { store } = await openExisting('ch-tx-dirty', 'Tx Dirty Channel');
        await click('Source');
        expect(screen.queryByRole('button', { name: 'Save Changes' })).toBeNull();
        await tab('Transformer');
        let dirty = false;
        const unsubscribe = store.subscribe('editingChannelDirty', value => { dirty = value; });
        try {
            await click(/Add Step/);
            await screen.findByRole('tab', { name: 'Transformer (1)' });
            await shown('Save Changes', document.querySelector<HTMLElement>('.taskbar')!);
            expect(dirty).toBe(true);
        } finally { unsubscribe(); }
    });

    test('opens an existing channel with all steps navigable and a Save button', async () => {
        await openExisting('ch-exist', 'Existing Channel');
        await click('Review');
        await shown('Existing Channel');
        const footer = within(screen.getByRole('main'));
        footer.getByRole('button', { name: 'Exit' });
        footer.getByRole('button', { name: 'Deploy' });
        expect(footer.queryByRole('button', { name: 'Save Changes' })).toBeNull();
        expect(footer.queryByRole('button', { name: 'Save & Deploy' })).toBeNull();

        await click('Basics');
        change(await visibleField('.view-body input'), 'Existing Channel Renamed');
        await click('Review');
        footer.getByRole('button', { name: 'Save Changes' });
        footer.getByRole('button', { name: 'Save & Deploy' });
        expect(footer.queryByRole('button', { name: 'Exit' })).toBeNull();
    });

    test('blocks a duplicate channel name', async () => {
        const fixtures = {
            // idsAndNames wire shape: a single 'map' root key the proxy unwraps to
            // { entry: [ { string: [id, name] } ] }.
            'GET /channels/idsAndNames': { map: { entry: [{ string: ['abc', 'Taken Name'] }] } },
        };
        await wizard('Taken Name', 0, fixtures);
        await shown('Basics');
        await shown(/already exists/);
        expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Next' }).disabled).toBe(true);
    });

    test('adds a second destination', async () => {
        await wizard('Multi Dest', 4);

        await shown('Destination 1');
        await click('Add');
        await shown('Destination 2');
    });

    test('destinations show the Destination Mappings rail; the source does not', async () => {
        await wizard('Mappings Rail', 3);

        expect(isInaccessible((await screen.findAllByText('Channel Reader'))[0])).toBe(false);
        expect(screen.queryByText('Destination Mappings')).toBeNull();

        await click('Next');   // Destinations
        await shown('Destination Mappings');
        await shown('Channel ID');
        await shown('Encoded Data');
    });

    test('"wait for previous" appears only from the second destination', async () => {
        await wizard('Wait Channel', 4);

        expect(screen.queryByText('Wait for previous destination')).toBeNull();
        await shown('Destination Settings');

        await click('Add');
        await shown('Wait for previous destination');
    });
});
