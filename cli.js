'use strict';

const { runPipeline } = require('./pipeline');
const { runBatch } = require('./batch');

function parseArgs(argv) {
    const args = {};
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        const eq = a.indexOf('=');
        if (eq > 0) {
            args[a.slice(0, eq)] = a.slice(eq + 1);
            continue;
        }
        if (a.startsWith('--')) {
            const key = a.slice(2);
            const next = argv[i + 1];
            if (next && !next.startsWith('--')) {
                args[key] = next;
                i++;
            } else {
                args[key] = 'true';
            }
        }
    }
    return args;
}

function bool(v) {
    if (v == null || v === 'false' || v === '0') return false;
    return true;
}

function main() {
    const args = parseArgs(process.argv.slice(2));
    const locations = args.locations
        ? args.locations.split(',').map(s => s.trim()).filter(Boolean)
        : null;
    const category = args.category || 'Dental Clinics';
    const location = args.location || 'Australia';
    const max = parseInt(args.max || 200, 10);

    const opts = {
        fetcherMode: args['fetcher-mode'],
        proxy: args.proxy,
        stealth: args.stealth ? bool(args.stealth) : undefined,
        recordFixtures: bool(args.record),
        replayFixtures: bool(args.replay),
        fixtureDir: args['fixture-dir'],
        runId: args['run-id'],
        sources: args.source ? args.source.split(',').map(s => s.trim()).filter(Boolean) : undefined,
        onLog: (u) => {
            if (u.type === 'log') console.log(u.message);
            else if (u.type === 'progress' || u.type === 'persist') process.stdout.write(`\r${u.message}  `);
        },
    };

    const label = locations && locations.length > 1 ? locations.join(', ') : location;
    const run = locations && locations.length > 1 ? runBatch : runPipeline;
    const request = locations && locations.length > 1
        ? { category, locations, max }
        : { category, location, max };

    console.log('==========================================================');
    console.log(`Obscura Lead Pipeline | ${category} | ${label} | max ${max}${opts.sources ? ` | source ${opts.sources.join(',')}` : ''}`);
    console.log('==========================================================');

    run(request, opts).then((pipeline) => {
        process.stdout.write('\r' + ' '.repeat(80) + '\r');
        console.log('');
        console.log(`Discovery: ${pipeline.rawCandidates.length} raw candidates (${pipeline.exploration.totalFetches} fetches, stop: ${pipeline.exploration.stopReason})`);
        console.log(`Dedup: ${pipeline.dedupBefore} -> ${pipeline.records.length} (${pipeline.duplicatesRemoved} removed, ${pipeline.branchGroups.length} branch groups)`);
        console.log(`Tiers: ${pipeline.exportResult.counts.clean} clean | ${pipeline.exportResult.counts.review} review | ${pipeline.exportResult.counts.rejected} rejected`);
        const statusDist = {};
        for (const r of pipeline.records) {
            const s = r.enriched.website_status || 'UNKNOWN';
            statusDist[s] = (statusDist[s] || 0) + 1;
        }
        console.log(`Website status: ${JSON.stringify(statusDist)}`);
        if (pipeline.anomalies.suspicious) {
            console.log('ANOMALIES:');
            pipeline.anomalies.anomalies.forEach(a => console.log(`  - ${a}`));
        }
        console.log(`Report: ${pipeline.exportResult.files.reportJson} | ${pipeline.exportResult.files.cleanCsv}`);
        process.exit(pipeline.anomalies.suspicious ? 2 : 0);
    }).catch((err) => {
        console.error('Pipeline failed:', err);
        process.exit(1);
    });
}

if (require.main === module) main();
module.exports = { main, parseArgs };
