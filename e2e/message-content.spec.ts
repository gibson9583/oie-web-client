import type { Locator } from '@playwright/test';
import { test, expect } from './base.js';
import { mockEngine } from './mock.js';
import {
    XML, RAW, SERIALIZED_HL7, destination, escapePayload, fixtures, fixturesWithDestination, withDestinationResponse, withRawStage
} from './message-content-fixtures.js';

for (const { target, flagged } of [
    { target: 'source', flagged: 'source' }, { target: 'source', flagged: 'destination' },
    { target: 'destination', flagged: 'source' }, { target: 'destination', flagged: 'destination' }
]) {
    test(`double-clicking a ${target} row prepares its raw message when only the ${flagged} has reprocessing flags`, async ({ page }) => {
        await page.route('**/vendor/monaco/**', route => route.abort());
        const history = '<entry><string>replaced</string><boolean>false</boolean></entry>'
            + '<entry><string>reprocessed</string><boolean>true</boolean></entry>';
        const message = withDestinationResponse(XML, 'ok', 'RAW')
            .replace('<content class="linked-hash-map">', '<content class="linked-hash-map">' + (flagged === 'source' ? history : ''))
            .replace('<response><content>ok', '<sourceMapContent><content class="map">' + (flagged === 'destination' ? history : '')
                + '</content></sourceMapContent><response><content>ok')
            .replace('<response><content>ok', '<raw><content>destination raw</content></raw><response><content>ok')
            .replace('<string>nested</string>', '<string>destinationSet</string>');
        const sent: any[] = [];
        await mockEngine(page, {
            ...fixturesWithDestination,
            'GET /channels/c-started/messages/12345': message,
            'GET /channels/c-started/status': { dashboardStatus: {
                channelId: 'c-started', statusType: 'CHANNEL', childStatuses: { dashboardStatus:
                    [0, 1, 3].map(id => ({ channelId: 'c-started', metaDataId: id, name: `Connector ${id}`,
                        statusType: id ? 'DESTINATION_CONNECTOR' : 'SOURCE_CONNECTOR' })) }
            } },
            'POST /channels/c-started/messagesWithObj': async (req: any) => {
                if (target === 'source') {
                    expect(req.headers()['content-type']).toContain('application/xml');
                    sent.push(await page.evaluate(async xml => {
                        const { parseMessageDocument, readXStreamElement } = await import(String('/core/message-xml.js'));
                        return readXStreamElement(parseMessageDocument(xml).documentElement);
                    }, req.postData()));
                } else {
                    sent.push(req.postDataJSON()['com.mirth.connect.donkey.model.message.RawMessage']);
                }
                return { long: 1 };
            }
        });
        await page.goto('/messages/c-started');
        const source = target === 'source';
        const cell = page.getByRole('cell', { name: source ? '12345' : destination.connectorName, exact: true });
        await cell.dblclick();
        const dialog = page.getByRole('dialog', { name: 'Message', exact: true });
        await expect(dialog.locator('textarea.ce-area')).toHaveValue(source ? RAW.replaceAll('\r', '\n') : 'destination raw');
        const editor = dialog.locator('textarea.ce-area');
        await expect(editor).toBeFocused();
        expect(await editor.evaluate((el: HTMLTextAreaElement) => [el.selectionStart, el.selectionEnd, el.scrollTop])).toEqual([0, 0, 0]);
        const variables = dialog.getByRole('table').filter({ has: page.getByRole('columnheader', { name: 'Variable' }) });
        const hasFlags = target === flagged;
        const flags = hasFlags ? [{ string: 'replaced', boolean: false }, { string: 'reprocessed', boolean: true }] : [];
        const count = (source ? 5 : 0) + flags.length;
        await expect(variables.locator('tbody tr')).toHaveCount(count);
        const displayed = await variables.locator('tbody tr').evaluateAll(rows => rows.flatMap(row => {
            const [key, value] = row.querySelectorAll('input');
            return ['replaced', 'reprocessed'].includes(key.value) ? [{ string: key.value, boolean: value.checked, type: value.type }] : [];
        }));
        expect(displayed).toEqual(flags.map(entry => ({ ...entry, type: 'checkbox' })));
        const remove = dialog.getByRole('button', { name: 'Delete', exact: true });
        await expect(remove).toBeDisabled();
        await dialog.getByRole('button', { name: 'New', exact: true }).click();
        await expect(remove).toBeEnabled();
        await remove.click();
        await expect(variables.locator('tbody tr')).toHaveCount(count);
        await expect(dialog.getByRole('row', { name: 'Connector 1' }).getByRole('checkbox')).toBeChecked();
        await expect(dialog.getByRole('row', { name: 'Connector 3' }).getByRole('checkbox')).toBeChecked({ checked: source });
        expect(sent).toHaveLength(0);
        await dialog.getByRole('button', { name: 'Process Message' }).click();
        await expect(dialog).toHaveCount(0);
        expect(sent).toHaveLength(1);
        expect(sent[0].rawData).toBe(source ? RAW : 'destination raw');
        if (source) {
            expect(sent[0]).not.toHaveProperty('destinationMetaDataIds');
            expect(sent[0].sourceMap.entry).toContainEqual({ string: ['numeric', '000123'] });
            expect(sent[0].sourceMap.entry).toContainEqual({ string: ['controls', RAW] });
            expect(sent[0].sourceMap.entry).toContainEqual({ string: 'typedInteger', int: 17 });
            expect(sent[0].sourceMap.entry).toContainEqual({ string: 'typedBoolean', boolean: false });
            for (const flag of flags) expect(sent[0].sourceMap.entry).toContainEqual(flag);
            expect(sent[0].sourceMap.entry.map((entry: any) => Array.isArray(entry.string) ? entry.string[0] : entry.string).sort())
                .toEqual(['boolean', 'controls', 'numeric', 'typedBoolean', 'typedInteger', ...flags.map(flag => flag.string)].sort());
        } else {
            expect(sent[0].destinationMetaDataIds.int).toEqual([1]);
            expect(sent[0].sourceMap.entry).toEqual(flags);
        }
    });
}

test('short message windows keep the results header and rows accessible', async ({ page }) => {
    await mockEngine(page, fixtures);
    await page.setViewportSize({ width: 1280, height: 600 });
    await page.goto('/messages/c-started');
    const region = page.getByRole('region', { name: 'Message results' });
    const cell = region.getByRole('cell', { name: '12345', exact: true });
    await cell.waitFor({ state: 'visible' });
    async function expectRows() {
        const scroller = region.locator('.dt-wrap');
        await expect.poll(() => scroller.evaluate(el =>
            el.clientHeight - el.querySelector('thead')!.offsetHeight - el.querySelector('tbody tr')!.getBoundingClientRect().height
        )).toBeGreaterThanOrEqual(0);
        await expect(cell).toBeInViewport();
    }
    await expectRows();
    await page.setViewportSize({ width: 1280, height: 560 });
    await expectRows();
    await cell.dblclick();
    await page.getByRole('dialog', { name: 'Message', exact: true }).waitFor({ state: 'visible' });
});

test('first double-click after search keeps the results divider fixed and opens the clicked message once', async ({ page }) => {
    let discoveryReads = 0;
    await page.route('**/vendor/monaco/**', route => route.abort());
    await mockEngine(page, fixtures);
    await page.route('**/channels/c-started/status', route => { discoveryReads++; return route.fallback(); });
    await page.goto('/messages/c-started');
    const cell = page.getByRole('cell', { name: '12346', exact: true });
    const divider = page.locator('.split-handle[data-orient="v"][data-resize="next"]').last();
    await expect(cell).toBeVisible();
    const paneHeight = () => divider.evaluate(el => (el.nextElementSibling as HTMLElement).offsetHeight);
    const before = await paneHeight();
    await cell.dblclick();
    const dialog = page.getByRole('dialog', { name: 'Message', exact: true });
    await expect(dialog.locator('textarea.ce-area')).toHaveValue(/CURRENT-NCPDP/);
    expect(await paneHeight()).toBe(before);
    expect(discoveryReads).toBe(1);
});

test('untouched resend preserves application metadata, exact keys, signed zero and repeated BOMs', async ({ page }) => {
    const raw = '\uFEFF\uFEFFSYNTHETIC';
    const keys = ['replaced', 'reprocessed', '', ' ', '  padded  ', 'first\nsecond', 'firstsecond'];
    const strings = keys.map((key, i) => ({ string: [key, String(i)] }));
    const fields = strings.map(({ string: [key, value] }) => `<entry><string>${key}</string><string>${value}</string></entry>`).join('')
        + '<entry><string>signed</string><double>-0.0</double></entry><entry><null/><string>null key value</string></entry>';
    const message = withRawStage(raw, 'RAW').replace(/<sourceMapContent>[\s\S]*?<\/sourceMapContent>/,
        `<sourceMapContent><content class="map">${fields}</content></sourceMapContent>`);
    let posted: any;
    await mockEngine(page, { ...fixtures, 'GET /channels/c-started/messages/12345': message,
        'POST /channels/c-started/messagesWithObj': (req: any) => {
            posted = req.postDataJSON()['com.mirth.connect.donkey.model.message.RawMessage'];
            return { long: 1 };
        } });
    await page.goto('/messages/c-started');
    await page.getByRole('cell', { name: '12345', exact: true }).dblclick();
    const dialog = page.getByRole('dialog', { name: 'Message', exact: true });
    await expect(dialog.locator('.monaco-editor.focused')).toBeVisible();
    await dialog.getByRole('button', { name: 'Process Message' }).click();
    await expect(dialog).toHaveCount(0);
    expect(posted.rawData).toBe(raw);
    expect(posted.sourceMap.entry).toEqual([...strings, { string: 'signed', double: '-0.0' }, { null: '', string: 'null key value' }]);
});

for (const fallback of [false, true]) {
    test(`a long HL7 draft opens at its first segment in ${fallback ? 'the textarea' : 'Monaco'}`, async ({ page }) => {
        if (fallback) await page.route('**/vendor/monaco/**', route => route.abort());
        const raw = ['MSH|^~\\&|SYNTHETIC', ...Array.from({ length: 60 }, (_, i) => `OBX|${i + 1}|TX`)].join('\r');
        let submitted = '';
        await mockEngine(page, { ...fixtures, 'GET /channels/c-started/messages/12345': withRawStage(raw, 'HL7V2'),
            'POST /channels/c-started/messagesWithObj': (req: any) => { submitted = req.postData(); return { long: 1 }; } });
        await page.goto('/messages/c-started');
        await page.getByRole('cell', { name: '12345', exact: true }).dblclick();
        const dialog = page.getByRole('dialog', { name: 'Message', exact: true });
        if (fallback) {
            const editor = dialog.locator('textarea.ce-area');
            await expect(editor).toBeFocused();
            expect(await editor.evaluate((el: HTMLTextAreaElement) => [el.selectionStart, el.scrollTop])).toEqual([0, 0]);
        } else {
            const first = dialog.locator('.hl7-editor .view-line').first();
            await expect(first).toContainText('MSH|');
            await expect(first).toBeInViewport();
        }
        await page.keyboard.type('EDIT');
        await dialog.getByRole('button', { name: 'Process Message', exact: true }).click();
        await expect(dialog).toHaveCount(0);
        const payload = await page.evaluate(async xml => {
            const { parseMessageDocument } = await import(String('/core/message-xml.js'));
            return parseMessageDocument(xml).querySelector('rawData')?.textContent;
        }, submitted);
        expect(payload).toBe('EDIT' + raw);
    });
}

for (const fallback of [false, true]) {
    test(`resending mixed line endings preserves the BOM and untouched separators in ${fallback ? 'the textarea' : 'Monaco'}`, async ({ page }) => {
        if (fallback) await page.route('**/vendor/monaco/**', route => route.abort());
        const raw = '\uFEFFone\rtwo\r\nthree\nfour';
        let posted = '';
        await mockEngine(page, { ...fixtures, 'GET /channels/c-started/messages/12345': withRawStage(raw, 'RAW'),
            'POST /channels/c-started/messagesWithObj': (req: any) => { posted = req.postData(); return { long: 1 }; } });
        await page.goto('/messages/c-started');
        await page.getByRole('cell', { name: '12345', exact: true }).dblclick();
        const dialog = page.getByRole('dialog', { name: 'Message', exact: true });
        if (fallback) await expect(dialog.locator('textarea.ce-area')).toBeFocused();
        else await expect(dialog.locator('.monaco-editor.focused')).toBeVisible();
        await page.keyboard.type('added');
        await page.keyboard.press('Enter');
        await page.keyboard.press('ArrowDown');
        await page.keyboard.type('edited-');
        await dialog.getByRole('button', { name: 'Process Message' }).click();
        await expect(dialog).toHaveCount(0);
        const result = await page.evaluate(async xml => {
            const { parseMessageDocument } = await import(String('/core/message-xml.js'));
            return parseMessageDocument(xml).querySelector('rawData')?.textContent;
        }, posted);
        expect(result).toBe('\uFEFFadded\none\redited-two\r\nthree\nfour');
    });
}

for (const fallback of [false, true]) {
    for (const operation of ['Enter', 'undo', 'redo', 'second Enter', 'paste over selection']) {
        test(`LF after CR matches Swing after ${operation} in ${fallback ? 'the textarea' : 'Monaco'}`, async ({ page }) => {
            if (fallback) await page.route('**/vendor/monaco/**', route => route.abort());
            let posted = '';
            await mockEngine(page, { ...fixtures, 'GET /channels/c-started/messages/12345': withRawStage('AA\rX\nBB', 'RAW'),
                'POST /channels/c-started/messagesWithObj': (req: any) => { posted = req.postData(); return { long: 1 }; } });
            await page.goto('/messages/c-started');
            await page.getByRole('cell', { name: '12345', exact: true }).dblclick();
            const dialog = page.getByRole('dialog', { name: 'Message', exact: true });
            const area = dialog.locator('textarea.ce-area');
            if (fallback) await expect(area).toBeFocused();
            else await expect(dialog.locator('.monaco-editor.focused')).toBeVisible();
            await page.keyboard.press('ArrowDown');
            await page.keyboard.press('Home');
            if (operation === 'paste over selection') {
                await page.keyboard.press('Shift+ArrowRight');
                await page.evaluate(() => {
                    const data = new DataTransfer();
                    data.setData('text/plain', '\nY\r\nZ');
                    const paste = new Event('paste', { bubbles: true, cancelable: true });
                    Object.defineProperty(paste, 'clipboardData', { value: data });
                    document.activeElement!.dispatchEvent(paste);
                });
            } else await page.keyboard.press('Enter');
            if (operation === 'undo' || operation === 'redo') {
                if (fallback) {
                    await area.evaluate((_, redo) => {
                        document.execCommand('undo');
                        if (redo) document.execCommand('redo');
                    }, operation === 'redo');
                } else {
                    await dialog.locator('.monaco-editor').evaluate(async (el, redo) => {
                        const monaco = (window as any).monaco as typeof import('monaco-editor');
                        const model = monaco.editor.getEditors().find(ed => ed.getDomNode() === el)!.getModel()!;
                        await model.undo();
                        if (redo) await model.redo();
                    }, operation === 'redo');
                }
            } else if (operation === 'second Enter') await page.keyboard.press('Enter');
            const expected = operation === 'paste over selection' ? 'AA\r\nY\r\nZ\nBB'
                : operation === 'undo' ? 'AA\rX\nBB'
                : operation === 'second Enter' ? 'AA\r\n\nX\nBB' : 'AA\r\nX\nBB';
            const visible = expected.replace(/\r\n?/g, '\n');
            if (fallback) await expect(area).toHaveValue(visible);
            else await expect(dialog.locator('.view-line')).toHaveCount(visible.split('\n').length);
            await dialog.getByRole('button', { name: 'Process Message' }).click();
            await expect(dialog).toHaveCount(0);
            const raw = await page.evaluate(async xml => {
                const { parseMessageDocument } = await import(String('/core/message-xml.js'));
                return parseMessageDocument(xml).querySelector('rawData')?.textContent;
            }, posted);
            expect(raw).toBe(expected);
        });
    }
}

for (const fallback of [false, true]) {
    for (const selection of ['insert', 'replace across separator', 'replace separator']) {
        test(`literal multiline paste into a resend draft: ${selection} in ${fallback ? 'textarea' : 'Monaco'}`, async ({ page }) => {
            if (fallback) await page.route('**/vendor/monaco/**', route => route.abort());
            const original = 'AA\rX\nBB';
            const text = selection === 'replace separator' ? '\n' : 'C\nD\r\nE\r';
            let posted = '';
            await mockEngine(page, { ...fixtures, 'GET /channels/c-started/messages/12345': withRawStage(original, 'RAW'),
                'POST /channels/c-started/messagesWithObj': (req: any) => { posted = req.postData(); return { long: 1 }; } });
            await page.goto('/messages/c-started');
            await page.getByRole('cell', { name: '12345', exact: true }).dblclick();
            const dialog = page.getByRole('dialog', { name: 'Message', exact: true });
            const area = dialog.locator('textarea.ce-area');
            if (fallback) await expect(area).toBeFocused();
            else await expect(dialog.locator('.monaco-editor.focused')).toBeVisible();
            const start = selection === 'insert' ? 0 : selection === 'replace separator' ? 2 : 1;
            const end = selection === 'insert' ? 0 : selection === 'replace separator' ? 3 : 4;
            for (let i = 0; i < start; i++) await page.keyboard.press('ArrowRight');
            for (let i = start; i < end; i++) await page.keyboard.press('Shift+ArrowRight');
            await page.evaluate(value => {
                const clipboard = new DataTransfer();
                clipboard.setData('text/plain', value);
                const event = new Event('paste', { bubbles: true, cancelable: true });
                Object.defineProperty(event, 'clipboardData', { value: clipboard });
                document.activeElement!.dispatchEvent(event);
            }, text);
            const expected = original.slice(0, start) + text + original.slice(end);
            const visible = expected.replace(/\r\n?/g, '\n');
            if (fallback) await expect(area).toHaveValue(visible);
            else await expect(dialog.locator('.view-line')).toHaveCount(visible.split('\n').length);
            await dialog.getByRole('button', { name: 'Process Message' }).click();
            await expect(dialog).toHaveCount(0);
            const raw = await page.evaluate(async xml => {
                const { parseMessageDocument } = await import(String('/core/message-xml.js'));
                return parseMessageDocument(xml).querySelector('rawData')?.textContent;
            }, posted);
            expect(raw).toBe(expected);
        });
    }
}

for (const fallback of [false, true]) {
    for (const action of ['copy', 'cut']) {
        test(`resend ${action} and paste round-trips raw separators in ${fallback ? 'the textarea' : 'Monaco'}`, async ({ page }) => {
            if (fallback) await page.route('**/vendor/monaco/**', route => route.abort());
            const original = 'AA\rX\r\nY\nBB';
            let posted = '';
            await mockEngine(page, { ...fixtures, 'GET /channels/c-started/messages/12345': withRawStage(original, 'RAW'),
                'POST /channels/c-started/messagesWithObj': (req: any) => { posted = req.postData(); return { long: 1 }; } });
            await page.goto('/messages/c-started');
            await page.getByRole('cell', { name: '12345', exact: true }).dblclick();
            const dialog = page.getByRole('dialog', { name: 'Message', exact: true });
            const area = dialog.locator('textarea.ce-area');
            if (fallback) await expect(area).toBeFocused();
            else await expect(dialog.locator('.monaco-editor.focused')).toBeVisible();
            for (let i = 0; i < 6; i++) await page.keyboard.press('Shift+ArrowRight');
            const data = await page.evaluate(type => {
                const clipboard = new DataTransfer();
                const event = new Event(type, { bubbles: true, cancelable: true });
                Object.defineProperty(event, 'clipboardData', { value: clipboard });
                document.activeElement!.dispatchEvent(event);
                return Object.fromEntries(clipboard.types.map(key => [key, clipboard.getData(key)]));
            }, action);
            expect(data['text/plain']).toBe('AA\rX\r\nY');
            if (action === 'cut') {
                if (fallback) await expect(area).toHaveValue('\nBB');
                else await expect(dialog.locator('.view-line')).toHaveCount(2);
            }
            await page.evaluate(items => {
                const clipboard = new DataTransfer();
                for (const [key, value] of Object.entries(items)) clipboard.setData(key, value);
                // Exercise platforms that normalize plain text on its way back.
                clipboard.setData('text/plain', items['text/plain'].replace(/\r\n?/g, '\n'));
                const event = new Event('paste', { bubbles: true, cancelable: true });
                Object.defineProperty(event, 'clipboardData', { value: clipboard });
                document.activeElement!.dispatchEvent(event);
            }, data);
            await dialog.getByRole('button', { name: 'Process Message' }).click();
            await expect(dialog).toHaveCount(0);
            const raw = await page.evaluate(async xml => {
                const { parseMessageDocument } = await import(String('/core/message-xml.js'));
                return parseMessageDocument(xml).querySelector('rawData')?.textContent;
            }, posted);
            expect(raw).toBe(original);
        });
    }
}

for (const operation of ['Enter', 'undo', 'redo', 'type after two joins', 'type at adjacent carets']) {
    test(`multi-caret CRLF editing preserves the visible and submitted message after ${operation}`, async ({ page }) => {
        const bothJoin = operation === 'type after two joins';
        const original = bothJoin ? 'AA\rX\rBB' : 'AA\rX\nBB';
        let posted = '';
        await mockEngine(page, { ...fixtures, 'GET /channels/c-started/messages/12345': withRawStage(original, 'RAW'),
            'POST /channels/c-started/messagesWithObj': (req: any) => { posted = req.postData(); return { long: 1 }; } });
        await page.goto('/messages/c-started');
        await page.getByRole('cell', { name: '12345', exact: true }).dblclick();
        const dialog = page.getByRole('dialog', { name: 'Message', exact: true });
        const editor = dialog.locator('.monaco-editor.focused');
        await expect(editor).toBeVisible();
        await page.keyboard.press('ArrowDown');
        await page.keyboard.press('Home');
        await editor.evaluate(async (el, adjacent) => {
            const monaco = (window as any).monaco as typeof import('monaco-editor');
            const instance = monaco.editor.getEditors().find(ed => ed.getDomNode() === el)!;
            await instance.getAction('editor.action.insertCursorBelow')!.run();
            if (adjacent) instance.setSelections([new monaco.Selection(1, 3, 1, 3), new monaco.Selection(2, 1, 2, 1)]);
        }, operation === 'type at adjacent carets');
        await page.keyboard.press('Enter');
        if (bothJoin || operation === 'type at adjacent carets') await page.keyboard.type('!');
        const visible = await editor.evaluate(async (el, action) => {
            const monaco = (window as any).monaco as typeof import('monaco-editor');
            const model = monaco.editor.getEditors().find(ed => ed.getDomNode() === el)!.getModel()!;
            if (action === 'undo' || action === 'redo') await model.undo();
            if (action === 'redo') await model.redo();
            return model.getValue(monaco.editor.EndOfLinePreference.LF);
        }, operation);
        const expected = operation === 'type at adjacent carets' ? 'AA\n!\r\n!X\nBB'
            : bothJoin ? 'AA\r\n!X\r\n!BB' : operation === 'undo' ? original : 'AA\r\nX\n\nBB';
        expect(visible).toBe(expected.replace(/\r\n?/g, '\n'));
        await dialog.getByRole('button', { name: 'Process Message' }).click();
        await expect(dialog).toHaveCount(0);
        const raw = await page.evaluate(async xml => {
            const { parseMessageDocument } = await import(String('/core/message-xml.js'));
            return parseMessageDocument(xml).querySelector('rawData')?.textContent;
        }, posted);
        expect(raw).toBe(expected);
    });
}

test('Native textarea undo restores a removed CR after a prior edit and a redo', async ({ page }) => {
    await page.route('**/vendor/monaco/**', route => route.abort());
    const raw = 'one\rtwo\r\nthree\nfour';
    let posted = '';
    await mockEngine(page, { ...fixtures, 'GET /channels/c-started/messages/12345': withRawStage(raw, 'RAW'),
        'POST /channels/c-started/messagesWithObj': (req: any) => { posted = req.postData(); return { long: 1 }; } });
    await page.goto('/messages/c-started');
    await page.getByRole('cell', { name: '12345', exact: true }).dblclick();
    const dialog = page.getByRole('dialog', { name: 'Message', exact: true });
    const area = dialog.locator('textarea.ce-area');
    await expect(area).toBeFocused();
    await page.keyboard.type('EDIT ');
    // Commit the prefix as its own native undo group across all three browsers.
    await area.evaluate(() => {
        document.execCommand('undo');
        document.execCommand('redo');
    });
    await expect(area).toHaveValue('EDIT one\ntwo\nthree\nfour');
    await area.evaluate((el: HTMLTextAreaElement) => {
        const offset = el.value.indexOf('\n');
        el.setSelectionRange(offset, offset + 1);
    });
    await page.keyboard.press('Delete');
    await expect(area).toHaveValue('EDIT onetwo\nthree\nfour');
    for (const command of ['undo', 'redo', 'undo']) {
        await area.evaluate((_, action) => document.execCommand(action), command);
        await expect(area).toHaveValue(command === 'redo' ? 'EDIT onetwo\nthree\nfour' : 'EDIT one\ntwo\nthree\nfour');
    }
    await dialog.getByRole('button', { name: 'Process Message' }).click();
    await expect(dialog).toHaveCount(0);
    const result = await page.evaluate(async xml => {
        const { parseMessageDocument } = await import(String('/core/message-xml.js'));
        return parseMessageDocument(xml).querySelector('rawData')?.textContent;
    }, posted);
    expect(result).toBe('EDIT ' + raw);
});

test('Monaco undo restores a removed CR after a prior edit and a redo', async ({ page }) => {
    const raw = 'one\rtwo\r\nthree\nfour';
    let posted = '';
    await mockEngine(page, { ...fixtures, 'GET /channels/c-started/messages/12345': withRawStage(raw, 'RAW'),
        'POST /channels/c-started/messagesWithObj': (req: any) => { posted = req.postData(); return { long: 1 }; } });
    await page.goto('/messages/c-started');
    await page.getByRole('cell', { name: '12345', exact: true }).dblclick();
    const dialog = page.getByRole('dialog', { name: 'Message', exact: true });
    await expect(dialog.locator('.monaco-editor.focused')).toBeVisible();
    await page.keyboard.type('EDIT ');
    await dialog.locator('.monaco-editor').evaluate(async el => {
        const monaco = (window as any).monaco as typeof import('monaco-editor');
        const model = monaco.editor.getEditors().find(ed => ed.getDomNode() === el)!.getModel()!;
        model.pushStackElement();
        const range = new monaco.Range(1, model.getLineMaxColumn(1), 2, 1);
        model.pushEditOperations(null, [{ range, text: '' }], () => null);
        model.pushStackElement();
        await model.undo();
        await model.redo();
        await model.undo();
    });
    await dialog.getByRole('button', { name: 'Process Message' }).click();
    await expect(dialog).toHaveCount(0);
    const result = await page.evaluate(async xml => {
        const { parseMessageDocument } = await import(String('/core/message-xml.js'));
        return parseMessageDocument(xml).querySelector('rawData')?.textContent;
    }, posted);
    expect(result).toBe('EDIT ' + raw);
});

for (const retry of [false, true]) {
    test(`a resend draft survives a search refresh ${retry ? 'during discovery retry' : 'after opening'} and preserves ordered source-map values`, async ({ page }) => {
        const ordered = '<list><int>10</int><string>middle</string><int>20</int></list>';
        const message = withRawStage('ORIGINAL', 'RAW').replace(/<sourceMapContent>[\s\S]*?<\/sourceMapContent>/,
            `<sourceMapContent><content class="map"><entry><string>values</string>${ordered}</entry></content></sourceMapContent>`);
        let release!: () => void, refreshStarted = false;
        const gate = new Promise<void>(resolve => { release = resolve; });
        const posts: string[] = [];
        await mockEngine(page, { ...fixtures, 'GET /channels/c-started/messages/12345': message,
            'POST /channels/c-started/messagesWithObj': (req: any) => { posts.push(req.postData()); return { long: 1 }; } });
        await page.goto('/messages/c-started');
        const row = page.getByRole('cell', { name: '12345', exact: true });
        await expect(row).toBeVisible();
        await page.route(url => url.pathname.endsWith('/c-started/messages'), async route => {
            refreshStarted = true;
            await gate;
            await route.fallback();
        });
        await page.getByRole('button', { name: 'Search', exact: true }).click();
        await expect.poll(() => refreshStarted).toBe(true);
        let statusReads = 0;
        if (retry) await page.route('**/c-started/status', async route => {
            if (++statusReads === 1) await route.fulfill({ status: 503, body: 'Undeployed' });
            else await route.fallback();
        });
        await row.dblclick();
        const dialog = page.getByRole('dialog', { name: 'Message', exact: true });
        const failed = page.getByRole('dialog', { name: 'Unable to Load Destinations' });
        await expect(retry ? failed : dialog).toBeVisible();
        release();
        await expect(page.getByLabel('Message results', { exact: true })).toHaveAttribute('aria-busy', 'false');
        if (retry) {
            await failed.getByRole('button', { name: 'Retry' }).click();
            await expect(dialog).toBeVisible();
            expect(statusReads).toBe(2);
        }
        await dialog.getByRole('button', { name: 'Process Message' }).click();
        await expect(dialog).toHaveCount(0);
        expect(posts).toHaveLength(1);
        expect(posts[0]).toContain('<rawData>ORIGINAL</rawData>');
        expect(posts[0]).toContain(ordered);
    });
}

test('the full-screen message tree filters XML fields and keeps the text view available', async ({ page }) => {
    const payload = '<order id="123"><items><item>alpha</item><item>beta</item></items><constructor>kept</constructor></order>';
    await mockEngine(page, { ...fixtures, 'GET /channels/c-started/messages/12345': withRawStage(payload, 'XML') });
    await page.goto('/messages/c-started');
    await page.getByText('12345', { exact: true }).click();
    await expect(page.getByRole('radio', { name: 'Tree View' })).toHaveCount(0);
    const open = page.getByRole('button', { name: 'Full Screen' });
    await open.press('Enter');

    const dialog = page.getByRole('dialog', { name: 'Message 12345 — Source — Raw' });
    const textView = dialog.getByRole('radio', { name: 'Text', exact: true });
    const treeView = dialog.getByRole('radio', { name: 'Tree View' });
    await expect(textView).toBeChecked();
    await textView.focus();
    await page.keyboard.down('ArrowRight');
    await page.waitForTimeout(50);
    await page.keyboard.up('ArrowRight');
    await expect(treeView).toBeChecked();
    await expect(dialog.locator('pre')).toBeHidden();
    const tree = dialog.getByRole('region', { name: 'Message tree' });
    await expect(tree.getByRole('gridcell', { name: '@id' })).toBeVisible();
    await expect(tree.getByRole('gridcell', { name: 'constructor' })).toBeVisible();
    await expect(tree.getByRole('gridcell', { name: 'beta', exact: true })).toHaveCount(0);
    const filter = tree.getByRole('searchbox', { name: 'Filter fields' });
    await filter.fill('beta');
    await expect(tree.getByRole('gridcell', { name: 'beta', exact: true })).toBeVisible();
    await expect(tree.getByRole('gridcell', { name: 'alpha', exact: true })).toHaveCount(0);
    await filter.fill('missing');
    await expect(tree.getByText('No matching fields')).toBeVisible();
    await filter.fill('');
    await expect(tree.getByRole('gridcell', { name: 'beta', exact: true })).toHaveCount(0);
    await tree.getByRole('button', { name: 'Expand all' }).click();
    await expect(tree.getByRole('gridcell', { name: 'beta', exact: true })).toBeVisible();

    await textView.click();
    await expect(dialog.locator('pre')).toContainText('beta');
    await expect(tree).toBeHidden();
    await page.setViewportSize({ width: 375, height: 720 });
    await treeView.click();
    await expect(tree.getByRole('gridcell', { name: 'beta', exact: true })).toBeVisible();
    const bounds = (await dialog.boundingBox())!;
    expect(bounds.x).toBeGreaterThanOrEqual(0);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(375);
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(open).toBeFocused();
});

test('the message browser tree hides empty rows and expands or collapses a selected branch', async ({ page }) => {
    const payload = '<order><items><item><name>alpha</name></item><empty/></items><notes><note>beta</note></notes></order>';
    await mockEngine(page, { ...fixtures, 'GET /channels/c-started/messages/12345': withRawStage(payload, 'XML') });
    await page.goto('/messages/c-started');
    await page.getByText('12345', { exact: true }).click();
    await page.getByRole('button', { name: 'Full Screen' }).click();
    const dialog = page.getByRole('dialog', { name: 'Message 12345 — Source — Raw' });
    await dialog.getByRole('radio', { name: 'Tree View' }).click();
    const tree = dialog.getByRole('region', { name: 'Message tree' });
    const items = tree.getByRole('row').filter({ has: page.getByRole('gridcell', { name: 'items', exact: true }) });
    await items.click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Expand All', exact: true }).click();
    await expect(tree.getByRole('gridcell', { name: 'alpha', exact: true })).toBeVisible();
    await expect(tree.getByRole('gridcell', { name: 'beta', exact: true })).toHaveCount(0);

    const hideEmpty = tree.getByRole('button', { name: 'Hide empty fields' });
    await hideEmpty.click();
    await expect(hideEmpty).toHaveAttribute('aria-pressed', 'true');
    await expect(tree.getByRole('gridcell', { name: 'empty', exact: true })).toHaveCount(0);
    await dialog.getByRole('radio', { name: 'Text', exact: true }).click();
    await dialog.getByRole('radio', { name: 'Tree View' }).click();
    await expect(tree.getByRole('gridcell', { name: 'alpha', exact: true })).toBeVisible();
    await expect(tree.getByRole('gridcell', { name: 'empty', exact: true })).toHaveCount(0);
    await hideEmpty.click();
    await expect(hideEmpty).toHaveAttribute('aria-pressed', 'false');
    await expect(tree.getByRole('gridcell', { name: 'empty', exact: true })).toBeVisible();
    await items.focus();
    const actions = tree.getByRole('button', { name: 'Actions for items' });
    await page.keyboard.press('F2');
    await expect(actions).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('menuitem', { name: 'Collapse All', exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(actions).toBeFocused();
    await page.keyboard.press('Enter');
    await page.getByRole('menuitem', { name: 'Collapse All', exact: true }).click();
    await expect(tree.getByRole('gridcell', { name: 'alpha', exact: true })).toHaveCount(0);
});

test('the full-screen message tree inspects a JSON response body and falls back for malformed XML', async ({ page }) => {
    const response = '<response><status>SENT</status><statusMessage>Complete</statusMessage>'
        + '<message>{"items":[{"state":"accepted","count":9223372036854775807}]}</message></response>';
    const message = withDestinationResponse(withRawStage('<broken>', 'XML'), response, 'JSON');
    await mockEngine(page, { ...fixturesWithDestination, 'GET /channels/c-started/messages/12345': message });
    await page.goto('/messages/c-started');
    await page.getByText('12345', { exact: true }).click();
    await page.getByRole('button', { name: 'Full Screen' }).click();
    let dialog = page.getByRole('dialog', { name: 'Message 12345 — Source — Raw' });
    await dialog.getByRole('radio', { name: 'Tree View' }).click();
    await expect(dialog.getByText('This payload could not be parsed as XML.')).toBeVisible();
    await dialog.getByRole('radio', { name: 'Text', exact: true }).click();
    await expect(dialog.locator('pre')).toContainText('<broken>');
    await dialog.getByRole('button', { name: 'Close' }).last().click();

    await page.getByRole('cell', { name: destination.connectorName, exact: true }).click();
    await page.getByRole('tab', { name: 'Response', exact: true }).click();
    await page.getByRole('button', { name: 'Full Screen' }).click();
    dialog = page.getByRole('dialog', { name: 'Message 12345 — Test Sender — Response' });
    await dialog.getByRole('radio', { name: 'Tree View' }).click();
    await expect(dialog.getByText('Complete')).toBeVisible();
    const tree = dialog.getByRole('region', { name: 'Message tree' });
    await tree.getByRole('searchbox', { name: 'Filter fields' }).fill('accepted');
    await expect(tree.getByRole('gridcell', { name: 'accepted', exact: true })).toBeVisible();
    await tree.getByRole('searchbox', { name: 'Filter fields' }).fill('count');
    await expect(tree.getByRole('gridcell', { name: '9223372036854775807', exact: true })).toBeVisible();
    await expect(tree.getByText('statusMessage')).toHaveCount(0);
    await dialog.getByRole('button', { name: 'Close' }).last().click();

    await page.getByRole('cell', { name: '12345', exact: true }).click();
    await page.getByRole('tab', { name: 'Processed Raw', exact: true }).click();
    await page.getByRole('button', { name: 'Full Screen' }).click();
    dialog = page.getByRole('dialog', { name: 'Message 12345 — Source — Processed Raw' });
    await expect(dialog.locator('pre')).toHaveText('null');
    await expect(dialog.getByRole('radio', { name: 'Tree View' })).toHaveCount(0);
});

async function expectPatientName(tree: Locator) {
    const field = tree.page().getByRole('gridcell', { name: 'PID.5', exact: true });
    const row = tree.getByRole('row').filter({ has: field });
    await expect(row.getByRole('gridcell').getByText('SAMPLE^PERSON', { exact: true })).toBeVisible();
    await expect(row.getByRole('button', { name: 'Actions for PID.5', exact: true })).toBeVisible();
}

test('the full-screen HL7v2 tree reuses serialization and retries through Web Support', async ({ page }) => {
    const hl7 = 'MSH|^~\\&|TEST|SENDER|RECV|FAC|20261116||ADT^A01|TREE001|P|2.5.1\rPID|1||||SAMPLE^PERSON';
    const payloads: string[] = [];
    let release!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    await mockEngine(page, {
        ...fixtures,
        'GET /channels/c-started/messages/12345': withRawStage(hl7, 'HL7V2'),
        'GET /channels/c-started': { __status: 403 },
        'GET /webplugins': { __status: 404 },
        'GET /extensions/websupport/webplugins': [],
        'POST /extensions/websupport/datatypes/_serialize?dataType=HL7V2': async (req: { postData: () => string }) => {
            payloads.push(req.postData());
            if (payloads.length === 1) {
                await pending;
                return { __status: 503 };
            }
            return { format: 'xml', data: SERIALIZED_HL7, meta: { root: 'ADT-A01 (2.5.1)', descriptions: { 'PID.5': 'Patient Name' } } };
        }
    });
    await page.goto('/messages/c-started');
    await page.getByText('12345', { exact: true }).click();
    await page.getByRole('button', { name: 'Full Screen' }).click();
    const dialog = page.getByRole('dialog', { name: 'Message 12345 — Source — Raw' });
    try {
        await dialog.getByRole('radio', { name: 'Tree View' }).click();
        await expect(dialog.getByRole('status')).toHaveText('Building message tree…');
        await expect.poll(() => payloads).toEqual([hl7]);
    } finally {
        release();
    }
    await expect(dialog.getByRole('status')).toContainText('The engine could not build this HL7v2 tree.');
    await dialog.getByRole('radio', { name: 'Text', exact: true }).click();
    await expect(dialog.locator('pre')).toContainText('SAMPLE^PERSON');
    await dialog.getByRole('radio', { name: 'Tree View' }).click();
    await dialog.getByRole('button', { name: 'Retry', exact: true }).click();
    const tree = dialog.getByRole('region', { name: 'Message tree' });
    await expect(tree.getByText('Parsed with engine defaults because the channel settings are unavailable.')).toBeVisible();
    await tree.getByRole('searchbox', { name: 'Filter fields' }).fill('Patient Name');
    await expectPatientName(tree);
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Full Screen' }).click();
    await dialog.getByRole('radio', { name: 'Tree View' }).click();
    await dialog.getByRole('searchbox', { name: 'Filter fields' }).fill('Patient Name');
    await expectPatientName(tree);
    expect(payloads).toEqual([hl7, hl7]);
});

test('the HL7v2 tree uses the delimiter configured for each stored stage', async ({ page }) => {
    const msh = 'MSH|^~\\&|TEST|SENDER|RECV|FAC|20261116||ADT^A01|TREE001|P|2.5.1';
    const pid = 'PID|1||||SAMPLE^PERSON';
    const raw = msh + '#' + pid;
    const encoded = msh + '%' + pid + '%NTE|1||Line 1\nLine 2';
    const encodedXml = SERIALIZED_HL7.replace('</HL7Message>',
        '<NTE><NTE.1><NTE.1.1>1</NTE.1.1></NTE.1><NTE.2/><NTE.3><NTE.3.1>Line 1&#10;Line 2</NTE.3.1></NTE.3></NTE></HL7Message>');
    const message = withRawStage(raw, 'HL7V2').replace(/<encoded>[\s\S]*?<\/encoded>/, () =>
        `<encoded><content>${escapePayload(encoded)}</content><dataType>HL7V2</dataType></encoded>`);
    const payloads: string[] = [];
    await mockEngine(page, {
        ...fixtures,
        'GET /channels/c-started/messages/12345': message,
        'GET /channels/c-started': { channel: { id: 'c-started', sourceConnector: {
            transformer: {
                inboundProperties: { serializationProperties: { segmentDelimiter: '#', convertLineBreaks: true } },
                outboundProperties: { deserializationProperties: { segmentDelimiter: '%' } }
            }
        } } },
        ...Object.fromEntries([
            ['segmentDelimiter=#\nconvertLineBreaks=true', SERIALIZED_HL7],
            ['segmentDelimiter=%\nconvertLineBreaks=false', encodedXml]
        ].map(([properties, data]) => [
            `POST /datatypes/_serialize?dataType=HL7V2&props=${encodeURIComponent(properties)}`,
            (req: { postData: () => string }) => {
                payloads.push(req.postData());
                return { format: 'xml', data };
            }
        ]))
    });
    await page.goto('/messages/c-started');
    await page.getByText('12345', { exact: true }).click();
    for (const stage of ['Raw', 'Encoded']) {
        await page.getByRole('tab', { name: stage, exact: true }).click();
        await page.getByRole('button', { name: 'Full Screen' }).click();
        const dialog = page.getByRole('dialog', { name: `Message 12345 — Source — ${stage}` });
        await dialog.getByRole('radio', { name: 'Tree View' }).click();
        await dialog.getByRole('searchbox', { name: 'Filter fields' }).fill('PID.5');
        await expectPatientName(dialog.getByRole('region', { name: 'Message tree' }));
        if (stage === 'Encoded') {
            await dialog.getByRole('searchbox', { name: 'Filter fields' }).fill('NTE.3');
            await expect(dialog.getByRole('gridcell', { name: 'Line 1 Line 2' }).locator('.mt-text'))
                .toHaveAttribute('title', 'Line 1\nLine 2');
        }
        await page.keyboard.press('Escape');
    }
    expect(payloads).toEqual([raw, encoded]);
});

test('untyped source ACKs get field tooltips while RAW and untyped responses stay in Text', async ({ page }) => {
    // OIE 4.6.0 stores source Response without a dataType, including generated ACKs.
    const ack = 'MSH_^~\\&_RECV_FAC_TEST_SENDER_20261209__ACK^A01^ACK_20261209_P_2.5.1\rMSA_AA_TREE001';
    const sourceResponse = '<response><status>SENT</status><statusMessage>HL7v2 ACK successfully generated.</statusMessage>'
        + `<message>${escapePayload(ack)}</message></response>`;
    const message = XML.replace('</connectorMessage>', () => `<response><content>${escapePayload(sourceResponse)}</content></response></connectorMessage>`);
    const rawResponse = '<response><status>SENT</status><message>{"items":[1]}</message></response>';
    const serializedBodies: string[] = [];
    await mockEngine(page, {
        ...fixturesWithDestination,
        'GET /channels/c-started/messages/12345': withDestinationResponse(message, rawResponse, 'RAW'),
        'GET /webplugins': { __status: 404 },
        'GET /extensions/websupport/webplugins': [],
        'POST /extensions/websupport/datatypes/_serialize?dataType=HL7V2': (request: { postData: () => string }) => {
            serializedBodies.push(request.postData());
            return {
                format: 'xml',
                data: '<HL7Message><MSA><MSA.1><MSA.1.1>AA</MSA.1.1></MSA.1></MSA></HL7Message>',
                meta: { descriptions: { 'MSA.1': 'Acknowledgment Code' } }
            };
        }
    });
    await page.goto('/messages/c-started');
    const fieldTooltip = '[data-tooltip="MSA-1 · Acknowledgment Code"]';
    for (const [cell, connector, expectedText] of [
        ['12345', 'Source', 'MSA_AA_TREE001'],
        [destination.connectorName, destination.connectorName, '"items"']
    ]) {
        await page.getByRole('cell', { name: cell, exact: true }).click();
        await page.getByRole('tab', { name: 'Response', exact: true }).click();
        if (connector === 'Source') {
            await expect(page.locator(fieldTooltip)).toHaveText('AA');
        }
        await page.getByRole('button', { name: 'Full Screen' }).click();
        const dialog = page.getByRole('dialog', { name: `Message 12345 — ${connector} — Response` });
        await expect(dialog.locator('pre')).toContainText(expectedText);
        await expect(dialog.getByRole('radio', { name: 'Tree View' })).toHaveCount(0);
        if (connector === 'Source') {
            await expect(dialog.locator(fieldTooltip)).toHaveText('AA');
        }
        await page.keyboard.press('Escape');
    }
    expect(serializedBodies).toEqual([ack]);
});

test('message detail negotiates XML, copies exact controls, and leaves no browser storage', async ({ page }) => {
    const requests: string[] = [];
    await mockEngine(page, { ...fixtures, 'GET /channels/c-started/messages/12345': (request: any) => {
        requests.push(request.headers().accept);
        return request.headers().accept === 'application/xml' ? XML : { __status: 500, body: 'JSON serialization failed' };
    } });
    await page.addInitScript(() => Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
        writeText: async (value: string) => { (window as any).copiedMessage = value; }
    } }));
    await page.goto('/messages/c-started');
    await page.getByText('12345', { exact: true }).click();
    await page.getByRole('button', { name: 'Copy', exact: true }).click();
    expect(await page.evaluate(() => (window as any).copiedMessage)).toBe(RAW);
    expect(requests).toEqual(['application/xml']);
    for (const [tab, expected] of [['Encoded', '000123'], ['Transformed', 'false'], ['Processed Raw', 'null']]) {
        await page.getByRole('tab', { name: tab, exact: true }).click();
        await page.getByRole('button', { name: 'Copy', exact: true }).click();
        expect(await page.evaluate(() => (window as any).copiedMessage)).toBe(expected);
    }
    expect(await page.evaluate(() => JSON.stringify({ local: localStorage, session: sessionStorage }))).not.toContain('SYNTHETIC-NCPDP');
});

test('message list XML rejects malformed documents and unexpected list content', async ({ page }) => {
    await mockEngine(page);
    await page.goto('/channels');
    const errors = await page.evaluate(async () => {
        const { parseMessageListXml } = await import(String('/core/message-xml.js'));
        return ['<list><message>', '<message><messageId>1</messageId></message>',
            '<list><error>unavailable</error></list>', '<list>unavailable</list>'].map(xml => {
            try { parseMessageListXml(xml); return null; }
            catch (error) { return (error as Error).message; }
        });
    });
    expect(errors).toEqual(Array(4).fill('Engine returned invalid message XML'));
});

for (const failure of ['malformed', 'invalid reference']) {
    test(`message detail ${failure} rejects safely without a JSON retry`, async ({ page }) => {
        let calls = 0;
        const bad = failure === 'malformed' ? '<message><content>broken' : '<message><content>&#xD800;</content></message>';
        await mockEngine(page, { ...fixtures, 'GET /channels/c-started/messages/12345': () => { calls++; return bad; } });
        await page.goto('/messages/c-started');
        await page.getByText('12345', { exact: true }).click();
        await expect(page.getByRole('dialog', { name: 'Error', exact: true })).toContainText('invalid message XML');
        expect(calls).toBe(1);
        await expect(page.locator('.content-toolbar')).toHaveCount(0);
    });
}

test('message detail can retry a rejected XML response without keeping stale content', async ({ page }) => {
    let calls = 0;
    await mockEngine(page, { ...fixtures, 'GET /channels/c-started/messages/12345': () => ++calls === 1 ? '<message>broken' : XML });
    await page.goto('/messages/c-started');
    await page.getByText('12345', { exact: true }).click();
    const error = page.getByRole('dialog', { name: 'Error', exact: true });
    await expect(error).toContainText('invalid message XML');
    await error.getByRole('button', { name: 'Close', exact: true }).last().click();
    await page.getByText('12345', { exact: true }).click();
    await expect(page.locator('.content-toolbar').locator('..').locator('pre')).toContainText('SYNTHETIC-NCPDP');
    expect(calls).toBe(2);
});
