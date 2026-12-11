import assert from 'node:assert/strict';
import test from 'node:test';
import { MessageDraftText } from '../web-administrator/client/react/views/message-draft-text.ts';

const display = text => text.replace(/\r\n?/g, '\n');

test('literal replacements match a raw string splice at every selection boundary, through undo and redo', () => {
    for (const left of ['\r', '\n', '\r\n']) {
        for (const right of ['\r', '\n', '\r\n']) {
            for (const middle of ['', 'X']) {
                const original = 'A' + left + middle + right + 'B';
                // Enumerate visible boundaries independently of the draft's mapping.
                const offsets = [0];
                for (const token of original.match(/\r\n|[\s\S]/g)) offsets.push(offsets.at(-1) + token.length);
                for (let start = 0; start < offsets.length; start++) {
                    for (let end = start; end < offsets.length; end++) {
                        for (const text of ['', 'X', '\n', '\r', '\r\n', 'C\nD\n', '\r\n😀\rX\n']) {
                            const draft = new MessageDraftText(original);
                            const expected = original.slice(0, offsets[start]) + text + original.slice(offsets[end]);
                            let value;
                            draft.replace([{ start, end, text }], (from, to, replacement, [caret]) => {
                                value = draft.initialText.slice(0, from) + replacement + draft.initialText.slice(to);
                                assert.equal(caret, display(original.slice(0, offsets[start]) + text).length);
                                return { value, version: 2 };
                            });
                            assert.equal(value, display(expected));
                            assert.equal(draft.raw(value), expected);
                            draft.update(draft.initialText, undefined, undefined, 1);
                            assert.equal(draft.raw(draft.initialText), original);
                            draft.update(value, undefined, undefined, 2);
                            assert.equal(draft.raw(value), expected);
                        }
                    }
                }
            }
        }
    }
});
