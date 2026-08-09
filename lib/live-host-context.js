/**
 * Refresh a SillyTavern context snapshot without replacing its object identity.
 *
 * SillyTavern's getContext() returns a new object whose characterId, groupId,
 * chatId and chat values describe the moment it was called. Image Helper passes
 * the original object to several long-lived services, so replacing it would
 * leave those services pointing at stale state. Updating the existing object
 * keeps every consumer on the current card and chat.
 */
export function refreshHostContextSnapshot(currentContext, getContext) {
    if (typeof getContext !== 'function') return currentContext || null;

    const latestContext = getContext();
    if (!latestContext || typeof latestContext !== 'object') {
        return currentContext || null;
    }
    if (!currentContext || typeof currentContext !== 'object') {
        return latestContext;
    }
    if (currentContext === latestContext) return currentContext;

    Object.assign(currentContext, latestContext);
    return currentContext;
}
