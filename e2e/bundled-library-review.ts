import { expect, type Page } from '@playwright/test';

/** Finish Swing's bundled import review and its additional template overwrite warning. */
export async function reviewBundledLibraries(page: Page, overwrite?: 'libraries' | 'templates') {
    const review = page.getByRole('dialog', { name: 'Import Code Templates / Libraries', exact: true });
    if (overwrite) await review.getByRole('button', { name: 'Overwrite All', exact: true }).click();
    await review.getByRole('button', { name: 'Import', exact: true }).click();
    if (overwrite === 'templates') {
        const warning = page.getByRole('dialog', { name: 'Select an Option', exact: true });
        await expect(warning).toContainText('Some selected rows have warnings. Are you sure you wish to continue?');
        await warning.getByRole('button', { name: 'Yes', exact: true }).click();
    }
}
