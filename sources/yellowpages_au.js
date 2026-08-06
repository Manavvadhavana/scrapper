'use strict';

const { normalizePhone } = require('../normalize');
const { normalizeWebsite, isDirectoryHost } = require('./website_helpers');
const { parseDirectoryPage } = require('./directory_crawler');

/**
 * Aggressive Yellow Pages Australia adapter.
 *
 * YP AU blocks plain HTTP fetches (403 / Cloudflare) and renders cards via JS,
 * so every page goes through a render-capable browser (obscura or lightpanda)
 * with `render: true`. Discovery is a deep paginated search:
 *
 *   https://www.yellowpages.com.au/search/listings?clue=<query>&locationClue=<city> <state>&pageNumber=N
 *
 * One clue query per region is paginated to the last page ("Showing X-Y of Z"
 * drives the page cap); additional category synonyms are probed one page each.
 * Card extraction is tolerant of markup churn: JSON-LD first, then /bpp/
 * profile links (name, tel:, "Visit Website" anchor, address), then a generic
 * heading heuristic as a final fallback.
 */

const KEY = 'yellowpages_au';
const NAME = 'Yellowpages AU';
const BASE = 'https://www.yellowpages.com.au/search/listings';
const RESULTS_PER_PAGE = 30;
const CARD_WINDOW = 2500;

// Anchor texts that are not business names but share the /bpp/ URL shape.
const NOISE_NAMES = new Set([
    'more info', 'visit website', 'website', 'contact', 'contact us',
    'enquire', 'email', 'get directions', 'directions', 'reviews', 'review',
    'read more', 'view profile', 'profile', 'send enquiry', 'book online',
]);

const STATE_RE = /\b(?:NSW|VIC|QLD|WA|SA|TAS|ACT|NT)\b/;
const ADDRESS_RE = /([A-Za-z0-9][A-Za-z0-9 ,./'-]{4,90}?)\s+(?:NSW|VIC|QLD|WA|SA|TAS|ACT|NT)\s+\d{4}\b/;
const TOTAL_RE = /Showing\s+\d+\s*(?:-\s*\d+)?\s+of\s+(\d+)/i;
const PROFILE_RE = /<a[^>]+href="([^"]*\/bpp\/[^"?#]+?-(\d+)[^"]*)"[^>]*>([\s\S]*?)<\/a>/gi;

function searchUrl(query, locationClue, page) {
    const params = new URLSearchParams({ clue: query, locationClue });
    if (page > 1) params.set('pageNumber', String(page));
    return `${BASE}?${params.toString()}`;
}

function stripTags(html) {
    return html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}

function cleanName(raw) {
    let name = stripTags(raw);
    name = name.replace(/[\u00a0\u200b]+/g, ' ').replace(/[™®©]/g, '').replace(/\s+/g, ' ').trim();
    if (!name || name.length < 2 || name.length > 120) return null;
    const lower = name.toLowerCase();
    if (NOISE_NAMES.has(lower)) return null;
    if (/\b(yellow pages|yellowpages|advertise|login|sign up|search for)\b/.test(lower)) return null;
    if (/^[^a-z]*\d{4,}\s*$/i.test(name)) return null;
    return name;
}

function extractPhone(text) {
    const tel = text.match(/href="tel:([^"]+)"/i);
    if (tel) {
        const n = normalizePhone(tel[1]);
        if (n.valid) return n.normalized;
    }
    const patterns = [
        /(?:\+?61[\s-]?)?0[2378][\s-]?\d{4}[\s-]?\d{4}\b/, // landlines (02)/(03)/...
        /(?:\+?61[\s-]?)?04[\s-]?\d{2}[\s-]?\d{3}[\s-]?\d{3}\b/, // mobiles
        /\b1800[\s-]?\d{3}[\s-]?\d{3}\b/,
        /\b13(?:\s?\d){4}\b/,
    ];
    for (const re of patterns) {
        const m = text.match(re);
        if (!m) continue;
        const n = normalizePhone(m[0]);
        if (n.valid) return n.normalized;
    }
    return null;
}

function extractWebsite(text, sourceUrl) {
    const anchorRe = /<a[^>]+href="(https?:\/\/[^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
    let m;
    while ((m = anchorRe.exec(text)) !== null) {
        const href = m[1];
        if (isDirectoryHost(href)) continue;
        const wv = normalizeWebsite(href);
        if (wv) return wv.url;
    }
    return null;
}

function extractAddress(text) {
    const m = text.match(ADDRESS_RE);
    if (!m) return null;
    let addr = m[1].trim().replace(/[,\s]+$/, '');
    if (addr.length < 5) return null;
    addr = `${addr}, ${m[0].match(STATE_RE)[0]} ${m[0].match(/\d{4}\b/)[0]}`;
    return addr;
}

/**
 * Tolerant parser. Returns list of { business_name, phone, website_url,
 * address, listing_url }.
 */
function parseSearchResults(html, sourceUrl) {
    const byId = new Map();

    PROFILE_RE.lastIndex = 0;
    let m;
    while ((m = PROFILE_RE.exec(html)) !== null) {
        const id = m[2];
        const name = cleanName(m[3]);
        if (!name) continue;
        const existing = byId.get(id);
        if (!existing || (NOISE_NAMES.has(existing.name.toLowerCase()) && !NOISE_NAMES.has(name.toLowerCase()))) {
            byId.set(id, { id, name, href: m[1], match: m });
        }
    }

    const out = [];
    for (const entry of byId.values()) {
        const after = html.slice(entry.match.index + entry.match[0].length, entry.match.index + entry.match[0].length + CARD_WINDOW);
        const phone = extractPhone(after);
        const website = extractWebsite(after, sourceUrl);
        const address = extractAddress(after);
        let listing;
        try { listing = new URL(entry.href, sourceUrl).href; } catch { listing = sourceUrl; }
        out.push({
            business_name: entry.name,
            phone,
            website_url: website,
            address,
            listing_url: listing,
        });
    }

    if (out.length > 0) return out;

    // Fallbacks: JSON-LD entities, then the generic heading heuristic.
    return parseDirectoryPage(html, { sourceUrl });
}

function parseResultMeta(html) {
    const m = html.match(TOTAL_RE);
    if (!m) return null;
    const total = parseInt(m[1], 10);
    if (!Number.isFinite(total) || total <= 0) return null;
    return { total, totalPages: Math.ceil(total / RESULTS_PER_PAGE) };
}

async function crawl({ regions, queries, ctx }) {
    const candidates = [];
    const budget = Math.max(1, Math.min(ctx.regionLimit || 400, ctx.budgetLeft()));
    const maxQueries = Math.min(queries.length || 1, 3);
    let fetches = 0;

    async function fetchPage(region, locClue, query, page) {
        const url = searchUrl(query, locClue, page);
        const resp = await ctx.fetch(url, { render: true });
        fetches++;
        if (!resp.ok || resp.body.length < 500) {
            ctx.registerCell(region, query, page, { count: 0, error: resp.error || 'page empty/blocked' });
            return { parsed: [], meta: null, blocked: true };
        }
        const parsed = parseSearchResults(resp.body, url);
        ctx.registerCell(region, query, page, { count: parsed.length });
        for (const c of parsed) c.source_url = url;
        return { parsed, meta: parseResultMeta(resp.body), blocked: false };
    }

    for (const region of regions) {
        if (ctx.shouldStop() || fetches >= budget) break;
        const locClue = `${region.city}${region.state ? ` ${region.state}` : ''}`.trim();

        // Deep pagination on the primary category query.
        const primary = queries[0] || 'Dentist';
        let page = 1;
        let emptyStreak = 0;
        for (;;) {
            if (ctx.shouldStop() || fetches >= budget) break;
            const { parsed, meta, blocked } = await fetchPage(region, locClue, primary, page);
            for (const c of parsed) {
                if (ctx.pushCandidate(mkCandidate(c, region))) candidates.push(c);
            }
            if (blocked) break;
            if (parsed.length === 0) {
                emptyStreak++;
                if (emptyStreak >= 2) break;
            } else {
                emptyStreak = 0;
            }
            if (meta && page >= meta.totalPages) break;
            page++;
        }

        // Breadth: one page of each remaining synonym for extra coverage.
        for (const query of queries.slice(1, maxQueries)) {
            if (ctx.shouldStop() || fetches >= budget) break;
            const { parsed } = await fetchPage(region, locClue, query, 1);
            for (const c of parsed) {
                if (ctx.pushCandidate(mkCandidate(c, region))) candidates.push(c);
            }
        }
    }

    return { candidates, cells: [] };
}

function mkCandidate(c, region) {
    return {
        business_name: c.business_name,
        address: c.address || `${region.city}, ${region.state || 'Australia'}`,
        city: region.city,
        state: region.state,
        phone: c.phone || null,
        website_url: c.website_url || null,
        email: null,
        socials: {},
        source_platform: NAME,
        source_url: c.source_url || c.listing_url,
        listing_url: c.listing_url || null,
        weak_source: true,
        snippet: c.address ? `${c.business_name}, ${c.address}` : null,
    };
}

module.exports = {
    name: NAME,
    type: 'directory',
    key: KEY,
    crawl,
    searchUrl,
    parseSearchResults,
    parseResultMeta,
    cleanName,
    extractPhone,
    extractWebsite,
    extractAddress,
};
