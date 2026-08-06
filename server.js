const express = require('express');
const path = require('path');
const fs = require('fs');
const { config } = require('./config');
const { initDb, getAllLeads, getDatabaseStats, clearLeadsDatabase, getRuns } = require('./db');
const { scrapeLeads } = require('./obscura_lead_finder');
const { sourceList } = require('./sources/index');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

let activeJob = {
    running: false,
    progress: 0,
    current: 0,
    total: 0,
    inserted: 0,
    duplicates: 0,
    logs: []
};

let sseClients = [];

function broadcastSse(data) {
    activeJob.logs.push(data);
    if (activeJob.logs.length > 200) activeJob.logs.shift();

    sseClients.forEach(res => {
        res.write(`data: ${JSON.stringify(data)}\n\n`);
    });
}

initDb().then(() => {
    console.log('[Server] SQLite database initialized with zero-synthetic validation schema.');
}).catch(err => {
    console.error('[Server] Database initialization error:', err);
});

app.get('/api/scrape/events', (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders();

    res.write(`data: ${JSON.stringify({ type: 'init', activeJob })}\n\n`);
    sseClients.push(res);

    req.on('close', () => {
        sseClients = sseClients.filter(client => client !== res);
    });
});

app.post('/api/scrape/start', async (req, res) => {
    if (activeJob.running) {
        return res.status(400).json({ error: 'A lead scraping job is already running.' });
    }

    const { category, location, maxLeads, source, stealthMode } = req.body;
    const locations = Array.isArray(req.body.locations) && req.body.locations.length > 0
        ? req.body.locations.map(l => String(l).trim()).filter(Boolean)
        : String(location || '').split(',').map(s => s.trim()).filter(Boolean);

    if (!category || locations.length === 0) {
        return res.status(400).json({ error: 'Category and location are required.' });
    }

    const limit = Math.min(Math.max(parseInt(maxLeads || 50, 10), 1), 1000);
    const sourceTarget = source || 'all';

    activeJob = {
        running: true,
        progress: 0,
        current: 0,
        total: limit,
        inserted: 0,
        duplicates: 0,
        logs: []
    };

    broadcastSse({
        type: 'start',
        category,
        location: locations.join(' | '),
        source: sourceTarget,
        total: limit,
        message: `[Zero-Synthetic Job] Extracting real leads for "${category}" in "${locations.join(' | ')}"...`
    });

    res.json({ message: 'Scraping job started', job: activeJob });

    try {
        await scrapeLeads({
            category,
            locations,
            maxLeads: limit,
            source: sourceTarget,
            stealthMode
        }, (update) => {
            if (update.type === 'progress' || update.type === 'persist') {
                activeJob.current = update.current;
                activeJob.total = update.total;
                activeJob.progress = update.percent;
                activeJob.inserted = update.inserted;
                activeJob.duplicates = update.duplicates;
            }
            broadcastSse(update);
        });
    } catch (err) {
        broadcastSse({
            type: 'error',
            message: `Scraping error: ${err.message}`
        });
    } finally {
        activeJob.running = false;
    }
});

app.get('/api/sources', (req, res) => {
    res.json(sourceList());
});

app.get('/api/stats', async (req, res) => {
    try {
        const stats = await getDatabaseStats();
        res.json({ ...stats, activeJobRunning: activeJob.running });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// Clean Leads Endpoint
app.get('/api/leads/clean', async (req, res) => {
    try {
        const { search, priority, source, limit } = req.query;
        const leads = await getAllLeads({ search, status: 'VERIFIED', priority, source, limit });
        res.json(leads);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// All Leads Endpoint
app.get('/api/leads', async (req, res) => {
    try {
        const { search, priority, source, status, limit } = req.query;
        const leads = await getAllLeads({ search, priority, source, status, limit });
        res.json(leads);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// Export Clean CSV
app.get('/api/export/clean/csv', (req, res) => {
    const filePath = path.join(__dirname, config.output.cleanCsv);
    if (fs.existsSync(filePath)) {
        res.download(filePath, config.output.cleanCsv);
    } else {
        res.status(404).json({ error: 'Clean CSV export not found. Run a lead discovery job first.' });
    }
});

// Export Review CSV
app.get('/api/export/review/csv', (req, res) => {
    const filePath = path.join(__dirname, config.output.reviewCsv);
    if (fs.existsSync(filePath)) {
        res.download(filePath, config.output.reviewCsv);
    } else {
        res.status(404).json({ error: 'Review CSV export not found.' });
    }
});

// Export Rejected CSV
app.get('/api/export/rejected/csv', (req, res) => {
    const filePath = path.join(__dirname, config.output.rejectedCsv);
    if (fs.existsSync(filePath)) {
        res.download(filePath, config.output.rejectedCsv);
    } else {
        res.status(404).json({ error: 'Rejected CSV export not found.' });
    }
});

// Export Collection Report
app.get('/api/export/report', (req, res) => {
    const filePath = path.join(__dirname, config.output.reportJson);
    if (fs.existsSync(filePath)) {
        res.download(filePath, config.output.reportJson);
    } else {
        res.status(404).json({ error: 'Collection report not found.' });
    }
});

// Runs history
app.get('/api/runs', async (req, res) => {
    try {
        const runs = await getRuns();
        res.json(runs);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.post('/api/leads/clear', async (req, res) => {
    try {
        await clearLeadsDatabase();
        res.json({ message: 'Database successfully cleared.' });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.listen(PORT, () => {
    console.log(`=========================================================`);
    console.log(`   OBSCURA AUDITED LEAD ENGINE & WEB UI IS NOW RUNNING   `);
    console.log(`   URL: http://localhost:${PORT}                        `);
    console.log(`=========================================================`);
});
