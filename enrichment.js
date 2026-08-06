'use strict';

const { normalizePhone, phoneDigits, canonicalName } = require('./normalize');
const { normalizeWebsite, isDirectoryHost, isReviewPortal, looksLikeParentBrand } = require('./sources/website_helpers');
const { parseProfilePage } = require('./sources/dentist_com_au');
const { addFieldEvidence } = require('./evidence');

const WEBSITE_STATUS = {
    CONFIRMED: 'CONFIRMED_WEBSITE',
    FOUND_UNVERIFIED: 'WEBSITE_FOUND_BUT_UNVERIFIED',
    DIRECTORY_OR_SOCIAL_ONLY: 'DIRECTORY_OR_SOCIAL_ONLY',
    NOT_FOUND_AFTER_SEARCH: 'WEBSITE_NOT_FOUND_AFTER_SEARCH',
    UNKNOWN: 'WEBSITE_STATUS_UNKNOWN',
    INACTIVE_OR_BROKEN: 'WEBSITE_INACTIVE_OR_BROKEN',
    REDIRECTS_TO_PARENT_BRAND: 'WEBSITE_REDIRECTS_TO_PARENT_BRAND',
};

const IGNORED_EMAIL_HINTS = [
    'sentry', 'jquery', 'bootstrapcdn', 'googleapis', 'doubleclick', 'cloudflare',
    'wp-includes', 'wordpress.org', 'schema.org', 'w3.org', 'example.com',
    'email.com', 'yandex', 'sitemap', 'no-reply', 'noreply',
];

function cleanEmail(html) {
    const cands = [...new Set(html.match(/[a-zA-Z0-9._%+-]{1,40}@[a-zA-Z0-9.-]{2,40}\.[a-zA-Z]{2,6}/g) || [])];
    return cands.find(e => {
        const d = e.split('@')[1].toLowerCase();
        return !IGNORED_EMAIL_HINTS.some(h => d.includes(h));
    }) || null;
}

function cleanPhone(html) {
    const raw = html.match(/\(?0[2-9]\)?\s?\d{4}\s?\d{4}|\+61\s?[2-9]\d{8}|04\d{2}\s?\d{3}\s?\d{3}/g) || [];
    for (const r of raw) {
        const n = normalizePhone(r);
        if (n.valid) return n.normalized;
    }
    return null;
}

function extractSocials(html) {
    const socials = {};
    const fb = html.match(/https?:\/\/(?:www\.)?facebook\.com\/(?!sharer|share\.php|dialog|plugins|photo|video|events|groups|login|privacy|legal)([a-zA-Z0-9._-]{3,})/i);
    const ig = html.match(/https?:\/\/(?:www\.)?instagram\.com\/(?!p\/|explore|accounts|reels)([a-zA-Z0-9._-]{3,})/i);
    const li = html.match(/https?:\/\/(?:www\.)?linkedin\.com\/(?:company|in)\/([a-zA-Z0-9._-]{3,})/i);
    if (fb) socials.facebook = `https://www.facebook.com/${fb[1]}`;
    if (ig) socials.instagram = `https://www.instagram.com/${ig[1]}`;
    if (li) socials.linkedin = `https://www.linkedin.com/company/${li[1]}`;
    return socials;
}

async function deepScanWebsite(url, candidate, ctx) {
    const result = { confirmed: false, dead: false, parentBrand: false, phone: null, email: null, socials: {}, title: null, status: WEBSITE_STATUS.FOUND_UNVERIFIED };
    const wv = normalizeWebsite(url);
    if (!wv) { result.status = WEBSITE_STATUS.UNKNOWN; return result; }

    if (looksLikeParentBrand(wv.url)) {
        result.parentBrand = true;
        result.status = WEBSITE_STATUS.REDIRECTS_TO_PARENT_BRAND;
        return result;
    }

    const resp = await ctx.fetch(wv.url);
    if (!resp.ok || !resp.body || resp.body.length < 300) {
        result.dead = true;
        result.status = WEBSITE_STATUS.INACTIVE_OR_BROKEN;
        return result;
    }
    const html = resp.body;
    if (html.length < 200 && /(404|not found|no longer available)/i.test(html)) {
        result.dead = true;
        result.status = WEBSITE_STATUS.INACTIVE_OR_BROKEN;
        return result;
    }

    const titleM = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    result.title = titleM ? titleM[1].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim() : null;
    result.phone = cleanPhone(html);
    result.email = cleanEmail(html);
    result.socials = extractSocials(html);

    const head = `${result.title || ''} ${html.substring(0, 4000).replace(/<[^>]+>/g, ' ')}`.toLowerCase();
    const nameTokens = canonicalName(candidate.business_name || '').split(' ').filter(t => t.length > 3);
    const nameHit = nameTokens.length > 0 && nameTokens.some(t => head.includes(t));
    const catHit = /(dentist|dental|oral|orthodont|clinic|practice|smile|teeth)/i.test(head);
    if ((nameHit || catHit) && html.length > 400) {
        result.confirmed = true;
        result.status = WEBSITE_STATUS.CONFIRMED;
    }
    return result;
}

async function fetchSearchResults(query, ctx) {
    const url = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`;
    const resp = await ctx.fetch(url);
    if (!resp.ok || !resp.body || resp.body.length < 500) return [];
    const blocks = resp.body.split(/class="result(?:__body)?"/).slice(1);
    const out = [];
    for (const block of blocks) {
        const urlM = block.match(/href="[^"]*uddg=([^"&]+)/);
        if (!urlM) continue;
        let resultUrl;
        try { resultUrl = decodeURIComponent(urlM[1]); } catch { continue; }
        if (isDirectoryHost(resultUrl) || isReviewPortal(resultUrl)) continue;
        const wv = normalizeWebsite(resultUrl);
        if (!wv) continue;
        const titleM = block.match(/class="result__a"[^>]*>([\s\S]*?)<\/a>/);
        const title = titleM ? titleM[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim() : '';
        if (title.length < 4) continue;
        out.push({ url: wv.url, domain: wv.domain, title, query });
    }
    return out;
}

async function searchForWebsite(candidate, ctx) {
    const name = candidate.business_name || '';
    const city = candidate.city || '';
    const state = candidate.state || '';
    const phone = candidate.phone ? phoneDigits(candidate.phone) : null;
    const address = candidate.address || '';

    const queries = [];
    if (name && city) queries.push(`"${name}" ${city}`);
    if (name && state) queries.push(`"${name}" ${state}`);
    if (name && phone) queries.push(`"${name}" ${phone}`);
    if (name && address) queries.push(`"${name}" ${address.replace(/\s+/g, ' ').slice(0, 40)}`);
    const chosen = [...new Set(queries)].slice(0, 4);

    const checks = [];
    const domains = [];
    const seen = new Set();
    for (const q of chosen) {
        if (ctx.shouldStop()) break;
        const results = await fetchSearchResults(q, ctx);
        checks.push({ query: q, source: 'DuckDuckGo', found: results.length > 0, results: results.slice(0, 3) });
        for (const r of results) {
            if (!seen.has(r.domain)) {
                seen.add(r.domain);
                domains.push(r);
            }
        }
    }
    return { checks, domains };
}

function blankFields(now) {
    const mk = () => ({ value: null, source: null, source_url: null, retrieved_at: now, status: 'UNKNOWN', confidence: 0, conflicts: [] });
    return { phone: mk(), email: mk(), website: mk(), address: mk(), facebook: mk(), instagram: mk(), linkedin: mk() };
}

function extractProfileEvidence(candidate, fields, srcUrl) {
    if (candidate.phone) addFieldEvidence(fields, 'phone', candidate.phone, { source: candidate.source_platform, source_url: srcUrl, status: 'FOUND', confidence: 0.7 });
    if (candidate.email) addFieldEvidence(fields, 'email', candidate.email, { source: candidate.source_platform, source_url: srcUrl, status: 'FOUND', confidence: 0.7 });
    if (candidate.address) addFieldEvidence(fields, 'address', candidate.address, { source: candidate.source_platform, source_url: srcUrl, status: 'FOUND', confidence: 0.7 });
    if (candidate.website_url) addFieldEvidence(fields, 'website', candidate.website_url, { source: candidate.source_platform, source_url: srcUrl, status: 'FOUND', confidence: 0.6 });
    for (const [k, v] of Object.entries(candidate.socials || {})) {
        if (v && fields[k]) addFieldEvidence(fields, k, v, { source: candidate.source_platform, source_url: srcUrl, status: 'FOUND', confidence: 0.7 });
    }
}

async function enrichCandidate(candidate, ctx) {
    const now = new Date().toISOString();
    const fields = blankFields(now);
    const srcUrl = candidate.listing_url || candidate.source_url;
    const websiteSearchLog = [];
    const profileFetched = { status: 'not-fetched', error: null };

    extractProfileEvidence(candidate, fields, srcUrl);

    if (candidate.listing_url && /dentist\.com\.au\/dentist-detail\//.test(candidate.listing_url)) {
        const resp = await ctx.fetch(candidate.listing_url);
        if (resp.ok && resp.body && resp.body.length > 300) {
            const prof = parseProfilePage(resp.body, candidate.listing_url);
            profileFetched.status = 'ok';
            if (prof.phone && !fields.phone.value) addFieldEvidence(fields, 'phone', prof.phone, { source: candidate.source_platform, source_url: candidate.listing_url, status: 'CONFIRMED', confidence: 0.9 });
            if (prof.email && !fields.email.value) addFieldEvidence(fields, 'email', prof.email, { source: candidate.source_platform, source_url: candidate.listing_url, status: 'CONFIRMED', confidence: 0.9 });
            if (prof.website && !fields.website.value) addFieldEvidence(fields, 'website', prof.website, { source: candidate.source_platform, source_url: candidate.listing_url, status: 'FOUND', confidence: 0.7 });
            if (prof.address && !fields.address.value) addFieldEvidence(fields, 'address', prof.address, { source: candidate.source_platform, source_url: candidate.listing_url, status: 'CONFIRMED', confidence: 0.8 });
            for (const [k, v] of Object.entries(prof.socials || {})) {
                if (v && fields[k] && !fields[k].value) addFieldEvidence(fields, k, v, { source: candidate.source_platform, source_url: candidate.listing_url, status: 'CONFIRMED', confidence: 0.9 });
            }
        } else {
            profileFetched.status = 'error';
            profileFetched.error = resp.error || 'profile page unavailable';
        }
    }

    let websiteStatus = WEBSITE_STATUS.UNKNOWN;
    let deepScan = null;
    const websiteValue = fields.website.value;

    if (websiteValue) {
        deepScan = await deepScanWebsite(websiteValue, candidate, ctx);
        websiteStatus = deepScan.status;
    } else {
        const search = await searchForWebsite(candidate, ctx);
        websiteSearchLog.push(...search.checks);
        const hasSocialValue = !!fields.facebook.value || !!fields.instagram.value || !!fields.linkedin.value;
        const hasDirectory = !!candidate.listing_url || !!candidate.source_url;

        if (search.domains.length > 0 && !ctx.shouldStop()) {
            const best = search.domains[0];
            addFieldEvidence(fields, 'website', best.url, { source: 'DuckDuckGo Search', source_url: null, status: 'FOUND', confidence: 0.5 });
            deepScan = await deepScanWebsite(best.url, candidate, ctx);
            websiteStatus = deepScan.status;
        } else if (search.checks.length >= 2) {
            websiteStatus = WEBSITE_STATUS.NOT_FOUND_AFTER_SEARCH;
        } else if (hasSocialValue || hasDirectory) {
            websiteStatus = WEBSITE_STATUS.DIRECTORY_OR_SOCIAL_ONLY;
        } else {
            websiteStatus = WEBSITE_STATUS.UNKNOWN;
        }
    }

    if (deepScan && deepScan.phone && !fields.phone.value) {
        addFieldEvidence(fields, 'phone', deepScan.phone, { source: fields.website.value, source_url: fields.website.value, status: 'CONFIRMED', confidence: 0.8 });
    }
    if (deepScan && deepScan.email && !fields.email.value) {
        addFieldEvidence(fields, 'email', deepScan.email, { source: fields.website.value, source_url: fields.website.value, status: 'CONFIRMED', confidence: 0.8 });
    }
    if (deepScan) {
        for (const [k, v] of Object.entries(deepScan.socials || {})) {
            if (v && fields[k] && !fields[k].value) addFieldEvidence(fields, k, v, { source: fields.website.value, source_url: fields.website.value, status: 'CONFIRMED', confidence: 0.8 });
        }
    }

    return {
        candidate,
        fields,
        website_status: websiteStatus,
        website_search_log: websiteSearchLog,
        deep_scan: deepScan ? { status: deepScan.status, confirmed: deepScan.confirmed, dead: deepScan.dead, parentBrand: deepScan.parentBrand, title: deepScan.title } : null,
        profile_fetched: profileFetched,
        has_social_value: !!fields.facebook.value || !!fields.instagram.value || !!fields.linkedin.value,
        has_directory_presence: !!candidate.listing_url || !!candidate.source_url,
    };
}

module.exports = { enrichCandidate, searchForWebsite, deepScanWebsite, WEBSITE_STATUS, blankFields };
