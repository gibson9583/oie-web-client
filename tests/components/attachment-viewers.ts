import { fireEvent, screen } from '@testing-library/react';

export function viewerPlugin(kind: string) {
    const id = `attachment-${kind}viewer`;
    return { id, version: '1.0.0', entry: `/plugins/${id}/web/plugin.js` };
}

export async function openTab(name: string) {
    const tab = await screen.findByRole('tab', { name });
    fireEvent.mouseDown(tab, { button: 0 });
    fireEvent.click(tab);
}
