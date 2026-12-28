export type Stage = 'password' | 'profile' | 'preference';
export function welcomeFixtures(fail: Stage | null = null, rejected = false) {
    const calls = { passwords: [] as string[], profiles: [] as any[], preferences: 0, logouts: 0 };
    const accepted = new Set<string>();
    let authed = false;
    let firstlogin = true;
    let failure = fail;
    const user = { id: 1, username: 'admin', firstName: 'Original', unknownProfileField: 'keep me' };
    const failed = (stage: Stage) => {
        if (failure !== stage) return null;
        failure = null;
        return { __status: 500, body: { message: `Failed ${stage} write` } };
    };
    const fixtures = {
        'GET /users/current': () => authed ? { user } : { __status: 401 },
        'POST /users/_login': () => { authed = true; return { status: 'SUCCESS' }; },
        'POST /users/_logout': () => { authed = false; calls.logouts++; return ''; },
        'GET /users/*/preferences/firstlogin': () => String(firstlogin),
        'PUT /users/1/password': (request: { postData(): unknown }) => {
            const value = String(request.postData() ?? '');
            calls.passwords.push(value);
            const failure = failed('password');
            if (failure) return failure;
            if (rejected) { rejected = false; return { list: { string: ['Password was rejected'] } }; }
            if (accepted.has(value)) return { list: { string: ['Password was recently used'] } };
            accepted.add(value);
            return '';
        },
        'PUT /users/1': (request: { postDataJSON(): any }) => {
            const submitted = request.postDataJSON().user;
            calls.profiles.push(submitted);
            const failure = failed('profile');
            if (failure) return failure;
            Object.assign(user, submitted);
            return '';
        },
        'PUT /users/1/preferences/firstlogin': () => {
            calls.preferences++;
            const failure = failed('preference');
            if (failure) return failure;
            firstlogin = false;
            return '';
        },
    };
    return {
        fixtures,
        calls,
        failNext: (stage: Stage) => { failure = stage; },
        rejectNextPassword: () => { rejected = true; },
    };
}
