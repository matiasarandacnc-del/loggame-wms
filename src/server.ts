import express from 'express';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import path from 'path';
import { initDatabase } from './db/index.js';
import authRoutes from './modules/auth.routes.js';
import ordersRoutes from './modules/orders.routes.js';
import superadminRoutes from './modules/superadmin.routes.js';
import suppliersRoutes from './modules/suppliers.routes.js';
import wmsRoutes from './modules/wms.routes.js';
import sapRoutes from './modules/sap.routes.js';
import telemetryRoutes from './modules/telemetry.routes.js';
import productsRoutes from './modules/products.routes.js';
import gamificationRoutes from './modules/gamification.routes.js';
import replenishmentRoutes from './modules/replenishment.agent.js';
import monitorRoutes from './modules/monitor.routes.js';
import gateRoutes from './modules/gate.routes.js';
import https from 'https';
import selfsigned from 'selfsigned';
import fs from 'fs';

const currentDir = typeof __dirname !== 'undefined' ? __dirname : process.cwd();

const app = express();
const PORT = process.env.PORT || 3000;

// Middlewares globales
app.use(cors({ origin: true, credentials: true }));
app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ limit: '50mb', extended: true }));
app.use(cookieParser());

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
  path.join(currentDir, 'public'),
  path.join(currentDir, '..', 'src', 'public'),
  path.join(process.cwd(), 'src', 'public'),
  path.join(process.cwd(), 'dist', 'public')
];
const publicDir = publicCandidates.find(p => fs.existsSync(p)) || path.join(currentDir, 'public');

// Servir frontend web estático
app.use(express.static(publicDir, {
  etag: false,
  maxAge: 0,
  setHeaders: (res) => {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
  }
}));

// Rutas de API
app.use('/api/auth', authRoutes);
app.use('/api/orders', ordersRoutes);
app.use('/api/superadmin', superadminRoutes);
app.use('/api/suppliers', suppliersRoutes);
app.use('/api/wms', wmsRoutes);
app.use('/api/wm', sapRoutes);
app.use('/api/sap', sapRoutes);
app.use('/api/telemetry', telemetryRoutes);
app.use('/api/products', productsRoutes);
app.use('/api/gamification', gamificationRoutes);
app.use('/api/replenishment', replenishmentRoutes);
app.use('/api/monitor', monitorRoutes);
app.use('/api/gate', gateRoutes);

// Healthcheck
app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// Inicializar BD y Servidor
async function startServer() {
  try {
    await initDatabase();
    app.listen(PORT, () => {
      console.log(`=======================================================`);
      console.log(`🚀 Servidor WMS Multi-Tenant iniciado en http://localhost:${PORT}`);
      console.log(`📱 En tu celular (HTTP): http://192.168.0.4:${PORT}`);
      console.log(`=======================================================`);
    });

    // Servidor HTTPS para activar la cámara en celulares (Android / Firefox / Chrome)
    try {
      const attrs = [{ name: 'commonName', value: '192.168.0.4' }, { name: 'organizationName', value: 'LogGame WMS' }];
      const pems = await (selfsigned as any).generate(attrs, { days: 365, keySize: 2048 });
      const HTTPS_PORT = 3443;
      https.createServer({ key: pems.private, cert: pems.cert }, app).listen(HTTPS_PORT, () => {
        console.log(`🔒 Servidor HTTPS (Cámara Móvil Activa): https://192.168.0.4:${HTTPS_PORT}`);
        console.log(`=======================================================`);
      });
    } catch (httpsErr) {
      console.warn('⚠️ No se pudo iniciar el listener HTTPS secundario:', httpsErr);
    }
  } catch (error) {
    console.error('❌ Error fatal al iniciar el servidor:', error);
    process.exit(1);
  }
}

startServer();
