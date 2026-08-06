'use strict';

const { URL } = require('url');

/**
 * Website URL validation, canonicalization, and directory/platform filtering.
 */

const PLATFORM_DOMAINS = [
    'google.com', 'google.co', 'google.com.au', 'gstatic.com', 'googleapis.com', 'ggpht.com',
    'schema.org', 'w3.org', 'duckduckgo.com', 'bing.com', 'yahoo.com', 'facebook.com',
    'instagram.com', 'twitter.com', 'x.com', 'linkedin.com', 'youtube.com', 'tiktok.com',
    'wikipedia.org', 'yelp.com', 'yelp.com.au', 'apple.com', 'pinterest.com', 'reddit.com',
    'yellowpages.com.au', 'explee.com', 'streetviewpixels-pa.clients', 'ogads-pa.clients',
    'csi.gstatic', 'fonts.gstatic', 'accounts.google', 'business.google', 'docs.google',
    'maps.google', 'support.google', 'arvr.google', 'ogs.google', 'sentry.io', 'github.com',
    'cloudflare.com', 'doubleclick.net', 'googletagmanager.com', 'jquery.com',
    'bootstrapcdn.com', 'wp-includes', 'wordpress.org',
];

const DIRECTORY_HOSTS = new Set([
    'dentist.com.au', 'hotfrog.com.au', 'truelocal.com.au', 'wordofmouth.com.au',
    'yellowpages.com.au', 'hipages.com.au', 'healthengine.com.au', 'whitecoat.com.au',
    'healthshare.com.au', 'doctify.com', 'topexperts.com.au', 'localbd.com.au',
    'startlocal.com.au', 'localbusiness.com.au', 'clinicfinderau.com', 'smilejet.app',
    'smyleee.com', 'bupadental.com.au', 'cylex.com.au', 'aussieweb.com.au',
    'dlook.com.au', 'localsearch.com.au', 'yably.com.au', 'au.locanto.com',
    'adsearch.com.au', 'infobel.com', 'cylex-australia.com',
]);

// Patterns inside a URL that mark it as a review/booking/portal page, not an
// official business website.
const REVIEW_PORTAL_PATTERNS = [
    'writeareview', 'reviews/', '/review', 'booknow', 'book-now', 'booking.',
    'online-booking', 'places.generic', 'goo.gl', 'bit.ly', 'maps?', '/maps/',
    '/place/', 'tripadvisor', 'booking.com', 'healthgrades', 'ratemds',
    'trustpilot', 'facebook.com/', 'instagram.com/', 'linkedin.com/',
];

function extractDomain(rawUrl) {
    if (!rawUrl || typeof rawUrl !== 'string') return null;
    try {
        const u = new URL(rawUrl.startsWith('http') ? rawUrl : `https://${rawUrl}`);
        return u.hostname.replace(/^www\./, '').toLowerCase();
    } catch {
        return null;
    }
}

/**
 * Validate + canonicalize a website URL. Returns { valid, url, domain } or null.
 */
function normalizeWebsite(rawUrl) {
    if (!rawUrl || typeof rawUrl !== 'string') return null;
    let trimmed = rawUrl.trim();
    if (!/^https?:\/\//i.test(trimmed)) trimmed = `https://${trimmed}`;
    try {
        const parsed = new URL(trimmed);
        const hostname = parsed.hostname.toLowerCase().replace(/^www\./, '');
        if (!hostname.includes('.')) return null;
        if (PLATFORM_DOMAINS.some(d => hostname.includes(d))) return null;
        if (isReviewPortal(trimmed)) return null;
        return { valid: true, url: parsed.href, domain: hostname };
    } catch {
        return null;
    }
}

function isReviewPortal(rawUrl) {
    const u = (rawUrl || '').toLowerCase();
    return REVIEW_PORTAL_PATTERNS.some(p => u.includes(p));
}

function isDirectoryHost(rawUrl) {
    const domain = extractDomain(rawUrl);
    if (!domain) return true;
    if (DIRECTORY_HOSTS.has(domain)) return true;
    return PLATFORM_DOMAINS.some(p => domain.includes(p));
}

/**
 * Compare two website URLs for domain-level identity.
 */
function sameDomain(a, b) {
    const da = extractDomain(a);
    const db = extractDomain(b);
    return !!da && !!db && da === db;
}

/**
 * Does a search-result URL belong to a parent brand / known corporate site
 * rather than the local business? Heuristic: very large known aggregator
 * domains or obvious brand-hub paths.
 */
function looksLikeParentBrand(url) {
    const domain = extractDomain(url);
    if (!domain) return false;
    const parentHubs = [
        'bupa', 'nationaldentalcare.com.au', 'mydental.com.au', 'bupa.com.au',
        'smiles.com.au', 'practicemanagement', 'dbdental.com.au', 'genix', 'pacdental',
        'dentalcorp', 'interdent', 'mintdental', 'aspendental', 'smileone', 'bcdental',
    ];
    return parentHubs.some(h => domain.includes(h));
}

module.exports = {
    PLATFORM_DOMAINS,
    DIRECTORY_HOSTS,
    extractDomain,
    normalizeWebsite,
    isReviewPortal,
    isDirectoryHost,
    sameDomain,
    looksLikeParentBrand,
};
