'use strict';

const { test } = require('node:test');
const assert = require('node:assert');

const { scoreCandidate } = require('../scoring');
const { addFieldEvidence } = require('../evidence');

function makeVerification(over = {}) {
    return {
        identity: {
            status: 'VERIFIED',
            name: 'harbourside dental clinic',
            phone: '(02) 9332 1400',
            address: '42 George Street, Sydney NSW 2000',
            hasFullAddress: true,
        },
        category: { status: 'CONFIRMED', reasons: ['scope keyword'] },
        geo: { status: 'CONFIRMED', state: 'NSW', reasons: ['state matches'] },
        phone: { status: 'CONFIRMED', value: '(02) 9332 1400' },
        address: { status: 'CONFIRMED', value: '42 George Street, Sydney NSW 2000' },
        website: { status: 'CONFIRMED', value: 'https://www.harboursidedental.com.au' },
        email: { status: 'CONFIRMED', value: 'reception@harboursidedental.com.au' },
        socials: { facebook: { status: 'CONFIRMED', value: 'https://www.facebook.com/harboursidedental' } },
        ...over,
    };
}

function makeEnriched({ singleSource = false, websiteStatus = 'CONFIRMED_WEBSITE', hasEmail = true, hasSocials = true } = {}) {
    const fields = {
        phone: null, email: null, website: null, address: null,
        facebook: null, instagram: null, linkedin: null,
    };
    const profileSrc = singleSource ? 'dentist.com.au' : 'dentist.com.au';
    addFieldEvidence(fields, 'phone', '(02) 9332 1400', { source: profileSrc, status: 'CONFIRMED', confidence: 0.9 });
    addFieldEvidence(fields, 'address', '42 George Street, Sydney NSW 2000', { source: profileSrc, status: 'CONFIRMED', confidence: 0.9 });
    if (hasEmail) {
        addFieldEvidence(fields, 'email', 'reception@harboursidedental.com.au', { source: singleSource ? profileSrc : 'https://www.harboursidedental.com.au', status: 'CONFIRMED', confidence: 0.9 });
    }
    if (hasSocials) {
        addFieldEvidence(fields, 'facebook', 'https://www.facebook.com/harboursidedental', { source: singleSource ? profileSrc : 'https://www.harboursidedental.com.au', status: 'CONFIRMED', confidence: 0.9 });
    }
    if (websiteStatus) {
        addFieldEvidence(fields, 'website', 'https://www.harboursidedental.com.au', { source: singleSource ? profileSrc : 'https://www.harboursidedental.com.au', status: 'CONFIRMED', confidence: 0.9 });
    }
    return {
        candidate: { business_name: 'Harbourside Dental Clinic', source_platform: profileSrc },
        fields,
        website_status: websiteStatus,
        deep_scan: { status: websiteStatus, confirmed: websiteStatus === 'CONFIRMED_WEBSITE', dead: false, parentBrand: false },
    };
}

test('scoring is deterministic for identical input', () => {
    const a = scoreCandidate(makeEnriched(), makeVerification());
    const b = scoreCandidate(makeEnriched(), makeVerification());
    assert.strictEqual(a.total, b.total);
    assert.deepStrictEqual(a, b);
});

test('multi-source verified candidate reaches VERIFIED band', () => {
    const s = scoreCandidate(makeEnriched(), makeVerification());
    assert.strictEqual(s.band, 'VERIFIED');
    assert.ok(s.total >= 80);
});

test('single-source candidate is capped below VERIFIED', () => {
    const s = scoreCandidate(makeEnriched({ singleSource: true }), makeVerification());
    assert.ok(s.applied_cap != null);
    assert.ok(s.total <= 75);
});

test('single-source with full address + unique phone caps at 75', () => {
    const s = scoreCandidate(makeEnriched({ singleSource: true }), makeVerification());
    assert.strictEqual(s.applied_cap, 75);
    assert.ok(s.total <= 75);
});

test('no website forces low activity and prevents clean band', () => {
    const s = scoreCandidate(makeEnriched({ websiteStatus: 'WEBSITE_NOT_FOUND_AFTER_SEARCH' }), makeVerification());
    assert.strictEqual(s.components.activity.points, 0);
    assert.ok(s.total < 80);
});

test('component weights come from config', () => {
    const { config } = require('../config');
    const s = scoreCandidate(makeEnriched(), makeVerification());
    for (const [k, comp] of Object.entries(s.components)) {
        assert.strictEqual(comp.weight, config.scoring.components[k]);
    }
});

test('REJECTED band for empty identity and no signals', () => {
    const ver = makeVerification({ identity: { status: 'NONE', name: '', phone: null, address: null } });
    const enriched = makeEnriched({ websiteStatus: null, hasEmail: false, hasSocials: false });
    const s = scoreCandidate(enriched, ver);
    assert.ok(s.total < 45);
    assert.strictEqual(s.band, 'REJECTED');
});
