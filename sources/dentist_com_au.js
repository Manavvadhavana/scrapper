'use strict';

const { normalizePhone } = require('../normalize');

/**
 * dentist.com.au — Australian dental directory.
 * Discovery strategy:
 *   1. Fetch the city page for a region (e.g. /dentist/nsw/sydney).
 *   2. Discover suburb links from the page's own "Find a Dentist by Suburb"
 *      index (scalable, no hardcoded suburb list).
 *   3. Fetch suburb pages and parse business name + phone + postcode +
 *      profile URL directly from the listing HTML (no profile fetch needed).
 * Profile pages (richer: website/email/socials) are fetched during
 * enrichment, not discovery.
 */

const BASE = 'https://www.dentist.com.au';

const STATE_SLUGS = {
    NSW: 'nsw', VIC: 'vic', QLD: 'qld', WA: 'wa', SA: 'sa', TAS: 'tas', ACT: 'act', NT: 'nt',
};

const PROFILE_RE = /<a class="p_profile"[^>]*href="(https:\/\/www\.dentist\.com\.au\/dentist-detail\/[^"]+)"[^>]*city="([^"]*)"[^>]*state="([^"]*)"[^>]*postalcode="([^"]*)"[^>]*>([\s\S]*?)<\/a>/g;
const SUBURB_LINK_RE = /href="(https:\/\/www\.dentist\.com\.au\/dentist\/(?:nsw|vic|qld|wa|sa|tas|act|nt)\/[a-z0-9-]+)"\s*>Dentists in ([^<\n]+)/g;
const TEL_RE = /href="tel:([^"]+)"/gi;

function slugifyCity(city) {
    return city.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

/**
 * Parse a dentist.com.au suburb/city listing page into candidates.
 */
function parseListPage(html, sourceUrl) {
    const candidates = [];
    const matches = [...html.matchAll(PROFILE_RE)];
    const htmlLower = html;

    for (const m of matches) {
        const [, profileUrl, city, state, postcode, rawName] = m;
        const name = stripTags(rawName).trim();
        if (!name || name.length < 3) continue;
        const startIdx = htmlLower.indexOf(m[0]);
        const windowHtml = htmlLower.slice(startIdx, Math.min(startIdx + 800, htmlLower.length));
        const telM = windowHtml.match(/href="tel:([^"]+)"/i);
        const phone = telM ? normalizePhone(telM[1]).normalized : null;
        const suburb = slugFromProfile(profileUrl);

        candidates.push({
            business_name: name,
            phone,
            address: `${cap(suburb)}, ${state.toUpperCase()}`,
            city: cap(suburb),
            state: state.toUpperCase(),
            postcode: postcode || null,
            listing_url: profileUrl,
            source_platform: 'dentist.com.au',
            source_url: sourceUrl,
            website_url: null,
            email: null,
            socials: {},
        });
    }
    return candidates;
}

/**
 * Extract suburb links from a city page's "Find a Dentist by Suburb" index.
 */
function parseSuburbLinks(html) {
    const links = [];
    const seen = new Set();
    for (const m of html.matchAll(SUBURB_LINK_RE)) {
        const [, url, label] = m;
        if (seen.has(url)) continue;
        seen.add(url);
        links.push({ url, label: stripTags(label).trim() });
    }
    return links;
}

/**
 * Parse a profile/detail page into enrichment fields.
 * The external website is stored in the `data` attribute of the
 * `coffsd-link loggerable-external-link` anchor, not `href` (the bug that
 * made every profile look website-less).
 */
function parseProfilePage(html, profileUrl) {
    const titleM = html.match(/<title>([^<|]+)/i);
    let name = titleM ? titleM[1].replace(/\s+in\s+[A-Z][a-zA-Z\s]*,\s*(?:NSW|VIC|QLD|WA|SA|TAS|ACT|NT)$/i, '').trim() : null;
    if (!name || name.length < 3) {
        const h1 = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
        name = h1 ? stripTags(h1[1]).replace(/\s+in\s+[A-Z][a-zA-Z\s]*,\s*(?:NSW|VIC|QLD|WA|SA|TAS|ACT|NT)$/i, '').trim() : null;
    }
    if (!name || name.length < 3) {
        const slug = profileUrl.match(/\/dentist-detail\/[^/]+\/[^/]+\/([^/]+)\//);
        name = slug ? cap(slug[1].replace(/-/g, ' ')) : null;
    }

    let website = null;
    const wm = html.match(/<a[^>]*class="[^"]*coffsd-link[^"]*"[^>]*data="(https?:\/\/[^"]+)"[^>]*>/i);
    if (wm) website = wm[1];

    const telM = html.match(/href="tel:([^"]+)"/i);
    const phone = telM ? normalizePhone(telM[1]).normalized : null;

    const emailMs = [...new Set(html.match(/[a-zA-Z0-9._%+-]{1,40}@[a-zA-Z0-9.-]{2,40}\.[a-zA-Z]{2,6}/g) || [])];
    const email = emailMs.find(e => {
        const d = e.split('@')[1].toLowerCase();
        return !/^(dentist\.com\.au|gmail\.com|yahoo\.com|hotmail\.com|w3\.org|schema\.org|example\.com|email\.com)$/.test(d) &&
               !IGNORED_EMAIL_HINTS.some(h => d.includes(h));
    }) || null;

    const socials = {};
    const fb = html.match(/href="https?:\/\/(?:www\.)?facebook\.com\/(?!sharer|share\.php|dialog|plugins|photo|video|events|groups|findyourdentist)([a-zA-Z0-9._-]{3,})"/i);
    const ig = html.match(/href="https?:\/\/(?:www\.)?instagram\.com\/([a-zA-Z0-9._-]{3,})/i);
    const li = html.match(/href="https?:\/\/(?:www\.)?linkedin\.com\/(?:company|in)\/([a-zA-Z0-9._-]{3,})/i);
    if (fb) socials.facebook = `https://www.facebook.com/${fb[1]}`;
    if (ig) socials.instagram = `https://www.instagram.com/${ig[1]}`;
    if (li) socials.linkedin = `https://www.linkedin.com/company/${li[1]}`;

    // Address: try JSON-LD first, then inline pattern.
    let address = null;
    const jldRe = /<script[^>]+type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/gi;
    let jm;
    while ((jm = jldRe.exec(html)) !== null) {
        try {
            const d = JSON.parse(jm[1]);
            if (d.address && typeof d.address === 'object' && d.address.streetAddress) {
                address = [d.address.streetAddress, d.address.addressLocality, d.address.addressRegion, d.address.postalCode].filter(Boolean).join(', ');
                break;
            }
            if (typeof d.address === 'string') { address = d.address; break; }
        } catch { /* skip */ }
    }
    if (!address) {
        const addrMs = html.match(/\d+[^<'{}\\]{5,100}(?:NSW|VIC|QLD|WA|SA|ACT|TAS)\s+\d{4}/gi) || [];
        address = addrMs[0]?.replace(/\s+/g, ' ').trim() || null;
    }

    return { name, phone, email, website, socials, address };
}

function slugFromProfile(profileUrl) {
    const m = profileUrl.match(/\/dentist-detail\/[a-z]+\/([a-z-]+)\/[^/]+\//);
    if (!m) return '';
    return m[1].replace(/-/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
}

function stripTags(s) {
    return (s || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}

function cap(s) {
    return (s || '').replace(/\b\w/g, c => c.toUpperCase());
}

const IGNORED_EMAIL_HINTS = ['sentry', 'jquery', 'bootstrapcdn', 'googleapis', 'doubleclick', 'cloudflare', 'wp-includes', 'wordpress.org'];

async function crawl({ regions, queries, ctx }) {
    const candidates = [];
    const cells = [];
    const fetchLimit = ctx.regionLimit || 400;
    let fetches = 0;

    for (const region of regions) {
        if (ctx.shouldStop()) break;
        if (fetches >= fetchLimit) break;
        const stateSlug = STATE_SLUGS[region.state];
        if (!stateSlug) continue;

        const cityPageUrl = `${BASE}/dentist/${stateSlug}/${slugifyCity(region.city)}`;
        ctx.registerCell(region, 'suburb-index', 0, {});
        const cityHtml = await ctx.fetch(cityPageUrl);
        fetches++;
        if (!cityHtml.ok || cityHtml.body.length < 500) {
            ctx.registerCell(region, 'suburb-index', 0, { count: 0, error: cityHtml.error || 'city page empty' });
            continue;
        }

        const suburbLinks = parseSuburbLinks(cityHtml.body);
        if (suburbLinks.length === 0) {
            // Fall back to the city itself as a single suburb.
            suburbLinks.push({ url: cityPageUrl, label: region.city });
        }
        ctx.onLog(`[dentist.com.au] ${region.city}, ${region.state}: ${suburbLinks.length} suburbs`);

        let page = 0;
        for (const sub of suburbLinks) {
            if (ctx.shouldStop()) break;
            if (fetches >= fetchLimit) break;
            page++;
            ctx.registerCell(region, 'suburb-list', page, {});
            const subHtml = await ctx.fetch(sub.url);
            fetches++;
            if (!subHtml.ok || subHtml.body.length < 500) {
                ctx.registerCell(region, 'suburb-list', page, { count: 0, error: subHtml.error || 'suburb page empty' });
                continue;
            }
            const list = parseListPage(subHtml.body, sub.url);
            const added = [];
            for (const c of list) {
                if (ctx.pushCandidate({ ...c, source_platform: 'dentist.com.au' })) added.push(c);
            }
            ctx.registerCell(region, 'suburb-list', page, { count: added.length });
            candidates.push(...added);
        }
    }

    return { candidates, cells };
}

module.exports = { name: 'dentist.com.au', type: 'directory', key: 'dentist_com_au', crawl, parseListPage, parseSuburbLinks, parseProfilePage };
