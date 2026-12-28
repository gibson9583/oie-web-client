import { expect } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import type { EngineRequest } from '../engine.js';

export async function chooseFile(task: string, content: string, name: string) {
    const button = await screen.findByRole('button', { name: task });
    expect(button.matches(':disabled')).toBe(false);
    fireEvent.click(button);
    const input = await waitFor(() => {
        const inputs = document.querySelectorAll<HTMLInputElement>('input[type=file]');
        expect(inputs).toHaveLength(1);
        return inputs[0];
    });
    expect(input.matches(':disabled')).toBe(false);
    const type = name.endsWith('.xml') ? 'application/xml' : 'application/json';
    fireEvent.change(input, { target: { files: [new File([content], name, { type })] } });
}

export async function readParts(request: EngineRequest): Promise<Record<string, any>> {
    const form = request.postData();
    if (!(form instanceof FormData)) throw new Error('Expected multipart FormData');
    const parts: Record<string, any> = {};
    for (const [key, field] of form.entries()) {
        if (Object.hasOwn(parts, key)) throw new Error('Duplicate multipart field ' + key);
        const text = typeof field === 'string' ? field : await new Promise<string>((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result));
            reader.onerror = () => reject(reader.error);
            reader.readAsText(field);
        });
        parts[key] = field instanceof Blob && field.type === 'application/xml' ? text : JSON.parse(text);
    }
    return parts;
}
