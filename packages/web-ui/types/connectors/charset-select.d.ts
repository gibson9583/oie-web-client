export declare const HTTP_SENDER_CHARSETS: {
    value: string;
    label: string;
}[];
type CharsetProps = React.SelectHTMLAttributes<HTMLSelectElement> & {
    isSender: boolean;
};
export declare function CharsetSelect({ value, isSender, ...props }: CharsetProps): import("react").JSX.Element;
export {};
