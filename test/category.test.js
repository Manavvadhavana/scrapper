'use strict';

const { test } = require('node:test');
const assert = require('node:assert');

const { categoryMatch, expandCategory } = require('../category');

test('categoryMatch yes for dental text', () => {
    assert.strictEqual(categoryMatch('Harbourside Dental Clinic', 'Dental Clinics').match, 'yes');
    assert.strictEqual(categoryMatch('Family Orthodontics', 'Dental Clinics').match, 'yes');
});

test('categoryMatch no for excluded keywords', () => {
    assert.strictEqual(categoryMatch('Sydney Vet & Pet Dental', 'Dental Clinics').match, 'no');
    assert.strictEqual(categoryMatch('Dental Equipment Wholesale', 'Dental Clinics').match, 'no');
});

test('categoryMatch unknown when no signal', () => {
    assert.strictEqual(categoryMatch('John Smith Trading', 'Dental Clinics').match, 'unknown');
});

test('expandCategory includes orthodontic clinic within dental umbrella', () => {
    const queries = expandCategory('Dental Clinics');
    assert.ok(queries.includes('Orthodontic clinic'));
});

test('expandCategory can exclude orthodontic when requested', () => {
    const queries = expandCategory('Dental Clinics', { includeSubcategories: false });
    assert.ok(!queries.includes('Orthodontic clinic'));
});
