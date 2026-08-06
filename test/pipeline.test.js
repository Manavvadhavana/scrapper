'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const { runPipeline } = require('../pipeline');

const PREFIX = 'https://www.dentist.com.au';

class FakeFetcher {
    constructor() { this.hits = 0; }

    getMetrics() { return { fake: this.hits }; }

    ok(body) { return { ok: true, status: 200, body, contentType: 'text/html' }; }

    async fetchPage(url) {
        this.hits++;
        const u = url;

        if (u.includes('/dentist/nsw/sydney')) {
            const suburbLinks = [
                `href="${PREFIX}/dentist/nsw/sydney">Dentists in Sydney`,
                `href="${PREFIX}/dentist/nsw/newtown">Dentists in Newtown`,
            ].join('\n');
            return this.ok(suburbLinks + this.listHtml('sydney', 6, 10));
        }
        if (u.includes('/dentist/nsw/newtown')) {
            return this.ok(this.listHtml('newtown', 6, 20));
        }
        if (u.includes('/dentist-detail/')) {
            const slug = (u.match(/dentist-detail\/[^/]+\/[^/]+\/([^/]+)\//) || [])[1] || 'clinic';
            return this.ok(this.profileHtml(slug));
        }
        if (u.includes('html.duckduckgo.com')) return this.ok('<html><div class="result"></div></html>');
        if (u.includes('google.com/maps')) return this.ok('<html>blocked</html>');
        if (u.includes('reddit.com')) return this.ok('{}');
        if (u.includes('yellowpages.com.au/search/listings')) return this.ok(this.ypPage(u));
        if (u.includes('whitecoat') || u.includes('healthshare') || u.includes('hotfrog') || u.includes('truelocal') || u.includes('yellowpages')) {
            return this.ok('<html></html>');
        }
        // business website deep scan
        const host = u.replace(/^https?:\/\/(www\.)?/, '').split('/')[0];
        const idx = parseInt((host.match(/-(\d+)/) || [])[1] || '0', 10);
        if (idx % 2 === 1) {
            return this.ok('<html><head><title>site offline</title></head><body><p>This site is temporarily unavailable.</p></body></html>');
        }
        return this.ok(this.websiteHtml(host, idx));
    }

    listHtml(suburb, count, base) {
        const rows = [];
        for (let i = 0; i < count; i++) {
            const n = base + i;
            const slug = `${suburb}-dental-${n}`;
            const phone = `(02) 9000 ${1000 + n}`;
            rows.push(`<div><a class="p_profile" href="${PREFIX}/dentist-detail/nsw/${suburb}/${slug}/A${n}" city="Sydney" state="NSW" postalcode="2000">${slug.replace(/-/g, ' ')}</a> <a href="tel:${phone}">call</a></div>`);
        }
        return `<div>${rows.join('\n')}</div>`;
    }

    ypPage(u) {
        const page = parseInt((u.match(/pageNumber=(\d+)/) || [])[1] || '1', 10);
        if (page === 1) return `<div class="search-results">Showing 1-30 of 50</div>` + this.ypCards(1, 30);
        if (page === 2) return `<div class="search-results">Showing 31-50 of 50</div>` + this.ypCards(31, 20);
        return '<div class="search-results"></div>';
    }

    ypCards(start, count) {
        let s = '';
        for (let i = 0; i < count; i++) {
            const n = start + i;
            s += `<div class="listing-card">
<h2><a href="https://www.yellowpages.com.au/sydney-nsw/bpp/sydney-dental-${n}-${n}?lid=1000${n}" class="search-result-title">Sydney Dental ${n}</a></h2>
<p><a href="tel:(02) 9000 ${1000 + n}" class="contact-phone">(02) 9000 ${1000 + n}</a></p>
<p>${n} Fake Street, Sydney NSW 2000</p>
<a href="https://www.sydney-dental-${n}.com.au" class="contact-website">Visit Website</a>
</div>`;
        }
        return s;
    }

    profileHtml(slug) {
        const phone = `(02) 9000 10${slug.slice(-2)}`;
        return `<!DOCTYPE html><html><head><title>${slug.replace(/-/g, ' ')} | Dentist</title></head>
<body><h1>${slug.replace(/-/g, ' ')}</h1>
<a class="coffsd-link loggerable-external-link" data="https://www.${slug}.com.au" href="#">site</a>
<a href="tel:${phone}">call</a>
<div>123 Fake Street, Sydney NSW 2000</div>
</body></html>`;
    }

    websiteHtml(host, idx) {
        const slug = host.replace(/^www\./, '').split('.')[0];
        const name = slug.replace(/-/g, ' ');
        const phone = `(02) 9000 ${1000 + idx}`;
        return `<!DOCTYPE html>
<html><head><title>${name} Dental Clinic | Dentist Sydney</title></head>
<body>
<h1>Welcome to ${name} Dental Clinic</h1>
<p>${name} Dental Clinic provides general and cosmetic dentistry for the whole family in Sydney. Our experienced team of dentists offers check-ups, cleans, whitening and implants.</p>
<p>Call us today on <a href="tel:${phone}">${phone}</a> to book your appointment with a friendly local dentist.</p>
<p><a href="mailto:info@${host}">Email us</a> for enquiries or visit our practice during opening hours.</p>
</body></html>`;
    }
}

test('full pipeline runs offline end-to-end with fake fetcher', async () => {
    const fetcher = new FakeFetcher();
    const pipeline = await runPipeline(
        { category: 'Dental Clinics', location: 'Sydney, NSW', max: 5 },
        { fetcher, skipDb: true, onLog: () => {} }
    );

    assert.ok(pipeline.rawCandidates.length >= 10, `raw=${pipeline.rawCandidates.length}`);
    assert.ok(pipeline.records.length >= 10, `records=${pipeline.records.length}`);
    assert.strictEqual(pipeline.duplicatesRemoved, 0);

    const clean = pipeline.records.filter(r => r.tier === 'clean');
    assert.ok(clean.length >= 1, 'at least one clean lead');
    for (const rec of clean) {
        assert.strictEqual(rec.enriched.website_status, 'CONFIRMED_WEBSITE');
        assert.ok(rec.score.total >= 60);
    }

    const report = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'collection_report.json'), 'utf8'));
    assert.strictEqual(report.request.location, 'Sydney, NSW');
    assert.strictEqual(report.config.synthetic_generation_enabled, false);
    assert.ok(report.tiers.clean >= 1);

    const csv = fs.readFileSync(path.join(__dirname, '..', 'obscura_leads_clean.csv'), 'utf8');
    const header = csv.split('\n')[0];
    assert.ok(header.includes('website_status'));
    assert.ok(header.includes('score'));
});

test('anomaly detection stays clean for the generated dataset', async () => {
    const fetcher = new FakeFetcher();
    const pipeline = await runPipeline(
        { category: 'Dental Clinics', location: 'Sydney, NSW', max: 5 },
        { fetcher, skipDb: true, onLog: () => {} }
    );
    assert.strictEqual(pipeline.anomalies.suspicious, false, JSON.stringify(pipeline.anomalies.anomalies));
});

test('source filter restricts discovery to the requested source', async () => {
    const fetcher = new FakeFetcher();
    const onlyDirectory = await runPipeline(
        { category: 'Dental Clinics', location: 'Sydney, NSW', max: 5 },
        { fetcher, skipDb: true, sources: ['dentist_com_au'], onLog: () => {} }
    );
    assert.deepStrictEqual([...onlyDirectory.exploration.sourcesAttempted].sort(), ['dentist.com.au']);
    assert.ok(onlyDirectory.rawCandidates.length >= 10);
    for (const c of onlyDirectory.rawCandidates) {
        assert.strictEqual(c.source_platform, 'dentist.com.au');
    }

    const onlyCommunity = await runPipeline(
        { category: 'Dental Clinics', location: 'Sydney, NSW', max: 5 },
        { fetcher, skipDb: true, sources: ['reddit'], onLog: () => {} }
    );
    assert.deepStrictEqual([...onlyCommunity.exploration.sourcesAttempted].sort(), ['Reddit Community']);
    assert.strictEqual(onlyCommunity.rawCandidates.length, 0);
});

test('yellowpages_au adapter paginates deeply and discovers at scale', async () => {
    const fetcher = new FakeFetcher();
    const pipeline = await runPipeline(
        { category: 'Dental Clinics', location: 'Sydney, NSW', max: 1000 },
        { fetcher, skipDb: true, sources: ['yellowpages_au'], onLog: () => {} }
    );

    assert.deepStrictEqual([...pipeline.exploration.sourcesAttempted].sort(), ['Yellowpages AU']);
    assert.ok(pipeline.exploration.cells.some(c => c.page === 2), 'pagination reached page 2');
    assert.ok(pipeline.rawCandidates.length >= 50, `raw=${pipeline.rawCandidates.length}`);
    for (const c of pipeline.rawCandidates) {
        assert.strictEqual(c.source_platform, 'Yellowpages AU');
        assert.strictEqual(c.weak_source, true);
        assert.ok(c.phone, `phone missing for ${c.business_name}`);
        assert.ok(c.listing_url && c.listing_url.includes('/bpp/'), `no profile URL for ${c.business_name}`);
    }
    assert.strictEqual(pipeline.duplicatesRemoved, 0, 'cross-page business identity deduped at discovery');
});
