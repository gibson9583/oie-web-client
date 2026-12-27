export const COUNT = 80;
export const ids = Array.from({ length: COUNT }, (_, i) => `c-${String(i).padStart(2, '0')}`);
export const CHANNELS = ids.map((id) => ({ '@version': '4.6.0', id, name: `Channel ${id}`, revision: 1 }));
export const STATUSES = ids.map((id) => ({ channelId: id, name: `Channel ${id}`, state: 'STARTED', statistics: {} }));
