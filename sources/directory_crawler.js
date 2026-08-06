'use strict';

const { normalizePhone } = require('../normalize');
const { normalizeWebsite, isDirectoryHost } = require('./website_helpers');

/**
 * Generic best-effort directory adapter. Wraps a spec (name + URL builder +
 * optional parse) and a tolerant parser that understands the common shapes of
 * directory pages: JSON-LD entities, <h2>/<h3> business names near tel: links,
 * and profile <a href>s. Results are marked weak_source so the verification
 * stage treats them accordingly (single-weak-source -> needs review).
 */

function makeDirectoryAdapter(spec) {
    const { name, key, urlFor, parse } = spec;

    async function crawl({ regions, queries, ctx }) {
        const candidates = [];
        for (const region of regions.slice(0, 8)) {
            if (ctx.shouldStop()) break;
            const query = queries[0] || 'Dentist';
            let url;
            try { url = urlFor(region, query); } catch { continue; }
            if (!url) continue;
            ctx.registerCell(region, query, 0, {});
            const resp = await ctx.fetch(url);
            if (!resp.ok || resp.body.length < 500) {
                ctx.registerCell(region, query, 0, { count: 0, error: resp.error || 'page empty/blocked' });
                continue;
            }
            const list = parse
                ? parse(resp.body, url, region)
                : parseDirectoryPage(resp.body, { sourceUrl: url, region, query });
            let count = 0;
            for (const c of list) {
                const cand = {
                    business_name: c.business_name,
                    address: c.address || `${region.city}, ${region.state || 'Australia'}`,
                    city: region.city,
                    state: region.state,
                    phone: c.phone || null,
                    website_url: c.website_url || null,
                    email: c.email || null,
                    socials: c.socials || {},
                    source_platform: name,
                    source_url: url,
                    listing_url: c.listing_url || url,
                    weak_source: true,
                    snippet: c.snippet || null,
                };
                if (ctx.pushCandidate(cand)) count++;
            }
            ctx.registerCell(region, query, 0, { count });
        }
        return { candidates, cells: [] };
    }

    return { name, type: 'directory', key, crawl };
}

function parseDirectoryPage(html, { sourceUrl, region, query } = {}) {
    const out = [];
    const seen = new Set();

    // 1. JSON-LD entities
    const jldRe = /<script[^>]+type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/gi;
    let jm;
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
            let address = null;
            if (item.address && typeof item.address === 'object' && item.address.streetAddress) {
                address = [item.address.streetAddress, item.address.addressLocality, item.address.addressRegion, item.address.postalCode].filter(Boolean).join(', ');
            } else if (typeof item.address === 'string') {
                address = item.address;
            }
            out.push({ business_name: item.name.trim(), phone, website_url: website, address, listing_url: item.url || sourceUrl });
        }
    }

    if (out.length > 0) return out;

    // 2. Heading + tel: block heuristic
    const blocks = html.split(/<h[23][^>]*>/).slice(1);
    for (let i = 0; i < blocks.length; i++) {
        const block = blocks[i];
        const end = block.indexOf('</h');
        if (end <= 0) continue;
        const name = block.slice(0, end).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
        if (name.length < 4 || name.length > 80) continue;
        if (/(search|browse|category|results|profile|sign in|login|menu|about|contact us|find)/i.test(name) && !/\d/.test(name)) continue;
        if (seen.has(name.toLowerCase())) continue;
        const windowHtml = block.slice(0, 3000);
        const telM = windowHtml.match(/href="tel:([^"]+)"/i);
        const phone = telM ? normalizePhone(telM[1]).normalized : null;
        const hrefM = block.match(/href="([^"]+)"/);
        let listing = null;
        if (hrefM && !/^(#|javascript:|mailto:)/.test(hrefM[1])) {
            try { listing = new URL(hrefM[1], sourceUrl).href; } catch { /* skip */ }
        }
        if (!phone && !listing) continue;
        seen.add(name.toLowerCase());
        out.push({ business_name: name, phone, website_url: null, address: null, listing_url: listing || sourceUrl });
    }

    return out;
}

module.exports = { makeDirectoryAdapter, parseDirectoryPage };
