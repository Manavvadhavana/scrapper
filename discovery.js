'use strict';

/**
 * Discovery stage: permissive admission of broad candidates.
 * A candidate enters the pool if it has ANY credible identity signal.
 * Website/email/social presence is explicitly NOT required here.
 */

function admissionPaths(c) {
    const paths = [];
    const name = (c.business_name || '').trim();
    if (!name) return paths;

    const loc = [c.address, c.city, c.state, c.location].some(v => v && String(v).length > 1);
    if (name && loc) paths.push('name+location');
    if (name && c.phone) paths.push('name+phone');
    if (name && c.address) paths.push('name+address');
    if (name && (c.source_url || c.listing_url)) paths.push('name+sourceURL');
    if (c.listing_url && !/maps\/search/.test(c.listing_url || '')) paths.push('directory profile');
    if (c.source_platform === 'Google Maps') paths.push('map listing');
    if (c.website_url) paths.push('official website');
    if (c.socials && Object.values(c.socials).some(Boolean)) paths.push('social profile');
    if (c.source_platform && /directory|registry/i.test(c.source_platform)) paths.push('directory profile');
    return paths;
}

function admitCandidate(c) {
    return admissionPaths(c).length > 0;
}

/**
 * Normalize an adapter-produced candidate into the canonical raw candidate
 * shape with recorded discovery evidence.
 */
function buildRawCandidate(c) {
    const name = (c.business_name || '').trim();
    if (!name) return null;

    const paths = admissionPaths(c);
    if (paths.length === 0) return null;

    return {
        business_name: name,
        category: c.category || null,
        location: c.location || [c.address, `${c.city || ''}, ${c.state || ''}`].filter(Boolean).join(' | ') || null,
        address: c.address || null,
        city: c.city || null,
        state: c.state || null,
        postcode: c.postcode || null,
        phone: c.phone || null,
        email: c.email || null,
        website_url: c.website_url || null,
        socials: c.socials || {},
        source_platform: c.source_platform || null,
        source_url: c.source_url || null,
        listing_url: c.listing_url || null,
        weak_source: !!c.weak_source,
        snippet: c.snippet || null,
        discovery_evidence: {
            paths,
            admitted: true,
            retrieved_at: new Date().toISOString(),
            requires_website: false,
            requires_email: false,
        },
    };
}

module.exports = { admissionPaths, admitCandidate, buildRawCandidate };
