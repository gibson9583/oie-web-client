/** Use the native input so older browsers and plain HTTP deployments can open files. */
export function pickLocalFiles(accept: string | undefined, multiple: boolean): Promise<File[]> {
    return new Promise(resolve => {
        const input = document.createElement('input');
        input.type = 'file';
        input.accept = accept || '';
        input.multiple = multiple;
        input.hidden = true;
        const finish = () => {
            const files = Array.from(input.files || []);
            input.remove();
            resolve(files);
        };
        input.addEventListener('change', finish, { once: true });
        input.addEventListener('cancel', finish, { once: true });
        document.body.appendChild(input);
        input.click();
    });
}
