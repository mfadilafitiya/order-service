const express = require('express');
const cors = require('cors');
const { randomUUID } = require('node:crypto');
const productRoutes = require('./routes/productRoutes');

const app = express();
const VALID_ID = /^[A-Za-z0-9._-]{8,64}$/;
const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };
const minLevel = LEVELS[process.env.LOG_LEVEL ?? 'info'] ?? 20;

function writeLog(level, msg, fields = {}) {
    if ((LEVELS[level] ?? 20) < minLevel) return;
    process.stdout.write(JSON.stringify({
        time: new Date().toISOString(),
        level,
        service: 'product-service',
        msg,
        ...fields,
    }) + '\n');
}

app.use(cors());
app.use((req, res, next) => {
    const incoming = req.get('x-request-id');
    const requestId = incoming && VALID_ID.test(incoming) ? incoming : randomUUID();
    req.id = requestId;
    res.setHeader('X-Request-Id', requestId);

    const start = process.hrtime.bigint();
    res.on('finish', () => {
        const ms = Number(process.hrtime.bigint() - start) / 1e6;
        const level = (req.path === '/health' || req.path === '/healt')
            ? 'debug'
            : res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warn' : 'info';
        writeLog(level, 'request', {
            requestId,
            method: req.method,
            path: req.originalUrl.split('?')[0],
            status: res.statusCode,
            ms: Number(ms.toFixed(1)),
        });
    });
    next();
});
app.use(express.json({ limit: '3mb' }));

function healthHandler(req, res) {
    res.json({
        status: "ok",
        service: "product-service",
    });
}

// endpoint for healthcheck
app.get('/health', healthHandler);
app.get('/healt', healthHandler);

app.use('/products', productRoutes);

// unknow path
app.use((req, res) => {
    res.status(404).json({
        message: "Endpoint tidak dikenal",
    });
});

module.exports = app;