import { platform } from '@oie/web-shell';
import { elementsToArray } from '../core/oie.js';

export const isIteratorType = (t: any) => t === 'com.mirth.connect.model.IteratorStep'
    || t === 'com.mirth.connect.model.IteratorRule';
export const childrenOf = (el: any) => (el.__children || (el.__children = []));

// Hydrate serialized iterator children into live __children arrays so the
// whole step tree can be edited in place and re-serialized on commit (the
// Swing client shows iterator children nested in the step list).
export function hydrateChildren(list: any) {
    for (const el of list) {
        if (isIteratorType(el.__type)) {
            el.__children = elementsToArray(el.properties && el.properties.children);
            hydrateChildren(el.__children);
        }
    }
}

export function elementFieldErrors(elements: any[], isFilter: boolean, elementError: (element: any, message: string) => string) {
    const out: string[] = [];
    const idxStack: string[] = [];
    function walk(list: any[]) {
        for (const el of list) {
            const def = isFilter ? platform.ruleType(el.__type) : platform.stepType(el.__type);
            const msg = def && typeof def.validate === 'function' ? String(def.validate(el) || '').trim() : '';
            if (msg) out.push(elementError(el, msg));
            if (isIteratorType(el.__type)) {
                const iv = (el.properties && el.properties.indexVariable) || '';
                if (iv && idxStack.includes(iv)) {
                    out.push(elementError(el, `Duplicate Iterator index variable ${iv} found.`));
                }
                idxStack.push(iv);
                walk(childrenOf(el));
                idxStack.pop();
            }
        }
    }
    walk(elements);
    return out;
}
