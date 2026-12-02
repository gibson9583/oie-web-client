// Navigation state belongs to this open draft and never enters the channel payload.
export const channelEditorOrigin = new WeakMap<object, { tab?: string; destinationId?: number | string }>();
