// @vitest-environment jsdom
import { expect, test } from 'vitest';
import { fixtureDestinations } from '../../e2e/connector-fixtures.js';
import { click, dialog, fill } from './channel-import.js';
import { combo, field, openPanel, radio, select } from './connector-panel.js';
import { tab, visibleField } from './editor-controls.js';

for (const [name, mode] of [['File Reader', 'SOURCE'], ['File Writer', 'DESTINATION']]) {
    const propertiesOf = (channel: any) => mode === 'SOURCE' ? channel.sourceConnector.properties
        : fixtureDestinations(channel)[0].properties;
    async function open(overrides: object) {
        const app = await openPanel(name, {
            host: 'files.example/incoming', anonymous: false, username: 'operator', password: 'secret', ...overrides,
        });
        await visibleField('[data-fkey="scheme"]');
        return app;
    }

    test(`${name}: an unrelated save preserves custom anonymous WebDAV credentials`, async () => {
        const { save, platform } = await open({ scheme: 'WEBDAV', anonymous: true, username: 'anonymous', password: 'contact@example.test' });
        expect(field('password').value).toBe('contact@example.test');
        await tab('Summary');
        fill(await visibleField('.panel input[type=text]'), 'Preserve imported credentials');
        expect(propertiesOf(await save())).toMatchObject({ anonymous: true, username: 'anonymous', password: 'contact@example.test' });
        const defaults = platform.connectorPanel(name, mode)!.defaults('4.6.0');
        expect(defaults).toMatchObject({ username: 'anonymous', password: 'anonymous', anonymous: true });
    });

    test(`${name}: saving legacy blank anonymous FTP credentials repairs both fields`, async () => {
        const { save } = await open({ scheme: 'FTP', anonymous: true, username: '', password: '' });
        await tab('Summary');
        fill(await visibleField('.panel input[type=text]'), 'Repair legacy File credentials');
        expect(propertiesOf(await save())).toMatchObject({ anonymous: true, username: 'anonymous', password: 'anonymous' });
    });

    test(`${name}: stale SFTP Anonymous flag does not overwrite named credentials on scheme change`, async () => {
        const { save } = await open({ scheme: 'SFTP', anonymous: true, username: 'named-user', password: 'named-password' });
        await select(combo('scheme'), 'FTP');
        expect(radio('anonymous', 'No').checked).toBe(true);
        expect(field('username').value).toBe('named-user');
        expect(field('password').value).toBe('named-password');
        expect(propertiesOf(await save())).toMatchObject({ scheme: 'FTP', anonymous: false,
            username: 'named-user', password: 'named-password' });
        await select(combo('scheme'), 'SMB');
        expect(radio('anonymous', 'No').checked).toBe(true);
        expect(field('username').value).toBe('named-user');
        expect(field('password').value).toBe('named-password');
    });

    test(`${name}: stale SFTP Anonymous flag cannot bypass required credentials`, async () => {
        const { writes } = await open({ scheme: 'SFTP', anonymous: true, username: '', password: '' });
        await click('Validate Connector');
        const errors = await dialog('Validation Errors');
        expect(errors.textContent).toContain('Username');
        expect(errors.textContent).toContain('Password');
        expect(writes).toHaveLength(0);
    });
}
