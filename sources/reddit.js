'use strict';

/**
 * Reddit community mentions — weak discovery source.
 * Extracts business names from recommendation threads per city subreddit.
 * Failure is acceptable and recorded; this adapter never invents names.
 */

const CITY_SUBREDDITS = {
    sydney: 'sydney', melbourne: 'melbourne', brisbane: 'brisbane',
    perth: 'perth', adelaide: 'adelaide', hobart: 'tasmania',
    canberra: 'canberra', darwin: 'darwin', 'gold coast': 'goldcoast',
    newcastle: 'newcastle', geelong: 'geelong', wollongong: 'wollongong',
};

const MENTION_RE = /\b([A-Z][a-zA-Z&']{2,30}(?:\s+[A-Z][a-zA-Z&']{1,30}){0,3})\s+(?:Dental|Dentist|Orthodontics|Dental Clinic|Dental Practice|Dental Care|Dental Surgery|Dental Centre)\b/g;

function subredditFor(region) {
    if (!region || !region.city) return 'australia';
    const c = region.city.toLowerCase();
    return CITY_SUBREDDITS[c] || 'australia';
}

async function crawl({ regions, queries, ctx }) {
    const candidates = [];
    const seenSubreddits = new Set();

    for (const region of regions.slice(0, 8)) {
        if (ctx.shouldStop()) break;
        const sub = subredditFor(region);
        if (seenSubreddits.has(sub)) continue;
        seenSubreddits.add(sub);

        const term = queries.slice(0, 3).map(q => q.toLowerCase().replace(/\s+/g, '+')).join('+');
        for (const q of [term, 'best+dentist', 'dentist+recommendation']) {
            if (ctx.shouldStop()) break;
            const url = `https://old.reddit.com/r/${sub}/search.json?q=${q}&sort=top&limit=20&restrict_sr=1&type=link`;
            ctx.registerCell(region, q, 0, {});
            const resp = await ctx.fetch(url, { json: true });
            if (!resp.ok || !resp.body) {
                ctx.registerCell(region, q, 0, { count: 0, error: resp.error || 'no json' });
                continue;
            }
            let data;
            try { data = JSON.parse(resp.body); } catch {
                ctx.registerCell(region, q, 0, { count: 0, error: 'invalid json' });
                continue;
            }
            const posts = data?.data?.children || [];
            let count = 0;
            for (const post of posts.slice(0, 10)) {
                const text = `${post.data.title || ''}\n${post.data.selftext || ''}`;
                let m;
                while ((m = MENTION_RE.exec(text)) !== null) {
                    const name = m[0].trim();
                    const cand = {
                        business_name: name,
                        source_platform: 'Reddit Community',
                        source_url: `https://old.reddit.com${post.data.permalink || ''}`,
                        listing_url: `https://old.reddit.com${post.data.permalink || ''}`,
                        address: `${region.city}, ${region.state || 'Australia'}`,
                        city: region.city,
                        state: region.state,
                        phone: null,
                        email: null,
                        website_url: null,
                        socials: {},
                        weak_source: true,
                    };
                    if (ctx.pushCandidate(cand)) count++;
                }
            }
            ctx.registerCell(region, q, 0, { count });
        }
    }
    return { candidates, cells: [] };
}

module.exports = { name: 'Reddit Community', type: 'community', key: 'reddit', crawl };
