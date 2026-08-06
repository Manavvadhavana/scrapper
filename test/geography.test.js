'use strict';

const { test } = require('node:test');
const assert = require('node:assert');

const { expandLocation, isCountryWide, geoMatch } = require('../geography');
const { STATES } = require('../geography');

test('Australia-wide expands to every state', () => {
    const units = expandLocation('Australia');
    const states = new Set(units.map(u => u.state));
    assert.deepStrictEqual([...states].sort(), ['ACT', 'NSW', 'NT', 'QLD', 'SA', 'TAS', 'VIC', 'WA']);
});

test('isCountryWide true only for bare Australia', () => {
    assert.strictEqual(isCountryWide('Australia'), true);
    assert.strictEqual(isCountryWide('Sydney, NSW, Australia'), false);
});

test('state-level location expands only that state', () => {
    const units = expandLocation('Victoria');
    assert.ok(units.length > 0);
    assert.ok(units.every(u => u.state === 'VIC'));
});

test('geoMatch yes within requested state', () => {
    const r = geoMatch('42 George Street, Sydney NSW 2000', 'NSW');
    assert.strictEqual(r.match, 'yes');
    assert.strictEqual(r.state, 'NSW');
});

test('geoMatch no for wrong state', () => {
    const r = geoMatch('1 Collins Street, Melbourne VIC 3000', 'NSW');
    assert.strictEqual(r.match, 'no');
});

test('geoMatch country-wide accepts any AU state', () => {
    const r = geoMatch('1 Collins Street, Melbourne VIC 3000', 'Australia');
    assert.strictEqual(r.match, 'yes');
});

test('geoMatch no for foreign address country-wide', () => {
    const r = geoMatch('1200 Main St, Austin, TX 78701', 'Australia');
    assert.strictEqual(r.match, 'no');
});
