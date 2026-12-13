import type { components, OieObject } from './wire-types.js';

/** Identifies which Web Service Sender URL is being tested. */
export type ConnectionTestTarget = 'wsdl' | 'location';

export interface ConnectionTestResponse {
    type: NonNullable<components['schemas']['ConnectionTestResponse']['type']>;
    message?: string | null;
    connectionInfo?: string | null;
}

export interface ConnectionTestRequest {
    /** The built-in endpoint this action would otherwise call. */
    path: string;
    /** A snapshot of the test payload. For Web Service Sender, the other URL is blank. */
    properties: Readonly<OieObject>;
    channel: Readonly<OieObject>;
    connector: Readonly<OieObject>;
    target?: ConnectionTestTarget;
}

export interface ConnectionTest {
    id: string;
    /** Exact transport names, as registered by the connector panels. */
    transports: readonly string[];
    /** Checked at click time against the current editor properties. */
    isEnabled(properties: Readonly<OieObject>, connector: Readonly<OieObject>, channel: Readonly<OieObject>): boolean;
    run(request: ConnectionTestRequest): Promise<ConnectionTestResponse>;
}

const connectionTests: ConnectionTest[] = [];

export function registerConnectionTest(def: ConnectionTest): void {
    connectionTests.push(def);
}

export function findConnectionTest(properties: OieObject, connector: OieObject, channel: OieObject): ConnectionTest | undefined {
    return connectionTests.find(test =>
        test.transports.includes(connector.transportName) && test.isEnabled(properties, connector, channel)
    );
}
