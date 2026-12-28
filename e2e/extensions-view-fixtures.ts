export const FIXTURES = {
    'GET /extensions/connectors': { map: { entry: [
        { string: 'File Reader', connectorMetaData: { name: 'File Reader', author: 'OIE', pluginVersion: '4.6.0', '@path': 'fileconnector' } }
    ] } },
    'GET /extensions/plugins': { map: { entry: [
        { string: 'Data Pruner', pluginMetaData: { name: 'Data Pruner', author: 'OIE', pluginVersion: '4.6.0', '@path': 'datapruner' } }
    ] } },
    // Per-extension enabled flag. The path segment is URL-encoded ("File%20Reader"),
    // so resolve from the decoded name: connector disabled, plugin enabled.
    'GET /extensions/*/enabled': (req: any) => {
        const name = decodeURIComponent(new URL(req.url()).pathname.split('/').slice(-2, -1)[0]);
        return name === 'Data Pruner' ? 'true' : 'false';
    },
    // java.util.Properties wire shape: unwrap() strips the single root key, so
    // wrap in "properties" to leave the inner "property" array intact.
    'GET /extensions/*/properties': { properties: { property: [
        { '@name': 'pollInterval', $: '1000' }
    ] } },
    'POST /extensions/*/_setEnabled': '',
};
