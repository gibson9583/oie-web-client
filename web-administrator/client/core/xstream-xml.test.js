import assert from 'node:assert/strict';
import { protectMessageXml } from './message-xml.js';
import { requiresXStreamCharacterReferences, toXStreamXml } from './xstream-xml.js';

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
