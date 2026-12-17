const app = require('./app');
require('dotenv').config();

const PORT = process.env.PORT || 3000;

app.listen(PORT, () => {
    process.stdout.write(JSON.stringify({
        time: new Date().toISOString(),
        level: 'info',
        service: 'product-service',
        msg: 'service listening',
        port: Number(PORT),
    }) + '\n');
});