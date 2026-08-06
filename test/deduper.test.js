'use strict';

const { test } = require('node:test');
const assert = require('node:assert');

const { deduplicateLeads, pairScore, signals } = require('../deduper');

function mk({ name, phone, website, listing, address, score }) {
    return {
        business_name: name,
        phone: phone || null,
        website_url: website || null,
        listing_url: listing || null,
        source_url: listing || null,
        address: address || null,
        score: score || 0,
    };
}

test('identical phone dedupes', () => {
    const a = mk({ name: 'Harbourside Dental Clinic', phone: '(02) 9332 1400' });
    const b = mk({ name: 'Harbourside Dental Clinic', phone: '02 9332 1400' });
    const r = deduplicateLeads([a, b]);
    assert.strictEqual(r.uniqueLeads.length, 1);
    assert.strictEqual(r.totalDuplicates, 1);
});

test('null values never match', () => {
    const a = mk({ name: 'Alpha Dental', address: '1 Main St, Sydney NSW 2000' });
    const b = mk({ name: 'Beta Dental', address: '2 High St, Melbourne VIC 3000' });
    const { score, why } = pairScore(a, b, signals(a), signals(b));
    assert.strictEqual(score, 0);
    assert.deepStrictEqual(why, []);
    const r = deduplicateLeads([a, b]);
    assert.strictEqual(r.uniqueLeads.length, 2);
});

test('identical listing URL dedupes', () => {
    const url = 'https://www.dentist.com.au/dentist-detail/nsw/sydney/harbourside-dental/A123';
    const a = mk({ name: 'Harbourside Dental', listing: url });
    const b = mk({ name: 'Harbourside Dental Clinic', listing: url });
    const r = deduplicateLeads([a, b]);
    assert.strictEqual(r.uniqueLeads.length, 1);
});

test('branch/parent with shared phone are retained separately', () => {
    const parent = mk({ name: 'Smile Dental Group', phone: '(02) 9000 1111' });
    const branch = mk({ name: 'Smile Dental Group Parramatta', phone: '(02) 9000 1111' });
    const r = deduplicateLeads([parent, branch]);
    assert.strictEqual(r.uniqueLeads.length, 2);
    assert.strictEqual(r.branchGroups.length, 1);
});

test('exact address + similar name is a strong duplicate', () => {
    const a = mk({ name: 'George Street Dental', address: '42 George Street, Sydney NSW 2000' });
    const b = mk({ name: 'George Street Dental Clinic', address: '42 George Street, Sydney NSW 2000' });
    const r = deduplicateLeads([a, b]);
    assert.strictEqual(r.uniqueLeads.length, 1);
});

test('moderate signals combine to a duplicate (fuzzy name + suburb + same address)', () => {
    const a = mk({ name: 'Lakemba Family Dental', address: '42 Railway Parade, Lakemba NSW 2195' });
    const b = mk({ name: 'Lakemba Family Dental Care', address: '42 Railway Parade, Lakemba NSW 2195' });
    const r = deduplicateLeads([a, b]);
    assert.strictEqual(r.uniqueLeads.length, 1);
});

test('fuzzy name + same suburb alone is NOT a duplicate (needs 2 signals)', () => {
    const a = mk({ name: 'Lakemba Family Dental', address: '2 Railway Parade, Lakemba NSW 2195' });
    const b = mk({ name: 'Lakemba Family Dental Care', address: '88 Haldon Street, Lakemba NSW 2195' });
    const r = deduplicateLeads([a, b]);
    assert.strictEqual(r.uniqueLeads.length, 2);
});

test('primary picks highest score', () => {
    const a = mk({ name: 'Harbourside Dental', phone: '(02) 9332 1400', score: 55 });
    const b = mk({ name: 'Harbourside Dental Clinic', phone: '(02) 9332 1400', score: 82 });
    const r = deduplicateLeads([a, b]);
    assert.strictEqual(r.uniqueLeads[0].score, 82);
});

test('empty input returns empty result', () => {
    const r = deduplicateLeads([]);
    assert.deepStrictEqual(r, { uniqueLeads: [], duplicateGroups: [], branchGroups: [], totalDuplicates: 0 });
});
