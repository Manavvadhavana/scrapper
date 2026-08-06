'use strict';

const { AU_STATES } = require('./normalize');

/**
 * Australian geography: states, major cities, secondary cities.
 * Suburb-level coverage is discovered from source index pages at runtime;
 * this is the fallback planner list.
 */

const STATES = {
    NSW: { name: 'New South Wales', cities: ['Sydney', 'Newcastle', 'Wollongong', 'Central Coast', 'Gosford'] },
    VIC: { name: 'Victoria', cities: ['Melbourne', 'Geelong', 'Ballarat', 'Bendigo', 'Shepparton'] },
    QLD: { name: 'Queensland', cities: ['Brisbane', 'Gold Coast', 'Sunshine Coast', 'Townsville', 'Cairns', 'Toowoomba', 'Mackay'] },
    WA:  { name: 'Western Australia', cities: ['Perth', 'Bunbury', 'Mandurah', 'Albany', 'Geraldton'] },
    SA:  { name: 'South Australia', cities: ['Adelaide', 'Mount Gambier', 'Whyalla'] },
    TAS: { name: 'Tasmania', cities: ['Hobart', 'Launceston', 'Devonport', 'Burnie'] },
    ACT: { name: 'Australian Capital Territory', cities: ['Canberra'] },
    NT:  { name: 'Northern Territory', cities: ['Darwin', 'Alice Springs'] },
};

const STATE_ALIASES = {
    'new south wales': 'NSW', 'nsw': 'NSW',
    'victoria': 'VIC', 'vic': 'VIC',
    'queensland': 'QLD', 'qld': 'QLD', 'brisbane': 'QLD',
    'western australia': 'WA', 'wa': 'WA', 'perth': 'WA',
    'south australia': 'SA', 'sa': 'SA', 'adelaide': 'SA',
    'tasmania': 'TAS', 'tas': 'TAS',
    'australian capital territory': 'ACT', 'act': 'ACT', 'canberra': 'ACT',
    'northern territory': 'NT', 'nt': 'NT',
};

const CITY_TO_STATE = {};
for (const [state, spec] of Object.entries(STATES)) {
    for (const city of spec.cities) {
        CITY_TO_STATE[city.toLowerCase()] = state;
    }
}
// Also map common aliases
CITY_TO_STATE['central coast'] = 'NSW';

/**
 * Is the request Australia-wide (country level, no specific state/city)?
 */
function isCountryWide(location) {
    const loc = (location || '').toLowerCase();
    if (/australia/.test(loc) && !/\b(nsw|vic|qld|wa|sa|tas|act|nt)\b/.test(loc)) {
        // "Australia" alone, or "Australia, NSW" style
        const states = ['nsw', 'vic', 'qld', 'wa', 'sa', 'tas', 'act', 'nt'];
        const mentioned = states.filter(s => loc.includes(s));
        if (mentioned.length === 0) return true;
    }
    return false;
}

/**
 * Resolve a location string into a list of (state, city) planning units.
 * Australia-wide -> every state + major city. Specific -> that region only.
 */
function expandLocation(location) {
    const loc = (location || '').trim().toLowerCase();
    const units = [];

    if (!loc || /australia/.test(loc)) {
        for (const [state, spec] of Object.entries(STATES)) {
            for (const city of spec.cities) {
                units.push({ state, stateName: spec.name, city, type: city === spec.cities[0] ? 'major' : 'secondary' });
            }
        }
        return units;
    }

    const matchedStates = new Set();
    for (const [alias, state] of Object.entries(STATE_ALIASES)) {
        if (loc.includes(alias)) matchedStates.add(state);
    }
    if (matchedStates.size > 0) {
        for (const state of matchedStates) {
            const spec = STATES[state];
            if (spec) {
                for (const city of spec.cities) {
                    units.push({ state, stateName: spec.name, city, type: city === spec.cities[0] ? 'major' : 'secondary' });
                }
            }
        }
        return units;
    }

    // City-level
    for (const [cityLower, state] of Object.entries(CITY_TO_STATE)) {
        if (loc.includes(cityLower)) {
            const spec = STATES[state];
            units.push({ state, stateName: spec.name, city: cityLower.replace(/\b\w/g, c => c.toUpperCase()), type: 'major' });
            return units;
        }
    }

    // Unknown: keep as a single generic unit.
    units.push({ state: null, stateName: null, city: location.trim(), type: 'generic' });
    return units;
}

function stateCodeOf(text) {
    if (!text) return null;
    const m = text.toUpperCase().match(/\b(NSW|VIC|QLD|WA|SA|TAS|ACT|NT)\b/);
    return m ? m[1] : null;
}

/**
 * Geographic relevance of an address/city against a requested location.
 * Returns { match: 'yes'|'no'|'unknown', state, city, reasons: [] }.
 */
function geoMatch(address, requestedLocation) {
    const reqLoc = (requestedLocation || '').toLowerCase();
    const addrText = (address || '').toLowerCase();
    const reasons = [];

    const reqState = stateCodeOf(requestedLocation);
    const addrState = stateCodeOf(address);

    if (reqLoc.includes('australia') && !reqState) {
        // Country-wide: any Australian address matches; foreign addresses don't.
        if (addrState && AU_STATES.has(addrState)) {
            reasons.push(`address state ${addrState} within Australia`);
            return { match: 'yes', state: addrState, reasons };
        }
        if (/(united states|usa|uk|canada|nz|new zealand|u\.s\.a)/.test(addrText) || /\b[a-z]{2}\s?\d{5}\b/i.test(addrText)) {
            reasons.push('non-Australian address pattern');
            return { match: 'no', state: addrState, reasons };
        }
        if (addrState || /\b(nsw|vic|qld|wa|sa|tas|act|nt)\b/.test(addrText)) {
            reasons.push('address references an Australian state');
            return { match: 'yes', state: addrState, reasons };
        }
        reasons.push('address has no clear country/state marker');
        return { match: 'unknown', state: addrState, reasons };
    }

    if (reqState) {
        if (addrState === reqState) {
            reasons.push(`state ${addrState} matches`);
            return { match: 'yes', state: addrState, reasons };
        }
        if (addrState) {
            reasons.push(`state ${addrState} != requested ${reqState}`);
            return { match: 'no', state: addrState, reasons };
        }
        reasons.push('address state unknown');
        return { match: 'unknown', state: addrState, reasons };
    }

    // City-level
    for (const [cityLower, state] of Object.entries(CITY_TO_STATE)) {
        if (reqLoc.includes(cityLower)) {
            if (addrText.includes(cityLower)) {
                reasons.push(`city ${cityLower} matches`);
                return { match: 'yes', state, reasons };
            }
            if (addrState === state) {
                reasons.push(`address in same state ${state} as requested city`);
                return { match: 'yes', state, reasons };
            }
            if (addrState) {
                reasons.push(`address state ${addrState} != requested ${state}`);
                return { match: 'no', state: addrState, reasons };
            }
            reasons.push('city match unknown');
            return { match: 'unknown', state: addrState, reasons };
        }
    }

    return { match: 'unknown', state: addrState, reasons: ['no geographic signal'] };
}

module.exports = { STATES, STATE_ALIASES, expandLocation, isCountryWide, stateCodeOf, geoMatch };
