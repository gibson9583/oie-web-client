// @vitest-environment jsdom
import { expect, test } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import { fixtureDestinations, makeChannel } from '../../e2e/connector-fixtures.js';
import { click, dialog, fill } from './channel-import.js';
import { connector, editor, field, openPanel, select } from './connector-panel.js';
import { press, tab } from './editor-controls.js';

const frameClass = 'com.mirth.connect.model.transmission.framemode.FrameModeProperties';
const mllpClass = 'com.mirth.connect.plugins.mllpmode.MLLPModeProperties';
const basic = { pluginPointName: 'Basic', '@class': frameClass, startOfMessageBytes: '', endOfMessageBytes: '' };
const mllp = { pluginPointName: 'MLLP', '@class': mllpClass, startOfMessageBytes: '0B', endOfMessageBytes: '1C0D',
    useMLLPv2: false, ackBytes: '06', nackBytes: '15', maxRetries: '2' };

function unlocked() {
    return waitFor(() => expect(document.querySelector<HTMLElement>('.content-row')?.inert).toBe(false));
}

function section() {
    return within(screen.getByText('Transmission Mode').closest<HTMLElement>('.cform-section')!);
}

test('incomplete and throwing mode initializers leave the previous settings intact', async () => {
    const destination = connector('TCP Sender', { transmissionModeProperties: basic });
    const { platform, save } = await editor(makeChannel('transmission-mode', { destination }));
    await screen.findByRole('tab', { name: 'Summary' });
    platform.registerTransmissionMode('Frame', { label: 'Frame', apply(tm: any) {
        tm.startOfMessageBytes = '01'; tm.endOfMessageBytes = '04';
    } });
    platform.registerTransmissionMode('Incomplete', { label: 'Incomplete', apply(tm: any) {
        tm.startOfMessageBytes = '01'; tm.endOfMessageBytes = '04'; tm.profile = 'custom';
    } });
    platform.registerTransmissionMode('Throwing', { label: 'Throwing', apply(tm: any) {
        tm.ackPolicy = 'partial'; throw new Error('Initialization failed');
    } });
    await tab('Destinations');
    const selector = () => section().getByRole<HTMLSelectElement>('combobox');
    expect(selector().value).toBe('Basic');
    await select(selector(), 'Frame');
    for (const mode of ['Incomplete', 'Throwing']) {
        await select(selector(), mode);
        const error = await dialog('Error');
        expect(error.textContent).toContain('Cannot select ' + mode);
        await press(within(error).getAllByRole('button', { name: 'Close' }).at(-1)!);
        expect(selector().value).toBe('Frame');
    }
    const saved = await save();
    await unlocked();
    expect(fixtureDestinations(saved)[0].properties.transmissionModeProperties)
        .toEqual({ ...basic, pluginPointName: 'Frame', startOfMessageBytes: '01', endOfMessageBytes: '04' });
});

test('confirming MLLP settings upgrades a legacy frame without losing its custom bytes', async () => {
    const legacy = { ...basic, pluginPointName: 'MLLP', startOfMessageBytes: '02', endOfMessageBytes: '03', '@version': '4.7.0' };
    const { save } = await openPanel('TCP Listener', { transmissionModeProperties: legacy });
    const settings = () => section().getByRole('button', { name: 'Transmission Mode Settings' });
    expect(section().getByRole<HTMLSelectElement>('combobox').value).toBe('MLLP');
    await press(settings());
    await click('Cancel', await dialog('MLLP Settings'));
    fill(field('listenerConnectorProperties.port'), '8880');
    const unchanged = await save();
    await unlocked();
    expect(unchanged.sourceConnector.properties.transmissionModeProperties).toEqual(legacy);
    await press(settings());
    const modal = await dialog('MLLP Settings');
    await press(within(modal).getByRole('radio', { name: 'Yes' }));
    await click('OK', modal);
    const saved = await save();
    await unlocked();
    expect(saved.sourceConnector.properties.transmissionModeProperties)
        .toEqual({ ...mllp, ...legacy, '@class': mllpClass, useMLLPv2: true });
});
