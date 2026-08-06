'use strict';

/**
 * Source registry. Each adapter follows:
 *   { name, type, crawl({ regions, queries, ctx }) -> { candidates, cells } }
 *
 * ctx is provided by the Exploration planner (see explorer.js).
 */

const dentistComAu = require('./dentist_com_au');
const duckduckgo = require('./duckduckgo');
const reddit = require('./reddit');
const googleMaps = require('./google_maps');
const yellowpagesAu = require('./yellowpages_au');
const { makeDirectoryAdapter } = require('./directory_crawler');

const STATE = { NSW: 'nsw', VIC: 'vic', QLD: 'qld', WA: 'wa', SA: 'sa', TAS: 'tas', ACT: 'act', NT: 'nt' };

function citySlug(city) {
    return (city || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

const extraDirectoryAdapters = [
    makeDirectoryAdapter({
        name: 'Whitecoat',
        key: 'whitecoat',
        urlFor: (region, query) => {
            const state = STATE[region.state];
            if (!state) return null;
            return `https://www.whitecoat.com.au/find-dentist/state-${state}`;
        },
    }),
    makeDirectoryAdapter({
        name: 'Healthshare',
        key: 'healthshare',
        urlFor: (region, query) => {
            if (!region.state) return null;
            return `https://www.healthshare.com.au/${region.state.toLowerCase()}/find/dentist`;
        },
    }),
    makeDirectoryAdapter({
        name: 'Hotfrog',
        key: 'hotfrog',
        urlFor: (region, query) => {
            const city = citySlug(region.city);
            const state = STATE[region.state];
            if (!city || !state) return null;
            return `https://www.hotfrog.com.au/search/${city}-${state}/dentists`;
        },
    }),
    makeDirectoryAdapter({
        name: 'Truelocal',
        key: 'truelocal',
        urlFor: (region, query) => {
            const city = citySlug(region.city);
            if (!city) return null;
            return `https://www.truelocal.com.au/${region.state ? region.state.toLowerCase() : 'nsw'}/${city}/dentists`;
        },
    }),
];

function allSources() {
    return [dentistComAu, yellowpagesAu, duckduckgo, reddit, googleMaps, ...extraDirectoryAdapters];
}

function sourceNames() {
    return allSources().map(s => s.name);
}

function getSources(keys) {
    const wanted = new Set((keys || []).filter(Boolean));
    if (wanted.size === 0) return allSources();
    return allSources().filter(s => s.key && wanted.has(s.key));
}

function sourceList() {
    return allSources().map(s => ({ key: s.key, name: s.name, type: s.type }));
}

module.exports = { allSources, getSources, sourceList, sourceNames };
