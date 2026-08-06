'use strict';

const { test } = require('node:test');
const assert = require('node:assert');

const {
    normalizePhone, phoneDigits, canonicalName, nameSimilarity,
    normalizeAddress, parseStateFromLocation, extractDomain,
} = require('../normalize');

test('normalizePhone AU landline', () => {
    const r = normalizePhone('(02) 9332 1400');
    assert.strictEqual(r.valid, true);
    assert.strictEqual(r.digits, '0293321400');
});

test('normalizePhone AU mobile + international', () => {
    assert.strictEqual(normalizePhone('0412 345 678').digits, '0412345678');
    assert.strictEqual(normalizePhone('+61 412 345 678').digits, '0412345678');
});

test('normalizePhone rejects non-AU and placeholders', () => {
    assert.strictEqual(normalizePhone('512 555 0100').valid, false);
    assert.strictEqual(normalizePhone('0123456789').valid, false);
    assert.strictEqual(normalizePhone('1800 FLOWERS').valid, false);
});

test('normalizePhone rejects decimal format', () => {
    assert.strictEqual(normalizePhone('469996.5377').valid, false);
});

test('canonicalName strips copy and legal suffixes, keeps category words', () => {
    assert.strictEqual(canonicalName('Harbourside Dental Clinic Pty Ltd'), 'harbourside dental clinic');
    assert.strictEqual(canonicalName('Smile Co (2)'), 'smile');
    assert.strictEqual(canonicalName('A B C Dental Clinic #2'), 'a b c dental clinic');
});

test('nameSimilarity identical token sets is 1.0', () => {
    assert.strictEqual(nameSimilarity('Sydney Dental Clinic', 'Dental Clinic Sydney'), 1);
});

test('nameSimilarity distinct businesses is low', () => {
    assert.ok(nameSimilarity('Harbourside Dental', 'Ferguson Smiles') < 0.3);
});

test('normalizeAddress parses state and postcode', () => {
    const a = normalizeAddress('42 George Street, Sydney NSW 2000');
    assert.strictEqual(a.state, 'NSW');
    assert.strictEqual(a.postcode, '2000');
    assert.strictEqual(a.suburb, 'sydney');
});

test('normalizeAddress no state returns null', () => {
    const a = normalizeAddress('42 George Street, Sydney');
    assert.strictEqual(a.state, null);
    assert.strictEqual(a.postcode, null);
});

test('parseStateFromLocation and extractDomain', () => {
    assert.strictEqual(parseStateFromLocation('Sydney, NSW, Australia'), 'NSW');
    assert.strictEqual(extractDomain('https://www.Www.Example.com.au/path'), 'www.example.com.au');
});
