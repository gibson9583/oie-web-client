// @vitest-environment jsdom
import { expect, test } from 'vitest';
import { act, screen } from '@testing-library/react';
import { mountApp } from './app.jsx';
import { click, visible } from './message-actions.js';
import { openTab, viewerPlugin } from './attachment-viewers.js';

for (const kind of ['pdf', 'text']) {
    test(`${kind} viewer fences changed selections, retries, and late completions after unmount`, async () => {
        const { platform } = await mountApp('/', { plugins: [viewerPlugin(kind)] });
        await visible('Demo Started');
        const viewer = platform.attachmentViewers().find(value => value.id === kind + 'viewer')!;
        expect(viewer).toBeDefined();
        const reads: Array<{ resolve: (value: { content: string }) => void; reject: (error: Error) => void }> = [];
        const instance = { ...platform, api: { ...platform.api, messages: { ...platform.api.messages,
            attachment: () => new Promise<{ content: string }>((resolve, reject) => reads.push({ resolve, reject })),
        } } };
        const React = platform.React;
        function Harness() {
            const [message, select] = React.useState(1);
            return React.createElement('div', { id: 'viewer-probe' },
                React.createElement('button', { onClick: () => select((value: number) => value + 1) }, 'Next attachment'),
                React.createElement(viewer.component, { channelId: 'isolated', messageId: message,
                    attachment: { id: 'same-id', type: kind === 'pdf' ? 'application/pdf' : 'text/plain' }, platform: instance }));
        }
        platform.registerSettingsPanel({ id: 'viewer-probe', label: 'Viewer Probe', component: Harness });
        await click('Settings');
        await openTab('Viewer Probe');
        const host = document.querySelector<HTMLElement>('#viewer-probe')!;
        const content = () => host.querySelector(kind === 'pdf' ? 'iframe' : 'pre');
        const assertContent = (value: string) => {
            if (kind === 'text') expect(content()?.textContent).toBe(value);
            else expect(content()?.getAttribute('src')).toMatch(new RegExp(btoa(value) + '$'));
        };
        const complete = (index: number, value: string) => act(async () => {
            reads[index].resolve({ content: btoa(value) });
        });
        expect(reads).toHaveLength(1);
        await complete(0, 'initial');
        assertContent('initial');
        await click('Next attachment', host);
        expect(reads).toHaveLength(2);
        expect(content()).toBeNull();
        await click('Next attachment', host);
        expect(reads).toHaveLength(3);
        await complete(2, 'latest');
        assertContent('latest');
        await complete(1, 'obsolete');
        assertContent('latest');
        await click('Next attachment', host);
        expect(reads).toHaveLength(4);
        await act(async () => reads[3].reject(new Error('temporary failure')));
        await visible(/temporary failure/, host);
        await click('Retry', host);
        expect(reads).toHaveLength(5);
        await complete(4, 'recovered');
        assertContent('recovered');
        await click('Next attachment', host);
        expect(reads).toHaveLength(6);
        await click('Logout');
        expect(document.querySelector('#viewer-probe')).toBeNull();
        await complete(5, 'late session content');
        await screen.findByRole('button', { name: 'Sign in' });
        expect(screen.queryByText('late session content')).toBeNull();
    });
}
