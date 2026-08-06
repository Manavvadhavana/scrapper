'use strict';

/**
 * Category taxonomy. Maps a requested category to:
 *  - synonyms: query variations used for discovery
 *  - scopeKeywords: words that positively indicate category membership
 *  - excludedKeywords: words that disqualify a business (wrong sub-category)
 *
 * "Orthodontic clinic" is included for the dental umbrella only when the
 * category scope permits it (dental clinics generally include orthodontics).
 */

const KNOWN_CATEGORIES = {
    'dental': {
        synonyms: [
            'Dental clinic',
            'Dentist',
            'Dental practice',
            'Family dentist',
            'Cosmetic dentist',
            'General dentistry',
            'Dental centre',
            'Orthodontic clinic',
            'Dental surgery',
            'Dental care',
        ],
        scopeKeywords: ['dent', 'oral', 'orthodont', 'endodont', 'periodont', 'prosthodont', 'tooth', 'teeth', 'implant', 'smile'],
        excludedKeywords: [
            'vet', 'veterinary', 'animal', 'pets', 'dog', 'cat',           // animal dentists
            'laboratory', 'lab ', 'dental lab', 'denture lab',             // labs, not clinics
            'supply', 'supplier', 'equipment', 'wholesale', 'distributor', // trade suppliers
            'school', 'college', 'training', 'course',                     // education
            'malpractice', 'lawsuit', 'attorney', 'lawyer', 'insurance claim', // legal
        ],
    },
};

const GENERIC_SYNONYMS = [
    (cat) => cat,
    (cat) => cat.replace(/\s+/g, ' '),
];

/**
 * Expand a category into discovery query variations.
 * @param {string} category raw requested category, e.g. 'Dental Clinics'
 * @param {object} opts { includeSubcategories: boolean }
 */
function expandCategory(category, opts = {}) {
    const cat = (category || '').trim();
    if (!cat) return [];
    const lower = cat.toLowerCase();
    const includeSub = opts.includeSubcategories !== false;

    const entry = Object.entries(KNOWN_CATEGORIES).find(([key]) => lower.includes(key));
    if (entry) {
        const [, spec] = entry;
        const synonyms = includeSub ? spec.synonyms : spec.synonyms.filter(s => !/orthodontic/i.test(s));
        return synonyms;
    }

    // Generic expansion: category name + "service" variants of the head noun.
    const words = cat.split(/\s+/);
    const head = words[0];
    const out = new Set([cat]);
    if (head) {
        out.add(head.toLowerCase());
        out.add(`${head} services`);
        out.add(`${head} service`);
    }
    if (words.length > 1) {
        out.add(words[0] + ' ' + words[1]);
    }
    return [...out];
}

/**
 * Does text (title/snippet/name) positively indicate this category?
 * Returns { match: 'yes'|'unknown'|'no', reasons: [] }.
 * A strong explicit keyword -> yes. A strong excluded keyword -> no.
 * Otherwise unknown (not rejected on absence of keywords).
 */
function categoryMatch(text, category, opts = {}) {
    const lower = (text || '').toLowerCase();
    const cat = (category || '').toLowerCase();
    const entry = Object.entries(KNOWN_CATEGORIES).find(([key]) => cat.includes(key));

    if (!entry) {
        const head = cat.split(/\s+/)[0];
        if (head && head.length > 2 && lower.includes(head)) {
            return { match: 'yes', reasons: [`contains "${head}"`] };
        }
        return { match: 'unknown', reasons: ['no taxonomy for category'] };
    }

    const [, spec] = entry;
    const reasons = [];

    for (const kw of spec.excludedKeywords) {
        if (lower.includes(kw)) {
            return { match: 'no', reasons: [`excluded keyword "${kw.trim()}"`] };
        }
    }

    const scopeHits = spec.scopeKeywords.filter(kw => lower.includes(kw));
    if (scopeHits.length > 0) {
        reasons.push(`scope keyword(s): ${scopeHits.slice(0, 3).join(', ')}`);
        return { match: 'yes', reasons };
    }

    // Directory category label matches the raw category phrase.
    if (cat.includes('dental') && /(dentist|dental|orthodont|oral|smile)/.test(lower)) {
        reasons.push('directory label mentions dentistry');
        return { match: 'yes', reasons };
    }

    if (opts.strict) {
        return { match: 'unknown', reasons: ['no scope keyword present'] };
    }
    return { match: 'unknown', reasons: ['no explicit keyword; treated as unknown'] };
}

module.exports = { expandCategory, categoryMatch, KNOWN_CATEGORIES };
