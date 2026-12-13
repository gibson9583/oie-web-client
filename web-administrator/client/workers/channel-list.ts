import { SaxesParser } from 'saxes';
import { channelScalar, type ChannelXmlElement } from '../core/channel-xml';
import { protectMessageXml } from '../core/message-xml';
import type { WireChannel } from '../core/wire-types.js';

// Workers have no native DOMParser. Fold each closing XStream element into
// its parent so even a full inventory only needs one channel tree at a time.
class ChannelField implements ChannelXmlElement {
    readonly fields: Record<string, unknown> = Object.create(null);
    text = '';
    hasChildren = false;

    constructor(readonly tagName: string, readonly parentElement: ChannelField | null) {}

    getAttribute(name: string): string | null {
        return this.fields['@' + name] as string ?? null;
    }

    addChild(name: string, value: unknown) {
        this.hasChildren = true;
        const previous = this.fields[name];
        if (!Object.hasOwn(this.fields, name)) this.fields[name] = value;
        else if (Array.isArray(previous)) previous.push(value);
        else this.fields[name] = [previous, value];
    }

    value(text: string): unknown {
        if (!this.hasChildren && !Object.keys(this.fields).length) return channelScalar(this, text);
        if (text && (!this.hasChildren || text.trim())) this.fields.$ = text;
        return this.fields;
    }
}

self.onmessage = ({ data }: MessageEvent<string>) => {
    const invalidList = 'Engine returned invalid channel list XML.';
    const invalidChannel = 'Engine returned invalid channel XML.';
    try {
        const { xml, restore } = protectMessageXml(data);
        const parser = new SaxesParser({ xmlns: true });
        let field: ChannelField | null = null;
        let batch: WireChannel[] = [];
        let batchStart = 0;
        parser.on('opentag', tag => {
            if (!field && tag.name !== 'list') throw new Error(invalidList);
            if (field && !field.parentElement && tag.name !== 'channel') throw new Error(invalidChannel);
            if (tag.local === 'parsererror' && (tag.uri === 'http://www.w3.org/1999/xhtml'
                || tag.uri === 'http://www.mozilla.org/newlayout/xml/parsererror.xml')) throw new Error(invalidChannel);
            field = new ChannelField(tag.name, field);
            for (const attribute of Object.values(tag.attributes)) {
                field.fields['@' + attribute.name] = restore(attribute.value);
            }
        });
        const appendText = (text: string) => {
            if (field?.parentElement) field.text += text;
            else if (restore(text).trim()) throw new Error(invalidList);
        };
        parser.on('text', appendText);
        parser.on('cdata', appendText);
        parser.on('closetag', () => {
            const closed = field!;
            field = closed.parentElement;
            if (!field) return;
            const value = closed.value(restore(closed.text));
            if (field.parentElement) {
                field.addChild(closed.tagName, value);
            } else {
                if (!closed.hasChildren) throw new Error(invalidChannel);
                batch.push(value as WireChannel);
                // Keep each structured-clone delivery to the UI thread small.
                if (batch.length === 16 || parser.position - batchStart >= 128 * 1024) {
                    self.postMessage(batch);
                    batch = [];
                    batchStart = parser.position;
                }
            }
        });
        parser.write(xml).close();
        if (batch.length) self.postMessage(batch);
        self.postMessage(null);
    } catch (cause) {
        self.postMessage(cause instanceof Error && cause.message === invalidList ? invalidList : invalidChannel);
    }
};
