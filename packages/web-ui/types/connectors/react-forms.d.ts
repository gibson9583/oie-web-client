import type { FormField } from './forms.js';
import type { OieObject } from '../core/wire-types.js';
export declare function ConnectorMappingProvider({ channel, connector, children }: {
    channel: OieObject;
    connector: OieObject;
    children: import('react').ReactNode;
}): import("react").JSX.Element;
export * from './forms.js';
/** Selecting a different destination replaces the property table in Swing. */
export declare function discardJmsPropertyDraft(properties: OieObject | undefined): void;
export declare function ConnectorForm({ properties, fields, onChange }: {
    properties: any;
    fields: FormField[];
    onChange: () => void;
}): import("react").JSX.Element;
export declare function PortsInUseButton(): import("react").JSX.Element;
export declare function ConnectorTestButton({ label, icon: iconName, path, channel, properties }: {
    label?: string;
    icon?: string;
    path: string;
    channel: any;
    properties: any;
}): import("react").JSX.Element;
export declare function PollSection({ properties, onChange }: {
    properties: any;
    onChange: () => void;
}): import("react").JSX.Element;
export declare function TransmissionModePanel({ properties, onChange }: {
    properties: any;
    onChange: () => void;
}): import("react").JSX.Element;
