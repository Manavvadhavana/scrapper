'use strict';

const { normalizePhone } = require('../normalize');
const { normalizeWebsite, isDirectoryHost } = require('./website_helpers');

/**
 * Google Maps embed page JSON-LD — map-listing discovery.
 * Google frequently blocks raw HTTP (consent wall / JS), so this source often
 * records an access failure. That is expected and reported honestly. The
 * Obscura-binary fetcher (`--dump html`) is attempted as a fallback.
 */

async function crawl({ regions, queries, ctx }) {
    const candidates = [];

    for (const region of regions.slice(0, 8)) {
        if (ctx.shouldStop()) break;
        const query = `${queries[0] || 'Dentist'} in ${region.city} ${region.state || ''} Australia`;
        const url = `https://www.google.com/maps/search/${encodeURIComponent(query)}`;
        ctx.registerCell(region, query, 0, {});
        const resp = await ctx.fetch(url, { render: true });
        if (!resp.ok || resp.body.length < 1000) {
            ctx.registerCell(region, query, 0, { count: 0, error: resp.error || 'maps page empty/blocked' });
            continue;
        }

        const html = resp.body;
        const seen = new Set();
        const jldRe = /<script[^>]+type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/gi;
        let jm;
        let count = 0;
        while ((jm = jldRe.exec(html)) !== null) {
            let data;
            try { data = JSON.parse(jm[1]); } catch { continue; }
            const items = Array.isArray(data) ? data : [data];
            for (const item of items) {
                if (!item.name || seen.has(item.name.toLowerCase())) continue;
                seen.add(item.name.toLowerCase());
                const phone = item.telephone ? normalizePhone(item.telephone).normalized : null;
                let website = null;
                if (item.url && !isDirectoryHost(item.url)) {
                    const wv = normalizeWebsite(item.url);
                    if (wv) website = wv.url;
                }
                const addrParts = item.address;
                let address = null;
                if (typeof addrParts === 'string') address = addrParts;
                else if (addrParts?.streetAddress) {
                    address = [addrParts.streetAddress, addrParts.addressLocality, addrParts.addressRegion, addrParts.postalCode].filter(Boolean).join(', ');
                }
                const cand = {
                    business_name: item.name.trim(),
                    address: address || `${region.city}, ${region.state || 'Australia'}`,
                    city: region.city,
                    state: region.state,
                    phone,
                    website_url: website,
                    email: null,
                    socials: {},
                    source_platform: 'Google Maps',
                    source_url: url,
                    listing_url: url,
                    weak_source: true,
                };
                if (ctx.pushCandidate(cand)) count++;
            }
        }
        ctx.registerCell(region, query, 0, { count });
    }

    return { candidates, cells: [] };
}

module.exports = { name: 'Google Maps', type: 'maps', key: 'google_maps', crawl };
