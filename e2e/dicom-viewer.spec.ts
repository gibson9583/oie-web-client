import { test, expect } from './base.js';
import { mockEngine } from './mock.js';
import { CID, MID, DICOM_B64, FIXTURES } from './dicom-viewer-fixtures.js';

/*
 * DICOM attachment viewer (plugins/attachment-dicomviewer). Covers the layout
 * and interaction contract: the toolbar sits ABOVE the image (so controls never
 * fall below the fold in a short detail pane), the header rides beside it,
 * multi-frame objects get a filmstrip, and Full Screen is the app's own modal
 * carrying the SAME live viewer rather than a flat snapshot.
 *
 * The fixture is a real 16x16, 3-frame, 8-bit MONOCHROME2 Secondary Capture
 * object (Explicit VR LE), so dicom-parser and the render path run for real —
 * the engine's reassembly endpoint returns exactly this Base64.
 */

// Three encapsulated frames. Decoding is controlled in the test below; the
// DICOM parser still reads real transfer syntax, offset table and item lengths.
function encapsulatedFixture() {
    const raw = Buffer.from(DICOM_B64, 'base64');
    const syntax = raw.indexOf(Buffer.from('1.2.840.10008.1.2.1'));
    const oldLength = raw.readUInt16LE(syntax - 2);
    const jpegSyntax = Buffer.from('1.2.840.10008.1.2.4.50\0');
    const prefix = Buffer.from(raw.subarray(0, syntax));
    prefix.writeUInt16LE(jpegSyntax.length, syntax - 2);
    const changed = Buffer.concat([prefix, jpegSyntax, raw.subarray(syntax + oldLength)]);
    const pixel = changed.indexOf(Buffer.from('e07f10004f42', 'hex'));
    const offsets = Buffer.alloc(12);
    offsets.writeUInt32LE(12, 4); offsets.writeUInt32LE(24, 8);
    const fragment = Buffer.from('feff00e004000000ffd8ffd9', 'hex');
    return Buffer.concat([changed.subarray(0, pixel), Buffer.from('e07f10004f420000fffffffffeff00e00c000000', 'hex'),
        offsets, fragment, fragment, fragment, Buffer.from('feffdde000000000', 'hex')]).toString('base64');
}

/** Select the message and open its Attachments tab, where the viewer mounts. */
async function openViewer(page: any) {
    await page.goto('/messages/' + CID);
    await page.locator('table.msg-table tbody tr').first().click();
    await page.getByRole('tab', { name: 'Attachments', exact: true }).click();
    // The toolbar is the first thing the parsed object renders.
    await expect(page.getByRole('button', { name: 'Fit', exact: true })).toBeVisible({ timeout: 15000 });
}

test.beforeEach(async ({ page }) => {
    await mockEngine(page, FIXTURES);
});

test('late JPEG frame decode cannot repaint the newly selected frame', async ({ page }) => {
    await mockEngine(page, { ...FIXTURES,
        ['POST /channels/' + CID + '/messages/' + MID + '/_getDICOMMessage']: encapsulatedFixture(),
    });
    await page.addInitScript(() => {
        const decode = window.createImageBitmap.bind(window);
        (window as any).pendingDicomDecodes = [];
        window.createImageBitmap = (() => new Promise(resolve => {
            (window as any).pendingDicomDecodes.push(async (color: string) => {
                const canvas = document.createElement('canvas'); canvas.width = 2; canvas.height = 2;
                const ctx = canvas.getContext('2d')!; ctx.fillStyle = color; ctx.fillRect(0, 0, 2, 2);
                resolve(await decode(canvas));
            });
        })) as typeof window.createImageBitmap;
    });
    await openViewer(page);
    await expect.poll(() => page.evaluate(() => (window as any).pendingDicomDecodes.length)).toBe(1);
    await page.getByTitle('Next frame (→)').click();
    await expect.poll(() => page.evaluate(() => (window as any).pendingDicomDecodes.length)).toBe(2);
    await page.evaluate(() => (window as any).pendingDicomDecodes[1]('blue'));
    const pixel = () => page.locator('canvas').first().evaluate(canvas =>
        Array.from((canvas as HTMLCanvasElement).getContext('2d')!.getImageData(0, 0, 1, 1).data));
    await expect.poll(pixel).toEqual([0, 0, 255, 255]);
    await page.evaluate(() => (window as any).pendingDicomDecodes[0]('red'));
    await expect.poll(pixel).toEqual([0, 0, 255, 255]);
});

test('renders the parsed object with the toolbar above the image', async ({ page }) => {
    await openViewer(page);

    // Inline the toolbar carries the dimensions dicom-parser read out of the
    // fixture; the full caption is the dialog's title, asserted below.
    await expect(page.getByText('16×16', { exact: true })).toBeVisible();

    // Controls exist and, crucially, sit ABOVE the image: the toolbar's bottom
    // edge is above the canvas's top edge, so a short pane never buries them.
    const fit = page.getByRole('button', { name: 'Fit', exact: true });
    await expect(fit).toBeVisible();
    await expect(page.getByRole('button', { name: '1:1', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Auto', exact: true })).toBeVisible();
    const toolbar = (await fit.boundingBox())!;
    const canvas = (await page.locator('canvas').first().boundingBox())!;
    expect(toolbar.y + toolbar.height).toBeLessThanOrEqual(canvas.y + 1);

    // Header fields parsed from the object.
    await expect(page.getByText('E2E^VIEWER')).toBeVisible();
    await expect(page.getByText('E2E001')).toBeVisible();
});

test('multi-frame objects get a filmstrip that drives the frame', async ({ page }) => {
    await openViewer(page);

    const frames = page.getByRole('button', { name: /^Frame \d+$/ });
    await expect(frames).toHaveCount(3);
    await expect(frames.nth(0)).toHaveAttribute('aria-pressed', 'true');

    await frames.nth(2).click();
    await expect(frames.nth(2)).toHaveAttribute('aria-pressed', 'true');
    await expect(frames.nth(0)).toHaveAttribute('aria-pressed', 'false');
});

test('Full Screen opens the live viewer as a modal, not a snapshot', async ({ page }) => {
    await openViewer(page);

    await page.getByRole('button', { name: /Full Screen/ }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await expect(page.locator('.modal-overlay')).toHaveCount(1);
    // The dialog titles itself with what was parsed.
    await expect(dialog.getByText(/DICOM object . 16.16, 3 frames/)).toBeVisible();

    // The live controls came with it — a snapshot would carry none of these.
    await expect(dialog.getByRole('button', { name: 'Fit', exact: true })).toBeVisible();
    await expect(dialog.getByRole('button', { name: '1:1', exact: true })).toBeVisible();
    await expect(dialog.getByRole('button', { name: /^Frame \d+$/ })).toHaveCount(3);

    // Dismissal is the dialog's own — header close and footer Close — with no
    // third exit competing in the toolbar.
    await expect(dialog.locator('.modal-foot').getByRole('button', { name: 'Close' })).toBeVisible();
    await expect(page.getByRole('button', { name: /Exit Full Screen/ })).toHaveCount(0);

    await page.keyboard.press('Escape');
    await expect(page.locator('.modal-overlay')).toHaveCount(0);
    // Back in the pane, still live.
    await expect(page.getByRole('button', { name: /Full Screen/ })).toBeVisible();
});

test('1:1 and Fit drive the canvas transform', async ({ page }) => {
    await openViewer(page);
    const canvas = page.locator('canvas').first();

    /* Drive 1:1 FIRST and take the baseline there. Sampling the opening state
       instead would race the initial fit: the stage is measured by a
       ResizeObserver, so the zoom is still 1 for a frame or two after mount and
       the baseline would coincidentally equal 1:1. */
    await page.getByRole('button', { name: '1:1', exact: true }).click();
    await expect(page.getByText('100%', { exact: true })).toBeVisible();
    const oneToOne = await canvas.getAttribute('style');

    // Fit re-derives the zoom from the stage; a 16x16 object in the pane lands
    // well above actual size, so both the label and the transform move.
    await page.getByRole('button', { name: 'Fit', exact: true }).click();
    await expect(page.getByText('100%', { exact: true })).toHaveCount(0);
    expect(await canvas.getAttribute('style')).not.toBe(oneToOne);
});

for (const outcome of ['save', 'write-failure']) {
    test(`Save DICOM ${outcome} settles without stale dialogs or unhandled rejection`, async ({ page }) => {
        const errors: string[] = [];
        page.on('pageerror', error => errors.push(error.message));
        await mockEngine(page, { ...FIXTURES, 'GET /session-expiry-probe': { __status: 401 } });
        await page.addInitScript(outcome => {
            (window as any).dicomSave = { writes: 0, closes: 0 };
            (window as any).showSaveFilePicker = async () => {
                await new Promise<void>(resolve => { (window as any).dicomSave.release = resolve; });
                return { createWritable: async () => {
                    if (outcome === 'write-failure') throw new Error('DICOM file unavailable');
                    return {
                        write: async (blob: Blob) => { (window as any).dicomSave.writes++; (window as any).dicomSave.bytes = blob.size; },
                        close: async () => { (window as any).dicomSave.closes++; },
                        abort: async () => {},
                    };
                } };
            };
        }, outcome);
        await openViewer(page);
        await page.getByRole('button', { name: 'Save DICOM', exact: true }).click();
        await expect.poll(() => page.evaluate(() => typeof (window as any).dicomSave.release)).toBe('function');
        await page.evaluate(() => (window as any).dicomSave.release());
        if (outcome === 'write-failure') {
            await expect(page.getByRole('dialog', { name: 'Error', exact: true })).toContainText('DICOM file unavailable');
        } else {
            await expect.poll(() => page.evaluate(() => (window as any).dicomSave.closes)).toBe(1);
            expect(await page.evaluate(() => (window as any).dicomSave.bytes)).toBe(Buffer.from(DICOM_B64, 'base64').length);
        }
        expect(await page.evaluate(() => (window as any).dicomSave.writes)).toBe(outcome === 'save' ? 1 : 0);
        expect(errors).toEqual([]);
    });
}

test('Open with targets one fragment and Automatic restores one whole-message DICOM viewer', async ({ page }) => {
    const path = `/channels/${CID}/messages/${MID}/attachments`;
    const fragments = ['first', 'second'].map(id => ({ id, type: 'DICOM' }));
    await mockEngine(page, {
        ...FIXTURES,
        [`GET ${path}`]: { list: { attachment: fragments } },
        [`GET ${path}/first`]: { ...fragments[0], content: Buffer.from('first fragment').toString('base64') },
        [`GET ${path}/second`]: { ...fragments[1], content: Buffer.from('second fragment').toString('base64') }
    });
    await openViewer(page);
    const choice = page.getByRole('combobox', { name: /Open with/i });
    const fit = page.getByRole('button', { name: 'Fit', exact: true });
    await expect(choice).toHaveCount(1);
    const fragment = page.getByRole('combobox', { name: 'Attachment', exact: true });
    await expect(fragment).toHaveCount(0);
    await choice.selectOption('textviewer');
    await expect(page.getByText('first fragment', { exact: true })).toBeVisible();
    await fragment.selectOption('second');
    await expect(page.getByText('second fragment', { exact: true })).toBeVisible();
    await expect(fit).toHaveCount(0);
    await choice.selectOption('');
    await expect(fit).toBeVisible();
    await expect(fragment).toHaveCount(0);
    await expect(page.getByText('second fragment', { exact: true })).toHaveCount(0);
});
