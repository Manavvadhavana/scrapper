'use strict';

const { test } = require('node:test');
const assert = require('node:assert');

const { detectDatasetAnomalies } = require('../anomalies');

function mkRows(over = {}) {
    return Array.from({ length: 12 }, (_, i) => ({
        business_name: `Dental Clinic ${i + 1}`,
        address: `4${i} Main Street, Sydney NSW 2000`,
        phone: `(02) 9000 100${i}`,
        rating: (4 + (i % 5) / 10).toFixed(1),
        reviews_count: 10 + i,
        score: 70 + i,
        website_status: 'CONFIRMED_WEBSITE',
        source_platform: 'dentist.com.au',
        ...over,
    }));
}

test('clean dataset has no anomalies', () => {
    const r = detectDatasetAnomalies(mkRows());
    assert.strictEqual(r.suspicious, false);
    assert.deepStrictEqual(r.anomalies, []);
});

test('all-null ratings do NOT trigger cycling anomaly (null === null is not a cycle)', () => {
    const rows = mkRows({ rating: null });
    const r = detectDatasetAnomalies(rows);
    assert.ok(!r.anomalies.some(a => /rating/i.test(a)));
});

test('repeated identical ratings trigger placeholder anomaly', () => {
    const r = detectDatasetAnomalies(mkRows({ rating: '4.5' }));
    assert.ok(r.anomalies.some(a => /repeats/.test(a)));
});

test('uniform identical scores across dataset is flagged', () => {
    const r = detectDatasetAnomalies(mkRows({ score: 1.0 }));
    assert.ok(r.anomalies.some(a => /identical score/.test(a)));
});

test('all same "no website" status wording is flagged', () => {
    const r = detectDatasetAnomalies(mkRows({ website_status: 'HIGH — NO WEBSITE' }));
    assert.ok(r.anomalies.some(a => /same ".*" status/.test(a)));
});

test('synthetic/fallback provenance is flagged', () => {
    const rows = mkRows({ source_platform: 'GENERATED' });
    const r = detectDatasetAnomalies(rows);
    assert.ok(r.anomalies.some(a => /synthetic\/fallback engine/.test(a)));
});

test('copy suffixes are flagged', () => {
    const rows = mkRows({ business_name: 'Apex Dental Center (2)' });
    const r = detectDatasetAnomalies(rows);
    assert.ok(r.anomalies.some(a => /copy suffixes/.test(a)));
});

test('empty input is not suspicious', () => {
    const r = detectDatasetAnomalies([]);
    assert.strictEqual(r.suspicious, false);
});
