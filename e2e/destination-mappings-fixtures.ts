import { makeChannel, CASES } from './connector-fixtures.js';

const JS = 'com.mirth.connect.plugins.javascriptstep.JavaScriptStep';
const RULE = 'com.mirth.connect.plugins.javascriptrule.JavaScriptRule';
const MAPPER = 'com.mirth.connect.plugins.mapper.MapperStep';
const scriptStage = (script: string, type = JS) => ({ [type]: { '@version': '4.6.0', enabled: true, name: 'Mappings script', sequenceNumber: 0, operator: 'NONE', script } });

export function fixture(mode: string) {
    const spec = CASES.find((entry: any) => entry.name === (mode === 'js' ? 'JavaScript Writer' : 'File Writer'))!;
    const channel = makeChannel('destination-mappings', { destination: { transportName: spec.name, properties: spec.properties() } });
    channel.sourceConnector.filter.elements = scriptStage("$c('sourceRule', 1); $co('sourceLocal', 1);", RULE);
    channel.sourceConnector.transformer.elements = { [MAPPER]: { '@version': '4.6.0', name: 'Now', sequenceNumber: 0, enabled: true, variable: 'nowstr', mapping: "'now'", defaultValue: '', replacements: '', scope: 'CHANNEL' } };
    const earlier = channel.destinationConnectors.connector[0];
    earlier.metaDataId = 4;
    earlier.name = 'Get data from database';
    earlier.enabled = false;
    earlier.filter.elements = scriptStage("$g('earlierRule', 1); $co('earlierRuleLocal', 1);", RULE);
    earlier.transformer.elements = scriptStage("$c('patID', 1); $co('earlierLocal', 1); // $c('commented', 1);");
    earlier.responseTransformer.elements = scriptStage("$r('previousResponse', 1); $co('previousResponseLocal', 1);");
    const selected = structuredClone(earlier);
    selected.metaDataId = 9;
    selected.name = 'Send';
    selected.enabled = true;
    selected.filter.elements = scriptStage("$c('selectedRule', 1); $co('selectedRuleLocal', 1);", RULE);
    selected.transformer.elements = scriptStage("$co('selectedLocal', 1); $c('d4', 1);");
    selected.responseTransformer.elements = scriptStage("$c('selectedResponse', 1);");
    const later = structuredClone(selected);
    later.metaDataId = 12;
    later.name = 'Later';
    later.transformer.elements = scriptStage("$c('later', 1);");
    channel.destinationConnectors.connector = [earlier, selected, later];
    channel.nextMetaDataId = 13;
    return channel;
}
