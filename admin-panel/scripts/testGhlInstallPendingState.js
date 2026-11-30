import assert from 'node:assert/strict';
import { getGhlInstallPendingState, watchGhlInstallPending } from '../src/utils/ghlInstallPendingState.js';

const origin = Date.parse('2026-11-30T14:14:54Z');
const pending = { id: 1, status: 'claimed', live: true, createdAt: new Date(origin).toISOString(),
    agencyNoticeAt: new Date(origin + 1000).toISOString(), expiresAt: new Date(origin + 1800_000).toISOString() };
const state = (row, newLocationFound = false, now = origin + 40_000) =>
    getGhlInstallPendingState({ pending: row, now, newLocationFound });
assert.equal(state(null), 'none');
assert.equal(state(pending, true), 'done');
assert.equal(state(pending), 'waiting_location_notice');
assert.equal(state({ ...pending, agencyNoticeAt: null }), 'no_notice_yet');
assert.equal(state(pending, false, Date.parse(pending.expiresAt)), 'expired');
assert.equal(state({ ...pending, status: 'superseded', live: false }), 'none');

const before = { location_id: 'preexisting', created_at: new Date(origin - 10_000).toISOString() };
const business = { location_id: 'new-location', name: 'Fixture Business',
    created_at: new Date(origin + 180_000).toISOString() };
async function runWatch({ resume = false, arrival = origin + 180_000, start = origin + 40_000,
    row = pending, stop = false, nextRow = row } = {}) {
    let current = start;
    const events = [];
    const controller = new AbortController();
    let snapshotReads = 0;
    let pendingReads = 0;
    const outcome = await watchGhlInstallPending({
        resume, signal: controller.signal, watchStartedAt: start, now: () => current,
        baselineIds: resume ? undefined : new Set([before.location_id]),
        loadPending: async () => (++pendingReads === 1 ? row : nextRow),
        loadSnapshot: async () => (++snapshotReads && current >= arrival ? [before, business] : [before]),
        onWaiting: status => events.push([current, status]),
        wait: async ms => {
            assert.ok(ms > 0 && ms <= 30_000);
            current += ms;
            if (stop) controller.abort();
        }
    });
    return { outcome, events, snapshotReads };
}
let watched = await runWatch();
assert.deepEqual(watched.events, [[origin + 40_000, 'waiting_location_notice']]);
assert.equal(watched.outcome.location.name, 'Fixture Business');
watched = await runWatch({ resume: true, start: origin + 100_000 });
assert.deepEqual(watched.events, [[origin + 100_000, 'waiting_location_notice']]);
assert.equal(watched.outcome.state, 'done');
watched = await runWatch({ resume: true, start: origin + 200_000 });
assert.equal(watched.outcome.state, 'none');
assert.deepEqual(watched.events, []);
watched = await runWatch({ row: { ...pending, agencyNoticeAt: null }, nextRow: pending });
assert.deepEqual(watched.events.map(event => event[1]), ['no_notice_yet', 'waiting_location_notice']);
watched = await runWatch({ arrival: Infinity });
assert.equal(watched.outcome.state, 'expired');
watched = await runWatch({ arrival: Infinity, stop: true });
assert.equal(watched.snapshotReads, 1);
assert.equal(watched.outcome.state, 'none');
watched = await runWatch({ arrival: Infinity, nextRow: { ...pending, id: 2 } });
assert.equal(watched.outcome.state, 'none');
console.log('GHL install pending: five states, delayed notice, reopen, expiry, cancellation and supersession passed');
