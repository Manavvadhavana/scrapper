const fetch = globalThis.fetch;
const fs = require('fs');

async function probeReddit() {
    try {
        const res = await fetch('https://www.reddit.com/r/sydney/search.json?q=dental+clinic+recommendation&sort=top&limit=25&restrict_sr=1', {
            headers: { 'User-Agent': 'Obscura-LeadBot/1.0' }
        });
        const data = await res.json();
        console.log('--- Reddit r/sydney ---');
        if (data.data && data.data.children) {
            data.data.children.slice(0, 8).forEach(p => {
                const post = p.data;
                // Extract any mentioned dental clinic names from title and body
                const text = post.title + ' ' + (post.selftext || '');
                console.log('Title:', post.title.substring(0, 100));
                // Extract business names in quotes or "X Dental" patterns
                const mentioned = text.match(/["'"]([^"'"]{5,50}(?:dental|dentist|clinic|smile|teeth)[^"'"]{0,30})["'"]/gi) || [];
                const patterns = text.match(/\b([A-Z][a-z]+(?:\s+[A-Z][a-z]+){0,3})\s+(?:Dental|Dentist|Smile|Teeth|Orthodontics)\b/g) || [];
                if (mentioned.length || patterns.length) console.log('  Mentioned:', [...mentioned, ...patterns].slice(0, 5));
            });
        }
    } catch(e) { console.log('Reddit error:', e.message); }
}

async function probeGoogleMapsAPI() {
    // Google Maps embed page that returns JSON
    try {
        const location = 'Sydney+NSW+Australia';
        const query = 'dental+clinics';
        const url = `https://maps.googleapis.com/maps/api/place/textsearch/json?query=${query}+in+${location}&key=DEMO`;
        const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' } });
        const html = await res.text();
        console.log('\n--- Google Maps API (no key test) ---');
        console.log(html.substring(0, 300));
    } catch(e) {}
}

async function probeHotfrog() {
    try {
        const res = await fetch('https://www.hotfrog.com.au/search/sydney-nsw/dentists', {
            headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' }
        });
        const html = await res.text();
        console.log('\n--- Hotfrog AU ---');
        console.log('Length:', html.length, 'CF?', html.toLowerCase().includes('cloudflare'));
        if (!html.toLowerCase().includes('cloudflare')) {
            const jldRe = /<script[^>]+type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/gi;
            let jm;
            while ((jm = jldRe.exec(html)) !== null) {
                try {
                    const d = JSON.parse(jm[1]);
                    const items = Array.isArray(d) ? d : [d];
                    for (const item of items) {
                        if (item.name && item['@type']) console.log('Hotfrog JSON-LD:', item.name, '|', item.telephone, '|', item.url);
                    }
                } catch(e) {}
            }
            const names = html.match(/class="[^"]*business-name[^"]*"[^>]*>([^<]{4,60})/g) || [];
            console.log('Business names:', names.slice(0,10).map(n => n.replace(/.*>/, '')));
        }
    } catch(e) { console.log('Hotfrog error:', e.message); }
}

async function probePagesJaune() {
    // hipages is AU-focused contractor directory
    try {
        const res = await fetch('https://hipages.com.au/find/dentist/sydney+nsw', {
            headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' }
        });
        const html = await res.text();
        console.log('\n--- HiPages AU ---');
        console.log('Length:', html.length, 'CF?', html.toLowerCase().includes('cloudflare'));
        const jldRe = /<script[^>]+type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/gi;
        let jm;
        while ((jm = jldRe.exec(html)) !== null) {
            try {
                const d = JSON.parse(jm[1]);
                const items = Array.isArray(d) ? d : [d];
                for (const item of items) {
                    if (item.name && item.telephone) console.log('HiPages JSON-LD:', item.name, '|', item.telephone, '|', item.url);
                }
            } catch(e) {}
        }
    } catch(e) { console.log('HiPages error:', e.message); }
}

async function probeStartLocal() {
    try {
        const res = await fetch('https://www.startlocal.com.au/business/category/dental_services/state/NSW/city/Sydney/results.html', {
            headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' }
        });
        const html = await res.text();
        console.log('\n--- StartLocal AU ---');
        console.log('Length:', html.length, 'CF?', html.toLowerCase().includes('cloudflare'));
        if (!html.toLowerCase().includes('cloudflare')) {
            // StartLocal uses h2 for business names
            const h2re = /<h2[^>]*>([\s\S]*?)<\/h2>/gi;
            let m;
            while((m = h2re.exec(html)) !== null) {
                const t = m[1].replace(/<[^>]+>/g,'').trim();
                if (t.length > 3 && t.length < 80 && !t.toLowerCase().includes('search')) console.log('Name:', t);
            }
            const phones = html.match(/\(0[2-9]\)\s?\d{4}\s?\d{4}|0[2-9]\d{8}/g) || [];
            console.log('Phones:', [...new Set(phones)].slice(0,10));
        }
    } catch(e) { console.log('StartLocal error:', e.message); }
}

async function probeDentistComAuMultipleSuburbs() {
    const suburbs = ['sydney', 'surry-hills', 'newtown', 'parramatta', 'chatswood', 'bondi'];
    console.log('\n--- dentist.com.au multi-suburb ---');
    for (const suburb of suburbs.slice(0,3)) {
        try {
            const res = await fetch(`https://www.dentist.com.au/dentist/nsw/${suburb}`, {
                headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36' }
            });
            const html = await res.text();
            // Extract profile links
            const links = [];
            const re = /href="(https?:\/\/www\.dentist\.com\.au\/dentist-detail\/[^"]+)"/g;
            let m;
            while ((m = re.exec(html)) !== null) links.push(m[1]);
            console.log(`Suburb ${suburb}: ${[...new Set(links)].length} profile links`);

            // Also extract names directly from h2 tags
            const h2re = /<h2[^>]*>([\s\S]*?)<\/h2>/gi;
            while ((m = h2re.exec(html)) !== null) {
                const t = m[1].replace(/<[^>]+>/g,'').replace(/Dentist IN .*/i,'').trim();
                if (t.length > 3 && t.length < 80 && !t.toLowerCase().includes('find') && !t.toLowerCase().includes('dentists found')) {
                    console.log(`  ${suburb}: ${t}`);
                }
            }
        } catch(e) {}
    }
}

probeReddit()
    .then(probeHotfrog)
    .then(probeStartLocal)
    .then(probeDentistComAuMultipleSuburbs)
    .catch(console.error);
