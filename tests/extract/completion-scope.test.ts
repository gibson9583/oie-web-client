// @vitest-environment jsdom
import { afterEach, expect, test, vi } from 'vitest';
import { mountMonaco, disposeDetachedMonaco, type UpgradeableEditor } from '../../web-administrator/client/core/monaco.js';
import {
    activeScope, clearActiveScope, getActiveCompletions, getActiveLibs, invalidate, setActiveScope
} from '../../web-administrator/client/core/script-completions.js';
import { installEngine } from '../engine.js';

const channelId = 'completion-scope';
const contexts = ['SOURCE_FILTER_TRANSFORMER', 'CHANNEL_BATCH', 'CHANNEL_ATTACHMENT', 'SOURCE_RECEIVER'];
const library = {
    id: 'scope-library', name: 'Scope Library', includeNewChannels: true,
    codeTemplates: { codeTemplate: contexts.map((context, index) => ({
        id: `scope-template-${index}`, name: `scopeTemplate${index}`,
        contextSet: { delegate: { contextType: [context] } },
        properties: { type: 'FUNCTION', code: `function scopeTemplate${index}() {}` }
    })) }
};

afterEach(() => {
    disposeDetachedMonaco();
    clearActiveScope();
    invalidate();
});

// Drive the actual focus subscription and disposal hook. Only Monaco's widget
// and language service are absent. Use the real owner chain, API and templates.
function editor(context: string) {
    let focus!: () => void;
    const unsubscribe = vi.fn(), dispose = vi.fn();
    const instance = {
        getModel: () => null,
        onDidFocusEditorText: (fn: () => void) => { focus = fn; return { dispose: unsubscribe }; },
        onDidChangeModelContent: () => ({ dispose: vi.fn() }),
        focus: () => focus(),
        dispose
    };
    const widget: UpgradeableEditor = {
        el: document.createElement('div'), getValue: () => '', setValue: vi.fn(), focus: vi.fn(), dispose: vi.fn()
    };
    mountMonaco({ editor: { create: () => instance } } as any, widget, { completionScope: { channelId, context } });
    return {
        focus: widget.focus,
        dispose: () => {
            widget.dispose();
            widget.dispose();
            expect(dispose).toHaveBeenCalledTimes(1);
            expect(unsubscribe).toHaveBeenCalledTimes(1);
        }
    };
}

async function expectScope(index: number) {
    expect(activeScope()).toEqual({ channelId, contexts: [contexts[index]] });
    await expect.poll(() => ({
        templates: getActiveCompletions().map(entry => entry.name),
        libraries: getActiveLibs().map(entry => entry.id)
    }), { interval: 1 }).toEqual({ templates: [`scopeTemplate${index}`], libraries: [`scope-template-${index}`] });
}

async function exerciseFocus(order: number[]) {
    await installEngine({ 'GET /codeTemplateLibraries': { list: { codeTemplateLibrary: [library] } } });
    await setActiveScope(channelId, [contexts[0]]);
    await expectScope(0);
    const editors = contexts.slice(1).map(editor);
    for (const index of order) {
        editors[index].focus();
        await expectScope(index + 1);
    }
    return editors;
}

test('sibling editor focus cycles restore the transformer after disposal order 1,0', async () => {
    const editors = await exerciseFocus([0, 1, 0]);
    editors[1].dispose();
    await expectScope(1);
    editors[0].dispose();
    await expectScope(0);
});

for (const order of [[0, 1, 2], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]]) {
    test(`three editor focus cycles restore live predecessors in disposal order ${order.join(',')}`, async () => {
        const editors = await exerciseFocus([0, 1, 2, 0, 1, 0]);
        const remaining = [0, 1, 2];
        for (const index of order) {
            editors[index].dispose();
            remaining.splice(remaining.indexOf(index), 1);
            await expectScope(remaining.length ? remaining[0] + 1 : 0);
        }
    });
}

for (const replacement of ['replace', 'refocus']) {
    test(`external scope ${replacement} invalidates the old editor chain`, async () => {
        const editors = await exerciseFocus([0, 1, 0]);
        await setActiveScope(channelId, [contexts[3]]);
        if (replacement === 'refocus') {
            editors[1].focus();
            await expectScope(2);
            editors[0].focus();
            await expectScope(1);
        }
        for (const index of [1, 0, 2]) editors[index].dispose();
        await expectScope(3);
    });
}
