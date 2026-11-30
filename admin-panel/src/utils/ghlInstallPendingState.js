const POLL_MS = 30_000;

export function getGhlInstallPendingState({ pending, now, newLocationFound }) {
    if (newLocationFound) return 'done';
    if (!pending) return 'none';
    if (pending.status === 'expired') return 'expired';
    if (pending.status !== 'pending' && pending.status !== 'claimed') return 'none';
    const expiresAt = Date.parse(pending.expiresAt);
    if (!Number.isFinite(expiresAt)) return 'none';
    if (now >= expiresAt || pending.live === false) return 'expired';
    return pending.agencyNoticeAt ? 'waiting_location_notice' : 'no_notice_yet';
}

const locationId = location => String(location?.location_id || '').trim();

export function findLegacyInstalledLocation(snapshot, baselineIds, startedAt, toleranceMs = 15_000) {
    return snapshot.find(location => {
        const id = locationId(location);
        if (!id) return false;
        if (!baselineIds.has(id)) return true;
        return Date.parse(location.created_at) >= startedAt - toleranceMs;
    }) || null;
}

function waitForPoll(ms, signal) {
    return new Promise(resolve => {
        if (signal.aborted) return resolve();
        const finish = () => {
            clearTimeout(timer);
            signal.removeEventListener('abort', finish);
            resolve();
        };
        const timer = setTimeout(finish, ms);
        signal.addEventListener('abort', finish, { once: true });
    });
}

export async function watchGhlInstallPending({
    loadPending, loadSnapshot, onWaiting, signal, baselineIds, watchStartedAt,
    resume = false, now = Date.now, wait = waitForPoll
}) {
    let pending = await loadPending(signal);
    if (signal.aborted) return { state: 'none' };
    if (resume && getGhlInstallPendingState({ pending, now: now() }) !== 'waiting_location_notice') {
        return { state: 'none' };
    }
    if (!pending) return { state: 'none' };

    const createdAt = Date.parse(pending.createdAt);
    if (resume && !Number.isFinite(createdAt)) return { state: 'none' };
    let previousState;
    let first = true;
    while (!signal.aborted) {
        const snapshot = await loadSnapshot(signal).catch(() => null);
        if (signal.aborted) break;
        if (Array.isArray(snapshot)) {
            baselineIds ??= new Set(snapshot.map(locationId));
            const location = findLegacyInstalledLocation(
                snapshot, baselineIds, resume ? createdAt : watchStartedAt, resume ? 0 : undefined
            );
            if (location) {
                return resume && first ? { state: 'none' } : { state: 'done', location, snapshot };
            }
        }
        const state = getGhlInstallPendingState({ pending, now: now() });
        if (state === 'expired' || state === 'none') return { state };
        if (state !== previousState) onWaiting(state);
        previousState = state;
        first = false;

        await wait(Math.min(POLL_MS, Date.parse(pending.expiresAt) - now()), signal);
        if (signal.aborted) break;
        // The final snapshot covers a notice received just before expiry.
        if (now() >= Date.parse(pending.expiresAt)) continue;
        const latest = await loadPending(signal).catch(() => undefined);
        if (latest === null || (latest && latest.id !== pending.id)) return { state: 'none' };
        if (latest) pending = latest;
    }
    return { state: 'none' };
}
