'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const { enrichCandidate, deepScanWebsite, searchForWebsite, WEBSITE_STATUS } = require('../enrichment');
const { fieldValue } = require('../evidence');

const FIXTURES = path.join(__dirname, 'fixtures');

function readFixture(name) {
    return fs.readFileSync(path.join(FIXTURES, name), 'utf8');
}

function fakeCtx(routes) {
    return {
        fetch: async (url) => {
            for (const [pattern, resp] of routes) {
                if (pattern.test(url)) return resp;
            }
            return { ok: false, status: 404, body: '', error: 'no route' };
        },
        shouldStop: () => false,
    };
}

test('deepScanWebsite confirms a live clinic site and extracts contact', async () => {
    const ctx = fakeCtx([
        [/harboursidedental\.com\.au/, { ok: true, status: 200, body: readFixture('clinic_website.html') }],
    ]);
    const res = await deepScanWebsite('https://www.harboursidedental.com.au', { business_name: 'Harbourside Dental Clinic' }, ctx);
    assert.strictEqual(res.status, WEBSITE_STATUS.CONFIRMED);
    assert.strictEqual(res.confirmed, true);
    assert.strictEqual(res.phone, '(02) 9332 1400');
    assert.strictEqual(res.email, 'reception@harboursidedental.com.au');
    assert.ok(res.socials.facebook);
});

test('deepScanWebsite flags a dead site', async () => {
    const ctx = fakeCtx([
        [/deadclinic\.com\.au/, { ok: true, status: 200, body: '<html><head><title>404 Page Not Found</title></head><body>Not Found</body></html>' }],
    ]);
    const res = await deepScanWebsite('https://www.deadclinic.com.au', { business_name: 'Dead Clinic' }, ctx);
    assert.strictEqual(res.status, WEBSITE_STATUS.INACTIVE_OR_BROKEN);
    assert.strictEqual(res.dead, true);
});

test('deepScanWebsite flags parent-brand redirect', async () => {
    const ctx = fakeCtx([]);
    const res = await deepScanWebsite('https://www.bupadental.com.au/sydney', { business_name: 'Bupa Dental Sydney' }, ctx);
    assert.strictEqual(res.status, WEBSITE_STATUS.REDIRECTS_TO_PARENT_BRAND);
});

test('searchForWebsite performs independent checks and skips directories', async () => {
    let calls = 0;
    const ctx = {
        fetch: async (url) => {
            calls++;
            return { ok: true, status: 200, body: ddgHtml(['https://www.somedental.com.au', 'https://www.hotfrog.com.au/biz/x']) };
        },
        shouldStop: () => false,
    };
    const res = await searchForWebsite({ business_name: 'Some Dental Clinic', city: 'Sydney', state: 'NSW' }, ctx);
    assert.ok(res.checks.length >= 2);
    assert.ok(calls >= 2);
    const domains = res.domains.map(d => d.domain);
    assert.ok(domains.includes('somedental.com.au'));
    assert.ok(!domains.some(d => d.includes('hotfrog')));
});

function ddgHtml(urls) {
    return urls.map((u, i) => `
        <div class="result">
          <div class="result__body">
            <a class="result__a" href="//duckduckgo.com/l/?uddg=${encodeURIComponent(u)}&rut=abc">Title ${i}</a>
            <a class="result__snippet">snippet text ${i}</a>
          </div>
        </div>`).join('');
}

test('enrichCandidate extracts profile evidence and confirms website', async () => {
    const profileHtml = readFixture('dentist_profile.html');
    const listingUrl = 'https://www.dentist.com.au/dentist-detail/nsw/sydney/harbourside-dental/A123';
    const ctx = fakeCtx([
        [new RegExp(listingUrl.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), { ok: true, status: 200, body: profileHtml }],
        [/harboursidedental\.com\.au/, { ok: true, status: 200, body: readFixture('clinic_website.html') }],
    ]);
    const candidate = {
        business_name: 'Harbourside Dental Clinic',
        phone: '(02) 9332 1400',
        address: '42 George Street, Sydney NSW 2000',
        email: 'reception@harboursidedental.com.au',
        website_url: 'https://www.harboursidedental.com.au',
        listing_url: listingUrl,
        source_platform: 'dentist.com.au',
    };
    const enriched = await enrichCandidate(candidate, ctx);
    assert.strictEqual(enriched.website_status, WEBSITE_STATUS.CONFIRMED);
    assert.strictEqual(fieldValue(enriched.fields, 'phone'), '(02) 9332 1400');
    assert.strictEqual(fieldValue(enriched.fields, 'email'), 'reception@harboursidedental.com.au');
    assert.strictEqual(fieldValue(enriched.fields, 'website'), 'https://www.harboursidedental.com.au');
    assert.ok(fieldValue(enriched.fields, 'facebook'));
});

test('enrichCandidate marks NOT_FOUND_AFTER_SEARCH after 2+ empty checks', async () => {
    const ctx = fakeCtx([
        [/duckduckgo/, { ok: true, status: 200, body: '<div class="no-results"></div>' }],
    ]);
    const candidate = {
        business_name: 'Nowhere Dental Clinic',
        city: 'Broken Hill',
        state: 'NSW',
        address: 'Broken Hill NSW 2880',
        listing_url: 'https://www.dentist.com.au/dentist-detail/nsw/broken-hill/nowhere/A1',
        source_platform: 'dentist.com.au',
    };
    const enriched = await enrichCandidate(candidate, ctx);
    assert.strictEqual(enriched.website_status, WEBSITE_STATUS.NOT_FOUND_AFTER_SEARCH);
});
