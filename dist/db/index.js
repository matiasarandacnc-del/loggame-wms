"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.db = void 0;
exports.withTransaction = withTransaction;
exports.initDatabase = initDatabase;
const pglite_1 = require("@electric-sql/pglite");
const pg_1 = __importDefault(require("pg"));
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
const bcryptjs_1 = __importDefault(require("bcryptjs"));
const { Pool } = pg_1.default;
const DB_PATH = path_1.default.resolve(process.cwd(), 'data', 'pgdata');
const DATABASE_URL = process.env.DATABASE_URL;
let pgliteInstance = null;
let pgPoolInstance = null;
if (DATABASE_URL) {
    const needsSsl = process.env.DATABASE_SSL === 'true' ||
        DATABASE_URL.includes('sslmode=require') ||
        DATABASE_URL.includes('neon.tech') ||
        DATABASE_URL.includes('supabase');
    console.log(`🔌 Conectando a PostgreSQL mediante DATABASE_URL (SSL: ${needsSsl ? 'ON' : 'OFF'})...`);
    pgPoolInstance = new Pool({
        connectionString: DATABASE_URL,
        ssl: needsSsl ? { rejectUnauthorized: false } : undefined,
        connectionTimeoutMillis: 15000,
        idleTimeoutMillis: 30000,
        max: 10
    });
}
else {
    // Asegurar directorio de datos para PGlite
    if (!fs_1.default.existsSync(DB_PATH)) {
        fs_1.default.mkdirSync(DB_PATH, { recursive: true });
    }
    // Limpiar postmaster.pid huérfano si el proceso previo terminó abruptamente
    const pidPath = path_1.default.join(DB_PATH, 'postmaster.pid');
    if (fs_1.default.existsSync(pidPath)) {
        try {
            fs_1.default.unlinkSync(pidPath);
            console.log('🧹 Limpieza de postmaster.pid huérfano completada.');
        }
        catch (e) {
            console.warn('Advertencia al remover postmaster.pid:', e);
        }
    }
    pgliteInstance = new pglite_1.PGlite(DB_PATH, {
        relaxedDurability: true
    });
}
// Interfaz unificada de Base de Datos
exports.db = {
    async query(sql, params = []) {
        if (pgPoolInstance) {
            const res = await pgPoolInstance.query(sql, params);
            return { rows: res.rows };
        }
        else {
            const res = await pgliteInstance.query(sql, params);
            return { rows: res.rows };
        }
    },
    async exec(sql) {
        if (pgPoolInstance) {
            return await pgPoolInstance.query(sql);
        }
        else {
            return await pgliteInstance.exec(sql);
        }
    }
};
// Helper para transacciones atómicas seguras (BEGIN ... COMMIT / ROLLBACK)
async function withTransaction(callback) {
    if (pgPoolInstance) {
        const client = await pgPoolInstance.connect();
        try {
            await client.query('BEGIN');
            const txClient = {
                query: (sql, params = []) => client.query(sql, params),
                exec: (sql) => client.query(sql)
            };
            const result = await callback(txClient);
            await client.query('COMMIT');
            return result;
        }
        catch (error) {
            await client.query('ROLLBACK');
            throw error;
        }
        finally {
            client.release();
        }
    }
    else {
        // PGlite cliente local
        await pgliteInstance.query('BEGIN');
        try {
            const result = await callback(exports.db);
            await pgliteInstance.query('COMMIT');
            return result;
        }
        catch (error) {
            await pgliteInstance.query('ROLLBACK');
            throw error;
        }
    }
}
async function initDatabase() {
    console.log('🔄 Inicializando base de datos PostgreSQL local...');
    const schemaCandidates = [
        path_1.default.resolve(__dirname, 'schema.sql'),
        path_1.default.resolve(__dirname, '..', '..', 'src', 'db', 'schema.sql'),
        path_1.default.resolve(process.cwd(), 'src', 'db', 'schema.sql'),
        path_1.default.resolve(process.cwd(), 'dist', 'db', 'schema.sql')
    ];
    const schemaPath = schemaCandidates.find(p => fs_1.default.existsSync(p)) || path_1.default.resolve(__dirname, 'schema.sql');
    const schemaSql = fs_1.default.readFileSync(schemaPath, 'utf8');
    await exports.db.exec(schemaSql);
    // Migraciones automáticas incrementales
    await exports.db.exec(`
    ALTER TABLE users ADD COLUMN IF NOT EXISTS email VARCHAR(255);
    ALTER TABLE users ADD COLUMN IF NOT EXISTS last_activity_at TIMESTAMP WITH TIME ZONE;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS allowed_transactions TEXT[] DEFAULT ARRAY['LS02N','LS24','LS26','LT01','LT03','LT12','MIGO','MMBE','MB51','VL06O'];
    UPDATE users SET allowed_transactions = ARRAY['LS02N','LS24','LS26','LT01','LT03','LT12','MIGO','MMBE','MB51','VL06O'] WHERE allowed_transactions IS NULL;
    ALTER TABLE work_orders ADD COLUMN IF NOT EXISTS parent_order_id UUID REFERENCES work_orders(id) ON DELETE SET NULL;
    ALTER TABLE work_orders ADD COLUMN IF NOT EXISTS started_at TIMESTAMP WITH TIME ZONE;
    ALTER TABLE work_orders ADD COLUMN IF NOT EXISTS duration_seconds INT;
    ALTER TABLE work_orders ADD COLUMN IF NOT EXISTS total_items_count NUMERIC(12,2) DEFAULT 0;
    ALTER TABLE work_orders ADD COLUMN IF NOT EXISTS distinct_locations_count INT DEFAULT 0;
    ALTER TABLE work_orders ADD COLUMN IF NOT EXISTS packages_count INT DEFAULT 1;
    ALTER TABLE work_orders ADD COLUMN IF NOT EXISTS dispatch_remito_number VARCHAR(100);
    ALTER TABLE work_orders ADD COLUMN IF NOT EXISTS dispatched_at TIMESTAMP WITH TIME ZONE;
    ALTER TABLE work_orders ADD COLUMN IF NOT EXISTS dispatched_by_user_id UUID REFERENCES users(id);

    CREATE TABLE IF NOT EXISTS handling_units (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      tenant_id UUID REFERENCES tenants(id) ON DELETE CASCADE,
      work_order_id UUID REFERENCES work_orders(id) ON DELETE CASCADE,
      hu_code VARCHAR(100) NOT NULL,
      sequence_number INT NOT NULL DEFAULT 1,
      status VARCHAR(50) DEFAULT 'OPEN',
      notes TEXT,
      created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
      closed_at TIMESTAMP WITH TIME ZONE
    );

    CREATE TABLE IF NOT EXISTS dispatch_remitos (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      tenant_id UUID REFERENCES tenants(id) ON DELETE CASCADE,
      work_order_id UUID REFERENCES work_orders(id) ON DELETE CASCADE,
      remito_number VARCHAR(100) NOT NULL,
      packages_count INT NOT NULL DEFAULT 1,
      carrier_name VARCHAR(150),
      driver_name VARCHAR(150),
      vehicle_plate VARCHAR(50),
      notes TEXT,
      created_by_user_id UUID REFERENCES users(id),
      created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
    );

    -- Tablas para Gestión de Proveedores, Plantillas OCR y Mapeo Part Number
    CREATE TABLE IF NOT EXISTS suppliers (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      tenant_id UUID REFERENCES tenants(id) ON DELETE CASCADE,
      name VARCHAR(200) NOT NULL,
      tax_id VARCHAR(50) NOT NULL,
      email VARCHAR(255),
      phone VARCHAR(50),
      address VARCHAR(255),
      remito_type VARCHAR(100) DEFAULT 'STANDARD',
      ocr_config JSONB DEFAULT '{}',
      is_active BOOLEAN DEFAULT true,
      created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(tenant_id, tax_id)
    );

    CREATE TABLE IF NOT EXISTS supplier_parts_mapping (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      tenant_id UUID REFERENCES tenants(id) ON DELETE CASCADE,
      supplier_id UUID REFERENCES suppliers(id) ON DELETE CASCADE,
      part_number VARCHAR(100) NOT NULL,
      internal_sku VARCHAR(100) NOT NULL,
      description VARCHAR(255),
      default_location VARCHAR(100) DEFAULT '01-01-01',
      created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(tenant_id, supplier_id, part_number)
    );

    -- Tablas para Turnero de Proveedores y Pre-carga de OC (Aviso de Expedición / Dársenas)
    CREATE TABLE IF NOT EXISTS delivery_appointments (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      tenant_id UUID REFERENCES tenants(id) ON DELETE CASCADE,
      supplier_id UUID REFERENCES suppliers(id) ON DELETE CASCADE,
      appointment_number VARCHAR(100) NOT NULL,
      purchase_order_number VARCHAR(100),
      scheduled_date DATE NOT NULL,
      scheduled_time_slot VARCHAR(50) NOT NULL,
      dock_number VARCHAR(50) DEFAULT 'MUELLE-IN-01',
      status VARCHAR(50) DEFAULT 'PENDING',
      driver_name VARCHAR(150),
      vehicle_plate VARCHAR(50),
      carrier_name VARCHAR(150),
      notes TEXT,
      rejection_reason TEXT,
      approved_by_user_id UUID REFERENCES users(id),
      work_order_id UUID REFERENCES work_orders(id) ON DELETE SET NULL,
      created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
    );

    CREATE TABLE IF NOT EXISTS delivery_appointment_lines (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      appointment_id UUID REFERENCES delivery_appointments(id) ON DELETE CASCADE,
      purchase_order_number VARCHAR(100),
      po_line_number INT DEFAULT 1,
      supplier_part_number VARCHAR(100),
      internal_sku VARCHAR(100) NOT NULL,
      description VARCHAR(255),
      expected_qty NUMERIC(12, 2) NOT NULL DEFAULT 1,
      suggested_location VARCHAR(100) DEFAULT '01-01-01'
    );

    ALTER TABLE order_lines ADD COLUMN IF NOT EXISTS handling_unit_id UUID REFERENCES handling_units(id) ON DELETE SET NULL;
    ALTER TABLE order_lines ADD COLUMN IF NOT EXISTS hu_code VARCHAR(100);
    ALTER TABLE order_lines ADD COLUMN IF NOT EXISTS supplier_part_number VARCHAR(100);

    ALTER TABLE work_orders ADD COLUMN IF NOT EXISTS supplier_id UUID REFERENCES suppliers(id) ON DELETE SET NULL;
    ALTER TABLE work_orders ADD COLUMN IF NOT EXISTS appointment_id UUID REFERENCES delivery_appointments(id) ON DELETE SET NULL;

    -- Extensiones para Portería (Guardia), Fila de Camioneros y Llamado a Puerta
    ALTER TABLE delivery_appointments ADD COLUMN IF NOT EXISTS driver_phone VARCHAR(50);
    ALTER TABLE delivery_appointments ADD COLUMN IF NOT EXISTS driver_dni VARCHAR(50);
    ALTER TABLE delivery_appointments ADD COLUMN IF NOT EXISTS remito_number VARCHAR(100);
    ALTER TABLE delivery_appointments ADD COLUMN IF NOT EXISTS pallets_count INT DEFAULT 0;
    ALTER TABLE delivery_appointments ADD COLUMN IF NOT EXISTS docs_verified BOOLEAN DEFAULT false;
    ALTER TABLE delivery_appointments ADD COLUMN IF NOT EXISTS arrived_at TIMESTAMP WITH TIME ZONE;
    ALTER TABLE delivery_appointments ADD COLUMN IF NOT EXISTS called_at TIMESTAMP WITH TIME ZONE;
    ALTER TABLE delivery_appointments ADD COLUMN IF NOT EXISTS called_dock VARCHAR(50);
    ALTER TABLE delivery_appointments ADD COLUMN IF NOT EXISTS unloading_started_at TIMESTAMP WITH TIME ZONE;
    ALTER TABLE delivery_appointments ADD COLUMN IF NOT EXISTS unloading_completed_at TIMESTAMP WITH TIME ZONE;
    ALTER TABLE delivery_appointments ADD COLUMN IF NOT EXISTS checked_in_by_user_id UUID REFERENCES users(id);
    ALTER TABLE delivery_appointments ADD COLUMN IF NOT EXISTS driver_ack_at TIMESTAMP WITH TIME ZONE;
    ALTER TABLE delivery_appointments ADD COLUMN IF NOT EXISTS supplier_name_manual VARCHAR(150);

    ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS portal_user VARCHAR(100);
    ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS portal_password_hash VARCHAR(255);

    -- Migraciones Módulo WMS: Ubicaciones, Stock y Simulación SAP LS02
    ALTER TABLE tenants ADD COLUMN IF NOT EXISTS has_wms_stock_module BOOLEAN DEFAULT false;

    CREATE TABLE IF NOT EXISTS storage_bins (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      location_code VARCHAR(100) NOT NULL,
      picking_sort_order INT NOT NULL DEFAULT 9999,
      storage_type VARCHAR(50) DEFAULT 'RACK_PICKING',
      storage_section VARCHAR(50) DEFAULT 'GENERAL',
      bin_type VARCHAR(50) DEFAULT 'PALLET_STD',
      max_weight_kg NUMERIC(10,2) DEFAULT 1000.00,
      max_capacity_units NUMERIC(12,2) DEFAULT 100.00,
      is_putaway_blocked BOOLEAN DEFAULT false,
      is_picking_blocked BOOLEAN DEFAULT false,
      block_reason TEXT,
      allow_mixed_storage BOOLEAN DEFAULT true,
      exclude_from_picking_ot BOOLEAN DEFAULT false,
      notes TEXT,
      created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT unique_bin_per_tenant UNIQUE (tenant_id, location_code)
    );

    ALTER TABLE storage_bins ADD COLUMN IF NOT EXISTS allow_mixed_storage BOOLEAN DEFAULT true;
    ALTER TABLE storage_bins ADD COLUMN IF NOT EXISTS exclude_from_picking_ot BOOLEAN DEFAULT false;
    ALTER TABLE storage_bins ADD COLUMN IF NOT EXISTS min_capacity_units NUMERIC(12,2) DEFAULT 10.00;
    -- Tags de Pasillo con Dibujo / Foto para Realidad Aumentada (AR)
    ALTER TABLE storage_bins ADD COLUMN IF NOT EXISTS aisle_tag_code VARCHAR(100);
    ALTER TABLE storage_bins ADD COLUMN IF NOT EXISTS aisle_tag_image TEXT;
    ALTER TABLE storage_bins ADD COLUMN IF NOT EXISTS aisle_tag_name VARCHAR(100);

    -- Estrategia de Picking configurable (FIFO, FEFO, LIFO, LOCATION_OPTIMAL, MANUAL)
    ALTER TABLE tenants ADD COLUMN IF NOT EXISTS picking_strategy VARCHAR(30) DEFAULT 'FIFO';
    ALTER TABLE work_orders ADD COLUMN IF NOT EXISTS picking_strategy VARCHAR(30) DEFAULT 'FIFO';

    CREATE TABLE IF NOT EXISTS storage_bin_stocks (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      storage_bin_id UUID NOT NULL REFERENCES storage_bins(id) ON DELETE CASCADE,
      sku VARCHAR(100) NOT NULL,
      description VARCHAR(255),
      batch_number VARCHAR(100),
      expiry_date DATE,
      total_qty NUMERIC(12,2) NOT NULL DEFAULT 0,
      reserved_qty NUMERIC(12,2) NOT NULL DEFAULT 0,
      last_movement_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT unique_stock_bin_sku_batch UNIQUE (storage_bin_id, sku, batch_number)
    );

    CREATE TABLE IF NOT EXISTS stock_kardex_movements (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      movement_type VARCHAR(50) NOT NULL,
      sku VARCHAR(100) NOT NULL,
      source_bin_code VARCHAR(100),
      target_bin_code VARCHAR(100),
      batch_number VARCHAR(100),
      quantity NUMERIC(12,2) NOT NULL,
      user_id UUID REFERENCES users(id),
      reference_order_id UUID REFERENCES work_orders(id) ON DELETE SET NULL,
      notes TEXT,
      created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_storage_bins_sort ON storage_bins(tenant_id, picking_sort_order);
    CREATE INDEX IF NOT EXISTS idx_storage_bin_stocks ON storage_bin_stocks(tenant_id, sku);

    -- Migraciones Telemetría y Balance Dinámico de Colaboradores
    ALTER TABLE users ADD COLUMN IF NOT EXISTS qualified_roles TEXT[] DEFAULT ARRAY['PICKER'];
    ALTER TABLE users ADD COLUMN IF NOT EXISTS auto_reassignment_enabled BOOLEAN DEFAULT true;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS last_reassigned_at TIMESTAMP WITH TIME ZONE;
    UPDATE users SET qualified_roles = ARRAY[role] WHERE qualified_roles IS NULL OR (qualified_roles = ARRAY['PICKER'] AND role != 'PICKER');

    ALTER TABLE tenants ADD COLUMN IF NOT EXISTS telemetry_reassignment_mode VARCHAR(20) DEFAULT 'MANUAL';
    ALTER TABLE tenants ADD COLUMN IF NOT EXISTS telemetry_reassignment_priority TEXT[] DEFAULT ARRAY['PICKER','FORKLIFT','CHECKER','RECEIVING'];
    ALTER TABLE tenants ADD COLUMN IF NOT EXISTS picking_productivity_units_per_hour INT DEFAULT 60;

    CREATE TABLE IF NOT EXISTS telemetry_reassignment_logs (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      previous_role VARCHAR(50) NOT NULL,
      new_role VARCHAR(50) NOT NULL,
      reason TEXT,
      applied_by VARCHAR(50) DEFAULT 'MANUAL',
      created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_telemetry_logs_tenant ON telemetry_reassignment_logs(tenant_id, created_at DESC);

    -- Migraciones Agente de Reposición Inteligente & Pareto de Rotación
    ALTER TABLE tenants ADD COLUMN IF NOT EXISTS replenishment_mode VARCHAR(20) DEFAULT 'MANUAL';
    ALTER TABLE tenants ADD COLUMN IF NOT EXISTS replenishment_pareto_window_months INT DEFAULT 3;
    ALTER TABLE tenants ADD COLUMN IF NOT EXISTS replenishment_pareto_threshold_pct NUMERIC(5,2) DEFAULT 80.00;

    CREATE TABLE IF NOT EXISTS replenishment_audit_logs (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      trigger_type VARCHAR(50) NOT NULL, -- 'FORCED_BY_OT', 'AUTONOMOUS_PARETO', 'MANUAL_CYCLE'
      source_order_id UUID REFERENCES work_orders(id) ON DELETE SET NULL,
      source_order_number VARCHAR(100),
      created_transfer_order_id UUID REFERENCES work_orders(id) ON DELETE SET NULL,
      created_transfer_order_number VARCHAR(100),
      sku VARCHAR(100) NOT NULL,
      requested_qty NUMERIC(12,2) NOT NULL,
      source_bin VARCHAR(100),
      target_bin VARCHAR(100),
      pareto_class VARCHAR(10),
      ot_frequency_in_window INT,
      details JSONB,
      created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_replenishment_logs_tenant ON replenishment_audit_logs(tenant_id, created_at DESC);

    -- Migraciones Maestro de Productos / Materiales (Inspirado en SAP MM01/MM02/MM03)
    CREATE TABLE IF NOT EXISTS master_products (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      sku VARCHAR(100) NOT NULL,
      description VARCHAR(255) NOT NULL,
      category VARCHAR(100) DEFAULT 'GENERAL',
      unit_of_measure VARCHAR(20) DEFAULT 'UN',
      batch_management_required BOOLEAN DEFAULT false,
      has_expiration_date BOOLEAN DEFAULT false,
      min_shelf_life_days INT DEFAULT 0,
      total_shelf_life_days INT DEFAULT 0,
      preferred_storage_type VARCHAR(50) DEFAULT 'RACK_PICKING',
      preferred_bin_code VARCHAR(100),
      units_per_box NUMERIC(10,2) DEFAULT 1,
      boxes_per_pallet NUMERIC(10,2) DEFAULT 1,
      weight_kg NUMERIC(10,3) DEFAULT 0.000,
      picking_strategy VARCHAR(30) DEFAULT 'FIFO',
      allow_mixed_batches_in_picking BOOLEAN DEFAULT false,
      is_active BOOLEAN DEFAULT true,
      created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT unique_sku_per_tenant UNIQUE (tenant_id, sku)
    );

    CREATE INDEX IF NOT EXISTS idx_master_products_sku ON master_products(tenant_id, sku);
    ALTER TABLE order_lines ADD COLUMN IF NOT EXISTS batch_number VARCHAR(100);
    ALTER TABLE order_lines ADD COLUMN IF NOT EXISTS expiry_date DATE;
    ALTER TABLE order_lines ADD COLUMN IF NOT EXISTS picking_strategy VARCHAR(30);

    -- =======================================================================
    -- MÓDULO DE GAMIFICACIÓN TÁCTICA Y ASISTENCIA POR IA ("EL COMANDANTE")
    -- =======================================================================
    ALTER TABLE users ADD COLUMN IF NOT EXISTS gamification_enabled BOOLEAN NOT NULL DEFAULT false;

    CREATE TABLE IF NOT EXISTS gamification_profiles (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      xp_points INT NOT NULL DEFAULT 0,
      level INT NOT NULL DEFAULT 1,
      rank_title VARCHAR(100) NOT NULL DEFAULT 'Novato de Depósito',
      health_hp INT NOT NULL DEFAULT 100,
      shield_armor INT NOT NULL DEFAULT 100,
      streak_error_zero INT NOT NULL DEFAULT 0,
      total_missions_completed INT NOT NULL DEFAULT 0,
      total_items_scanned INT NOT NULL DEFAULT 0,
      fastest_cycle_seconds INT DEFAULT NULL,
      unlocked_achievements JSONB NOT NULL DEFAULT '[]'::jsonb,
      stats JSONB NOT NULL DEFAULT '{"accuracy_rate": 100, "perfect_picks": 0, "headshot_scans": 0}'::jsonb,
      created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT unique_gamification_user UNIQUE (user_id)
    );

    UPDATE gamification_profiles SET rank_title = 'Novato de Depósito' WHERE rank_title = 'Recluta Operativo';
    UPDATE gamification_profiles SET rank_title = 'Operador Ágil' WHERE rank_title = 'Cabo de Preparación';
    UPDATE gamification_profiles SET rank_title = 'Especialista en Picking' WHERE rank_title = 'Sargento Logístico';
    UPDATE gamification_profiles SET rank_title = 'Experto Logístico' WHERE rank_title = 'Especialista Táctico';
    UPDATE gamification_profiles SET rank_title = 'Maestro Operativo' WHERE rank_title = 'Capitán de Almacén';
    UPDATE gamification_profiles SET rank_title = 'Leyenda LogGame' WHERE rank_title = 'Comandante Legendario';

    CREATE TABLE IF NOT EXISTS gamification_events_log (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      event_type VARCHAR(50) NOT NULL,
      xp_earned INT NOT NULL DEFAULT 0,
      hp_delta INT NOT NULL DEFAULT 0,
      mission_order_id UUID REFERENCES work_orders(id) ON DELETE SET NULL,
      details JSONB DEFAULT '{}'::jsonb,
      created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
    );

    CREATE INDEX IF NOT EXISTS idx_gamification_profiles_tenant_xp ON gamification_profiles(tenant_id, xp_points DESC);
  `);
    console.log('✅ Esquema y tablas verificadas.');
    await seedInitialData();
}
async function seedInitialData() {
    // 1. Superadmin global (Dueño del SaaS)
    const existingSuperadmin = await exports.db.query("SELECT id FROM users WHERE role = 'SUPERADMIN' LIMIT 1");
    if (existingSuperadmin.rows.length === 0) {
        const superPass = await bcryptjs_1.default.hash('admin123', 10);
        await exports.db.query(`INSERT INTO users (username, password_hash, full_name, role, allowed_transactions)
       VALUES ($1, $2, $3, $4, $5)`, ['superadmin', superPass, 'Dueño de la Plataforma (Superadmin)', 'SUPERADMIN', ['LS02N', 'LS24', 'LS26', 'LT01', 'LT03', 'LT12', 'MIGO', 'MMBE', 'MB51', 'VL06O']]);
        console.log('👤 Usuario SUPERADMIN creado: superadmin / admin123');
    }
    // 2. Tenant de prueba (Logística Demo)
    const existingTenant = await exports.db.query("SELECT id FROM tenants WHERE subdomain = 'demo' LIMIT 1");
    let demoTenantId = '';
    if (existingTenant.rows.length === 0) {
        const res = await exports.db.query(`INSERT INTO tenants (business_name, subdomain, plan_type, daily_order_limit)
       VALUES ($1, $2, $3, $4)
       RETURNING id`, ['Logística Demo SRL', 'demo', 'ENTERPRISE', 1000]);
        demoTenantId = res.rows[0].id;
        console.log(`🏢 Tenant DEMO creado (Límite: 5 órdenes/día): ID ${demoTenantId}`);
    }
    else {
        demoTenantId = existingTenant.rows[0].id;
        // Asegurar cuota ilimitada en todos los tenants para pruebas y producción sin bloqueos
        await exports.db.query(`UPDATE tenants SET plan_type = 'ENTERPRISE', daily_order_limit = 999999`);
        await exports.db.query(`DELETE FROM daily_order_counters`);
    }
    // 3. Usuarios de los diferentes perfiles para el Tenant Demo
    const tenantUsers = [
        { username: 'central', name: 'Jefe de Operaciones (Central)', role: 'CENTRAL', email: 'jefe.operaciones@logistica.com', allowedTx: ['LS02N', 'LS24', 'LS26', 'LT01', 'LT03', 'LT12', 'MIGO', 'MMBE', 'MB51', 'VL06O'] },
        { username: 'picker1', name: 'Carlos (Pickeador)', role: 'PICKER', email: 'carlos.picker@logistica.com', allowedTx: ['LT03', 'LT12', 'LS24', 'LS26'] },
        { username: 'picker2', name: 'Lucía (Pickeadora 2)', role: 'PICKER', email: 'lucia.picker2@logistica.com', allowedTx: ['LT03', 'LT12', 'LS24', 'LS26'] },
        { username: 'picker3', name: 'Martín (Pickeador 3)', role: 'PICKER', email: 'martin.picker3@logistica.com', allowedTx: ['LT03', 'LT12', 'LS24', 'LS26'] },
        { username: 'robertog', name: 'Roberto Gomez', role: 'PICKER', email: 'matias-161085@hotmail.com', allowedTx: ['LT03', 'LT12', 'LS24', 'LS26'] },
        { username: 'clark1', name: 'Marcos (Operador Autoelevador)', role: 'FORKLIFT', email: 'marcos.clark1@logistica.com', allowedTx: ['LT01', 'LT12', 'LS24', 'LS02N'] },
        { username: 'clark2', name: 'Joaquín (Clarkista 2)', role: 'FORKLIFT', email: 'joaquin.clark2@logistica.com', allowedTx: ['LT01', 'LT12', 'LS24', 'LS02N'] },
        { username: 'control1', name: 'Elena (Control de Despacho)', role: 'CHECKER', email: 'daniel-esgimenez@hotmail.com', allowedTx: ['VL06O', 'LS24', 'MB51'] },
        { username: 'control2', name: 'Facundo (Control Despacho 2)', role: 'CHECKER', email: 'facundo.control2@logistica.com', allowedTx: ['VL06O', 'LS24', 'MB51'] },
        { username: 'lider1', name: 'Romina (Líder Inventario)', role: 'INVENTORY_LEAD', email: 'romina.lider1@logistica.com', allowedTx: ['LS02N', 'LS24', 'LS26', 'MIGO', 'MMBE', 'MB51'] },
        { username: 'lider2', name: 'Gastón (Auditor Inventario 2)', role: 'INVENTORY_LEAD', email: 'gaston.lider2@logistica.com', allowedTx: ['LS02N', 'LS24', 'LS26', 'MIGO', 'MMBE', 'MB51'] },
        { username: 'recep1', name: 'Lucas (Control de Ingreso)', role: 'RECEIVING', email: 'lucas.recepcion@logistica.com', allowedTx: ['MIGO', 'LS24', 'LT01'] },
        { username: 'recep2', name: 'Pedro (Recepción 2)', role: 'RECEIVING', email: 'pedro.recep2@logistica.com', allowedTx: ['MIGO', 'LS24', 'LT01'] },
        { username: 'guardia1', name: 'Sergio (Guardia Portería)', role: 'GUARD', email: 'guardia.porteria@logistica.com', allowedTx: [] },
        { username: 'monitor', name: 'Monitor de Planta (TV / Líderes)', role: 'MONITOR', email: 'monitor.planta@logistica.com', allowedTx: [] }
    ];
    for (const u of tenantUsers) {
        const checkUser = await exports.db.query('SELECT id, allowed_transactions FROM users WHERE tenant_id = $1 AND username = $2', [demoTenantId, u.username]);
        if (checkUser.rows.length === 0) {
            const pass = await bcryptjs_1.default.hash('123456', 10);
            await exports.db.query(`INSERT INTO users (tenant_id, username, password_hash, full_name, role, email, allowed_transactions)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`, [demoTenantId, u.username, pass, u.name, u.role, u.email, u.allowedTx]);
            console.log(`   - Colaborador [${u.role}]: ${u.username} / clave: 123456`);
        }
        else {
            // Sincronizar permisos de transacciones si cambiaron o están vacíos
            await exports.db.query('UPDATE users SET allowed_transactions = $1 WHERE id = $2', [u.allowedTx, checkUser.rows[0].id]);
        }
    }
    // 3.1 Inicializar perfiles de gamificación y habilitar modo juego en operario demo (picker1)
    const allTenantUsers = await exports.db.query('SELECT id, username FROM users WHERE tenant_id = $1', [demoTenantId]);
    for (const uRow of allTenantUsers.rows) {
        await exports.db.query(`INSERT INTO gamification_profiles (
        user_id, tenant_id, xp_points, level, rank_title, health_hp, shield_armor,
        streak_error_zero, total_missions_completed, total_items_scanned, unlocked_achievements
      ) VALUES ($1, $2, 450, 2, 'Operador Ágil', 100, 100, 6, 3, 18, '["FIRST_BLOOD"]'::jsonb)
      ON CONFLICT (user_id) DO NOTHING`, [uRow.id, demoTenantId]);
    }
    await exports.db.query(`UPDATE users SET gamification_enabled = true WHERE username = 'picker1' AND tenant_id = $1`, [demoTenantId]);
    // 4. Crear 2 órdenes de prueba iniciales (1 Picking y 1 Traslado de autoelevador)
    const orderCheck = await exports.db.query('SELECT id FROM work_orders WHERE tenant_id = $1 LIMIT 1', [demoTenantId]);
    if (orderCheck.rows.length === 0) {
        // Orden 1: Picking
        const o1 = await exports.db.query(`INSERT INTO work_orders (tenant_id, order_number, task_type, priority, status, notes)
       VALUES ($1, 'ORD-PICK-101', 'PICKING', 'HIGH', 'PENDING', 'Pedido para cliente mayorista')
       RETURNING id`, [demoTenantId]);
        const o1Id = o1.rows[0].id;
        await exports.db.query(`INSERT INTO order_lines (work_order_id, sku, description, source_location, expected_qty)
       VALUES 
       ($1, 'PROD-A01', 'Café Tostado Premium 1kg', 'PAS-01-RACK-02-N1', 5),
       ($1, 'PROD-B02', 'Taza Cerámica Térmica', 'PAS-01-RACK-05-N2', 12)`, [o1Id]);
        // Orden 2: Traslado de Autoelevador (Bajada de pallet a nivel de suelo para reposición)
        const o2 = await exports.db.query(`INSERT INTO work_orders (tenant_id, order_number, task_type, priority, status, notes)
       VALUES ($1, 'ORD-TRF-201', 'TRANSFER', 'NORMAL', 'PENDING', 'Bajada de pallet de altura a picking')
       RETURNING id`, [demoTenantId]);
        const o2Id = o2.rows[0].id;
        await exports.db.query(`INSERT INTO order_lines (work_order_id, sku, description, pallet_id, source_location, target_location, expected_qty)
       VALUES 
       ($1, 'PROD-A01', 'Pallet Café Tostado (x50 cajas)', 'PAL-9021', 'PAS-04-RACK-12-N4', 'PAS-01-RACK-02-N1', 1)`, [o2Id]);
        // Orden 3: Pedido 444444 para prueba de Picking, Unidades de Carga y Despacho
        const o3 = await exports.db.query(`INSERT INTO work_orders (tenant_id, order_number, task_type, priority, status, notes, target_location)
       VALUES ($1, '444444', 'PICKING', 'HIGH', 'PENDING', 'Pedido prioritario para cliente minorista', 'Muelle 01')
       RETURNING id`, [demoTenantId]);
        const o3Id = o3.rows[0].id;
        await exports.db.query(`INSERT INTO order_lines (work_order_id, sku, description, source_location, expected_qty)
       VALUES 
       ($1, 'PROD-A01', 'Café Tostado Premium 1kg', 'PAS-01-RACK-02-N1', 6),
       ($1, 'PROD-B02', 'Taza Cerámica Térmica', 'PAS-01-RACK-05-N2', 4)`, [o3Id]);
        // Registrar órdenes consumidas hoy en el contador
        await exports.db.query(`INSERT INTO daily_order_counters (tenant_id, order_date, orders_created)
       VALUES ($1, CURRENT_DATE, 3)
       ON CONFLICT (tenant_id, order_date)
       DO UPDATE SET orders_created = daily_order_counters.orders_created + 3`, [demoTenantId]);
        console.log('📦 Órdenes de prueba creadas (Picking, Traslado y Pedido 444444).');
    }
    // 5. Proveedores Demo, Mapeo de Part Numbers y Turnero de Dársenas
    const existingSupplier = await exports.db.query('SELECT id FROM suppliers WHERE tenant_id = $1 LIMIT 1', [demoTenantId]);
    if (existingSupplier.rows.length === 0) {
        // Proveedor 1: Cafés del Sur S.A.
        const sup1Res = await exports.db.query(`INSERT INTO suppliers (tenant_id, name, tax_id, email, phone, address, remito_type, ocr_config)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING id`, [
            demoTenantId,
            'Cafés del Sur S.A.',
            '30-71234567-8',
            'logistica@cafesdelsur.com.ar',
            '+54 11 4455-8899',
            'Av. Industrial 4500, Munro',
            'ELECTRÓNICO',
            JSON.stringify({
                table_start_keyword: 'DETALLE',
                table_end_keyword: 'TOTAL',
                sku_column_index: 0,
                description_column_index: 1,
                qty_column_index: 2,
                notes: 'Remito electrónico con código de pieza proveedor'
            })
        ]);
        const sup1Id = sup1Res.rows[0].id;
        // Equivalencias de Part Number de Cafés del Sur S.A.
        await exports.db.query(`INSERT INTO supplier_parts_mapping (tenant_id, supplier_id, part_number, internal_sku, description, default_location)
       VALUES 
       ($1, $2, 'CDS-1001', 'PROD-A01', 'Café Tostado Premium 1kg', 'PAS-01-RACK-02-N1'),
       ($1, $2, 'CDS-2002', 'PROD-B02', 'Taza Cerámica Térmica', 'PAS-01-RACK-05-N2')`, [demoTenantId, sup1Id]);
        // Proveedor 2: Distribuidora Mayorista Express SRL
        const sup2Res = await exports.db.query(`INSERT INTO suppliers (tenant_id, name, tax_id, email, phone, address, remito_type, ocr_config)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING id`, [
            demoTenantId,
            'Distribuidora Mayorista Express SRL',
            '33-89912344-9',
            'despachos@distribuidoraexpress.com',
            '+54 11 5522-3344',
            'Ruta 8 Km 54, Pilar',
            'STANDARD',
            JSON.stringify({
                table_start_keyword: 'CODIGO',
                table_end_keyword: 'OBSERVACIONES',
                sku_column_index: 0,
                description_column_index: 1,
                qty_column_index: 2,
                notes: 'Remito tradicional de papel continuo'
            })
        ]);
        const sup2Id = sup2Res.rows[0].id;
        // Equivalencias de Distribuidora Mayorista Express SRL
        await exports.db.query(`INSERT INTO supplier_parts_mapping (tenant_id, supplier_id, part_number, internal_sku, description, default_location)
       VALUES 
       ($1, $2, 'DME-1212', '1212', 'Producto Test 1212', '0105066'),
       ($1, $2, 'DME-13456', '13456', 'Producto Test 13456', '080709')`, [demoTenantId, sup2Id]);
        // Turno Demo Programado para Hoy con Pre-carga de OC (Aprobado en Muelle 01)
        const turnRes = await exports.db.query(`INSERT INTO delivery_appointments (
         tenant_id, supplier_id, appointment_number, purchase_order_number,
         scheduled_date, scheduled_time_slot, dock_number, status,
         driver_name, vehicle_plate, carrier_name, notes
       )
       VALUES ($1, $2, 'TRN-2026-001', 'OC-99410', CURRENT_DATE, '08:00 - 10:00', 'MUELLE-IN-01', 'APPROVED', 'Hugo Benítez', 'AF 892 ZZ', 'Expreso Ruta Sur', 'Descarga paletizada con remito electrónico')
       RETURNING id`, [demoTenantId, sup1Id]);
        const turnId = turnRes.rows[0].id;
        // Renglones pre-cargados de la OC para el turno
        await exports.db.query(`INSERT INTO delivery_appointment_lines (
         appointment_id, purchase_order_number, po_line_number,
         supplier_part_number, internal_sku, description, expected_qty, suggested_location
       )
       VALUES 
       ($1, 'OC-99410', 1, 'CDS-1001', 'PROD-A01', 'Café Tostado Premium 1kg', 100, 'PAS-01-RACK-02-N1'),
       ($1, 'OC-99410', 2, 'CDS-2002', 'PROD-B02', 'Taza Cerámica Térmica', 50, 'PAS-01-RACK-05-N2')`, [turnId]);
        console.log('🏭 Proveedores demo, catálogo Part Numbers y Turno de Muelle creados exitosamente.');
    }
    // Asegurar credenciales de acceso al portal para los proveedores demo
    const defaultPortalPass = await bcryptjs_1.default.hash('123456', 10);
    await exports.db.query(`UPDATE suppliers
     SET portal_user = CASE 
           WHEN tax_id = '30-71234567-8' THEN 'cafesdelsur'
           WHEN tax_id = '33-89912344-9' THEN 'distribuidoraexpress'
           ELSE portal_user 
         END,
         portal_password_hash = COALESCE(portal_password_hash, $1)
     WHERE portal_password_hash IS NULL OR portal_user IS NULL`, [defaultPortalPass]);
    // 6. Módulo WMS: Habilitar módulo en Tenant Demo y crear Ubicaciones de Ejemplo (Simulador SAP LS02)
    await exports.db.query(`UPDATE tenants SET has_wms_stock_module = true WHERE id = $1`, [demoTenantId]);
    const existingBins = await exports.db.query('SELECT id FROM storage_bins WHERE tenant_id = $1 LIMIT 1', [demoTenantId]);
    if (existingBins.rows.length === 0) {
        console.log('📍 Inicializando Ubicaciones WMS de ejemplo (Simulador SAP LS02)...');
        // Lista exacta solicitada por el usuario (incluye la posición del recorrido PAS-01-RACK-02-N1 con su Tag de Flor):
        const sampleBins = [
            { code: 'PAS-01-RACK-02-N1', pickOrder: 20, type: 'RACK_PICKING', section: 'GENERAL', sku: 'PROD-A01', desc: 'Café Tostado Premium 1kg', qty: 50, batch: 'L-2026A', tagCode: 'PASILLO 01', tagName: 'Sector Bebidas / Pasillo 01', tagImg: '/flower_tag.png' },
            { code: '01-01-01', pickOrder: 20, type: 'RACK_PICKING', section: 'PESADO', sku: 'PROD-A01', desc: 'Café Tostado Premium 1kg', qty: 45, batch: 'L-2026A', tagCode: 'PASILLO 01', tagName: 'Sector Bebidas / Pasillo 01', tagImg: '/flower_tag.png' },
            { code: '01-01-02', pickOrder: 20, type: 'RACK_PICKING', section: 'MEDIO', sku: 'PROD-B02', desc: 'Taza Cerámica Térmica', qty: 60, batch: 'L-2026B', tagCode: 'PASILLO 01', tagName: 'Sector Bebidas / Pasillo 01', tagImg: '/flower_tag.png' },
            { code: '02-01-01', pickOrder: 20, type: 'RACK_PICKING', section: 'LIVIANO', sku: 'PROD-C03', desc: 'Filtro de Café V60', qty: 120, batch: 'L-2026C', tagCode: 'PASILLO 02', tagName: 'Sector Pasillo 02', tagImg: null },
            { code: '02-02-01', pickOrder: 21, type: 'RACK_PICKING', section: 'GENERAL', sku: 'PROD-D04', desc: 'Cafetera Prensa Francesa 1L', qty: 18, batch: 'L-2026D', tagCode: 'PASILLO 02', tagName: 'Sector Pasillo 02', tagImg: null },
            { code: '01-02-01', pickOrder: 21, type: 'RACK_PICKING', section: 'GENERAL', sku: 'PROD-E05', desc: 'Vaso Térmico Doble Vidrio', qty: 35, batch: 'L-2026E', tagCode: 'PASILLO 01', tagName: 'Sector Bebidas / Pasillo 01', tagImg: '/flower_tag.png' }
        ];
        for (const b of sampleBins) {
            const bRes = await exports.db.query(`INSERT INTO storage_bins (
           tenant_id, location_code, picking_sort_order, storage_type, storage_section,
           bin_type, max_weight_kg, max_capacity_units, notes,
           aisle_tag_code, aisle_tag_name, aisle_tag_image
         )
         VALUES ($1, $2, $3, $4, $5, 'PALLET_STD', 1000, 100, 'Ubicación activa configurada para recorrido de picking', $6, $7, $8)
         RETURNING id`, [demoTenantId, b.code, b.pickOrder, b.type, b.section, b.tagCode, b.tagName, b.tagImg]);
            const binId = bRes.rows[0].id;
            // Stock inicial en la ubicación
            await exports.db.query(`INSERT INTO storage_bin_stocks (
           tenant_id, storage_bin_id, sku, description, batch_number, expiry_date, total_qty, reserved_qty
         )
         VALUES ($1, $2, $3, $4, $5, CURRENT_DATE + INTERVAL '180 days', $6, 0)`, [demoTenantId, binId, b.sku, b.desc, b.batch, b.qty]);
            // Movimiento inicial de kardex
            await exports.db.query(`INSERT INTO stock_kardex_movements (
           tenant_id, movement_type, sku, target_bin_code, batch_number, quantity, notes
         )
         VALUES ($1, 'INVENTORY_INITIAL', $2, $3, $4, $5, 'Carga de inventario inicial - Alta de ubicación')`, [demoTenantId, b.sku, b.code, b.batch, b.qty]);
        }
        console.log('✅ 5 Ubicaciones WMS creadas con su secuencia de picking (20 y 21) y stock inicial.');
    }
    // 7. Maestro de Productos / Materiales Demo (Inspirado en MM01/MM02/MM03)
    const existingMasterProducts = await exports.db.query('SELECT id FROM master_products WHERE tenant_id = $1 LIMIT 1', [demoTenantId]);
    if (existingMasterProducts.rows.length === 0) {
        console.log('📦 Inicializando Catálogo Maestro de Productos (Materiales)...');
        const demoProducts = [
            {
                sku: 'ALIM-LACT-01',
                description: 'Leche Deslactosada UHT 1L',
                category: 'PERECEDEROS',
                unit: 'UN',
                batchRequired: true,
                hasExpiration: true,
                minShelfLife: 30,
                totalShelfLife: 180,
                storageType: 'RACK_PICKING',
                pickingStrategy: 'FEFO',
                unitsPerBox: 12,
                boxesPerPallet: 60,
                weightKg: 1.050
            },
            {
                sku: 'FARMA-MED-01',
                description: 'Ibuprofeno 400mg x 20 comp',
                category: 'FARMACIA',
                unit: 'CJ',
                batchRequired: true,
                hasExpiration: true,
                minShelfLife: 90,
                totalShelfLife: 730,
                storageType: 'TEMP_CONTROLLED',
                pickingStrategy: 'FEFO',
                unitsPerBox: 50,
                boxesPerPallet: 120,
                weightKg: 0.080
            },
            {
                sku: 'PROD-A01',
                description: 'Café Tostado Premium 1kg',
                category: 'ALIMENTOS',
                unit: 'KG',
                batchRequired: true,
                hasExpiration: true,
                minShelfLife: 45,
                totalShelfLife: 365,
                storageType: 'RACK_PICKING',
                pickingStrategy: 'FEFO',
                unitsPerBox: 10,
                boxesPerPallet: 40,
                weightKg: 1.000
            },
            {
                sku: 'PROD-B02',
                description: 'Taza Cerámica Térmica',
                category: 'BAZAR',
                unit: 'UN',
                batchRequired: false,
                hasExpiration: false,
                minShelfLife: 0,
                totalShelfLife: 0,
                storageType: 'RACK_PICKING',
                pickingStrategy: 'FIFO',
                unitsPerBox: 24,
                boxesPerPallet: 48,
                weightKg: 0.350
            },
            {
                sku: 'IND-REP-900',
                description: 'Rodamiento SKF Doble Pista',
                category: 'REPUESTOS',
                unit: 'UN',
                batchRequired: false,
                hasExpiration: false,
                minShelfLife: 0,
                totalShelfLife: 0,
                storageType: 'PULMON_PALLET',
                pickingStrategy: 'LOCATION_OPTIMAL',
                unitsPerBox: 10,
                boxesPerPallet: 80,
                weightKg: 2.400
            }
        ];
        for (const p of demoProducts) {
            await exports.db.query(`INSERT INTO master_products (
           tenant_id, sku, description, category, unit_of_measure,
           batch_management_required, has_expiration_date, min_shelf_life_days, total_shelf_life_days,
           preferred_storage_type, picking_strategy, units_per_box, boxes_per_pallet, weight_kg
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
         ON CONFLICT (tenant_id, sku) DO NOTHING`, [
                demoTenantId, p.sku, p.description, p.category, p.unit,
                p.batchRequired, p.hasExpiration, p.minShelfLife, p.totalShelfLife,
                p.storageType, p.pickingStrategy, p.unitsPerBox, p.boxesPerPallet, p.weightKg
            ]);
        }
        // Asegurar stock para ALIM-LACT-01 con 2 lotes de diferente vencimiento en el bin '01-01-01'
        const binForMilk = await exports.db.query(`SELECT id, location_code FROM storage_bins WHERE tenant_id = $1 AND location_code = '01-01-01' LIMIT 1`, [demoTenantId]);
        if (binForMilk.rows.length > 0) {
            const milkBinId = binForMilk.rows[0].id;
            // Lote A: vence en 20 días (próximo a caducar -> debe salir primero por FEFO)
            await exports.db.query(`INSERT INTO storage_bin_stocks (
           tenant_id, storage_bin_id, sku, description, batch_number, expiry_date, total_qty, reserved_qty
         )
         VALUES ($1, $2, 'ALIM-LACT-01', 'Leche Deslactosada UHT 1L', 'LOT-EXP-PRONTO', CURRENT_DATE + INTERVAL '20 days', 30, 0)
         ON CONFLICT (storage_bin_id, sku, batch_number) DO NOTHING`, [demoTenantId, milkBinId]);
            // Lote B: vence en 150 días (más fresco)
            await exports.db.query(`INSERT INTO storage_bin_stocks (
           tenant_id, storage_bin_id, sku, description, batch_number, expiry_date, total_qty, reserved_qty
         )
         VALUES ($1, $2, 'ALIM-LACT-01', 'Leche Deslactosada UHT 1L', 'LOT-EXP-LEJOS', CURRENT_DATE + INTERVAL '150 days', 50, 0)
         ON CONFLICT (storage_bin_id, sku, batch_number) DO NOTHING`, [demoTenantId, milkBinId]);
        }
        console.log('✅ Catálogo Maestro de Productos y stock por lotes con vencimientos inicializado.');
    }
}
