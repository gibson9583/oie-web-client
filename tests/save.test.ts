// @vitest-environment jsdom
import { test, expect } from 'vitest';
import { fixtureXml } from '../e2e/mock.ts';
import { makeChannel } from '../e2e/connector-fixtures.ts';
import {
    beginImportedChannelEdit,
    loadChannelForEdit,
    saveChannelModel,
} from '../web-administrator/client/core/channel-save.ts';
import { discardEngineResponses } from '../web-administrator/client/core/engine-fetch.ts';
import { installEngine } from './engine.js';

const invalidMetadataPlaceholder =
    '<channel version="4.6.0"><id>metadata</id><name>Missing JMS</name><revision>3</revision>' +
    '<description>This channel is invalid. Verify all required extensions are loaded correctly.</description>' +
    '<nextMetaDataId>1</nextMetaDataId><sourceConnector><filter/><transformer/></sourceConnector>' +
    '<destinationConnectors/><properties><metaDataColumns/></properties>' +
    '<exportData><metadata><enabled>false</enabled><userId>1</userId></metadata></exportData></channel>';

function invalidMetadataSummary(...names: string[]) {
    const original = makeChannel('metadata');
    original.name = 'Missing JMS';
    original.properties.metaDataColumns = {
        metaDataColumn: names.map((name) => ({
            name,
            type: 'STRING',
            mappingName: `mirth_${name.toLowerCase()}`,
        })),
    };
    return (
        '<list><channelSummary><channelId>metadata</channelId><channelStatus>' +
        fixtureXml('channel', original) +
        '</channelStatus></channelSummary></list>'
    );
}

const invalidNumberMetadataSummary = () =>
    invalidMetadataSummary('SOURCE', '').replace('<type>STRING</type>', '<type>number</type>');
for (const scenario of [
    'missing schema',
    'missing name',
    'unknown type',
    'forbidden summary',
    'session lost',
    'ordinary conflict',
    'invalid conflict',
]) {
    test(`saving over an invalid channel stops on ${scenario}`, async () => {
        const conflict = scenario.endsWith('conflict');
        const replacement = { ...makeChannel('metadata'), name: 'Missing JMS' };
        replacement.properties.metaDataColumns.metaDataColumn[0].type = 'NUMBER';
        const attempts: string[] = [];
        let summaryReads = 0;
        await installEngine({
            'GET /channels/metadata': () =>
                scenario === 'ordinary conflict' && !attempts.length
                    ? { channel: replacement }
                    : invalidMetadataPlaceholder,
            'POST /channels/_getSummary?ignoreNewChannels=true': () => {
                if (attempts.length) return invalidMetadataSummary(++summaryReads === 1 ? 'LATE' : 'NEW');
                // The repaired draft can remove a legacy blank row without losing named metadata.
                if (conflict) return invalidNumberMetadataSummary();
                summaryReads++;
                if (scenario === 'forbidden summary') return { __status: 403 };
                if (scenario === 'missing schema')
                    return invalidMetadataSummary().replace('<metaDataColumns/>', '');
                if (scenario === 'missing name')
                    return invalidMetadataSummary('ARCHIVE').replace('<name>ARCHIVE</name>', '');
                if (scenario === 'unknown type')
                    return invalidMetadataSummary('ARCHIVE').replace('<type>STRING</type>', '<type>DATE</type>');
                return invalidMetadataSummary('ARCHIVE');
            },
            'PUT /channels/metadata': (request: { url(): string }) => {
                attempts.push(new URL(request.url()).searchParams.get('override')!);
                return attempts.length > 1;
            },
        });
        const result = await (async () => {
            const draft = conflict
                ? Object.assign(await loadChannelForEdit('metadata'), replacement)
                : replacement;
            if (!conflict) beginImportedChannelEdit(draft);
            const warnings: string[][] = [];
            try {
                await saveChannelModel(draft, {
                    userId: 1,
                    confirmConflict: async () => true,
                    confirmMetaDataLoss: async (losses: { name: string }[]) => {
                        warnings.push(losses.map((loss) => loss.name));
                        if (scenario === 'session lost') discardEngineResponses();
                        return true;
                    },
                });
            } catch (error: any) {
                return { error: error.message, warnings };
            }
            return { error: '', warnings };
        })();
        const failure =
            scenario === 'session lost'
                ? 'previous session'
                : 'Cannot verify the original custom metadata columns';
        expect(result.error).toContain(conflict ? 'The saved channel changed' : failure);
        if (conflict) expect(result.warnings).toEqual([['LATE']]);
        expect(attempts).toEqual(conflict ? ['false'] : []);
        expect(summaryReads).toBe(conflict ? 2 : 1);
    });
}
