// @vitest-environment jsdom
import { expect, test } from 'vitest';
import api from '../../web-administrator/client/core/api.js';
import { parseMessageListXml, parseMessageXml } from '../../web-administrator/client/core/message-xml.js';
import { formatSentProperties } from '../../web-administrator/client/core/sent-format.js';
import { mappingEntries, parseResponse } from '../../web-administrator/client/core/xstream.js';
import type { OieObject } from '../../web-administrator/client/core/wire-types.js';
import { XML, RAW, fixtures } from '../../e2e/message-content-fixtures.js';
import { installEngine } from '../engine.js';

test('message XML preserves the real engine fixture and nested map contract', async () => {
    await installEngine(fixtures);
    const message: OieObject = await api.messages.get('c-started', 12345);
    const cm = message.connectorMessages.entry.connectorMessage;
    const maps = mappingEntries(cm.sourceMapContent);
    expect(message.messageId).toBe(12345);
    expect(message.processed).toBe(true);
    expect(message.connectorMessages['@class']).toBe('linked-hash-map');
    expect(cm.raw.encrypted).toBe(false);
    expect(cm.raw.content).toBe(RAW);
    expect(cm.encoded.content).toBe('000123');
    expect(cm.transformed.content).toBe('false');
    expect(cm.processedRaw.content).toBe('null');
    expect(maps).toContainEqual(['controls', RAW]);
    expect(maps).toContainEqual(['numeric', '000123']);
    expect(maps).toContainEqual(['boolean', 'false']);
    expect(maps).toContainEqual(['typedBoolean', 'false']);
    expect(maps).toContainEqual(['typedInteger', '17']);
    expect(maps).toContainEqual(['nested', '{one=[0001, false]}']);
});

test('message parser preserves literal references, CDATA, attributes, binary strings and unknown metadata', () => {
    const xml = '<message><messageId>9223372036854775807</messageId><connectorMessages class="linked-hash-map">'
        + '<entry><int>0</int><connectorMessage><metaDataId>0</metaDataId><raw><encrypted>false</encrypted><content>'
        + '&#x1C;&#29;&#x1e;&amp;#x1c;<![CDATA[&#x1d;\uE0000;<!DOCTYPE literal>]]>&#xE000;0;'
        + '</content></raw><encoded><content>AAEcHR7/+/==</content></encoded></connectorMessage></entry>'
        + '<entry><int>1</int><connectorMessage><metaDataId>1</metaDataId><sent reference="../../entry/connectorMessage/raw"/></connectorMessage></entry>'
        + '</connectorMessages><metadata><__proto__><polluted>true</polluted></__proto__><constructor>0005</constructor>'
        + '<parsererror>data</parsererror><value class="string" marker="&#x1c;"> false </value><unknown>0012</unknown>'
        + '<int>17</int><double>1.50</double><boolean>false</boolean><typed><list><int>17</int><boolean>false</boolean></list></typed>'
        + '<list><string>0001</string><string>false</string></list></metadata></message>';
    const message: OieObject = parseMessageXml(xml);
    expect(message.messageId).toBe('9223372036854775807');
    expect(message.connectorMessages.entry[0].connectorMessage.raw.content).toBe('\x1c\x1d\x1e&#x1c;&#x1d;\uE0000;<!DOCTYPE literal>\uE0000;');
    expect(message.connectorMessages.entry[0].connectorMessage.encoded.content).toBe('AAEcHR7/+/==');
    expect(message.connectorMessages.entry[1].connectorMessage.sent['@reference']).toBe('../../entry/connectorMessage/raw');
    expect(message.metadata.value).toEqual({ '@class': 'string', '@marker': '\x1c', $: ' false ' });
    expect(message.metadata.unknown).toBe('0012');
    expect(message.metadata.constructor).toBe('0005');
    expect(message.metadata.int).toBe('17');
    expect(message.metadata.double).toBe('1.50');
    expect(message.metadata.boolean).toBe('false');
    expect(message.metadata.typed.list).toEqual({ int: 17, boolean: false });
    expect(message.metadata.list.string).toEqual(['0001', 'false']);
    expect(Object.hasOwn(message.metadata, '__proto__')).toBe(true);
    expect(({} as OieObject).polluted).toBeUndefined();
});

test('nested Response and Sent envelopes decode controls without changing literal entities', () => {
    const response = parseResponse('<response><status>SENT</status><statusMessage>done</statusMessage><message>ACK&#x1c;&amp;#x1d;</message></response>');
    const sent = formatSentProperties('<com.mirth.connect.connectors.tcp.TcpDispatcherProperties><remoteAddress>localhost</remoteAddress><remotePort>1234</remotePort><template>DATA&#x1c;&amp;#x1d;</template></com.mirth.connect.connectors.tcp.TcpDispatcherProperties>');
    expect(response).toEqual({ status: 'SENT', statusMessage: 'done', message: 'ACK\x1c&#x1d;' });
    expect(sent).toContain('DATA\x1c&#x1d;');
});

test('message list XML preserves large IDs and decoded control characters', () => {
    const messages: OieObject[] = parseMessageListXml('<list>' + XML.replaceAll('12345', '9223372036854775807')
        + XML.replaceAll('12345', '12346') + '</list>');
    expect(messages).toHaveLength(2);
    expect(messages[0].messageId).toBe('9223372036854775807');
    expect(messages[0].connectorMessages.entry.connectorMessage.messageId).toBe('9223372036854775807');
    expect(messages[0].connectorMessages.entry.connectorMessage.raw.content).toBe(RAW);
    expect(messages[1].messageId).toBe(12346);
});

test('message list XML accepts an empty engine list', () => {
    expect(['<list/>', '<list>\n</list>'].map(parseMessageListXml)).toEqual([[], []]);
});
