import {describe, it} from 'node:test';
import assert from 'node:assert/strict';

const RECENCY_WEIGHT = 0.6;
const FREQ_WEIGHT = 0.4;
const MAX_FREQ = 50;
const MAX_HISTORY = 500;
const DECAY_MS = 30 * 86400 * 1000;

const recordLaunch = (appId, data, now = Date.now()) => {
    if (!data[appId])
        data[appId] = {launches: []};
    data[appId].launches.push(now);
    data[appId].launches = data[appId].launches
        .filter(t => t > now - DECAY_MS)
        .slice(-MAX_HISTORY);
};

const computeScore = (entry, now = Date.now()) => {
    if (!entry)
        return 0;
    const recent = entry.launches.filter(t => t > now - DECAY_MS);
    const last = recent.length ? Math.max(...recent) : 0;
    const recency = last ? 1 - (now - last) / DECAY_MS : 0;
    const freq = Math.min(recent.length, MAX_FREQ) / MAX_FREQ;
    return RECENCY_WEIGHT * recency + FREQ_WEIGHT * freq;
};

const sort = (results, usageData, now = Date.now()) =>
    [...results].sort((a, b) =>
        computeScore(usageData[b], now) - computeScore(usageData[a], now)
    );

describe('computeScore', () => {
    it('returns 0 for missing or empty entry', () => {
        assert.equal(computeScore(undefined), 0);
        assert.equal(computeScore({launches: []}), 0);
    });

    it('returns 0 for launches outside the decay window', () => {
        const now = Date.now();
        assert.equal(computeScore({launches: [now - DECAY_MS - 1000]}, now), 0);
    });

    it('scores a recent launch higher than an older one', () => {
        const now = Date.now();
        const recent = computeScore({launches: [now]}, now);
        const older = computeScore({launches: [now - DECAY_MS / 2]}, now);
        assert.ok(recent > older);
    });

    it('scores higher frequency higher than lower frequency at same recency', () => {
        const now = Date.now();
        const many = computeScore({launches: Array.from({length: 50}, () => now)}, now);
        const few = computeScore({launches: [now]}, now);
        assert.ok(many > few);
    });

    it('never exceeds 1.0', () => {
        const now = Date.now();
        const score = computeScore({launches: Array.from({length: 200}, () => now)}, now);
        assert.ok(score <= 1.0);
    });
});

describe('recordLaunch', () => {
    it('prunes launches outside the decay window', () => {
        const now = Date.now();
        const data = {'app.desktop': {launches: [now - DECAY_MS - 1000]}};
        recordLaunch('app.desktop', data, now);
        assert.equal(data['app.desktop'].launches.length, 1);
        assert.equal(data['app.desktop'].launches[0], now);
    });

    it(`caps stored launches at MAX_HISTORY (${MAX_HISTORY})`, () => {
        const now = Date.now();
        const data = {};
        for (let i = 0; i < MAX_HISTORY + 10; i++)
            recordLaunch('app.desktop', data, now);
        assert.equal(data['app.desktop'].launches.length, MAX_HISTORY);
    });
});

describe('sort', () => {
    it('orders results by descending score', () => {
        const now = Date.now();
        const data = {
            'a.desktop': {launches: [now - 1000]},
            'b.desktop': {launches: [now]},
            'c.desktop': {launches: []},
        };
        assert.deepEqual(
            sort(['a.desktop', 'b.desktop', 'c.desktop'], data, now),
            ['b.desktop', 'a.desktop', 'c.desktop']
        );
    });

    it('places known apps before unknown apps', () => {
        const now = Date.now();
        const data = {'known.desktop': {launches: [now]}};
        assert.equal(
            sort(['unknown.desktop', 'known.desktop'], data, now)[0],
            'known.desktop'
        );
    });
});
