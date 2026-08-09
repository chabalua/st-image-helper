export const WORKFLOW_SOURCE = Object.freeze({
    BUNDLED: 'bundled',
    IMPORTED: 'imported',
});

export const BUNDLED_WORKFLOW_ID = 'ih46_builtin_anima_api_minimal';

export function markImportedWorkflowProfile(profile, importedAt = new Date().toISOString()) {
    return {
        ...profile,
        source: WORKFLOW_SOURCE.IMPORTED,
        importedAt,
    };
}

export function markBundledWorkflowProfile(profile) {
    return {
        ...profile,
        source: WORKFLOW_SOURCE.BUNDLED,
    };
}

export function isProtectedWorkflowProfile(profile) {
    if (!profile || typeof profile !== 'object') return false;
    return profile.source === WORKFLOW_SOURCE.BUNDLED || profile.id === BUNDLED_WORKFLOW_ID;
}

export function createWorkflowSelectOptions(workflows) {
    const entries = Object.entries(workflows && typeof workflows === 'object' ? workflows : {});
    const counts = new Map();
    const positions = new Map();

    for (const [, profile] of entries) {
        const name = String(profile?.name || '').trim() || 'Quy trình chưa đặt tên';
        const key = name.toLocaleLowerCase();
        counts.set(key, (counts.get(key) || 0) + 1);
    }

    return entries.map(([id, profile]) => {
        const name = String(profile?.name || '').trim() || 'Quy trình chưa đặt tên';
        const key = name.toLocaleLowerCase();
        const position = (positions.get(key) || 0) + 1;
        positions.set(key, position);
        return {
            value: id,
            label: counts.get(key) > 1 ? `${name} · bản ${position}` : name,
        };
    });
}

export function findWorkflowNameConflict(workflows, name, ignoredId = '') {
    const normalizedName = String(name || '').trim().toLocaleLowerCase();
    if (!normalizedName) return null;
    return Object.entries(workflows && typeof workflows === 'object' ? workflows : {})
        .find(([id, profile]) => (
            id !== ignoredId
            && String(profile?.name || '').trim().toLocaleLowerCase() === normalizedName
        )) || null;
}

export function removeWorkflowProfile(workflows, activeWorkflowId, workflowId) {
    const registry = workflows && typeof workflows === 'object' ? workflows : {};
    const profile = registry[workflowId];
    if (!profile) {
        return {
            removed: false,
            reason: 'not-found',
            workflows: { ...registry },
            activeWorkflowId: registry[activeWorkflowId] ? activeWorkflowId : '',
            removedProfile: null,
        };
    }
    if (isProtectedWorkflowProfile(profile)) {
        return {
            removed: false,
            reason: 'protected',
            workflows: { ...registry },
            activeWorkflowId,
            removedProfile: profile,
        };
    }

    const nextWorkflows = { ...registry };
    delete nextWorkflows[workflowId];

    let nextActiveId = activeWorkflowId;
    if (workflowId === activeWorkflowId || !nextWorkflows[activeWorkflowId]) {
        const fallback = Object.entries(nextWorkflows)
            .find(([, candidate]) => isProtectedWorkflowProfile(candidate));
        nextActiveId = fallback?.[0] || Object.keys(nextWorkflows)[0] || '';
    }

    return {
        removed: true,
        reason: '',
        workflows: nextWorkflows,
        activeWorkflowId: nextActiveId,
        removedProfile: profile,
    };
}
