import { resolve } from 'node:path';
import express from 'express';
import { expect } from 'vitest';
import { act, fireEvent, isInaccessible, screen, within } from '@testing-library/react';
import type { WebAdminConfig } from '../../web-administrator/server/config.js';
import { install } from '../../web-administrator/server/plugins.js';
import { press } from './editor-controls.js';

export const bundled = install(express(), {
    pluginDirs: [resolve(import.meta.dirname, '../../web-administrator/plugins')],
} as WebAdminConfig);
export const path = () => location.pathname + location.search;
export const button = (name: string | RegExp) => screen.findByRole<HTMLButtonElement>('button', { name });
export const action = async (name: string | RegExp) => press(await button(name));
export const dialog = (name: string | RegExp) => screen.findByRole('dialog', { name });
export async function choose(title: string | RegExp, name: string) {
    await press(within(await dialog(title)).getAllByRole('button', { name }).at(-1)!);
}
export function visible<T extends HTMLElement>(element: T) {
    expect(isInaccessible(element)).toBe(false);
    return element;
}
export async function show(name: string | RegExp) {
    return visible(await screen.findByText(name));
}
export function fill(element: HTMLElement, value: string) {
    visible(element);
    expect(element.closest(':disabled, [readonly], [inert]')).toBeNull();
    if (element instanceof HTMLSelectElement) expect([...element.options].map(option => option.value)).toContain(value);
    fireEvent.input(element, { target: { value } });
    fireEvent.change(element, { target: { value } });
}
export async function account() {
    fireEvent.keyDown(await screen.findByTitle('Account'), { key: 'Enter' });
    return within(await screen.findByRole('menu'));
}
export async function login(username = 'admin', password = 'admin') {
    const submit = await button('Sign in');
    fill(screen.getByPlaceholderText('admin'), username);
    fill(document.querySelector('input[type=password]')!, password);
    await press(submit);
}
export function gate() {
    let release!: () => void;
    const promise = new Promise<void>(resolve => { release = resolve; });
    const finish = () => act(async () => { release(); await promise; });
    return { promise, release, finish };
}
