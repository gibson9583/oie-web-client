import { CASES, makeChannel } from './connector-fixtures.js';

export const databases = [
    { name: 'Database Reader', mode: 'SOURCE', sql: 'select' },
    { name: 'Database Writer', mode: 'DESTINATION', sql: 'query' },
];

export function databaseFixture(database: typeof databases[number], driver: string, overrides: Record<string, unknown> = {}) {
    const id = `driver-validation-${database.mode.toLowerCase()}`;
    const properties = { ...CASES.find(c => c.name === database.name)!.properties(), driver, ...overrides };
    const channel = makeChannel(id, {
        [database.mode === 'SOURCE' ? 'source' : 'destination']: { transportName: database.name, properties },
    });
    const writes: any[] = [];
    const fixtures = {
        [`GET /channels/${id}`]: { channel },
        [`PUT /channels/${id}`]: (request: { postDataJSON(): any }) => { writes.push(request.postDataJSON().channel); return ''; },
        'GET /server/databaseDrivers': {
            list: { driverInfo: [{ name: 'PostgreSQL', className: 'org.postgresql.Driver' }] },
        },
    };
    return { id, writes, fixtures };
}
