// Captured fields from the installed engine's Jetty/Jersey JSON 500 response.
export const jettyError = { servlet: 'org.glassfish.jersey.servlet.ServletContainer-1dfd5f51',
    message: 'Request failed.', url: '/api/channels/invalid', status: '500' };
// Jetty's sendError body for an engine permission denial (MirthApiException FORBIDDEN).
export const jettyForbidden = { ...jettyError, message: 'Forbidden', status: '403' };
