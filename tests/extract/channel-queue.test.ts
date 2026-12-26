// @vitest-environment jsdom
import { afterEach, expect, test, vi } from 'vitest';
import { act, fireEvent, screen, within } from '@testing-library/react';
import { reactView, setReactTasksHost } from '../../web-administrator/client/react/mount.js';
import { ChannelsView } from '../../web-administrator/client/react/views/channels.js';
import { ChannelEditorView } from '../../web-administrator/client/react/views/channel-editor.js';
import { ChannelWizardView } from '../../web-administrator/client/react/views/channel-wizard.js';
import { channelEnabledIntents, enabledWrites } from '../../web-administrator/client/react/channel-persistence.js';
import { clearListState } from '../../web-administrator/client/react/list-state.js';
import { queryClient } from '../../web-administrator/client/react/queries.js';
import { setState } from '../../web-administrator/client/core/store.js';
import { makeChannel } from '../../e2e/connector-fixtures.js';
import { installEngine, type EngineRequest } from '../engine.js';
import { mountApp } from '../components/app.jsx';
import { gate } from './gate.js';

const action = (label: string) => screen.getByRole('button', { name: label });
const click = async (label: string) => act(async () => { fireEvent.click(action(label)); });
const dialog = (name: string) => screen.getByRole('dialog', { name });
const close = async (name: string, text: string) => {
    const modal = dialog(name);
    expect(modal.textContent).toContain(text);
    await act(async () => { fireEvent.click(within(modal).getByText('Close')); });
};

let view: ReturnType<ReturnType<typeof reactView>> | undefined;
const gates: ReturnType<typeof gate>[] = [];
function pause() {
    const pending = gate();
    gates.push(pending);
    return pending;
}

afterEach(async () => {
    await act(async () => {
        for (const pending of gates.splice(0)) pending.release();
        view?.teardown();
        view = undefined;
    });
    setReactTasksHost(null);
    queryClient.clear();
    clearListState();
    channelEnabledIntents.clear();
    enabledWrites.clear();
    for (const key of ['editingChannel', 'editingChannelNew', 'editingChannelDirty', 'serverVersion', 'navGuard']) setState(key, null);
    for (const close of document.querySelectorAll<HTMLElement>('.modal-header button')) close.click();
});

// Only the shell outlet is replaced. The real route handler mounts each view
// with its query client and task pane while older requests are outstanding.
async function open(path: string) {
    expect(location.pathname).toBe(path);
    await act(async () => {
        view?.teardown();
        const component = path === '/channels' ? ChannelsView : path.endsWith('/guided') ? ChannelWizardView : ChannelEditorView;
        view = reactView(component)({ params: { channelId: 'overlap' }, query: {} });
        document.querySelector('main')!.replaceChildren(view.el);
    });
}

function channel(id: string, enabled = true) {
    const result = makeChannel(id);
    result.exportData = { metadata: { enabled, userId: 1 } };
    return result;
}

async function select(ids: string[], toggle = false) {
    for (const [i, id] of ids.entries()) {
        const row = within(screen.getByRole('treegrid')).getByText('RT ' + id);
        fireEvent.click(row, { ctrlKey: toggle || i > 0 });
    }
}

async function editOverlap(...others: string[]) {
    await select(others, true);
    await click('Edit Channel');
    if (view) await open('/channels/overlap/edit');
    else {
        await screen.findByDisplayValue('RT overlap');
        expect(location.pathname).toBe('/channels/overlap/edit');
    }
}

const failure = (status: number, error: string) => ({ __status: status, body: { error } });

async function arrange(channels: any[], options: {
    shell?: boolean;
    overrides?: Record<string, unknown>;
    first?: ReturnType<typeof gate>;
    save?: (submitted: any, commit: () => void) => unknown;
} = {}) {
    const byId = (id: string) => channels.find(c => c.id === id);
    const writes: string[] = [];
    const deploys: string[][] = [];
    const fixtures = {
        'GET /channels': () => ({ list: { channel: channels } }),
        'GET /channels/statuses': { list: { dashboardStatus: [] } },
        'GET /channels/*': (request: EngineRequest) => ({ channel: byId(new URL(request.url()).pathname.split('/').at(-1)!) }),
        'POST /channels/*/enabled/*': async (request: EngineRequest) => {
            const [id, , value] = new URL(request.url()).pathname.split('/').slice(-3);
            byId(id).exportData.metadata.enabled = value === 'true';
            writes.push(`${id}=${value}`);
            if (id === 'first') await options.first?.hold();
            return '';
        },
        'PUT /channels/overlap': (request: EngineRequest) => {
            const submitted = request.postDataJSON().channel;
            writes.push(`save=${submitted.exportData.metadata.enabled}`);
            const commit = () => { Object.assign(byId('overlap'), submitted); };
            if (options.save) return options.save(submitted, commit);
            commit();
            return true;
        },
        'POST /channels/overlap/_deploy': (request: EngineRequest) => {
            const debug = new URL(request.url()).searchParams.get('debugOptions');
            writes.push(debug === null ? 'deploy' : `debug=${debug}`);
            return '';
        },
        'POST /channels/_deploy?returnErrors=true': (request: EngineRequest) => {
            deploys.push(request.postDataJSON().set.string);
            return '';
        },
        ...options.overrides
    };
    if (options.shell) {
        // The lost receipt must navigate through the shell's save lock and leave guard.
        const app = await mountApp('/channels', { fixtures });
        await screen.findByText('RT overlap');
        return { writes, deploys, app };
    }
    document.body.innerHTML = '<div class="content-row"><aside></aside><main></main></div>';
    setReactTasksHost(document.querySelector('aside'));
    setState('user', { id: 1 });
    setState('serverVersion', '4.6.0');
    await installEngine(fixtures);
    history.replaceState(null, '', '/channels');
    await open('/channels');
    return { writes, deploys };
}

for (const [change, receipt, stage] of [
    ['enable', 'transport failure', 'response'],
    ['enable', 'engine failure', 'response'],
    ['enable', 'rejected', 'response'],
    ['reaffirm Enable', 'lost after commit', 'response'],
    ['reaffirm Enable', 'engine failure', 'response'],
    ['rename', 'accepted', 'readback']
]) {
    test(`Queued Disable during editor ${change} (${receipt}, pending ${stage})`, async () => {
        const overlap = channel('overlap', change === 'reaffirm Enable');
        const first = pause(), editor = pause();
        const readback = stage === 'readback';
        const committed = receipt === 'accepted' || receipt === 'lost after commit';
        let saved = false;
        const { writes } = await arrange([channel('first'), overlap, channel('peer')], {
            first,
            overrides: {
                'GET /channels/overlap': async () => {
                    if (readback && saved) await editor.hold();
                    return { channel: overlap };
                }
            },
            async save(_submitted, commit) {
                if (committed) commit();
                saved = committed;
                if (!readback) await editor.hold();
                if (receipt === 'accepted') return true;
                return failure(receipt === 'engine failure' ? 500 : receipt === 'rejected' ? 403 : 502, 'Save response failed');
            }
        });
        await select(['first', 'overlap', 'peer']);
        await click('Disable Channel');
        expect(writes).toEqual(['first=false']);
        await editOverlap('first', 'peer');
        const enabled = screen.getByRole('checkbox', { name: 'Enabled' });
        if (change === 'reaffirm Enable') fireEvent.click(enabled);
        if (change !== 'enable') fireEvent.change(screen.getByDisplayValue('RT overlap'), { target: { value: 'Renamed overlap' } });
        if (change !== 'rename') fireEvent.click(enabled);
        await click('Save Changes');
        const expected = ['first=false', `save=${change !== 'rename'}`];
        expect(writes).toEqual(expected);
        await editor.started;
        await act(async () => first.release());
        if (readback) expected.push('overlap=false');
        expected.push('peer=false');
        expect(writes).toEqual(expected);
        await act(async () => editor.release());
        if (receipt !== 'accepted') await close('Error', 'Save response failed');
        if (readback) {
            expect(document.querySelector('.content-row')?.getAttribute('aria-busy')).toBeNull();
            expect(screen.queryByRole('dialog', { name: 'Warning' })).toBeNull();
        } else if (committed || receipt === 'transport failure') {
            const reason = committed ? 'The saved channel changed.' : 'The channel save could not be verified.';
            await close('Warning', reason + ' Try disabling it again.');
        } else expected.push('overlap=false');
        expect(writes).toEqual(expected);
        expect(overlap.exportData.metadata.enabled).toBe(!readback && committed);
    });
}

async function guided() {
    await click('Open in Wizard');
    await open('/channels/overlap/guided');
}

for (const [scenario, finalWrites, enabledAfterSave] of [
    ['verified unchanged', ['first=false', 'peer=false'], true],
    ['rename only', ['first=false', 'save=true', 'overlap=false', 'peer=false'], false],
    ['stale verification', ['first=false', 'overlap=false', 'peer=false'], false],
    ['settled disable before save', ['first=false', 'overlap=false', 'peer=false', 'save=true'], true]
] as const) {
    test(`Channel save ordering with a queued Disable (${scenario})`, async () => {
        const settled = scenario === 'settled disable before save';
        const rename = scenario === 'rename only';
        const overlap = channel('overlap', !settled);
        Object.assign(overlap.exportData.metadata, {
            lastModified: { time: 1770000000100, timezone: 'UTC' },
            pruningSettings: { archiveEnabled: true, pruneErroredMessages: false }
        });
        Object.assign(overlap.exportData, { channelTags: null, dependencyIds: null, dependentIds: null });
        const first = pause(), verification = pause();
        let reads = 0;
        const { writes } = await arrange([channel('first'), overlap, channel('peer')], {
            first,
            overrides: {
                'GET /channels/overlap': async () => {
                    if (++reads === 3) {
                        if (scenario === 'verified unchanged') await verification.hold();
                        if (scenario === 'stale verification') overlap.description = 'Saved concurrently';
                    }
                    return { channel: overlap };
                }
            }
        });
        await select(['first', 'overlap', 'peer']);
        await click('Disable Channel');
        expect(writes).toEqual(['first=false']);
        await editOverlap('first', 'peer');
        if (rename) fireEvent.change(screen.getByDisplayValue('RT overlap'), { target: { value: 'Renamed overlap' } });
        await guided();
        if (!rename) {
            fireEvent.click(screen.getByText('Channel Options', { selector: '.wiz-step *' }));
            const enabled = screen.getByRole('checkbox', { name: 'Channel enabled' }) as HTMLInputElement;
            if (enabled.checked) fireEvent.click(enabled);
            fireEvent.click(enabled);
        }
        if (settled) {
            await act(async () => first.release());
            expect(writes).toEqual(['first=false', 'overlap=false', 'peer=false']);
        }
        await click('Save Changes');
        if (scenario === 'verified unchanged') {
            await verification.started;
            await act(async () => first.release());
            expect(writes).toEqual(['first=false', 'peer=false']);
            await act(async () => verification.release());
            await close('Warning', "A later save confirmed the channel's enabled state. Try disabling it again.");
        }
        if (scenario === 'stale verification') {
            await close('Error', 'The saved channel changed while preparing to save.');
            expect(writes).toEqual(['first=false']);
        } else expect(location.pathname).toBe('/channels');
        await act(async () => first.release());
        expect(writes).toEqual(finalWrites);
        expect(overlap.exportData.metadata.enabled).toBe(enabledAfterSave);
        if (scenario !== 'stale verification') {
            await open('/channels');
            expect(screen.getByText(rename ? 'Renamed overlap' : 'RT overlap')).toBeTruthy();
        }
    });
}

for (const [selection, outcome] of [
    ['dependency', 'accepted'], ['only', 'accepted'], ['mixed', 'lost'], ['dependency', 'rejected']
]) {
    test(`List Deploy with a queued Disable (${selection}, ${outcome})`, async () => {
        const overlap = channel('overlap');
        const channels = [overlap, channel('peer', false), channel('target'), channel('prerequisite')];
        const receipt = pause(), snapshot = pause();
        const dependencies = [{ dependentId: 'target', dependencyId: 'prerequisite' }];
        if (selection === 'dependency') dependencies.push({ dependentId: 'target', dependencyId: 'overlap' });
        let deploying = false;
        const attempts: string[] = [];
        const { deploys, writes } = await arrange(channels, { overrides: {
            'GET /channels': async () => {
                const rows = structuredClone(channels);
                if (deploying && outcome !== 'accepted') await snapshot.hold();
                return { list: { channel: rows } };
            },
            'GET /server/channelDependencies': { set: { channelDependency: dependencies } },
            'POST /channels/overlap/enabled/true': async () => {
                attempts.push('enable overlap');
                await receipt.hold();
                return '';
            },
            'POST /channels/overlap/enabled/false': () => {
                attempts.push('disable overlap');
                if (outcome === 'rejected') return failure(403, 'Disable denied');
                overlap.exportData.metadata.enabled = false;
                return outcome === 'lost' ? failure(502, 'Disable response lost') : '';
            }
        } });
        await select(['overlap', 'peer']);
        await click('Enable Channel');
        expect(attempts).toEqual(['enable overlap']);
        if (outcome !== 'rejected') {
            await select(['overlap']);
            await click('Disable Channel');
        }
        if (selection === 'mixed') await select(['target'], true);
        if (selection === 'dependency') await select(['target']);
        deploying = true;
        await click('Deploy Channel');
        if (outcome !== 'accepted') {
            await snapshot.started;
            if (outcome === 'rejected') {
                await select(['overlap']);
                await click('Disable Channel');
            }
            await act(async () => receipt.release());
            await close('Error', outcome === 'lost' ? 'Disable response lost' : 'Disable denied');
            await act(async () => snapshot.release());
        }
        if (selection === 'only') {
            await close('Warning', 'Disabled channels will not be deployed.');
            expect(deploys).toEqual([]);
        } else {
            expect(dialog('Channel dependencies').textContent).toContain('RT prerequisite');
        }
        await act(async () => receipt.release());
        expect(attempts).toEqual(['enable overlap', 'disable overlap']);
        expect(writes).toEqual(['peer=true']);
        if (selection !== 'only') {
            await click(selection === 'dependency' ? 'Include and deploy' : 'Selected only');
            const expected = selection === 'dependency' ? ['target', 'prerequisite'] : ['target'];
            if (outcome === 'rejected') expected.push('overlap');
            expect(deploys).toEqual([expected]);
        } else expect(deploys).toEqual([]);
    });
}

for (const receipt of ['accepted', 'lost', 'rejected', 'unchanged']) {
    test(`List Deploy rechecks a selected channel when saving it disabled (manual, ${receipt})`, async () => {
        const overlap = channel('overlap');
        const channels = [channel('target'), overlap];
        const snapshot = pause(), saved = pause();
        const { writes, deploys, app } = await arrange(channels, {
            shell: receipt === 'lost',
            overrides: {
                'GET /channels': async (request: EngineRequest) => {
                    const rows = structuredClone(channels);
                    if (new URL(request.url()).searchParams.has('channelId')) await snapshot.hold();
                    return { list: { channel: rows } };
                },
                'GET /server/channelDependencies': { set: { channelDependency: [] } }
            },
            async save(_submitted, commit) {
                if (receipt === 'rejected') return failure(403, 'Save denied');
                if (receipt === 'unchanged') return failure(500, 'Save failed');
                await saved.hold();
                commit();
                return receipt === 'lost' ? failure(502, 'Save receipt lost') : true;
            }
        });
        await select(['target', 'overlap']);
        await click('Deploy Channel');
        await snapshot.started;
        await editOverlap('target');
        fireEvent.click(screen.getByRole('checkbox', { name: 'Enabled' }));
        await click('Save Changes');
        expect(writes).toEqual(['save=false']);
        await act(async () => saved.release());
        if (receipt === 'accepted') expect(screen.queryByRole('button', { name: 'Save Changes' })).toBeNull();
        else await close('Error', receipt === 'rejected' ? 'Save denied' : receipt === 'unchanged' ? 'Save failed' : 'Save receipt lost');
        expect(deploys).toEqual([]);
        await act(async () => snapshot.release());
        const canStillDeploy = receipt === 'rejected' || receipt === 'unchanged';
        expect(deploys).toEqual([canStillDeploy ? ['target', 'overlap'] : ['target']]);
        expect(overlap.exportData.metadata.enabled).toBe(canStillDeploy);
        if (receipt === 'lost') {
            const { store, requests } = app!;
            expect(location.pathname).toBe('/dashboard');
            const prompt = await screen.findByRole('dialog', { name: 'Unsaved Changes' });
            await act(async () => { fireEvent.click(within(prompt).getByRole('button', { name: "Don't Save" })); });
            expect(store.getState('editingChannel')).toBeNull();
            await close('Warning', 'Disabled channels will not be deployed.');
            await screen.findByText('Dashboard Tasks');
            overlap.exportData.metadata.enabled = true;
            await click('Channels');
            await screen.findByText('RT overlap');
            expect(location.pathname).toBe('/channels');
            await select(['target', 'overlap']);
            await click('Deploy Channel');
            expect(deploys).toEqual([['target'], ['target', 'overlap']]);
            const mutations = requests.filter(r => r.method !== 'GET' && r.path.startsWith('/api/channels'));
            expect(mutations.map(r => r.method + ' ' + r.path)).toEqual([
                'PUT /api/channels/overlap', 'POST /api/channels/_deploy', 'POST /api/channels/_deploy'
            ]);
        }
        expect(writes).toEqual(['save=false']);
    });
}

for (const surface of ['guided', 'debug']) {
    for (const outcome of ['rejected', 'rejected then disabled remotely']) {
        test(`${surface} rechecks Disable during save readback (${outcome})`, async () => {
            const overlap = channel('overlap');
            const first = pause(), readback = pause();
            let saved = false, reads = 0, attempts = 0;
            const { writes } = await arrange([channel('first'), overlap], {
                first,
                overrides: {
                    'GET /channels/overlap': async () => {
                        if (saved) {
                            if (++reads === 1) await readback.hold();
                            else if (outcome === 'rejected then disabled remotely') overlap.exportData.metadata.enabled = false;
                        }
                        return { channel: overlap };
                    },
                    'POST /channels/overlap/enabled/false': () => { attempts++; return failure(403, 'Disable rejected'); }
                },
                save(_submitted, commit) { commit(); saved = true; return true; }
            });
            await select(['first', 'overlap']);
            await click('Disable Channel');
            await editOverlap('first');
            fireEvent.change(screen.getByDisplayValue('RT overlap'), { target: { value: 'Renamed overlap' } });
            if (surface === 'guided') {
                await guided();
                await click('Save & Deploy');
            } else {
                await click('Debug Channel');
                const options = dialog('Debug Channel Deploy Options');
                for (const name of ['Source connector scripts', 'Destination response transformer']) {
                    fireEvent.click(within(options).getByRole('checkbox', { name }));
                }
                await click('Debug Deploy');
            }
            await readback.started;
            expect(writes).toEqual(['first=false', 'save=true']);
            expect(attempts).toBe(0);
            await act(async () => first.release());
            await close('Error', 'Disable rejected');
            await act(async () => readback.release());
            expect(attempts).toBe(1);
            expect(reads).toBe(2);
            if (outcome === 'rejected') {
                expect(writes).toEqual(['first=false', 'save=true', surface === 'debug' ? 'debug=f,f,t,f,f,f,t' : 'deploy']);
            } else {
                await close('Warning', 'Enable and save the channel before deploying.');
                expect(writes).toEqual(['first=false', 'save=true']);
            }
        });
    }
}

for (const command of ['Save', 'Deploy']) {
    test(`${command} handles the earlier list write (lost in flight)`, async () => {
        const saving = command === 'Save';
        const receipt = pause();
        let attempts = 0;
        const { writes } = await arrange([channel('overlap', !saving)], {
            overrides: {
                [`POST /channels/overlap/enabled/${saving}`]: async () => {
                    attempts++;
                    await receipt.hold();
                    return failure(502, 'Channel action response lost');
                }
            }
        });
        await select(['overlap']);
        await click(saving ? 'Enable Channel' : 'Disable Channel');
        await receipt.started;
        await editOverlap();
        if (saving) {
            fireEvent.change(screen.getByDisplayValue('RT overlap'), { target: { value: 'Renamed overlap' } });
            await guided();
            await click('Save Changes');
        } else {
            await click('Deploy Channel');
            await click('Deploy');
        }
        const busy = saving ? 'Saving changes…' : 'Deploying channel…';
        expect(screen.getByText(busy)).toBeTruthy();
        expect(writes).toEqual([]);
        await act(async () => receipt.release());
        expect(screen.getByText(/Channel action response lost/)).toBeTruthy();
        expect(screen.queryByText(busy)).toBeNull();
        expect(attempts).toBe(1);
        expect(writes).toEqual([]);
    });
}
