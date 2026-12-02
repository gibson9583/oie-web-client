import assert from 'node:assert/strict';
import { protectMessageXml } from './message-xml.js';
import { bindXStreamReferences, rebaseXStreamReferences, requiresXStreamCharacterReferences, toXStreamXml, xstreamReferencePath, xstreamReferenceTargets } from './xstream-xml.js';

const options = { allowXStreamCharacterReferences: true };
const root = 'com.mirth.connect.connectors.jms.JmsConnectorProperties';
const encode = value => toXStreamXml(root, { value }, 'JMS template', options);

for (const code of [...Array(32).keys()].filter(code => ![9, 10, 13].includes(code)).concat(0xFFFE, 0xFFFF)) {
    const value = String.fromCodePoint(code);
    assert.equal(requiresXStreamCharacterReferences(value), true);
    const wire = encode(value);
    assert.equal(wire, `<${root}><value>&#${code};</value></${root}>`);
    const { xml, restore } = protectMessageXml(wire);
    assert.equal(restore(xml), `<${root}><value>${value}</value></${root}>`);
    assert.throws(() => toXStreamXml('channel', { value }, 'channel'), /This channel contains a character the engine cannot reload/);
}

assert.equal(requiresXStreamCharacterReferences('record\r\nseparator'), true);
assert.equal(requiresXStreamCharacterReferences('record\n\tseparator &#31; 🙂'), false);
assert.equal(encode('one\r\x1F&<>"🙂\n\t&#31;'), `<${root}><value>one&#13;&#31;&amp;&lt;&gt;&quot;🙂&#10;&#9;&amp;#31;</value></${root}>`);
assert.equal(toXStreamXml('channel', { value: '\r\n🙂' }, 'channel'), '<channel><value>&#13;&#10;🙂</value></channel>');
assert.throws(() => encode('\uD800'), /This JMS template contains a character the engine cannot reload/);

const backing = { entry: { string: ['brokerURL', 'tcp://original'] } };
const mutex = { '@reference': '../../..' };
const shared = { '@class': 'java.util.Collections$SynchronizedMap', custom: { default: { m: backing, mutex } } };
const first = { connectionProperties: shared };
const alias = { '@reference': '../../connector[1]/properties' };
const mapAlias = { '@reference': '../../../connector/properties/connectionProperties/custom/default/m' };
const aliasToAlias = { '@reference': '../../connector[2]/properties' };
const missing = { '@reference': '../../../missing' };
const channel = { destinationConnectors: { connector: [first, alias, { connectionProperties: mapAlias }, aliasToAlias, missing].map(properties => ({ properties })) } };
const targets = xstreamReferenceTargets('channel', channel);
assert.equal(targets.get(mutex), shared);
assert.equal(targets.get(alias), first);
assert.equal(targets.get(mapAlias), backing);
assert.equal(targets.get(aliasToAlias), first);
assert.equal(targets.has(missing), true);
assert.equal(targets.get(missing), undefined);
assert.equal(xstreamReferencePath('connector/properties', '../../connector/properties'), undefined);

// All of the old native paths remain legal after A/B swap. They must still
// select B, including an alias to an alias and an empty Java value.
const a = { settings: { factory: 'A' }, blank: '' };
const b = { settings: { factory: 'B' }, blank: '' };
const c = { settings: { '@reference': '../../item[2]/settings' }, blank: { '@reference': '../../item[2]/blank' } };
const d = { settings: { '@reference': '../../item[3]/settings' }, untouched: { '@reference': '../../item[1]/settings' } };
const draft = { item: [a, b, c, d] };
let bindings = bindXStreamReferences('root', draft);
rebaseXStreamReferences('root', draft, bindings);
assert.equal(d.untouched['@reference'], '../../item[1]/settings');
draft.item = [b, a, c, d];
rebaseXStreamReferences('root', draft, bindings);
assert.equal(c.settings['@reference'], '../../item/settings');
assert.equal(c.blank['@reference'], '../../item/blank');
assert.equal(d.settings['@reference'], '../../item[3]/settings', 'alias to the corrected C retains its own wire spelling');
assert.equal(d.untouched['@reference'], '../../item[2]/settings');

// The replacement has the same owner and fields. Subsequent edits to it are legitimate.
b.settings = structuredClone(b.settings);
rebaseXStreamReferences('root', draft, bindings);
b.settings.factory = 'B after clone';
rebaseXStreamReferences('root', draft, bindings);

// A copied alias is captured before its owner moves again.
const copy = structuredClone(c);
draft.item.push(copy);
bindings = bindXStreamReferences('root', draft, bindings);
draft.item = [a, b, c, d, copy];
rebaseXStreamReferences('root', draft, bindings);
assert.equal(copy.settings['@reference'], '../../item[2]/settings');
draft.item = [a, c, d, copy, b];
assert.throws(() => rebaseXStreamReferences('root', draft, bindings), /move it earlier/);
// B moves earlier (which would rewrite C), but D's owner A disappears.
draft.item = [b, c, d, copy];
assert.throws(() => rebaseXStreamReferences('root', draft, bindings), /Restore its original owner/);
assert.equal(c.settings['@reference'], '../../item[2]/settings', 'a failed pass makes no partial changes');
