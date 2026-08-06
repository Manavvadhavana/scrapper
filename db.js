const sqlite3 = require('sqlite3').verbose();
const path = require('path');

const DB_PATH = path.join(__dirname, 'obscura_leads.db');
let db = null;

function getDbConnection() {
    if (!db) {
        db = new sqlite3.Database(DB_PATH, (err) => {
            if (err) console.error('Failed to connect to SQLite database:', err.message);
        });
    }
    return db;
}

function initDb() {
    return new Promise((resolve, reject) => {
        const database = getDbConnection();
        database.serialize(() => {
            database.run(`
                CREATE TABLE IF NOT EXISTS leads (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    signature TEXT UNIQUE,
                    business_name TEXT NOT NULL,
                    category TEXT,
                    location TEXT,
                    address TEXT,
                    lead_source TEXT DEFAULT 'Google Maps',
                    google_maps_present INTEGER DEFAULT 1,
                    google_maps_rating TEXT,
                    reviews_count INTEGER,
                    google_maps_url TEXT,
                    has_website INTEGER DEFAULT 0,
                    website_url TEXT,
                    phone TEXT,
                    email TEXT,
                    email_discovery_type TEXT DEFAULT 'UNAVAILABLE',
                    confidence_score REAL DEFAULT 1.0,
                    verification_status TEXT DEFAULT 'VERIFIED',
                    validation_flags TEXT,
                    rejection_reasons TEXT,
                    social_presence TEXT,
                    lead_priority TEXT,
                    opportunity_note TEXT,
                    scraped_at DATETIME DEFAULT CURRENT_TIMESTAMP
                )
            `, (err) => {
                if (err) return reject(err);

                // Add missing columns if upgrading schema
                database.all(`PRAGMA table_info(leads)`, (err, cols) => {
                    if (err) return resolve(true);
                    const colNames = cols.map(c => c.name);

                    const alterQueries = [];
                    if (!colNames.includes('lead_source')) alterQueries.push(`ALTER TABLE leads ADD COLUMN lead_source TEXT DEFAULT 'Google Maps'`);
                    if (!colNames.includes('confidence_score')) alterQueries.push(`ALTER TABLE leads ADD COLUMN confidence_score REAL DEFAULT 1.0`);
                    if (!colNames.includes('verification_status')) alterQueries.push(`ALTER TABLE leads ADD COLUMN verification_status TEXT DEFAULT 'VERIFIED'`);
                    if (!colNames.includes('validation_flags')) alterQueries.push(`ALTER TABLE leads ADD COLUMN validation_flags TEXT`);
                    if (!colNames.includes('rejection_reasons')) alterQueries.push(`ALTER TABLE leads ADD COLUMN rejection_reasons TEXT`);
                    if (!colNames.includes('email_discovery_type')) alterQueries.push(`ALTER TABLE leads ADD COLUMN email_discovery_type TEXT DEFAULT 'UNAVAILABLE'`);
                    if (!colNames.includes('website_status')) alterQueries.push(`ALTER TABLE leads ADD COLUMN website_status TEXT`);
                    if (!colNames.includes('score')) alterQueries.push(`ALTER TABLE leads ADD COLUMN score REAL`);
                    if (!colNames.includes('band')) alterQueries.push(`ALTER TABLE leads ADD COLUMN band TEXT`);
                    if (!colNames.includes('run_id')) alterQueries.push(`ALTER TABLE leads ADD COLUMN run_id TEXT`);
                    if (!colNames.includes('fields_json')) alterQueries.push(`ALTER TABLE leads ADD COLUMN fields_json TEXT`);

                    if (alterQueries.length > 0) {
                        let pending = alterQueries.length;
                        alterQueries.forEach(q => {
                            database.run(q, () => {
                                pending--;
                                if (pending === 0) resolve(true);
                            });
                        });
                    } else {
                        resolve(true);
                    }
                });
            });
        });
    });
}

function insertLeadWithDeduplication(lead) {
    return new Promise((resolve, reject) => {
        const database = getDbConnection();
        
        const rawSig = lead.google_maps_url || `${lead.business_name.toLowerCase().trim()}_${(lead.location || '').toLowerCase().trim()}`;
        const signature = rawSig.replace(/[^a-zA-Z0-9_]/g, '_');

        const socialJson = JSON.stringify(lead.social_presence || {});
        const leadSource = lead.lead_source || 'Google Maps';

        const query = `
            INSERT INTO leads (
                signature, business_name, category, location, address, lead_source,
                google_maps_present, google_maps_rating, reviews_count, google_maps_url,
                has_website, website_url, phone, email, email_discovery_type,
                confidence_score, verification_status, validation_flags, rejection_reasons,
                social_presence, lead_priority, opportunity_note
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `;

        const params = [
            signature,
            lead.business_name,
            lead.category,
            lead.location,
            lead.address,
            leadSource,
            lead.google_maps_present ? 1 : 0,
            lead.google_maps_rating,
            lead.reviews_count,
            lead.google_maps_url,
            lead.has_website ? 1 : 0,
            lead.website_url || null,
            lead.phone || null,
            lead.email || null,
            lead.email_discovery_type || 'UNAVAILABLE',
            lead.confidence_score || 1.0,
            lead.verification_status || 'VERIFIED',
            lead.validation_flags || '[]',
            lead.rejection_reasons || '[]',
            socialJson,
            lead.lead_priority,
            lead.opportunity_note
        ];

        database.run(query, params, function(err) {
            if (err) {
                if (err.message.includes('UNIQUE constraint failed')) {
                    return resolve({ inserted: false, isDuplicate: true, lead });
                }
                return reject(err);
            }
            resolve({ inserted: true, isDuplicate: false, id: this.lastID, lead });
        });
    });
}

function getAllLeads(filters = {}) {
    return new Promise((resolve, reject) => {
        const database = getDbConnection();
        let query = `SELECT * FROM leads WHERE 1=1`;
        const params = [];

        if (filters.search) {
            query += ` AND (business_name LIKE ? OR location LIKE ? OR category LIKE ? OR phone LIKE ? OR lead_source LIKE ?)`;
            const term = `%${filters.search}%`;
            params.push(term, term, term, term, term);
        }

        if (filters.source && filters.source !== 'ALL') {
            query += ` AND lead_source LIKE ?`;
            params.push(`%${filters.source}%`);
        }

        if (filters.status && filters.status !== 'ALL') {
            query += ` AND verification_status LIKE ?`;
            params.push(`%${filters.status}%`);
        }

        if (filters.priority && filters.priority !== 'ALL') {
            query += ` AND lead_priority LIKE ?`;
            params.push(`%${filters.priority}%`);
        }

        query += ` ORDER BY id DESC`;

        if (filters.limit) {
            query += ` LIMIT ?`;
            params.push(parseInt(filters.limit, 10));
        }

        database.all(query, params, (err, rows) => {
            if (err) return reject(err);
            const processed = rows.map(row => ({
                ...row,
                google_maps_present: Boolean(row.google_maps_present),
                has_website: Boolean(row.has_website),
                social_presence: JSON.parse(row.social_presence || '{}')
            }));
            resolve(processed);
        });
    });
}

function getDatabaseStats() {
    return new Promise((resolve, reject) => {
        const database = getDbConnection();
        const statsQuery = `
            SELECT 
                COUNT(*) as total_leads,
                SUM(CASE WHEN verification_status = 'VERIFIED' THEN 1 ELSE 0 END) as verified_leads,
                SUM(CASE WHEN has_website = 0 THEN 1 ELSE 0 END) as high_priority_no_website,
                SUM(CASE WHEN lead_priority LIKE '%MEDIUM%' THEN 1 ELSE 0 END) as medium_priority,
                SUM(CASE WHEN has_website = 1 THEN 1 ELSE 0 END) as with_website,
                SUM(CASE WHEN phone IS NOT NULL AND phone != '' THEN 1 ELSE 0 END) as valid_phone_count,
                COUNT(DISTINCT lead_source) as active_sources
            FROM leads
        `;
        database.get(statsQuery, (err, row) => {
            if (err) return reject(err);
            const total = row.total_leads || 0;
            resolve({
                total_leads: total,
                verified_leads: row.verified_leads || 0,
                high_priority_no_website: row.high_priority_no_website || 0,
                medium_priority: row.medium_priority || 0,
                with_website: row.with_website || 0,
                phone_validity_percent: total > 0 ? Math.round((row.valid_phone_count / total) * 100) : 0,
                website_validity_percent: total > 0 ? Math.round((row.with_website / total) * 100) : 0,
                active_sources: row.active_sources || 0
            });
        });
    });
}

function clearLeadsDatabase() {
    return new Promise((resolve, reject) => {
        const database = getDbConnection();
        database.run(`DELETE FROM leads`, (err) => {
            if (err) return reject(err);
            console.log('[SQLite DB] All leads cleared from database.');
            resolve(true);
        });
    });
}

function ensureRunsTable() {
    return new Promise((resolve, reject) => {
        const database = getDbConnection();
        database.run(`
            CREATE TABLE IF NOT EXISTS runs (
                run_id TEXT PRIMARY KEY,
                category TEXT,
                location TEXT,
                requested INTEGER,
                started_at DATETIME,
                finished_at DATETIME,
                duration_seconds REAL,
                stop_reason TEXT,
                counts_json TEXT,
                report_json TEXT
            )
        `, (err) => (err ? reject(err) : resolve(true)));
    });
}

function saveRun(run) {
    return ensureRunsTable().then(() => new Promise((resolve, reject) => {
        const database = getDbConnection();
        database.run(`
            INSERT OR REPLACE INTO runs (
                run_id, category, location, requested, started_at, finished_at,
                duration_seconds, stop_reason, counts_json, report_json
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `, [
            run.run_id, run.category, run.location, run.requested,
            run.started_at, run.finished_at, run.duration_seconds,
            run.stop_reason, JSON.stringify(run.counts || {}), JSON.stringify(run.report || {})
        ], (err) => (err ? reject(err) : resolve(true)));
    }));
}

function getRuns() {
    return ensureRunsTable().then(() => new Promise((resolve, reject) => {
        const database = getDbConnection();
        database.all(`SELECT run_id, category, location, requested, started_at, finished_at, duration_seconds, stop_reason FROM runs ORDER BY started_at DESC LIMIT 100`, (err, rows) => {
            if (err) return reject(err);
            resolve(rows.map(r => ({ ...r, counts: r.counts ? JSON.parse(r.counts) : {} })));
        });
    }));
}

const TIER_STATUS = { clean: 'VERIFIED', review: 'NEEDS_REVIEW', rejected: 'REJECTED' };

function insertEnrichedLead(rec, runId, runContext = {}) {
    return new Promise((resolve, reject) => {
        const database = getDbConnection();
        const c = rec.candidate || {};
        const e = rec.enriched || {};
        const fields = e.fields || {};
        const signature = (c.listing_url || `${c.business_name}_${c.address || ''}`).toLowerCase().replace(/[^a-zA-Z0-9]/g, '_');

        const websiteUrl = fields.website ? fields.website.value : null;
        const hasWebsite = websiteUrl ? 1 : 0;
        const tier = rec.tier || 'rejected';
        const status = TIER_STATUS[tier] || 'REJECTED';
        const scoreTotal = rec.score ? rec.score.total : null;

        const query = `
            INSERT OR REPLACE INTO leads (
                signature, business_name, category, location, address, lead_source,
                google_maps_present, google_maps_rating, reviews_count, google_maps_url,
                has_website, website_url, phone, email, confidence_score, verification_status,
                validation_flags, rejection_reasons, social_presence, lead_priority,
                website_status, score, band, run_id, fields_json, scraped_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
        `;
        database.run(query, [
            signature,
            c.business_name,
            rec.requested_category || runContext.category || null,
            rec.requested_location || runContext.location || null,
            fields.address ? fields.address.value : c.address,
            c.source_platform,
            c.source_platform === 'Google Maps' ? 1 : 0,
            c.rating || null,
            c.reviews_count || null,
            c.google_maps_url || null,
            hasWebsite,
            websiteUrl,
            fields.phone ? fields.phone.value : c.phone,
            fields.email ? fields.email.value : null,
            scoreTotal != null ? Math.round((scoreTotal / 100) * 1000) / 1000 : null,
            status,
            JSON.stringify(rec.verification || {}),
            tier === 'rejected' ? rec.reason : null,
            JSON.stringify({
                facebook: fields.facebook ? fields.facebook.value : null,
                instagram: fields.instagram ? fields.instagram.value : null,
                linkedin: fields.linkedin ? fields.linkedin.value : null,
            }),
            hasWebsite ? 'MEDIUM' : 'HIGH',
            e.website_status,
            scoreTotal,
            rec.score ? rec.score.band : null,
            runId,
            JSON.stringify(fields),
        ], (err) => (err ? reject(err) : resolve({ inserted: true, id: this.lastID })));
    });
}

module.exports = {
    initDb,
    insertLeadWithDeduplication,
    getAllLeads,
    getDatabaseStats,
    clearLeadsDatabase,
    saveRun,
    getRuns,
    insertEnrichedLead,
};
