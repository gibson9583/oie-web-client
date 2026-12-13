import type { Request } from '@playwright/test';
import { test, expect } from './base.js';
import { mockEngine } from './mock.js';
import { makeChannel } from './connector-fixtures.js';

const invalidScript = 'var invalid = ;';
const syntaxError = 'Error on line 1: syntax error.';
const warning = (page: import('@playwright/test').Page) => page.getByRole('dialog', { name: 'Warning', exact: true });

for (const surface of ['edit', 'guided'] as const) {
    test(`${surface} saves a channel with an invalid script disabled and suppresses the requested deploy`, async ({ page }) => {
        let channel = makeChannel('scripts');
        channel.deployScript = invalidScript;
        const submitted: boolean[] = [];
        const validated: string[] = [];
        let deploys = 0;
        const scripts = [channel.deployScript, channel.undeployScript, channel.preprocessingScript, channel.postprocessingScript];
        await mockEngine(page, {
            'GET /channels/scripts': () => ({ channel }),
            'PUT /channels/scripts': (req: Request) => {
                channel = req.postDataJSON().channel;
                submitted.push(channel.exportData.metadata.enabled);
                return true;
            },
            'POST /javascript/_validate': (req: Request) => {
                const script = req.postData() || '';
                validated.push(script);
                return { error: script === invalidScript ? syntaxError : null };
            },
            'POST /channels/scripts/_deploy': () => { deploys++; return ''; },
        });
        if (surface === 'edit') await page.route('**/vendor/monaco/**', route => route.abort());
        await page.goto(`/channels/scripts/${surface}`);
        await page.locator('.view-body input').first().fill('Scripts draft');
        if (surface === 'edit') {
            await page.getByRole('button', { name: 'Deploy Channel', exact: true }).click();
            await page.getByRole('dialog', { name: 'Deploy Channel', exact: true })
                .getByRole('button', { name: 'Save and Deploy', exact: true }).click();
        } else {
            await page.getByRole('button', { name: 'Save & Deploy', exact: true }).click();
        }
        await expect(warning(page)).toContainText('Channel saved disabled');
        await expect(warning(page)).toContainText(`Deploy script: ${syntaxError}`);
        expect(submitted).toEqual([false]);
        expect(validated.sort()).toEqual(scripts.sort());
        expect(deploys).toBe(0);

        if (surface === 'edit') {
            await warning(page).getByRole('button', { name: 'Close', exact: true }).last().click();
            await page.getByRole('tab', { name: 'Scripts', exact: true }).click();
            await page.locator('textarea.ce-area').fill('return;');
            await page.getByRole('button', { name: 'Deploy Channel', exact: true }).click();
            await page.getByRole('dialog', { name: 'Deploy Channel', exact: true })
                .getByRole('button', { name: 'Save and Deploy', exact: true }).click();
            await expect(warning(page)).toContainText('Enable and save the channel before deploying.');
            expect(submitted).toEqual([false, false]);
            expect(deploys).toBe(0);
        }
    });
}

test('Enable checks fresh scripts, enabling only valid channels in a mixed selection', async ({ page }) => {
    const list = ['Good', 'Invalid', 'Unavailable', 'Changed'].map(name => {
        const channel = makeChannel(name.toLowerCase());
        channel.name = name;
        channel.exportData = { metadata: { enabled: false } };
        return channel;
    });
    let changedReads = 0;
    const enabled: string[] = [];
    await mockEngine(page, {
        'GET /channels': { list: { channel: list } },
        'GET /channels/*': (req: Request) => {
            const channel = structuredClone(list.find(entry => entry.id === new URL(req.url()).pathname.split('/').at(-1)));
            if (channel.id === 'invalid') channel.deployScript = invalidScript;
            if (channel.id === 'unavailable') channel.deployScript = '// unavailable';
            if (channel.id === 'changed' && ++changedReads > 1) channel.deployScript = invalidScript;
            return { channel };
        },
        'POST /javascript/_validate': (req: Request) => {
            if (req.postData() === '// unavailable') return { __status: 503, body: { error: 'Compiler offline' } };
            return { error: req.postData() === invalidScript ? syntaxError : null };
        },
        'POST /channels/*/enabled/true': (req: Request) => {
            enabled.push(new URL(req.url()).pathname.split('/')[3]);
            return '';
        },
    });
    await page.goto('/channels');
    for (const [index, channel] of list.entries()) {
        await page.getByRole('gridcell', { name: channel.name, exact: true }).click({ modifiers: index ? ['ControlOrMeta'] : [] });
    }
    await page.getByRole('button', { name: 'Enable Channel', exact: true }).click();
    await expect(warning(page)).toContainText('Invalid: Deploy script');
    await expect(warning(page)).toContainText('Unavailable: Validation unavailable for the Deploy script');
    await expect(warning(page)).toContainText('Changed: The channel changed during validation');
    expect(enabled).toEqual(['good']);
});

for (const absent of [false, true]) {
    test(`channel save ${absent ? 'works without the optional plugin' : 'blocks enabled saves when the validator fails'}`, async ({ page }) => {
        const channel = makeChannel('optional-validator');
        let writes = 0;
        await mockEngine(page, {
            'GET /channels/optional-validator': { channel },
            'GET /webplugins': absent ? { __status: 404 } : [],
            'GET /extensions/websupport/webplugins': { __status: 404 },
            'POST /javascript/_validate': { __status: 503, body: { error: 'Compiler offline' } },
            'PUT /channels/optional-validator': () => { writes++; return true; },
        });
        await page.goto('/channels/optional-validator/edit');
        if (absent) {
            const unsupported = warning(page).filter({ hasText: 'The Web Support plugin is not installed' });
            await unsupported.getByRole('button', { name: 'Close', exact: true }).last().click();
        }
        await page.locator('.view-body input').first().fill('Script changes');
        await page.getByRole('button', { name: 'Save Changes', exact: true }).click();
        if (absent) await expect.poll(() => writes).toBe(1);
        else {
            await expect(page.getByRole('dialog', { name: 'Error', exact: true })).toContainText('Validation unavailable');
            expect(writes).toBe(0);
        }
    });
}

test('an explicitly disabled draft saves during a validator outage and deploy requires explicit re-enabling', async ({ page }) => {
    let channel = makeChannel('disabled-draft');
    channel.exportData = { metadata: { enabled: false } };
    const enabledFlags: boolean[] = [];
    let offline = true, deploys = 0;
    await mockEngine(page, {
        'GET /channels/disabled-draft': () => ({ channel }),
        'PUT /channels/disabled-draft': (request: Request) => {
            channel = request.postDataJSON().channel;
            enabledFlags.push(channel.exportData.metadata.enabled);
            return true;
        },
        'POST /javascript/_validate': () => offline ? { __status: 503, body: { error: 'Compiler offline' } } : { error: null },
        'POST /channels/disabled-draft/_deploy': () => { deploys++; return ''; },
    });
    await page.goto('/channels/disabled-draft/edit');
    await page.locator('.view-body input').first().fill('Disabled script draft');

    const deploy = page.getByRole('button', { name: 'Deploy Channel', exact: true });
    const confirmation = page.getByRole('dialog', { name: 'Deploy Channel', exact: true });
    await deploy.click();
    await confirmation.getByRole('button', { name: 'Save and Deploy', exact: true }).click();
    await expect(warning(page)).toContainText('Channel saved disabled without script validation');
    expect(enabledFlags).toEqual([false]);
    expect(deploys).toBe(0);
    await warning(page).getByRole('button', { name: 'Close', exact: true }).last().click();

    offline = false;
    await deploy.click();
    await expect(warning(page)).toContainText('Enable and save the channel before deploying.');
    expect(deploys).toBe(0);
    await warning(page).getByRole('button', { name: 'Close', exact: true }).last().click();

    // Debug Deploy also saves first. A working validator and an unchanged
    // disabled channel must never let that path send a deploy request.
    await page.getByRole('button', { name: 'Debug Channel', exact: true }).click();
    await page.getByRole('button', { name: 'Debug Deploy', exact: true }).click();
    await expect(warning(page)).toContainText('Enable and save the channel before deploying.');
    expect(deploys).toBe(0);
    expect(enabledFlags).toEqual([false]);
    await warning(page).getByRole('button', { name: 'Close', exact: true }).last().click();

    await page.getByRole('checkbox', { name: 'Enabled', exact: true }).check();
    await deploy.click();
    await confirmation.getByRole('button', { name: 'Save and Deploy', exact: true }).click();
    await expect.poll(() => deploys).toBe(1);
    expect(enabledFlags).toEqual([false, true]);
});

test('guided deployment retry cannot deploy after the channel is saved disabled', async ({ page }) => {
    let channel = makeChannel('disabled-retry');
    let deploys = 0;
    await mockEngine(page, {
        'GET /channels/disabled-retry': () => ({ channel }),
        'PUT /channels/disabled-retry': (request: Request) => {
            channel = request.postDataJSON().channel;
            return true;
        },
        'POST /channels/disabled-retry/_deploy': () => {
            deploys++;
            return { __status: 503, body: { error: 'Deployment unavailable' } };
        },
    });
    await page.goto('/channels/disabled-retry/guided');
    await page.getByRole('button', { name: 'Deploy', exact: true }).click();
    const failure = page.getByRole('dialog', { name: 'Channel Deployment Failed', exact: true });
    await expect(failure).toContainText('Deployment unavailable');
    await failure.getByRole('button', { name: 'Close', exact: true }).last().click();
    await expect(page.getByRole('button', { name: 'Retry Deploy', exact: true })).toBeVisible();

    await page.locator('.wiz-step', { hasText: 'Channel Options' }).click();
    await page.getByRole('checkbox', { name: 'Channel enabled', exact: true }).uncheck();
    await page.getByRole('button', { name: 'Save & Deploy', exact: true }).click();
    await expect(warning(page)).toContainText('Enable and save the channel before deploying.');
    expect(channel.exportData.metadata.enabled).toBe(false);
    expect(deploys).toBe(1);
    await warning(page).getByRole('button', { name: 'Close', exact: true }).last().click();

    await page.goto('/channels/disabled-retry/guided');
    await page.getByRole('button', { name: 'Deploy', exact: true }).click();
    await expect(warning(page)).toContainText('Enable and save the channel before deploying.');
    expect(deploys).toBe(1);
});

test('a script validation response from a retired session cannot save the channel', async ({ page }) => {
    const channel = makeChannel('script-session');
    let held = false, writes = 0;
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    await mockEngine(page, {
        'GET /channels/script-session': { channel },
        'POST /javascript/_validate': async (request: Request) => {
            if (request.postData() === channel.preprocessingScript) {
                held = true;
                await gate;
            }
            return { error: syntaxError };
        },
        'PUT /channels/script-session': () => { writes++; return true; },
    });
    try {
        await page.goto('/channels/script-session/edit');
        await page.locator('.view-body input').first().fill('Unsaved script draft');
        await page.getByRole('button', { name: 'Save Changes', exact: true }).click();
        await expect.poll(() => held).toBe(true);
        await page.evaluate(async () => {
            const session = await import(String('/core/engine-fetch.js'));
            session.discardEngineResponses();
        });
        release();
        await expect(page.locator('.content-row')).not.toHaveAttribute('aria-busy', 'true');
        expect(writes).toBe(0);
        await expect(warning(page)).toHaveCount(0);
    } finally { release(); }
});

test('Debug Deploy keeps the checked options after saving a valid channel', async ({ page }) => {
    let channel = makeChannel('debug-scripts');
    await mockEngine(page, {
        'GET /channels/debug-scripts': () => ({ channel }),
        'PUT /channels/debug-scripts': (request: Request) => {
            channel = request.postDataJSON().channel;
            return true;
        },
    });
    await page.goto('/channels/debug-scripts/edit');
    await page.locator('.view-body input').first().fill('Debug scripts draft');
    await page.getByRole('button', { name: 'Debug Channel', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Debug Channel Deploy Options', exact: true });
    await dialog.getByRole('checkbox', { name: 'Source connector scripts', exact: true }).check();
    await dialog.getByRole('checkbox', { name: 'Destination response transformer', exact: true }).check();

    const deploy = page.waitForRequest(request =>
        request.method() === 'POST' && new URL(request.url()).pathname === '/api/channels/debug-scripts/_deploy');
    await dialog.getByRole('button', { name: 'Debug Deploy', exact: true }).click();
    expect(new URL((await deploy).url()).searchParams.get('debugOptions')).toBe('f,f,t,f,f,f,t');
});
