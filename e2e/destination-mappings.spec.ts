import { test, expect } from './base.js';
import { mockEngine } from './mock.js';
import { fixture } from './destination-mappings-fixtures.js';
import type { Locator, Page } from '@playwright/test';

async function open(page: Page, surface: string, mode = 'js', fallback = true) {
    if (fallback) await page.route('**/vendor/monaco/**', route => route.abort());
    let channel = fixture(mode);
    const writes: any[] = [];
    await mockEngine(page, {
        'GET /channels/destination-mappings': () => ({ channel }),
        'PUT /channels/destination-mappings': (req: any) => {
            channel = req.postDataJSON().channel;
            writes.push(channel);
            return '';
        }
    });
    await page.goto(`/channels/destination-mappings/${surface === 'wizard' ? 'guided' : 'edit'}`);
    await destinations(page, surface);
    return writes;
}

async function destinations(page: Page, surface: string) {
    if (surface === 'wizard') await page.locator('.wiz-step', { hasText: 'Destinations' }).click();
    else await page.getByRole('tab', { name: 'Destinations', exact: true }).click();
}

async function selectDestination(page: Page, surface: string, index: number) {
    // The ID cell also contains the row actions button.
    const row = surface === 'wizard' ? page.locator('.step-list > .step-item').nth(index)
        : page.locator('.dest-grid tbody tr').nth(index).locator('.status-cell');
    await row.click();
}

const rail = (page: Page, surface: string) => surface === 'wizard'
    ? page.locator('.panel').filter({ has: page.locator('.panel-header', { hasText: 'Destination Mappings' }) }).last()
    : page.locator('.dest-mappings');
const mapping = (container: Locator, label: string) => container.locator('[draggable="true"][title]').filter({ hasText: new RegExp(`^${label}$`) });

async function codeField(page: Page, mode: string, fallback: boolean) {
    const editor = page.locator(`[data-fkey="${mode === 'js' ? 'script' : 'template'}"] .ce`);
    await expect(editor.locator(fallback ? 'textarea.ce-area' : '.monaco-editor')).toBeVisible();
    return editor;
}

async function focusEnd(editor: Locator) {
    await editor.evaluate(el => {
        const instance = (window as any).monaco?.editor.getEditors().find((ed: any) => el.contains(ed.getDomNode()));
        if (instance) {
            instance.setPosition(instance.getModel().getPositionAt(instance.getValue().length));
            instance.focus();
        } else {
            const area = el.querySelector('textarea.ce-area') as HTMLTextAreaElement;
            area.focus();
            area.setSelectionRange(area.value.length, area.value.length);
        }
    });
}

const value = (editor: Locator) => editor.evaluate(el => {
    const instance = (window as any).monaco?.editor.getEditors().find((ed: any) => el.contains(ed.getDomNode()));
    return instance?.getValue() ?? (el.querySelector('textarea.ce-area') as HTMLTextAreaElement).value;
});

async function drag(page: Page, source: Locator, target: Locator) {
    const dataTransfer = await page.evaluateHandle(() => new DataTransfer());
    await source.dispatchEvent('dragstart', { dataTransfer });
    await target.dispatchEvent('drop', { dataTransfer });
    await source.dispatchEvent('dragend', { dataTransfer });
    await dataTransfer.dispose();
}

for (const surface of ['classic', 'wizard']) {
    for (const fallback of [true, false]) for (const mode of ['js', 'file']) {
        test(`${surface} ${mode} ${fallback ? 'textarea' : 'Monaco'}: channel mappings follow selection and insert through rail and code view`, async ({ page }) => {
            const writes = await open(page, surface, mode, fallback);
            const refs = rail(page, surface);
            await expect(mapping(refs, 'earlierLocal')).toHaveCount(1);
            await expect(mapping(refs, 'Get data from database')).toHaveCount(0);
            await selectDestination(page, surface, 1);
            const expected = ['sourceRule', 'earlierRule', 'Get data from database', 'selectedRule', 'selectedRuleLocal', 'nowstr', 'patID', 'previousResponse', 'selectedLocal', 'd4'];
            await expect.poll(async () => (await refs.locator('[draggable="true"][title]').allTextContents()).map(text => text.trim()).slice(-expected.length)).toEqual(expected);
            for (const excluded of ['sourceLocal', 'earlierLocal', 'earlierRuleLocal', 'previousResponseLocal', 'commented', 'selectedResponse', 'later', 'Later']) {
                await expect(mapping(refs, excluded)).toHaveCount(0);
            }
            const earlierToken = mode === 'js' ? "$('d4')" : '${d4.message}';
            await expect(mapping(refs, 'Get data from database')).toHaveAttribute('title', earlierToken);
            await expect(mapping(refs, 'Message Hash')).toHaveAttribute('title', mode === 'js' ? 'HashUtil.generate(connectorMessage.getEncodedData())' : '${HASH}');

            const editor = await codeField(page, mode, fallback);
            const before = await value(editor);
            await focusEnd(editor);
            await mapping(refs, 'nowstr').click();
            const variable = mode === 'js' ? "$('nowstr')" : '${nowstr}';
            await expect.poll(() => value(editor)).toBe(before + variable);
            await drag(page, mapping(refs, 'Get data from database'), editor.locator(fallback ? 'textarea.ce-area' : '.monaco-editor'));
            await expect.poll(() => value(editor)).toContain(earlierToken);
            // Actual HL7 metadata is stored in mirth_* map entries. The
            // connector message has no source/type/version bean properties.
            for (const [label, key] of [['Message Source', 'mirth_source'], ['Message Type', 'mirth_type'], ['Message Version', 'mirth_version']]) {
                const token = mode === 'js' ? `$('${key}')` : `\${${key}}`;
                await expect(mapping(refs, label)).toHaveAttribute('title', token);
                await focusEnd(editor);
                await mapping(refs, label).click();
                await expect.poll(() => value(editor)).toContain(token);
            }
            await editor.getByRole('button', { name: 'Open code view', exact: true }).click();
            const overlay = page.locator('.ce-popout-overlay');
            await expect(overlay.locator('.ce-popout-var').filter({ hasText: /^Get data from database$/ })).toHaveAttribute('title', earlierToken);
            await expect(overlay.locator('.ce-popout-var').filter({ hasText: /^selectedResponse$/ })).toHaveCount(0);
            await overlay.locator('.ce-popout-var').filter({ hasText: /^selectedLocal$/ }).click();
            await overlay.getByRole('button', { name: 'Back', exact: true }).click();
            const savedValue = await value(editor);
            await page.getByRole('button', { name: 'Save Changes', exact: true }).first().click();
            await expect.poll(() => writes.length).toBe(1);
            expect(writes[0].destinationConnectors.connector[1].properties[mode === 'js' ? 'script' : 'template']).toBe(savedValue);
        });
    }
}

test('Back to Channel after correcting a response transformer restores its destination and unsaved edits', async ({ page }) => {
    const writes = await open(page, 'classic');
    await page.route('**/api/javascript/_validate', route => route.fulfill({
        json: { error: route.request().postData()?.includes('var broken = ;') ? 'Syntax error.' : null },
    }));
    await selectDestination(page, 'classic', 2);
    const selectedRow = page.locator('.dest-grid tr.selected');
    await selectedRow.locator('input.grid-name').fill('Renamed sink');
    await selectDestination(page, 'classic', 0);
    const destination = page.locator('.dest-grid tbody tr').filter({ has: page.getByRole('cell', { name: '12', exact: true }) });
    await destination.locator('.status-cell').click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Edit Response', exact: true }).click();
    const script = page.locator('.step-editor-fill textarea.ce-area');
    await script.fill('var broken = ;');
    const back = page.getByRole('button', { name: 'Back to Channel', exact: true });
    await back.click();
    const error = page.getByRole('dialog', { name: 'Error validating response transformer steps' });
    await expect(error).toContainText('Syntax error.');
    await expect(page).toHaveURL(/\/response\/12$/);
    await error.getByRole('button', { name: 'Close', exact: true }).last().click();

    const corrected = "logger.info('corrected');";
    await script.fill(corrected);
    await back.click();
    await expect(page.getByRole('tab', { name: 'Destinations', selected: true })).toBeVisible();
    await expect(selectedRow.locator('td.num')).toHaveText('12');
    await expect(selectedRow.locator('input.grid-name')).toHaveValue('Renamed sink');
    await expect(page.getByRole('button', { name: 'Save Changes', exact: true })).toBeVisible();
    await page.getByRole('button', { name: /^Edit Response/ }).click();
    await expect(script).toHaveValue(corrected);
    expect(writes).toHaveLength(0);
});
