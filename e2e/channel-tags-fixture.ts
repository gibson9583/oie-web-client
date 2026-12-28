import { makeChannel } from './connector-fixtures.js';

export const ENGINE_TAGS_XML = `<set>
  <channelTag><id>tag-zero</id><name>0</name><channelIds><string>other-channel</string></channelIds></channelTag>
  <channelTag><id>tag-negzero</id><name>-0</name><channelIds><string>xml-tags</string></channelIds>
    <backgroundColor><red>10</red><green>20</green><blue>30</blue><alpha>255</alpha></backgroundColor></channelTag>
  <channelTag><id>tag-null</id><name>null</name><channelIds><string>xml-tags</string></channelIds></channelTag>
  <channelTag><id>tag-exp</id><name>1e5</name><channelIds/></channelTag>
  <channelTag><id>tag-long</id><name>12345678901234567890</name><channelIds/></channelTag>
  <channelTag><id>tag-leading</id><name>00123</name><channelIds/></channelTag>
</set>`;

export function taggedChannel() {
    const channel = makeChannel('xml-tags');
    channel.exportData = { ...channel.exportData, channelTags: { channelTag: [
        { id: 'tag-negzero', name: '-0', channelIds: { string: ['xml-tags'] } },
        { id: 'tag-null', name: 'null', channelIds: { string: ['xml-tags'] } }
    ] } };
    return channel;
}
