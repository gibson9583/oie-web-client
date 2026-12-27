export const preferenceKey = 'webadmin-prefs:e2e-server-1:1';
export const invalidSize = 'Page size must be a whole number from 1 to 999.';
export const events = Array.from({ length: 45 }, (_, i) => ({ id: 1000 + i, name: `Event ${1000 + i}`,
    level: 'INFORMATION', outcome: 'SUCCESS', userId: 0, eventTime: { time: 1700000000000 } }));
export const eventResponse = (request: { url(): string }) => {
    const params = new URL(request.url()).searchParams;
    const offset = Number(params.get('offset')), limit = Number(params.get('limit'));
    return { list: { serverEvent: events.slice(offset, offset + limit) } };
};
