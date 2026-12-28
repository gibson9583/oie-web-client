export function statusXml(destinations = [{ id: 3, name: 'Selected' }, { id: 7, name: 'Excluded' }], source = true) {
    const escape = (value: string) => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
    const children = [...(source ? [{ id: 0, name: 'Source' }] : []), ...destinations];
    return `<dashboardStatus><channelId>c-started</channelId><statusType>CHANNEL</statusType><childStatuses>${children.map(child =>
        `<dashboardStatus><channelId>c-started</channelId><name>${escape(child.name)}</name><metaDataId>${child.id}</metaDataId><statusType>${child.id === 0 ? 'SOURCE_CONNECTOR' : 'DESTINATION_CONNECTOR'}</statusType><childStatuses/></dashboardStatus>`
    ).join('')}</childStatuses></dashboardStatus>`;
}
