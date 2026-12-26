// @vitest-environment jsdom
import { expect, test } from 'vitest';
import React from 'react';
import { platform } from '@oie/web-shell';
import api from '@oie/web-api';
import { taskButton } from '@oie/web-ui';
import { checkTask } from '/core/authorization.js';
import { useState } from '/connectors/react-platform.js';
import { getState } from '../web-administrator/client/core/store.ts';
import { platform as source } from '../web-administrator/client/core/platform.ts';
import sourceApi from '../web-administrator/client/core/api.ts';
import { taskButton as sourceButton } from '../web-administrator/client/core/ui.ts';
import { React as host } from '../web-administrator/client/connectors/react-platform.ts';

test('host, import map and TS sources share framework and React identities', () => {
    expect(platform).toBe(source);
    expect(platform.api).toBe(api);
    expect(api).toBe(sourceApi);
    expect(taskButton).toBe(sourceButton);
    expect(platform.React).toBe(React);
    expect(host.useState).toBe(React.useState);
    expect(useState).toBeDefined();
    platform.store.setState('user', { id: 7 });
    expect(getState('user')).toEqual({ id: 7 });
    platform.setAuthorizationController({ checkTask: () => false });
    expect(checkTask('channel', 'doEditChannel')).toBe(false);
});
