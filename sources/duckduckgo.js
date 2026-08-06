'use strict';

const { extractDomain, normalizeWebsite } = require('./website_helpers');

/**
 * DuckDuckGo HTML search — search-result discovery across regions and query
 * synonyms. Each result is a candidate identified by its official-looking
 * URL (admission path: name + source URL / official website).
 */

const DDG_URL = 'https://html.duckduckgo.com/html/';

const DIRECTORY_HINTS = [
    'directory', 'yellowpages', 'yell.com', 'yelp', 'hotfrog', 'truelocal',
    'wordofmouth', 'hipages', 'whitecoat', 'healthengine', 'healthshare',
    'topexperts', 'startlocal', 'localbd', 'cylex', 'us-info', 'au.bizrate',
    'dentist.com.au', 'clinicfinderau', 'list', 'index', 'find',
];

function buildQueries(region, queries) {
    const city = region.city || '';
    const state = region.state || '';
    const stateName = region.stateName || '';
    const base = [`${city}`, `${state}`, `${stateName}`].filter(Boolean).join(' ');
    return queries.slice(0, 6).map(q => `${q} ${base} -site:reddit.com -site:facebook.com`);
}

async function fetchResults(query, page, ctx) {
    const url = `${DDG_URL}?q=${encodeURIComponent(query)}${page > 0 ? `&s=${page * 25}` : ''}`;
    const resp = await ctx.fetch(url);
    if (!resp.ok || !resp.body || resp.body.length < 500) {
        return { results: [], error: resp.error || 'empty search page' };
    }
    const html = resp.body;
    const blocks = html.split(/class="result(?:__body)?"/).slice(1);
    const results = [];
    for (const block of blocks) {
        const urlM = block.match(/href="[^"]*uddg=([^"&]+)/);
        if (!urlM) continue;
        let resultUrl;
        try { resultUrl = decodeURIComponent(urlM[1]); } catch { continue; }
        const domain = extractDomain(resultUrl);
        if (!domain) continue;

        const titleM = block.match(/class="result__a"[^>]*>([\s\S]*?)<\/a>/);
        const rawTitle = titleM ? stripTags(titleM[1]) : '';
        if (!rawTitle || rawTitle.length < 4) continue;

        const snippetM = block.match(/class="result__snippet"[^>]*>([\s\S]*?)<\/a>/);
        const snippet = snippetM ? stripTags(snippetM[1]) : '';

        results.push({ url: resultUrl, domain, title: rawTitle, snippet, query, page });
    }
    return { results, error: null };
}

async function crawl({ regions, queries, ctx }) {
    const candidates = [];
    const seenDomains = new Map();

    let totalFetches = 0;
    const maxFetches = Math.min(ctx.budgetLeft(), ctx.regionLimit || 200);

    for (const region of regions.slice(0, 10)) {
        if (ctx.shouldStop()) break;
        const queryList = buildQueries(region, queries);
        for (const query of queryList) {
            if (ctx.shouldStop()) break;
            if (totalFetches >= maxFetches) break;
            const pageLimit = 2;
            for (let page = 0; page < pageLimit; page++) {
                if (ctx.shouldStop()) break;
                ctx.registerCell(region, query, page, {});
                const { results, error } = await fetchResults(query, page, ctx);
                totalFetches++;
                let count = 0;
                if (error) {
                    ctx.registerCell(region, query, page, { count: 0, error });
                    break;
                }
                for (const r of results) {
                    if (ctx.shouldStop()) break;
                    const domain = r.domain;
                    if (seenDomains.has(domain)) continue;
                    if (isDirectoryResult(r)) {
                        seenDomains.set(domain, 'directory');
                        continue;
                    }
                    seenDomains.set(domain, 'business');
                    const wv = normalizeWebsite(r.url);
                    if (!wv) continue;
                    const name = cleanName(r.title);
                    const cand = {
                        business_name: name,
                        website_url: wv.url,
                        source_platform: 'DuckDuckGo Search',
                        source_url: `${DDG_URL}?q=${encodeURIComponent(query)}`,
                        listing_url: r.url,
                        address: `${region.city}, ${region.state}`,
                        city: region.city,
                        state: region.state,
                        phone: null,
                        email: null,
                        socials: {},
                        snippet: r.snippet.slice(0, 300),
                        query,
                        region,
                    };
                    if (ctx.pushCandidate(cand)) count++;
                }
                ctx.registerCell(region, query, page, { count });
                if (error) break;
            }
        }
    }

    return { candidates, cells: [] };
}

function isDirectoryResult(r) {
    const url = r.url.toLowerCase();
    const title = r.title.toLowerCase();
    if (DIRECTORY_HINTS.some(h => url.includes(h))) return true;
    if (/^(top|best|\d+\s+best|list of|the \d+ best)/i.test(title.trim())) return true;
    if (/\b(find a dentist|dentists? near me|directory of|reviews of|compare dentists)\b/i.test(title)) return true;
    return false;
}

function cleanName(title) {
    let n = title.replace(/\s*[\|–—·]\s*.+$/, '').replace(/\s*-\s*[A-Z].{6,}$/, '').trim();
    n = n.replace(/\s+\|\s*$/i, '').trim();
    return n;
}

function stripTags(s) {
    return (s || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}

module.exports = { name: 'DuckDuckGo Search', type: 'search', key: 'duckduckgo', crawl, buildQueries };
