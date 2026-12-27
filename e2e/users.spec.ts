import { test, expect } from './base.js';
import { mockEngine } from './mock.js';

test.beforeEach(async ({ page }) => {
    await mockEngine(page);
});

async function openNewUser(page: any) {
    await page.goto('/');
    await page.getByRole('button', { name: 'Users', exact: true }).click();
    await page.getByRole('button', { name: 'New User' }).click();
}

test('New User is blocked (and not created) when the password violates the policy', async ({ page }) => {
    let createPosted = false;
    await mockEngine(page, {
        // The engine's check-only endpoint returns policy violations.
        'POST /users/_checkPassword': { string: ['Password is too short. Minimum length is 8 characters'] },
    });
    page.on('request', (r) => {
        if (r.method() === 'POST' && new URL(r.url()).pathname === '/api/users') createPosted = true;
    });

    await openNewUser(page);
    await page.locator('.modal input[type=text]').first().fill('newguy');
    const pw = page.locator('.modal input[type=password]');
    await pw.nth(0).fill('weak');
    await pw.nth(1).fill('weak');
    await page.getByRole('button', { name: 'Create', exact: true }).click();

    // Blocked: the violation is surfaced, the user is NOT created, modal stays open.
    await expect(page.getByText(/Your password is not valid\. Please fix the following:/)).toBeVisible();
    expect(createPosted).toBe(false);
    /* Dismiss the rejection first: while it is up it is a modal OVER the New User
       modal, so the dialog beneath is aria-hidden and genuinely not in the role
       tree. Acknowledging it is also the real flow — then Create is still there
       to try again with. */
    await page.keyboard.press('Escape');
    await expect(page.getByText(/Your password is not valid/)).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Create', exact: true })).toBeVisible();
});

async function openEditUser(page: any) {
    await page.goto('/');
    await page.getByRole('button', { name: 'Users', exact: true }).click();
    await page.locator('tr', { hasText: 'operator' }).first().click();
    await page.getByRole('button', { name: 'Edit User' }).click();
}

test('Edit User blocks a policy-violating password reset (profile not saved)', async ({ page }) => {
    let profiles = 0;
    await mockEngine(page, {
        'PUT /users/2': () => { profiles++; return ''; },
        'PUT /users/2/password': { list: { string: ['Password is too short. Minimum length is 8 characters'] } },
    });

    await openEditUser(page);
    const pw = page.locator('.modal input[type=password]');
    await pw.nth(0).fill('weak');
    await pw.nth(1).fill('weak');
    await page.getByRole('button', { name: 'Save', exact: true }).click();

    // Blocked: violation surfaced in an error dialog, password never written, and
    // the Edit User modal stays open (its two password fields remain) so the user
    // can correct and retry.
    await expect(page.getByText(/Your password is not valid\. Please fix the following:/)).toBeVisible();
    await expect(page.getByText(/- Password is too short\. Minimum length is 8 characters/)).toBeVisible();
    expect(profiles).toBe(0);
    await page.keyboard.press('Escape');
    await expect(page.locator('.modal input[type=password]')).toHaveCount(2);
});

test('Edit User saves the password before the profile and retries cleanly', async ({ page }) => {
    let profiles = 0;
    let passwords = 0;
    await mockEngine(page, {
        'PUT /users/2': () => { profiles++; return ''; },
        'PUT /users/2/password': () => ++passwords === 1 ? { list: { string: ['Password was already used'] } } : { list: [] },
    });
    await openEditUser(page);
    const dialog = page.getByRole('dialog', { name: /Edit User/ });
    const fields = dialog.locator('input[type=password]');
    await fields.nth(0).fill('AcceptedByPreflight!');
    await fields.nth(1).fill('AcceptedByPreflight!');
    await dialog.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByText(/ - Password was already used/)).toBeVisible();
    await page.getByRole('dialog', { name: 'Error' }).getByRole('button', { name: 'Close', exact: true }).last().click();
    expect(profiles).toBe(0);
    await fields.nth(0).fill('CorrectedPassword!');
    await fields.nth(1).fill('CorrectedPassword!');
    await dialog.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    expect(profiles).toBe(1);
    expect(passwords).toBe(2);
});

// A password write can commit before its response reaches the browser. Match
// that engine contract and exercise the shared dialog through both entry points.
for (const self of [false, true]) {
    const outcome = self ? 'lost response' : 'lost response with history';
    test(`Edit ${self ? 'Account' : 'User'} retries partial saves after ${outcome}`, async ({ page }) => {
        const id = self ? 1 : 2;
        const passwordA = 'FirstAcceptedPassword1!';
        const passwordB = 'ReplacementPassword2!';
        const passwordC = 'FreshRecoveryPassword3!';
        const history = outcome === 'lost response with history';
        const accepted = new Set<string>();
        const writes: string[] = [];
        let savedPassword = 'OriginalPassword';
        let profiles = 0;
        const failedProfiles = 1;
        await mockEngine(page, {
            [`PUT /users/${id}`]: () => ++profiles <= failedProfiles
                ? { __status: 500, body: { message: 'Profile temporarily unavailable' } } : '',
        });
        await page.route(`**/api/users/${id}/password`, async route => {
            const value = route.request().postData() || '';
            writes.push(value);
            if (history && accepted.has(value)) {
                return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ list: { string: ['Password was recently used'] } }) });
            }
            savedPassword = value;
            accepted.add(value);
            if (value === passwordB) return route.abort('connectionreset');
            return route.fulfill({ status: 200, body: '' });
        });
        if (self) {
            await page.goto('/');
            await page.locator('button.user-chip').click();
            await page.getByRole('menuitem', { name: 'Edit Account', exact: true }).click();
        } else {
            await openEditUser(page);
        }
        const dialog = page.getByRole('dialog', { name: /Edit User/ });
        const error = page.getByRole('dialog', { name: 'Error', exact: true });
        const fields = dialog.locator('input[type=password]');
        const fill = async (value: string) => { await fields.nth(0).fill(value); await fields.nth(1).fill(value); };
        const save = () => dialog.getByRole('button', { name: 'Save', exact: true }).click();
        const dismissError = () => error.getByRole('button', { name: 'Close', exact: true }).last().click();
        await fill(passwordA);
        await save();
        await expect(error).toContainText('Profile temporarily unavailable');
        await dismissError();
        await expect(dialog.getByRole('status')).toContainText('Password saved.');
        expect(profiles).toBe(1);

        await fill(passwordB);
        await save();
        await expect(error).toBeVisible();
        await dismissError();
        await expect(dialog.getByRole('status')).toBeEmpty();
        expect(profiles).toBe(1);

        const finalPassword = passwordA;
        await fill(finalPassword);
        await save();
        if (history) {
            // A was accepted before the ambiguous B write, but can no
            // longer be treated as current. History must block completion.
            await expect(error).toContainText('Password was recently used');
            expect(profiles).toBe(1);
            expect(savedPassword).toBe(passwordB);
            await dismissError();
            await expect(dialog.getByRole('status')).toBeEmpty();
            await fill(passwordC);
            await save();
        }
        await expect(dialog).toHaveCount(0);
        expect(savedPassword).toBe(history ? passwordC : finalPassword);
        expect(profiles).toBe(failedProfiles + 1);
        expect(writes).toEqual(history ? [passwordA, passwordB, passwordA, passwordC] : [passwordA, passwordB, passwordA]);
    });
}

// Cold deep link. Every other test in this file reaches Users by clicking the
// nav item on an already-booted shell (page.goto('/') then the Users button),
// which cannot catch a view module that fails to load on demand — the shell is
// warm by then. Only page.goto('/users') exercises the view's first load.
test('a cold deep link to /users boots straight into the Users view', async ({ page }) => {
    await page.goto('/users');

    // Rows come from GET /users (SAMPLE_USERS) through useUsers -> DataTableHost.
    await expect(page.getByRole('cell', { name: 'operator', exact: true })).toBeVisible({ timeout: 15_000 });
    await expect(page.getByRole('cell', { name: 'op@example.com', exact: true })).toBeVisible();

    // The Users COLUMN SET is unique to this view — no other view renders all of
    // Organization + Phone + Last Login, so these headers can only come from
    // users.jsx's COLUMNS.
    await expect(page.getByRole('columnheader', { name: 'Organization', exact: true })).toBeVisible();
    await expect(page.getByRole('columnheader', { name: 'Phone', exact: true })).toBeVisible();
    await expect(page.getByRole('columnheader', { name: 'Last Login', exact: true })).toBeVisible();

    // The view portals its own task pane into the rail (<ViewTasks>); the shell
    // never renders it and the not-found fallback renders no pane at all.
    await expect(page.locator('.rail-pane', { hasText: 'User Tasks' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'New User', exact: true })).toBeVisible();

    // Explicitly not the router's not-found view.
    await expect(page.getByText('View not found')).toHaveCount(0);

    await expect(page).toHaveURL(/\/users$/);
    expect(page.url()).not.toContain('#');
});
