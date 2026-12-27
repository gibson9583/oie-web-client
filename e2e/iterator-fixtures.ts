import { fixtureDestinations, makeChannel } from './connector-fixtures.js';

export const MAPPER = 'com.mirth.connect.plugins.mapper.MapperStep';
export const BUILDER = 'com.mirth.connect.plugins.messagebuilder.MessageBuilderStep';
export const RULE = 'com.mirth.connect.plugins.rulebuilder.RuleBuilderRule';
export const ITERATOR = 'com.mirth.connect.model.IteratorStep';
export const FILTER_ITERATOR = 'com.mirth.connect.model.IteratorRule';
export const PREFIX = "msg['OBX']";
export const mapping = (index = '0') => `${PREFIX}[${index}]['OBX.5'].toString()`;
export type Element = { type: string; name: string; [key: string]: any };

function wire(elements: Element[]) {
    const result: Record<string, any[]> = {};
    elements.forEach(({ type, ...element }, sequenceNumber) => {
        (result[type] ||= []).push({ '@version': '4.6.0', enabled: true, ...element, sequenceNumber });
    });
    return elements.length ? result : '';
}

export function mapper(): Element {
    return { type: MAPPER, name: 'Observation', variable: 'observations', mapping: mapping(), defaultValue: '', replacements: '', scope: 'CHANNEL' };
}

export function iterator(name: string, index = 'i', children: Element[] = [], prefixes = [PREFIX], type = ITERATOR): Element {
    return { type, name, ...(type === FILTER_ITERATOR ? { operator: 'NONE' } : {}),
        properties: { '@version': '4.6.0', target: prefixes[0], indexVariable: index, prefixSubstitutions: { string: prefixes }, children: wire(children) } };
}

export const children = (elements: any, name: string, type = ITERATOR) => elements[type].find((el: Element) => el.name === name).properties.children;

export function iteratorFixture(elements: Element[], kind = 'transformer', template = '', dataType?: string) {
    const id = 'iterator-test';
    let channel = makeChannel(id);
    const target = () => kind === 'response' ? fixtureDestinations(channel)[0].responseTransformer : channel.sourceConnector[kind];
    target().elements = wire(elements);
    if (dataType) target().inboundDataType = dataType;
    if (template) {
        target().inboundDataType = 'XML';
        target().inboundTemplate = template;
    }
    let xml = '';
    let writes = 0;
    const fixtures = {
        'POST /datatypes/_serialize': { format: 'xml', data: template, meta: {} },
        [`GET /channels/${id}`]: () => xml || { channel },
        [`PUT /channels/${id}`]: (request: any) => {
            if (request.postData().startsWith('<')) xml = request.postData();
            else channel = request.postDataJSON().channel;
            writes++;
            return true;
        }
    };
    return {
        fixtures,
        path: `/channels/${id}/${kind}/${kind === 'response' ? 1 : 0}`,
        writes: () => writes,
        saved: () => xml || target().elements,
    };
}
