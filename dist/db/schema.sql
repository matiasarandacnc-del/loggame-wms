-- Schema Maestro de Base de Datos PostgreSQL para WMS Multi-Tenant

-- 1. Tenants (Empresas registradas)
CREATE TABLE IF NOT EXISTS tenants (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    business_name VARCHAR(150) NOT NULL,
    subdomain VARCHAR(50) UNIQUE NOT NULL,
    plan_type VARCHAR(30) NOT NULL DEFAULT 'DEMO', -- 'DEMO', 'PRO', 'ENTERPRISE'
    daily_order_limit INT NOT NULL DEFAULT 5,       -- Cuota diaria por plan
    settings JSONB NOT NULL DEFAULT '{
        "require_location_scan": false,
        "auto_create_replenishment_on_shortage": true,
        "auto_create_inventory_count_on_shortage": false,
        "dispatch_control_mode": "PACKAGES"
    }',
    is_active BOOLEAN NOT NULL DEFAULT true,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

-- 2. Usuarios por Tenant y Superadministrador
CREATE TABLE IF NOT EXISTS users (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID REFERENCES tenants(id) ON DELETE CASCADE, -- NULL sólo para SUPERADMIN SaaS
    username VARCHAR(80) NOT NULL,
    password_hash VARCHAR(255) NOT NULL,
    full_name VARCHAR(150) NOT NULL,
    role VARCHAR(50) NOT NULL, -- 'SUPERADMIN', 'CENTRAL', 'PICKER', 'FORKLIFT', 'CHECKER', 'INVENTORY_LEAD'
    status VARCHAR(30) NOT NULL DEFAULT 'AVAILABLE', -- 'AVAILABLE', 'BUSY', 'PAUSED', 'OFFLINE'
    is_active BOOLEAN NOT NULL DEFAULT true,
    allowed_transactions TEXT[] DEFAULT ARRAY['LS02N','LS24','LS26','LT01','LT03','LT12','MIGO','MMBE','MB51','VL06O'],
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT unique_user_per_tenant UNIQUE (tenant_id, username)
);

-- 3. Órdenes de Trabajo Polimórficas (Work Orders)
CREATE TABLE IF NOT EXISTS work_orders (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    order_number VARCHAR(100) NOT NULL,
    task_type VARCHAR(50) NOT NULL, -- 'PICKING', 'TRANSFER', 'INVENTORY', 'DISPATCH'
    priority VARCHAR(20) NOT NULL DEFAULT 'NORMAL', -- 'LOW', 'NORMAL', 'HIGH'
    status VARCHAR(30) NOT NULL DEFAULT 'PENDING', -- 'PENDING', 'IN_PROGRESS', 'PAUSED', 'COMPLETED', 'WITH_ISSUE'
    assigned_user_id UUID REFERENCES users(id) ON DELETE SET NULL,
    packages_count INT DEFAULT 0,
    source_location VARCHAR(100),
    target_location VARCHAR(100),
    notes TEXT,
    started_at TIMESTAMP WITH TIME ZONE,
    duration_seconds INT,
    total_items_count NUMERIC(12,2) DEFAULT 0,
    distinct_locations_count INT DEFAULT 0,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    completed_at TIMESTAMP WITH TIME ZONE,
    CONSTRAINT unique_order_per_tenant UNIQUE (tenant_id, order_number)
);

-- 4. Líneas / Tareas Específicas de la Orden (Order Lines)
CREATE TABLE IF NOT EXISTS order_lines (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    work_order_id UUID NOT NULL REFERENCES work_orders(id) ON DELETE CASCADE,
    sku VARCHAR(100),
    description VARCHAR(255),
    pallet_id VARCHAR(100), -- LPN o ID de Pallet para autoelevador
    source_location VARCHAR(100) NOT NULL,
    target_location VARCHAR(100), -- Coordenada destino para traslados
    expected_qty NUMERIC(12,2) NOT NULL DEFAULT 1,
    confirmed_qty NUMERIC(12,2) NOT NULL DEFAULT 0,
    discrepancy_qty NUMERIC(12,2) NOT NULL DEFAULT 0,
    status VARCHAR(30) NOT NULL DEFAULT 'PENDING', -- 'PENDING', 'COMPLETED', 'SHORTAGE', 'ASSISTANCE_REQUESTED'
    notes TEXT,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

-- 5. Control de Cuotas Diarias (Consumo por fecha)
CREATE TABLE IF NOT EXISTS daily_order_counters (
    tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    order_date DATE NOT NULL DEFAULT CURRENT_DATE,
    orders_created INT NOT NULL DEFAULT 0,
    PRIMARY KEY (tenant_id, order_date)
);

-- 6. Registro de Auditoría y Trazabilidad (Audit Logs)
CREATE TABLE IF NOT EXISTS audit_logs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID,
    user_id UUID,
    action VARCHAR(100) NOT NULL,
    details JSONB,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

-- 7. Módulo WMS: Ubicaciones de Almacén (Simulador SAP LS02/LS02N)
CREATE TABLE IF NOT EXISTS storage_bins (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    location_code VARCHAR(100) NOT NULL,            -- Coordenada / Nombre en texto (ej. 01-01-01)
    picking_sort_order INT NOT NULL DEFAULT 9999,   -- Orden de Recorrido de Picking ('Sort fld pick')
    storage_type VARCHAR(50) DEFAULT 'RACK_PICKING', -- Picking, Pulmón, Inbound, Outbound
    storage_section VARCHAR(50) DEFAULT 'GENERAL',  -- Sección de almacenamiento
    bin_type VARCHAR(50) DEFAULT 'PALLET_STD',      -- Tipo de ubicación (Pallet, Caja, etc.)
    max_weight_kg NUMERIC(10,2) DEFAULT 1000.00,
    max_capacity_units NUMERIC(12,2) DEFAULT 100.00,
    is_putaway_blocked BOOLEAN DEFAULT false,       -- Bloqueo de Entrada (Putaway block)
    is_picking_blocked BOOLEAN DEFAULT false,       -- Bloqueo de Salida (Stock removal block)
    block_reason TEXT,                              -- Motivo del bloqueo
    allow_mixed_storage BOOLEAN DEFAULT true,       -- false = Solo Monoproducto (1 solo SKU a la vez)
    exclude_from_picking_ot BOOLEAN DEFAULT false,  -- true = Excluida de OT de Picking (no visible al armar OT)
    notes TEXT,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT unique_bin_per_tenant UNIQUE (tenant_id, location_code)
);

-- 8. Módulo WMS: Existencias / Quants por Ubicación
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

-- 9. Módulo WMS: Kardex y Auditoría de Movimientos de Stock
CREATE TABLE IF NOT EXISTS stock_kardex_movements (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    movement_type VARCHAR(50) NOT NULL, -- 'INBOUND_REMITO', 'PICKING_CONFIRM', 'TRANSFER_BIN', 'INVENTORY_ADJUST'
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

-- Índices para optimización de consultas
CREATE INDEX IF NOT EXISTS idx_orders_tenant ON work_orders(tenant_id, status);
CREATE INDEX IF NOT EXISTS idx_orders_assigned ON work_orders(assigned_user_id);
CREATE INDEX IF NOT EXISTS idx_lines_order ON order_lines(work_order_id);
CREATE INDEX IF NOT EXISTS idx_storage_bins_sort ON storage_bins(tenant_id, picking_sort_order);
CREATE INDEX IF NOT EXISTS idx_storage_bin_stocks ON storage_bin_stocks(tenant_id, sku);

-- 10. Módulo de Gamificación Táctica y Asistencia por IA ("El Comandante")
ALTER TABLE users ADD COLUMN IF NOT EXISTS gamification_enabled BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS gamification_profiles (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    xp_points INT NOT NULL DEFAULT 0,
    level INT NOT NULL DEFAULT 1,
    rank_title VARCHAR(100) NOT NULL DEFAULT 'Recluta Operativo',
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

CREATE TABLE IF NOT EXISTS gamification_events_log (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id UUID NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    event_type VARCHAR(50) NOT NULL, -- 'SCAN_CONFIRMED', 'SHORTAGE_REPORTED', 'ORDER_COMPLETED', 'COMMANDER_HELP'
    xp_earned INT NOT NULL DEFAULT 0,
    hp_delta INT NOT NULL DEFAULT 0,
    mission_order_id UUID REFERENCES work_orders(id) ON DELETE SET NULL,
    details JSONB DEFAULT '{}'::jsonb,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_gamification_profiles_tenant_xp ON gamification_profiles(tenant_id, xp_points DESC);
