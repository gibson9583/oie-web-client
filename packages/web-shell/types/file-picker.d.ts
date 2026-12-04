/** Use the native input so older browsers and plain HTTP deployments can open files. */
export declare function pickLocalFiles(accept: string | undefined, multiple: boolean): Promise<File[]>;
