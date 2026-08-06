/**
 * Obscura Lead Pipeline Validator & Anomaly Detector
 * ---------------------------------------------------
 * Strict multi-field validation rules, normalization utilities,
 * and dataset-level anomaly detection.
 */

const URL = require('url').URL;

const PLATFORM_DOMAINS = [
    'google.com', 'google.co', 'gstatic.com', 'googleapis.com', 'ggpht.com',
    'schema.org', 'w3.org', 'duckduckgo.com', 'bing.com', 'facebook.com',
    'instagram.com', 'twitter.com', 'x.com', 'linkedin.com', 'youtube.com',
    'wikipedia.org', 'apple.com', 'yellowpages.com.au', 'explee.com',
    'streetviewpixels-pa.clients', 'ogads-pa.clients', 'csi.gstatic', 'fonts.gstatic'
];

const GENERIC_CATEGORY_WORDS = [
    'dental clinic', 'dentist', 'plumber', 'plumbing', 'lawyer', 'law firm',
    'doctor', 'medical center', 'restaurant', 'bakery', 'auto repair', 'mechanic',
    'clinic', 'practice', 'services', 'solutions', 'center', 'group', 'associates'
];

/**
 * Normalizes and validates a business name.
 */
function validateBusinessName(name) {
    if (!name || typeof name !== 'string') return { valid: false, reason: 'Empty or missing name' };
    const trimmed = name.trim();
    if (trimmed.length < 3 || trimmed.length > 100) return { valid: false, reason: 'Name length invalid (<3 or >100)' };

    // Reject copy suffixes e.g. "(2)", "(3)", "Copy", "Duplicate", "#1", "#2"
    if (/\(\d+\)$/i.test(trimmed) || /\b(copy|duplicate)\b/i.test(trimmed) || /#\d+$/i.test(trimmed)) {
        return { valid: false, reason: 'Contains copy suffix or sequential template pattern' };
    }

    // Reject generic-only category words
    const lower = trimmed.toLowerCase();
    if (GENERIC_CATEGORY_WORDS.includes(lower)) {
        return { valid: false, reason: 'Name consists solely of generic category terms' };
    }

    // Reject Cloudflare interstitial or aggregator listicle titles
    if (/\b(cloudflare|attention required|just a moment|access denied)\b/i.test(trimmed)) {
        return { valid: false, reason: 'Cloudflare interstitial or security challenge title' };
    }

    if (/^(top|best|\d+\s+best|list\s+of|the\s+\d+\s+best)\b/i.test(trimmed)) {
        return { valid: false, reason: 'Aggregator listicle title rather than a specific business name' };
    }

    // Reject obvious synthetic template names
    if (/^(Apex|Premier|Elite|Heritage|Capital|Downtown|Pinnacle|Horizon|Summit)\s+.*(Center|Care|Group|Specialists|Studio|Clinic|Hub|Associates|Institute|Wellness)\s*(\(\d+\))?$/i.test(trimmed)) {
        return { valid: false, reason: 'Matches synthetic demonstration template pattern' };
    }

    return { valid: true, normalized: trimmed };
}

/**
 * Normalizes and validates physical address.
 */
function validateAddress(address, targetLocation = '') {
    if (!address || typeof address !== 'string') return { valid: false, reason: 'Missing address' };
    const trimmed = address.trim();
    if (trimmed.length < 5) return { valid: false, reason: 'Address too short' };

    // Reject arithmetic address patterns e.g. "100 Main St", "118 Main St", "136 Main St"
    if (/^\d+\s+Main\s+St/i.test(trimmed) || /^\d+\s+.*Ave,.*(Austin|Miami|Chicago)/i.test(trimmed)) {
        return { valid: false, reason: 'Matches arithmetic synthetic address formula' };
    }

    return { valid: true, normalized: trimmed };
}

/**
 * Normalizes and validates phone numbers.
 * For Australian phone numbers, enforces strict local format:
 *   (0X) XXXX XXXX — landline
 *   04XX XXX XXX  — mobile
 *   +61 ...       — international
 * US-format 10-digit numbers that are not valid AU numbers are rejected.
 */
function validatePhone(phone) {
    if (!phone || typeof phone !== 'string') return { valid: false, reason: 'Missing phone' };
    const trimmed = phone.trim();

    // Reject decimal formatted numbers e.g. "469996.5377"
    if (/\.\d+/.test(trimmed)) {
        return { valid: false, reason: 'Phone number contains invalid decimal formatting' };
    }

    // Extract digits only
    let digits = trimmed.replace(/\D/g, '');

    // Strip leading country code 61 -> 0
    if (digits.startsWith('61') && digits.length === 11) digits = '0' + digits.slice(2);

    // Australian numbers are exactly 10 digits starting with 0[2-9]
    if (digits.length === 10 && /^0[2-9]/.test(digits)) {
        // Reject obviously fake sequences
        if (digits === '0123456789' || /^0{5,}/.test(digits) || /^0000/.test(digits)) {
            return { valid: false, reason: 'Matches synthetic/placeholder phone number pattern' };
        }
        const normalized = digits.startsWith('04')
            ? `${digits.slice(0,4)} ${digits.slice(4,7)} ${digits.slice(7)}`
            : `(${digits.slice(0,2)}) ${digits.slice(2,6)} ${digits.slice(6)}`;
        return { valid: true, normalized, digits };
    }

    // Also accept if the raw string already looks like "(02) XXXX XXXX" or "04XX XXX XXX"
    if (/^\(0[2-9]\)\s?\d{4}\s?\d{4}$/.test(trimmed) || /^04\d{2}\s?\d{3}\s?\d{3}$/.test(trimmed)) {
        return { valid: true, normalized: trimmed, digits };
    }

    return { valid: false, reason: `Not a valid Australian phone number (${digits.length} digits, prefix: ${digits.slice(0,3)})` };
}

/**
 * Validates and extracts canonical domain for websites.
 */
function validateWebsite(url) {
    if (!url || typeof url !== 'string') return { valid: false, reason: 'Missing URL' };
    let trimmed = url.trim();
    if (!trimmed.startsWith('http://') && !trimmed.startsWith('https://')) {
        trimmed = 'https://' + trimmed;
    }

    try {
        const parsed = new URL(trimmed);
        const hostname = parsed.hostname.toLowerCase();

        // Reject platform and infrastructure domains
        if (PLATFORM_DOMAINS.some(domain => hostname.includes(domain))) {
            return { valid: false, reason: `Infrastructure or platform domain (${hostname})` };
        }

        // Reject incomplete domains
        if (!hostname.includes('.')) {
            return { valid: false, reason: 'Invalid TLD format' };
        }

        return {
            valid: true,
            canonical_url: parsed.href,
            domain: hostname.replace(/^www\./, '')
        };
    } catch (e) {
        return { valid: false, reason: 'Malformed URL syntax' };
    }
}

/**
 * Validates email addresses and enforces discovery type rules.
 */
function validateEmail(email, discoveryType = 'UNAVAILABLE') {
    if (!email || typeof email !== 'string') return { valid: false, reason: 'Missing email' };
    const trimmed = email.trim().toLowerCase();

    // Reject guessed or inferred emails
    if (discoveryType === 'GUESSED' || discoveryType === 'INFERRED') {
        return { valid: false, reason: 'Guessed or inferred emails (e.g. contact@domain) are strictly prohibited' };
    }

    const emailRegex = /^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/;
    if (!emailRegex.test(trimmed)) {
        return { valid: false, reason: 'Invalid email syntax' };
    }

    const domain = trimmed.split('@')[1];
    if (PLATFORM_DOMAINS.some(d => domain.includes(d))) {
        return { valid: false, reason: `Email belongs to platform domain (${domain})` };
    }

    return { valid: true, email: trimmed, discoveryType };
}

/**
 * Validates rating and review count.
 */
function validateRatingAndReviews(rating, reviews) {
    const numRating = parseFloat(rating);
    const numReviews = parseInt(reviews, 10);

    if (isNaN(numRating) || numRating < 1.0 || numRating > 5.0) {
        return { valid: false, reason: 'Rating outside valid 1.0 - 5.0 range' };
    }

    if (isNaN(numReviews) || numReviews < 0 || numReviews > 500000) {
        return { valid: false, reason: 'Review count invalid' };
    }

    return { valid: true, rating: numRating.toFixed(1), reviews: numReviews };
}

/**
 * Performs dataset-wide quality & anomaly detection.
 */
function detectDatasetAnomalies(leads) {
    if (!Array.isArray(leads) || leads.length === 0) return { suspicious: false, anomalies: [] };

    const anomalies = [];
    const total = leads.length;

    // Check 1: Duplicate copy suffixes e.g. "(2)", "(3)"
    const copySuffixCount = leads.filter(l => /\(\d+\)$/.test(l.business_name || '')).length;
    if (copySuffixCount > 0) {
        anomalies.push(`Dataset contains ${copySuffixCount} records with copy suffixes e.g. "(2)", "(3)"`);
    }

    // Check 2: Arithmetic addresses e.g. "Main St" repetition
    const mainStCount = leads.filter(l => /Main\s+St/i.test(l.address || '')).length;
    if (mainStCount / total > 0.3) {
        anomalies.push(`Dataset contains ${mainStCount}/${total} (${Math.round((mainStCount/total)*100)}%) repeated "Main St" addresses`);
    }

    // Check 3: Synthetic phone numbers e.g. 555-01xx
    const fakePhoneCount = leads.filter(l => /55501/.test((l.phone || '').replace(/\D/g, ''))).length;
    if (fakePhoneCount > 0) {
        anomalies.push(`Dataset contains ${fakePhoneCount} synthetic 555-01xx phone numbers`);
    }

    // Check 4: Sequential review counts e.g. fixed step increments
    let sequentialReviews = 0;
    for (let i = 1; i < leads.length; i++) {
        const diff = (leads[i].reviews_count || 0) - (leads[i-1].reviews_count || 0);
        if (diff === 8 || diff === 12 || diff === 14) sequentialReviews++;
    }
    if (sequentialReviews / total > 0.4) {
        anomalies.push(`Dataset contains fixed sequential review count increments`);
    }

    // Check 5: Cycling rating patterns
    let cyclingRatings = 0;
    for (let i = 2; i < leads.length; i++) {
        if (leads[i].google_maps_rating === leads[i-2].google_maps_rating) cyclingRatings++;
    }
    if (cyclingRatings / total > 0.4) {
        anomalies.push(`Dataset contains fixed cycling rating sequence (e.g. 4.9 to 4.0 repeat)`);
    }

    return {
        suspicious: anomalies.length > 0,
        anomalies
    };
}

/**
 * Calculates identity confidence score and assigns verification status.
 */
function evaluateLeadQuality(lead) {
    const flags = [];
    const rejectionReasons = [];
    let score = 1.0;

    // Validate Name
    const nameVal = validateBusinessName(lead.business_name);
    if (!nameVal.valid) {
        rejectionReasons.push(`Name error: ${nameVal.reason}`);
        score -= 0.4;
    } else {
        flags.push('NAME_VALID');
    }

    // Validate Address
    const addrVal = validateAddress(lead.address, lead.location);
    if (!addrVal.valid) {
        rejectionReasons.push(`Address error: ${addrVal.reason}`);
        score -= 0.2;
    } else {
        flags.push('ADDRESS_VALID');
    }

    // Validate Phone
    const phoneVal = validatePhone(lead.phone);
    if (!phoneVal.valid) {
        rejectionReasons.push(`Phone error: ${phoneVal.reason}`);
        score -= 0.2;
    } else {
        flags.push('PHONE_VALID');
    }

    // Validate Website
    if (lead.has_website && lead.website_url) {
        const webVal = validateWebsite(lead.website_url);
        if (!webVal.valid) {
            rejectionReasons.push(`Website error: ${webVal.reason}`);
            score -= 0.3;
        } else {
            flags.push('WEBSITE_VALID');
        }
    }

    // Validate Rating & Reviews
    if (lead.google_maps_rating) {
        const rateVal = validateRatingAndReviews(lead.google_maps_rating, lead.reviews_count);
        if (!rateVal.valid) {
            rejectionReasons.push(`Rating/Review error: ${rateVal.reason}`);
            score -= 0.1;
        } else {
            flags.push('RATING_VALID');
        }
    }

    // Assign status
    let status = 'REJECTED';
    if (rejectionReasons.length === 0 && score >= 0.8) {
        status = 'VERIFIED';
    } else if (rejectionReasons.length <= 1 && score >= 0.6) {
        status = 'HIGH_CONFIDENCE';
    } else if (score >= 0.4) {
        status = 'NEEDS_REVIEW';
    }

    return {
        confidence_score: Math.max(0, parseFloat(score.toFixed(2))),
        verification_status: status,
        validation_flags: flags,
        rejection_reasons: rejectionReasons
    };
}

module.exports = {
    validateBusinessName,
    validateAddress,
    validatePhone,
    validateWebsite,
    validateEmail,
    validateRatingAndReviews,
    detectDatasetAnomalies,
    evaluateLeadQuality,
    PLATFORM_DOMAINS
};
