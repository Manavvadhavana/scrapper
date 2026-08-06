'use strict';

const { test } = require('node:test');
const assert = require('node:assert');

const { runBatch } = require('../batch');

const PREFIX = 'https://www.dentist.com.au';

class FakeBatchFetcher {
    constructor() { this.hits = 0; }

    getMetrics() { return { fake: this.hits }; }

    ok(body) { return { ok: true, status: 200, body, contentType: 'text/html' }; }

    async fetchPage(url) {
        this.hits++;
        const u = url;

        if (u.includes('/dentist/nsw/sydney')) {
            return this.ok(this.suburbLinks(['sydney', 'newtown']) + this.listHtml('sydney', 6, 10));
        }
        if (u.includes('/dentist/nsw/newtown')) {
            return this.ok(this.listHtml('newtown', 6, 20));
        }
        if (u.includes('/dentist/vic/melbourne')) {
            // One extra candidate sharing Sydney's phone 1010 under a distinct
            // listing URL, to exercise cross-location dedup at the batch level.
            const dup = `<div><a class="p_profile" href="${PREFIX}/dentist-detail/nsw/sydney/sydney-dental-10/A10D" city="Sydney" state="NSW" postalcode="2000">sydney dental 10</a> <a href="tel:(02) 9000 1010">call</a></div>`;
            return this.ok(this.suburbLinks(['melbourne', 'richmond']) + this.listHtml('melbourne', 6, 30) + dup);
        }
        if (u.includes('/dentist/vic/richmond')) {
            return this.ok(this.listHtml('richmond', 3, 40));
        }
        if (u.includes('/dentist-detail/')) {
            const slug = (u.match(/dentist-detail\/[^/]+\/[^/]+\/([^/]+)\//) || [])[1] || 'clinic';
            return this.ok(this.profileHtml(slug));
        }
        if (u.includes('html.duckduckgo.com')) return this.ok('<html><div class="result"></div></html>');
        if (u.includes('google.com/maps')) return this.ok('<html>blocked</html>');
        if (u.includes('reddit.com')) return this.ok('{}');
        if (u.includes('whitecoat') || u.includes('healthshare') || u.includes('hotfrog') || u.includes('truelocal') || u.includes('yellowpages')) {
            return this.ok('<html></html>');
        }
        const host = u.replace(/^https?:\/\/(www\.)?/, '').split('/')[0];
        const idx = parseInt((host.match(/-(\d+)/) || [])[1] || '0', 10);
        if (idx % 2 === 1) {
            return this.ok('<html><head><title>site offline</title></head><body><p>This site is temporarily unavailable.</p></body></html>');
        }
        return this.ok(this.websiteHtml(host, idx));
    }

    suburbLinks(subs) {
        return subs.map(s => {
            const state = (s === 'melbourne' || s === 'richmond') ? 'vic' : 'nsw';
            return `href="${PREFIX}/dentist/${state}/${s}">Dentists in ${s}`;
        }).join('\n');
    }

    listHtml(suburb, count, base) {
        const rows = [];
        for (let i = 0; i < count; i++) {
            const n = base + i;
            const slug = `${suburb}-dental-${n}`;
            const phone = `(02) 9000 ${1000 + n}`;
            rows.push(`<div><a class="p_profile" href="${PREFIX}/dentist-detail/${suburb === 'melbourne' ? 'vic' : 'nsw'}/${suburb}/${slug}/A${n}" city="${suburb}" state="${suburb === 'melbourne' ? 'VIC' : 'NSW'}" postalcode="${suburb === 'melbourne' ? '3000' : '2000'}">${slug.replace(/-/g, ' ')}</a> <a href="tel:${phone}">call</a></div>`);
        }
        return `<div>${rows.join('\n')}</div>`;
    }

    profileHtml(slug) {
        const phone = `(02) 9000 10${slug.slice(-2)}`;
        return `<!DOCTYPE html><html><head><title>${slug.replace(/-/g, ' ')} | Dentist</title></head>
<body><h1>${slug.replace(/-/g, ' ')}</h1>
<a class="coffsd-link loggerable-external-link" data="https://www.${slug}.com.au" href="#">site</a>
<a href="tel:${phone}">call</a>
<div>123 Fake Street, ${slug.split('-')[0].replace(/^\w/, c => c.toUpperCase())} NSW 2000</div>
</body></html>`;
    }

    websiteHtml(host, idx) {
        const slug = host.replace(/^www\./, '').split('.')[0];
        const name = slug.replace(/-/g, ' ');
        const phone = `(02) 9000 ${1000 + idx}`;
        return `<!DOCTYPE html>
<html><head><title>${name} Dental Clinic | Dentist</title></head>
<body>
<h1>Welcome to ${name} Dental Clinic</h1>
<p>${name} Dental Clinic provides general and cosmetic dentistry for the whole family in Sydney. Our experienced team of dentists offers check-ups, cleans, whitening and implants.</p>
<p>Call us today on <a href="tel:${phone}">${phone}</a> to book your appointment with a friendly local dentist.</p>
<p><a href="mailto:info@${host}">Email us</a> for enquiries or visit our practice during opening hours.</p>
</body></html>`;
    }
}

test('batch run merges multiple locations with one combined dedup/export/report', async () => {
    const fetcher = new FakeBatchFetcher();
    const pipeline = await runBatch(
        { category: 'Dental Clinics', locations: ['Sydney, NSW', 'Melbourne, VIC'], max: 30 },
        { fetcher, skipDb: true, onLog: () => {} }
    );

    assert.deepStrictEqual(pipeline.request.locations, ['Sydney, NSW', 'Melbourne, VIC']);
    assert.strictEqual(pipeline.rawCandidates.length, 22);
    assert.strictEqual(pipeline.dedupBefore, 22);
    assert.strictEqual(pipeline.duplicatesRemoved, 1, 'cross-location phone duplicate merged');
    assert.strictEqual(pipeline.records.length, 21);

    const clean = pipeline.records.filter(r => r.tier === 'clean');
    assert.ok(clean.length >= 1, 'at least one clean lead');

    const locationsSeen = new Set(pipeline.records.map(r => r.requested_location));
    assert.ok(locationsSeen.has('Sydney, NSW'));
    assert.ok(locationsSeen.has('Melbourne, VIC'));

    assert.strictEqual(pipeline.anomalies.suspicious, false, JSON.stringify(pipeline.anomalies.anomalies));

    assert.strictEqual(pipeline.report.request.location, 'Sydney, NSW, Melbourne, VIC');
    assert.strictEqual(pipeline.report.config.synthetic_generation_enabled, false);
});
