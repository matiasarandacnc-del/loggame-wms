"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = __importDefault(require("express"));
const cors_1 = __importDefault(require("cors"));
const cookie_parser_1 = __importDefault(require("cookie-parser"));
const path_1 = __importDefault(require("path"));
const index_js_1 = require("./db/index.js");
const auth_routes_js_1 = __importDefault(require("./modules/auth.routes.js"));
const orders_routes_js_1 = __importDefault(require("./modules/orders.routes.js"));
const superadmin_routes_js_1 = __importDefault(require("./modules/superadmin.routes.js"));
const suppliers_routes_js_1 = __importDefault(require("./modules/suppliers.routes.js"));
const wms_routes_js_1 = __importDefault(require("./modules/wms.routes.js"));
const sap_routes_js_1 = __importDefault(require("./modules/sap.routes.js"));
const telemetry_routes_js_1 = __importDefault(require("./modules/telemetry.routes.js"));
const products_routes_js_1 = __importDefault(require("./modules/products.routes.js"));
const gamification_routes_js_1 = __importDefault(require("./modules/gamification.routes.js"));
const replenishment_agent_js_1 = __importDefault(require("./modules/replenishment.agent.js"));
const monitor_routes_js_1 = __importDefault(require("./modules/monitor.routes.js"));
const gate_routes_js_1 = __importDefault(require("./modules/gate.routes.js"));
const https_1 = __importDefault(require("https"));
const selfsigned_1 = __importDefault(require("selfsigned"));
const fs_1 = __importDefault(require("fs"));
const currentDir = typeof __dirname !== 'undefined' ? __dirname : process.cwd();
const app = (0, express_1.default)();
const PORT = process.env.PORT || 3000;
// Middlewares globales
app.use((0, cors_1.default)({ origin: true, credentials: true }));
app.use(express_1.default.json({ limit: '50mb' }));
app.use(express_1.default.urlencoded({ limit: '50mb', extended: true }));
app.use((0, cookie_parser_1.default)());
// Request logger para monitoreo de operaciones y login en vivo
app.use((req, res, next) => {
    const start = Date.now();
    res.on('finish', () => {
        const url = req.originalUrl || req.url;
        if (url.startsWith('/api')) {
            console.log(`[HTTP] ${req.method} ${url} -> ${res.statusCode} (${Date.now() - start}ms)`);
        }
    });
    next();
});
// Resolver directorio publico para desarrollo y produccion
const publicCandidates = [
    path_1.default.join(currentDir, 'public'),
    path_1.default.join(currentDir, '..', 'src', 'public'),
    path_1.default.join(process.cwd(), 'src', 'public'),
    path_1.default.join(process.cwd(), 'dist', 'public')
];
const publicDir = publicCandidates.find(p => fs_1.default.existsSync(p)) || path_1.default.join(currentDir, 'public');
// Servir frontend web estático
app.use(express_1.default.static(publicDir, {
    etag: false,
    maxAge: 0,
    setHeaders: (res) => {
        res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
        res.setHeader('Pragma', 'no-cache');
        res.setHeader('Expires', '0');
    }
}));
// Rutas de API
app.use('/api/auth', auth_routes_js_1.default);
app.use('/api/orders', orders_routes_js_1.default);
app.use('/api/superadmin', superadmin_routes_js_1.default);
app.use('/api/suppliers', suppliers_routes_js_1.default);
app.use('/api/wms', wms_routes_js_1.default);
app.use('/api/wm', sap_routes_js_1.default);
app.use('/api/sap', sap_routes_js_1.default);
app.use('/api/telemetry', telemetry_routes_js_1.default);
app.use('/api/products', products_routes_js_1.default);
app.use('/api/gamification', gamification_routes_js_1.default);
app.use('/api/replenishment', replenishment_agent_js_1.default);
app.use('/api/monitor', monitor_routes_js_1.default);
app.use('/api/gate', gate_routes_js_1.default);
// Healthcheck
app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok', timestamp: new Date().toISOString() });
});
// Inicializar BD y Servidor
async function startServer() {
    try {
        await (0, index_js_1.initDatabase)();
        app.listen(PORT, () => {
            console.log(`=======================================================`);
            console.log(`🚀 Servidor WMS Multi-Tenant iniciado en http://localhost:${PORT}`);
            console.log(`📱 En tu celular (HTTP): http://192.168.0.4:${PORT}`);
            console.log(`=======================================================`);
        });
        // Servidor HTTPS para activar la cámara en celulares (Android / Firefox / Chrome)
        try {
            const attrs = [{ name: 'commonName', value: '192.168.0.4' }, { name: 'organizationName', value: 'LogGame WMS' }];
            const pems = await selfsigned_1.default.generate(attrs, { days: 365, keySize: 2048 });
            const HTTPS_PORT = 3443;
            https_1.default.createServer({ key: pems.private, cert: pems.cert }, app).listen(HTTPS_PORT, () => {
                console.log(`🔒 Servidor HTTPS (Cámara Móvil Activa): https://192.168.0.4:${HTTPS_PORT}`);
                console.log(`=======================================================`);
            });
        }
        catch (httpsErr) {
            console.warn('⚠️ No se pudo iniciar el listener HTTPS secundario:', httpsErr);
        }
    }
    catch (error) {
        console.error('❌ Error fatal al iniciar el servidor:', error);
        process.exit(1);
    }
}
startServer();
