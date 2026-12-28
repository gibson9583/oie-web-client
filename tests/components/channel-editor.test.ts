// @vitest-environment jsdom
import { describe, expect, test } from 'vitest';
import { act, screen, waitFor, within } from '@testing-library/react';
import {
    CHANNEL_FIXTURES, CHANNEL_ID, CUSTOM_RESPONSE_RULE, FULL_CHANNEL, customResponseChannel, customResponseFixtures,
} from '../../e2e/channel-editor-fixture.js';
import { CASES, makeChannel } from '../../e2e/connector-fixtures.js';
import { editor } from './connector-panel.js';
import type { EngineRequest } from '../engine.js';
import { gate } from '../extract/gate.js';
import { disposeApp, mountApp } from './app.jsx';
import { change, click, close, modal, plugins, route, shown, tab, visibleField } from './channel-controls.js';
import { chooseFile } from './import-file.js';

const extensions = plugins('connector-vm', 'connector-http', 'transformer-steps', 'datatype-hl7v2', 'datatype-raw', 'datatype-xml');

async function open(path = 'edit', channel = FULL_CHANNEL, overrides: Record<string, unknown> = {}) {
    const { requests } = await mountApp(`/channels/${CHANNEL_ID}/${path}`, {
        fixtures: { ...CHANNEL_FIXTURES, [`GET /channels/${CHANNEL_ID}`]: { channel }, ...overrides },
        plugins: extensions,
    });
    return () => requests.filter(r => r.method === 'PUT' && r.path === `/api/channels/${CHANNEL_ID}`);
}

function emptySender() {
    const channel = structuredClone(FULL_CHANNEL);
    const dest = channel.destinationConnectors.connector[0];
    dest.name = 'HTTP Out';
    dest.transportName = 'HTTP Sender';
    dest.properties = {
        '@class': 'com.mirth.connect.connectors.http.HttpDispatcherProperties',
        host: '',            // the required field, left blank (the reported bug)
        socketTimeout: '30000',
        useProxyServer: false,
        destinationConnectorProperties: dest.properties.destinationConnectorProperties,
    };
    return channel;
}

async function field(label: string, root = document.body) {
    const name = await within(root).findByText(label, { selector: '.field > label' });
    return name.parentElement!;
}

async function responseSelect() {
    return within(await field('Response')).getByRole<HTMLSelectElement>('combobox');
}

async function settle(pending: ReturnType<typeof gate>) {
    await act(async () => {
        pending.release();
        await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    });
}

describe('Channel editor', () => {
    test('same-transport Import Connector adds a destination and rebinds the settings panel', async () => {
        const tcp = CASES.find(c => c.name === 'TCP Sender')!;
        const { save } = await editor(makeChannel('tcp-rebind', {
            destination: { transportName: tcp.name, properties: tcp.properties() },
        }));
        await tab('Destinations');
        const address = () => visibleField('[data-fkey="remoteAddress"]');
        expect((await address()).value).toBe('127.0.0.1');
        const imported = { connector: { transportName: tcp.name, mode: 'DESTINATION',
            properties: { ...tcp.properties(), remoteAddress: '10.9.9.9', remotePort: '9999' } } };
        await chooseFile('Import Connector', JSON.stringify(imported), 'conn.json');
        await waitFor(async () => expect((await address()).value).toBe('10.9.9.9'));
        change(await visibleField('[data-fkey="remotePort"]'), '7777');
        const destinations = (await save()).destinationConnectors.connector;
        expect(destinations).toHaveLength(2);
        expect(destinations[0].properties).toEqual(tcp.properties());
        expect(destinations[1].metaDataId).toBe(2);
        expect(destinations[1].properties).toMatchObject({ remoteAddress: '10.9.9.9', remotePort: '7777' });
    });

    test('Source Response keeps local choices available after a custom lookup failure and retries', async () => {
        const channel = customResponseChannel();
        channel.postprocessingScript = "responseMap.put('localAck', 'x');";
        let attempts = 0;
        await open('edit', channel, customResponseFixtures(() => ++attempts === 1
            ? { __status: 503, body: { error: 'Response discovery unavailable' } }
            : { responseVariables: ['customAck'] }));
        await tab('Source');
        const error = /Custom response variables could not be loaded\./;
        expect((await shown(error)).closest('[role=status]')).not.toBeNull();
        change(await responseSelect(), 'localAck');
        expect((await responseSelect()).value).toBe('localAck');
        await click('Retry');
        await waitFor(async () => expect((await responseSelect()).querySelectorAll('option[value="customAck"]')).toHaveLength(1));
        expect(screen.queryByText(error)).toBeNull();
        expect((await responseSelect()).value).toBe('localAck');
        expect(attempts).toBe(2);
    });

    test('renders the channel editor with all four setup tabs', async () => {
        await open();
        await screen.findByRole('tab', { name: 'Summary' });
        await screen.findByRole('tab', { name: 'Source' });
        await screen.findByRole('tab', { name: 'Destinations' });
        await screen.findByRole('tab', { name: 'Scripts' });
        expect((await visibleField('.panel input[type=text]')).value).toBe('Round Trip Channel');
    });

    test('a deep link to a channel that no longer exists reports it, and does not crash', async () => {
        const errors: string[] = [];
        const capture = (event: ErrorEvent) => errors.push(event.message);
        window.addEventListener('error', capture);
        try {
            for (const path of ['edit', 'filter/0', 'transformer/0', 'response/1']) {
                await mountApp(`/channels/no-such-channel/${path}`, { fixtures: CHANNEL_FIXTURES, plugins: extensions });
                await route(/\/channels$/);
                const dialog = await screen.findByRole('dialog');
                await shown(/Channel no-such-channel was not found[.]/, dialog);
                expect(screen.queryByText('This view failed to load.')).toBeNull();
                await close(dialog);
                await visibleField('.rail-nav [data-nav-item="channels"]');
                await screen.findByRole('button', { name: 'New Channel' });
                await shown('Demo Started');
                await disposeApp();
            }
        } finally {
            window.removeEventListener('error', capture);
        }
        expect(errors).toEqual([]);
    });

    test('switching to Destinations shows the destination row', async () => {
        await open();
        await tab('Destinations');
        expect((await visibleField('input.grid-name')).value).toBe('Send To Downstream');
        await screen.findByRole('cell', { name: 'Channel Writer' });
    });

    test('connector settings panel shows a single (non-duplicated) settings heading', async () => {
        await open();
        await tab('Destinations');
        await shown('Channel Writer Settings');
        const headers = document.querySelectorAll('.panel-header');
        expect(Array.from(headers).filter(h => h.textContent?.includes('Channel Writer Settings'))).toHaveLength(0);
    });

    test('Validate Connector task shows on connector tabs and validates the channel', async () => {
        await open();
        await screen.findByRole('tab', { name: 'Summary' });
        const name = 'Validate Connector';
        expect(screen.queryByRole('button', { name })).toBeNull();
        await tab('Source');
        await screen.findByRole('button', { name });
        await tab('Destinations');
        await screen.findByRole('button', { name });
        await click(name);
        expect((await visibleField('.toast-msg')).textContent).toContain('Connector configuration is valid');
    });

    test('saving a channel with a duplicate name is blocked with a warning', async () => {
        const puts = await open('edit', FULL_CHANNEL, {
            'GET /channels/idsAndNames': { map: { entry: [
                { string: [CHANNEL_ID, 'Round Trip Channel'] },
                { string: ['other-1', 'Taken Name'] },
            ] } },
        });
        const name = await visibleField('.panel input[type=text]');
        expect(name.value).toBe('Round Trip Channel');
        change(name, 'Taken Name');
        await click('Save Changes');
        await shown('Channel "Taken Name" already exists.');
        expect(puts()).toHaveLength(0);
    });

    test('saving is blocked when a connector required field is empty (issue #13)', async () => {
        const puts = await open('edit', emptySender());
        change(await visibleField('.panel input[type=text]'), 'Round Trip Channel Edited');
        await click('Save Changes');
        await shown(/HTTP Out \(HTTP Sender\): URL is required/i);
        expect(puts()).toHaveLength(0);
    });

    test('saving is blocked when no destination is enabled (issue #57)', async () => {
        const channel = structuredClone(FULL_CHANNEL);
        channel.destinationConnectors.connector[0].enabled = false;
        const puts = await open('edit', channel);
        change(await visibleField('.panel input[type=text]'), 'Round Trip Channel Edited');
        await click('Save Changes');

        await shown('At least one destination must be enabled');
        expect(puts()).toHaveLength(0);
    });

    test('validation red-highlights the empty field on the current connector screen', async () => {
        await open('edit', emptySender());
        await tab('Destinations');
        const url = () => document.querySelector('[data-fkey="host"]')!;
        expect((await visibleField('[data-fkey="host"]')).className).not.toMatch(/cform-invalid/);
        await click('Validate Connector');
        await waitFor(() => expect(url().className).toMatch(/cform-invalid/));
    });

    test('opening the Source transformer route shows the step list', async () => {
        await open('transformer/0');
        expect((await visibleField('input.grid-name')).value).toBe('Map Patient Id');
        await screen.findByRole('columnheader', { name: 'Name' });
        await screen.findByRole('columnheader', { name: 'Type' });
    });

    test('Back to Channel validates the transformer and blocks navigation on a script error', async () => {
        const channel = structuredClone(FULL_CHANNEL);
        channel.sourceConnector.transformer.elements = {
            'com.mirth.connect.plugins.javascriptstep.JavaScriptStep': {
                '@version': '4.6.0', name: 'Broken Step', sequenceNumber: '0', enabled: true,
                script: 'var x = ;',
            },
        };
        await open('transformer/0', channel, {
            'POST /javascript/_validate': { error: 'Error on line 1: syntax error.' },
        });
        expect((await visibleField('input.grid-name')).value).toBe('Broken Step');

        await click('Back to Channel');
        await shown('Error validating transformer steps');
        await shown(/Error in connector "sourceConnector" at transformer step 0 \("Broken Step"\)/);
        await route(new RegExp(`/channels/${CHANNEL_ID}/transformer/0`));
    });

    test('Back to Channel returns to the channel when validation passes', async () => {
        const channel = structuredClone(FULL_CHANNEL);
        channel.sourceConnector.transformer.elements = {
            'com.mirth.connect.plugins.javascriptstep.JavaScriptStep': {
                '@version': '4.6.0', name: 'Good Step', sequenceNumber: '0', enabled: true,
                script: "logger.info('ok');",
            },
        };
        await open('transformer/0', channel, {
            'POST /javascript/_validate': { error: '' },
        });
        expect((await visibleField('input.grid-name')).value).toBe('Good Step');

        await click('Back to Channel');
        await route(new RegExp(`/channels/${CHANNEL_ID}/edit$`));
        await screen.findByRole('tab', { name: 'Source', selected: true });
        expect(screen.queryByRole('button', { name: 'Save Changes' })).toBeNull();
    });

    for (const routeId of ['7', '07']) {
        test(`Back to Channel selects destination 7 after opening a direct transformer link ending in ${routeId}`, async () => {
            const channel = structuredClone(FULL_CHANNEL);
            const destinations = channel.destinationConnectors.connector;
            destinations.push({ ...destinations[0], metaDataId: 7, name: 'Second destination' });
            channel.nextMetaDataId = 8;
            await open(`transformer/${routeId}`, channel);
            await waitFor(() => expect(document.querySelector('.view-title')?.textContent).toContain('Second destination Transformer'));
            await click('Back to Channel');
            await screen.findByRole('tab', { name: 'Destinations', selected: true });
            expect((await visibleField('.dest-grid tr.selected td.num')).textContent).toBe('7');
        });
    }

    test('Back to Channel discards validation that finishes after leaving the editor', async () => {
        const channel = structuredClone(FULL_CHANNEL);
        channel.sourceConnector.transformer.elements = {
            'com.mirth.connect.plugins.javascriptstep.JavaScriptStep': {
                '@version': '4.6.0', name: 'Validate Me', sequenceNumber: '0', enabled: true,
                script: "logger.info('ok');",
            },
        };
        const pending = gate();
        await open('transformer/0', channel, {
            'POST /javascript/_validate': async () => { await pending.hold(); return { error: '' }; },
        });
        try {
            await click('Back to Channel');
            await pending.started;
            await click('Dashboard');
            await route(/dashboard$/);
            await shown('Demo Started');
            await settle(pending);
            expect(location.pathname).toMatch(/dashboard$/);
        } finally { pending.release(); }
    });

    test('converting a configured Mapper to another ordinary type requires confirmation', async () => {
        const channel = structuredClone(FULL_CHANNEL);
        const mapper = 'com.mirth.connect.plugins.mapper.MapperStep';
        const script = 'com.mirth.connect.plugins.javascriptstep.JavaScriptStep';
        channel.sourceConnector.transformer.elements = {
            [mapper]: {
                '@version': '4.6.0', name: 'Read patient ID', sequenceNumber: '0', enabled: true,
                variable: 'patientId', mapping: "msg['PID']['PID.3'].toString()", scope: 'CHANNEL',
            },
        };
        await open('transformer/0', channel);
        const type = async () => {
            const row = await visibleField('tr[data-path="0"]');
            return Array.from(row.querySelectorAll('select')).at(-1)!;
        };
        change(await type(), script);
        await click('No', await modal('Change Step Type'));
        expect((await type()).value).toBe(mapper);
        expect(screen.queryByRole('button', { name: 'Save Channel' })).toBeNull();
        change(await type(), script);
        await click('Yes', await modal('Change Step Type'));
        expect((await type()).value).toBe(script);
        expect((await visibleField('input.grid-name')).value).toBe('');
        await screen.findByRole('button', { name: 'Save Channel' });
    });

    test('Back to Channel blocks on a per-element field error (blank Iterator target)', async () => {
        const channel = structuredClone(FULL_CHANNEL);
        channel.sourceConnector.transformer.elements = {
            'com.mirth.connect.model.IteratorStep': {
                '@version': '4.6.0', name: 'For each ...', sequenceNumber: '0', enabled: true,
                properties: { target: '', indexVariable: 'i', prefixSubstitutions: '', children: '' },
            },
        };
        await open('transformer/0', channel);
        expect((await visibleField('input.grid-name')).value).toBe('For each ...');

        await click('Back to Channel');

        await shown('Error validating transformer steps');
        await shown(/The iteration target expression cannot be blank/);
        await route(new RegExp(`/channels/${CHANNEL_ID}/transformer/0`));
    });

    test('opening a destination Filter route cold shows the rule grid', async () => {
        const channel = structuredClone(FULL_CHANNEL);
        channel.destinationConnectors.connector[0].filter.elements = {
            'com.mirth.connect.plugins.rulebuilder.RuleBuilderRule': {
                '@version': '4.6.0', name: 'Accept ADT Only', sequenceNumber: '0', enabled: true,
                operator: 'NONE', field: "msg['MSH']['MSH.9']['MSH.9.1'].toString()",
                condition: 'EXISTS', values: '',
            },
        };
        await open('filter/1', channel);
        expect((await visibleField('input.grid-name')).value).toBe('Accept ADT Only');
        await screen.findByRole('columnheader', { name: 'Operator' });
        expect((await shown('Filter Tasks')).closest('.rail-pane')).toBeTruthy();
        await screen.findByRole('button', { name: 'Add New Rule' });
        await screen.findByRole('button', { name: 'Validate Filter' });
        await screen.findByRole('tab', { name: 'Reference' });
        await screen.findByRole('tab', { name: 'Message Trees' });
        await screen.findByRole('tab', { name: 'Message Templates' });
        const container = await visibleField('.step-editor-fill');
        const input = (await field('Field', container)).querySelector('input')!;
        expect(input.value).toBe("msg['MSH']['MSH.9']['MSH.9.1'].toString()");
        expect((await visibleField('.view-title')).textContent).toBe('Edit Channel - Round Trip Channel - Send To Downstream Filter');
        await route(new RegExp(`/channels/${CHANNEL_ID}/filter/1$`));
        expect(location.href).not.toContain('#');
    });

    test('opening a destination Response Transformer route cold shows its own step list', async () => {
        const channel = structuredClone(FULL_CHANNEL);
        const dest = channel.destinationConnectors.connector[0];
        dest.transformer.elements = {
            'com.mirth.connect.plugins.javascriptstep.JavaScriptStep': {
                '@version': '4.6.0', name: 'Outbound Step (decoy)', sequenceNumber: '0', enabled: true,
                script: 'return;',
            },
        };
        dest.responseTransformer.elements = {
            'com.mirth.connect.plugins.mapper.MapperStep': {
                '@version': '4.6.0', name: 'Map ACK Code', sequenceNumber: '0', enabled: true,
                variable: 'ackCode', mapping: "msg['MSA']['MSA.1'].toString()",
                defaultValue: '', replacements: '', scope: 'CHANNEL',
            },
        };
        await open('response/1', channel);
        expect((await visibleField('input.grid-name')).value).toBe('Map ACK Code');
        expect((await shown('Response Transformer Tasks')).closest('.rail-pane')).toBeTruthy();
        await screen.findByRole('button', { name: 'Add New Step' });
        await screen.findByRole('button', { name: 'Import Response Transformer' });
        await screen.findByRole('button', { name: 'Validate Response Transformer' });
        await screen.findByRole('tab', { name: 'Message Trees' });
        await screen.findByRole('tab', { name: 'Message Templates' });
        expect(screen.queryByRole('columnheader', { name: 'Operator' })).toBeNull();
        const container = await visibleField('.step-editor-fill');
        const input = (await field('Variable', container)).querySelector('input')!;
        expect(input.value).toBe('ackCode');
        expect((await visibleField('.view-title')).textContent).toBe('Edit Channel - Round Trip Channel - Send To Downstream Response Transformer');
        await route(new RegExp(`/channels/${CHANNEL_ID}/response/1$`));
        expect(location.href).not.toContain('#');
    });

    test('Source Response lists the response variables the channel puts (issue #99)', async () => {
        const channel = structuredClone(FULL_CHANNEL);
        channel.sourceConnector.transformer.elements = {
            'com.mirth.connect.plugins.mapper.MapperStep': {
                '@version': '4.6.0', name: 'Map Response', sequenceNumber: '0', enabled: true,
                variable: 'sourceMapped', mapping: "'x'", defaultValue: '', replacements: '', scope: 'RESPONSE',
            },
            'com.mirth.connect.plugins.javascriptstep.JavaScriptStep': {
                '@version': '4.6.0', name: 'Disabled Step', sequenceNumber: '1', enabled: false,
                script: "responseMap.put('disabledSource', 'x');",
            },
        };
        const dest = channel.destinationConnectors.connector[0];
        dest.responseTransformer.elements = {
            'com.mirth.connect.plugins.javascriptstep.JavaScriptStep': {
                '@version': '4.6.0', name: 'Put ACK', sequenceNumber: '0', enabled: true,
                script: "responseMap.put('destAck', response);\n$r('getOnly');",
            },
        };
        channel.postprocessingScript = "$r('postVar', 'x');\nreturn;";
        await open('edit', channel);
        await tab('Source');
        const response = await responseSelect();
        expect(Array.from(response.options, option => option.textContent)).toEqual([
            'None', 'Auto-generate (Before processing)', 'Auto-generate (After source transformer)',
            'Auto-generate (Destinations completed)', 'Postprocessor', 'Send To Downstream',
            'sourceMapped', 'destAck', 'postVar',
        ]);
        change(response, 'destAck');
        expect((await responseSelect()).value).toBe('destAck');
    });

    const exactResponseKeys = ['1.0', 'null', '', '-0', '1e3', '9007199254740993'];
    for (const key of exactResponseKeys) {
        test(`Source Response preserves exact engine keys before unrelated saves: ${JSON.stringify(key)}`, async () => {
            let channel = structuredClone(FULL_CHANNEL);
            channel.postprocessingScript = exactResponseKeys.map(name => `$r(${JSON.stringify(name)}, 'ACK');`).join('\n');
            const saved: string[] = [];
            const accepts: (string | undefined)[] = [];
            const reload = () => open('edit', channel, {
                [`GET /channels/${CHANNEL_ID}`]: (request: EngineRequest) => {
                    accepts.push(request.headers().accept);
                    return { channel };
                },
                [`PUT /channels/${CHANNEL_ID}`]: (request: EngineRequest) => {
                    channel = request.postDataJSON().channel;
                    saved.push(channel.sourceConnector.properties.sourceConnectorProperties.responseVariable);
                    return true;
                },
            });
            await reload();
            await tab('Source');
            change(await responseSelect(), key);
            await click('Save Changes');
            await shown('Saved Round Trip Channel');
            expect(saved).toEqual([key]);
            await disposeApp();
            await reload();
            await tab('Source');
            expect((await responseSelect()).value).toBe(key);
            change((await field('Max Processing Threads')).querySelector('input')!, '2');
            await click('Save Changes');
            await shown('Saved Round Trip Channel');
            expect(saved).toEqual([key, key]);
            expect(accepts.length).toBeGreaterThanOrEqual(2);
            expect(accepts).toEqual(Array(accepts.length).fill('application/xml'));
        });
    }

    test('Source Queue ON excludes delayed custom responses and clamps a selected key', async () => {
        const channel = customResponseChannel();
        channel.sourceConnector.properties.sourceConnectorProperties.responseVariable = 'customAck';
        const pending = gate();
        await open('edit', channel, customResponseFixtures(async () => {
            await pending.hold();
            return { responseVariables: ['delayedAck'] };
        }));
        try {
            await tab('Source');
            await pending.started;
            expect((await responseSelect()).value).toBe('customAck');
            change((await field('Source Queue')).querySelector('select')!, 'on');
            await settle(pending);
            const response = await responseSelect();
            expect(Array.from(response.options, option => option.textContent)).toEqual(['None', 'Auto-generate (Before processing)']);
            expect(response.value).toBe('None');
        } finally { pending.release(); }
    });

    for (const interruption of ['tab remount', 'source import', 'session'] as const) {
        test(`Source Response ignores an old lookup after ${interruption}`, async () => {
            const channel = customResponseChannel();
            const pending = gate();
            let requests = 0;
            await open('edit', channel, customResponseFixtures(async () => {
                if (++requests === 1) { await pending.hold(); return { responseVariables: ['oldAck'] }; }
                return { responseVariables: ['newAck'] };
            }));
            try {
                await tab('Source');
                await pending.started;
                expect(requests).toBe(1);
                if (interruption === 'tab remount') {
                    await tab('Summary');
                    await tab('Source');
                } else if (interruption === 'source import') {
                    const connector = structuredClone(channel.sourceConnector);
                    connector.filter.elements[CUSTOM_RESPONSE_RULE].responseKey = 'newAck';
                    await chooseFile('Import Connector', JSON.stringify({ connector }), 'source.json');
                } else {
                    (await import('../../web-administrator/client/core/engine-fetch.js')).discardEngineResponses();
                }
                if (interruption !== 'session') {
                    await waitFor(async () => expect((await responseSelect()).querySelectorAll('option[value="newAck"]')).toHaveLength(1));
                    change(await responseSelect(), 'newAck');
                }
                await settle(pending);
                const response = await responseSelect();
                expect(response.querySelectorAll('option[value="oldAck"]')).toHaveLength(0);
                if (interruption !== 'session') expect(response.value).toBe('newAck');
                expect(screen.queryByText(/Custom response variables could not be loaded\./, { selector: '[role=status]' })).toBeNull();
            } finally { pending.release(); }
        });
    }

});
