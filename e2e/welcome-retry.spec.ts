import type { Page } from '@playwright/test';
import { test, expect } from './base.js';
import { mockEngine, login } from './mock.js';
import { welcomeFixtures, type Stage } from './welcome-fixtures.js';

const PASSWORD = 'FirstAcceptedPassword1!';
const welcome = (page: Page) => page.getByRole('dialog', { name: 'Welcome to Open Integration Engine', exact: true });
const profileField = (page: Page, label: string) => welcome(page).locator('.field', { has: page.getByText(label, { exact: true }) }).locator('input');
const passwordFields = (page: Page) => welcome(page).locator('input[type=password]');
const error = (page: Page) => page.getByRole('dialog', { name: 'Error', exact: true });
const dismissError = (page: Page) => error(page).getByRole('button', { name: 'Close', exact: true }).last().click();
const finish = (page: Page) => welcome(page).getByRole('button', { name: 'Finish', exact: true }).click();
async function fillPassword(page: Page, value = PASSWORD) {
    await passwordFields(page).nth(0).fill(value);
    await passwordFields(page).nth(1).fill(value);
}

async function setup(page: Page, fail: Stage | null = null) {
    const { fixtures, calls } = welcomeFixtures(fail);
    await mockEngine(page, fixtures);
    await page.goto('/');
    await login(page);
    await expect(welcome(page)).toBeVisible();
    return { calls };
}

test('Welcome serializes Finish, prevents pending dismissal and snapshots profile before awaiting', async ({ page }) => {
    const { calls } = await setup(page);
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    await page.route('**/api/users/1/password', async route => {
        await held;
        await route.fallback();
    });
    try {
        await fillPassword(page);
        await profileField(page, 'First Name').fill('Submitted');
        const button = welcome(page).getByRole('button', { name: 'Finish', exact: true });
        await button.evaluate(button => { (button as HTMLButtonElement).click(); (button as HTMLButtonElement).click(); });
        await expect(welcome(page)).toHaveAttribute('aria-busy', 'true');
        await page.keyboard.press('Escape');
        await expect(welcome(page)).toBeVisible();
        expect(await profileField(page, 'First Name').evaluate(input => !!input.closest('[inert]'))).toBe(true);
        await profileField(page, 'First Name').evaluate(input => { (input as HTMLInputElement).value = 'Late programmatic change'; });
        release();
        await expect(page.locator('.shell')).toBeVisible();
        expect(calls.passwords).toEqual([PASSWORD]);
        expect(calls.profiles).toHaveLength(1);
        expect(calls.profiles[0].firstName).toBe('Submitted');
    } finally { release(); }
});

test('Welcome cancellation clears password fields and a later login starts without a receipt', async ({ page }) => {
    const { calls } = await setup(page, 'profile');
    await fillPassword(page);
    await finish(page);
    await dismissError(page);
    await passwordFields(page).evaluateAll(inputs => { (window as any).closedPasswordFields = inputs; });
    await page.keyboard.press('Escape');
    await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible();
    expect(calls.logouts).toBe(1);
    expect(await page.evaluate(() => (window as any).closedPasswordFields.map((input: HTMLInputElement) => input.value))).toEqual(['', '']);
    await login(page);
    await expect(welcome(page)).toBeVisible();
    await fillPassword(page);
    await finish(page);
    await expect(error(page)).toContainText('Password was recently used');
    expect(calls.passwords).toEqual([PASSWORD, PASSWORD]);
});

test('Welcome reload cannot inherit an accepted-password receipt or stored plaintext', async ({ page }) => {
    const { calls } = await setup(page, 'profile');
    await fillPassword(page);
    await finish(page);
    await dismissError(page);
    expect(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))).not.toContain(PASSWORD);
    await page.reload();
    await expect(welcome(page)).toBeVisible();
    await expect(passwordFields(page).nth(0)).toHaveValue('');
    await fillPassword(page);
    await finish(page);
    await expect(error(page)).toContainText('Password was recently used');
    expect(calls.passwords).toEqual([PASSWORD, PASSWORD]);
    expect(calls.profiles).toHaveLength(1);
    expect(calls.preferences).toBe(0);
});

for (const stage of ['firstlogin', 'password', 'profile', 'preference', 'scope'] as const) {
    test(`Welcome engine/account replacement during ${stage} cannot continue the old login`, async ({ page }) => {
        let release!: () => void;
        const held = new Promise<void>(resolve => { release = resolve; });
        const calls: string[] = [];
        let who = 0;
        let waiting = false;
        const result = async (name: string, ok: any = '') => {
            calls.push(name);
            if (name === stage) { waiting = true; await held; }
            return ok;
        };
        await mockEngine(page, {
            'GET /users/current': () => who ? { user: { id: who, username: who === 1 ? 'admin' : 'replacement' } } : { __status: 401 },
            'POST /users/_login': () => { who = 1; return { status: 'SUCCESS' }; },
            'GET /users/1/preferences/firstlogin': () => result('firstlogin', 'true'),
            'GET /users/2/preferences/firstlogin': 'false',
            'PUT /users/1/password': () => result('password'),
            'PUT /users/1': () => result('profile'),
            'PUT /users/1/preferences/firstlogin': () => result('preference'),
            'GET /server/id': () => who === 1 ? result('scope', 'old-engine') : 'replacement-engine',
            'POST /users/_logout': () => { calls.push('logout'); return ''; },
        });
        try {
            await page.goto('/');
            await login(page);
            if (stage !== 'firstlogin') { await fillPassword(page); await finish(page); }
            await expect.poll(() => waiting).toBe(true);
            who = 2;
            await page.context().addCookies([{ name: 'oie-engine', value: 'k:replacement', url: page.url() }]);
            release();
            await expect(page.locator('.statusbar')).toContainText('as replacement');
            expect(calls).toEqual(['firstlogin', 'password', 'profile', 'preference', 'scope'].slice(0,
                ['firstlogin', 'password', 'profile', 'preference', 'scope'].indexOf(stage) + 1));
            expect(await page.evaluate(async () => (await import(String('/core/store.js'))).scopedKey('probe'))).toBe('probe:replacement-engine:2');
        } finally { release(); }
    });
}

test.describe('Welcome retry and dialog parity', () => {
    const PASSWORD = 'WelcomeReviewPassword1!';
    const welcome = (page: Page) => page.getByRole('dialog', { name: 'Welcome to Open Integration Engine', exact: true });
    const error = (page: Page) => page.getByRole('dialog', { name: 'Error', exact: true });
    async function fillPassword(page: Page) {
        const inputs = welcome(page).locator('input[type=password]');
        await inputs.nth(0).fill(PASSWORD);
        await inputs.nth(1).fill(PASSWORD);
    }

    test('Welcome retries a committed firstlogin preference after its response is lost without resaving password or profile', async ({ page }) => {
        let authed = false;
        let firstlogin = 'true';
        const passwords: string[] = [];
        const preferences: string[] = [];
        let profileWrites = 0;
        await mockEngine(page, {
            'GET /users/current': () => authed ? { user: { id: 1, username: 'admin' } } : { __status: 401 },
            'POST /users/_login': () => { authed = true; return { status: 'SUCCESS' }; },
            'GET /users/*/preferences/firstlogin': () => firstlogin,
            'PUT /users/1/password': (request: any) => {
                passwords.push(request.postData() || '');
                return passwords.length === 1 ? '' : { list: { string: ['Password was recently used'] } };
            },
            'PUT /users/1': () => { profileWrites++; return ''; },
        });
        await page.route('**/api/users/1/preferences/firstlogin', async route => {
            if (route.request().method() !== 'PUT') return route.fallback();
            firstlogin = route.request().postData() || '';
            preferences.push(firstlogin);
            if (preferences.length === 1) return route.abort('connectionreset');
            await route.fulfill({ status: 200, body: '' });
        });
        await page.goto('/');
        await login(page);
        await fillPassword(page);
        await welcome(page).getByRole('button', { name: 'Finish', exact: true }).click();
        await expect(error(page)).toBeVisible();
        expect(firstlogin).toBe('false');
        await error(page).getByRole('button', { name: 'Close', exact: true }).last().click();
        await expect(welcome(page).getByRole('status')).toHaveText('Your password and profile were saved. Select Finish to retry the remaining changes.');
        await welcome(page).getByRole('button', { name: 'Finish', exact: true }).click();
        await expect(page.locator('.shell')).toBeVisible();
        expect(passwords).toEqual([PASSWORD]);
        expect(profileWrites).toBe(1);
        expect(preferences).toEqual(['false', 'false']);
        await page.reload();
        await expect(page.locator('.shell')).toBeVisible();
        await expect(welcome(page)).toHaveCount(0);
        expect(passwords).toEqual([PASSWORD]);
        expect(profileWrites).toBe(1);
        expect(preferences).toEqual(['false', 'false']);
    });

    for (const stage of ['profile', 'preference'] as const) {
        test(`Welcome DOM fallback serializes Finish and retries only unfinished writes after ${stage} failure`, async ({ page }) => {
            let authed = false;
            let release!: () => void;
            const held = new Promise<void>(resolve => { release = resolve; });
            const passwords: string[] = [];
            let profileWrites = 0;
            let preferenceWrites = 0;
            await mockEngine(page, {
                'GET /users/current': () => authed ? { user: { id: 1, username: 'admin' } } : { __status: 401 },
                'POST /users/_login': () => { authed = true; return { status: 'SUCCESS' }; },
                'GET /users/*/preferences/firstlogin': 'true',
                'PUT /users/1/password': async (request: any) => {
                    passwords.push(request.postData() || '');
                    await held;
                    return passwords.length === 1 ? '' : { list: { string: ['Password was recently used'] } };
                },
                'PUT /users/1': () => ++profileWrites === 1 && stage === 'profile'
                    ? { __status: 500, body: { message: 'Profile write failed' } } : '',
                'PUT /users/1/preferences/firstlogin': () => ++preferenceWrites === 1 && stage === 'preference'
                    ? { __status: 500, body: { message: 'Preference write failed' } } : '',
            });
            try {
                await page.goto('/');
                await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeEnabled();
                await page.evaluate(async () => { (await import(String('/core/ui.js'))).setDialogRenderer(null); });
                await login(page);
                await fillPassword(page);
                const finish = welcome(page).getByRole('button', { name: 'Finish', exact: true });
                await finish.evaluate(button => { (button as HTMLButtonElement).click(); (button as HTMLButtonElement).click(); });
                await expect.poll(() => passwords.length).toBe(1);
                await expect(welcome(page)).toHaveAttribute('aria-busy', 'true');
                await page.keyboard.press('Escape');
                await welcome(page).getByRole('button', { name: 'Close', exact: true }).click();
                await expect(welcome(page)).toBeVisible();
                expect(profileWrites).toBe(0);
                expect(preferenceWrites).toBe(0);
                release();
                await expect(error(page)).toContainText(stage === 'profile' ? 'Profile write failed' : 'Preference write failed');
                await error(page).getByRole('button', { name: 'Close', exact: true }).last().click();
                await expect(welcome(page)).not.toHaveAttribute('aria-busy');
                await finish.click();
                await expect(page.locator('.shell')).toBeVisible();
                expect(passwords).toEqual([PASSWORD]);
                expect(profileWrites).toBe(stage === 'profile' ? 2 : 1);
                expect(preferenceWrites).toBe(stage === 'preference' ? 2 : 1);
            } finally { release(); }
        });
    }
});
