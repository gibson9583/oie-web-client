// The DOM tables and React views share a filled glyph on a 16px grid.
export const actionDots = [3, 8, 13].map(cx => ({ cx, cy: 8, r: 1.47, fill: 'currentColor' }));

function actionIcon(): SVGSVGElement {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 16 16');
    svg.setAttribute('width', '16');
    svg.setAttribute('height', '16');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');
    for (const attrs of actionDots) {
        const dot = document.createElementNS(ns, 'circle');
        for (const [name, value] of Object.entries(attrs)) dot.setAttribute(name, String(value));
        svg.append(dot);
    }
    return svg;
}

export function tableActionButton(kind: 'row' | 'column', label: string, open: () => void): HTMLButtonElement {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `action-menu-button tree-${kind}-actions`;
    button.setAttribute('aria-label', label);
    button.setAttribute('aria-haspopup', 'menu');
    // DataTable registers row controls before taking them out of the tab order.
    if (kind === 'column') button.tabIndex = -1;
    button.append(actionIcon());
    button.addEventListener('click', event => {
        event.stopPropagation();
        open();
    });
    return button;
}
