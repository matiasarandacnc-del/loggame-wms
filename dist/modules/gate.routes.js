"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = require("express");
const index_js_1 = require("../db/index.js");
const auth_js_1 = require("../middleware/auth.js");
const router = (0, express_1.Router)();
function normalizePhoneDigits(phone) {
    return String(phone || '').replace(/\D/g, '');
}
/**
 * GET /api/gate/trucks
 * Lista camiones programados hoy + camiones registrados por portería en playa / llamados / en descarga.
 * Accesible para: GUARD, RECEIVING, CENTRAL, SUPERADMIN, MONITOR
 */
router.get('/trucks', auth_js_1.authMiddleware, (0, auth_js_1.requireRole)(['GUARD', 'RECEIVING', 'CENTRAL', 'SUPERADMIN', 'MONITOR']), async (req, res) => {
    try {
        let tenantId = req.user.tenantId;
        if (!tenantId && req.user.role === 'SUPERADMIN') {
            const tFirst = await index_js_1.db.query('SELECT id FROM tenants ORDER BY created_at ASC LIMIT 1');
            if (tFirst.rows.length > 0)
                tenantId = tFirst.rows[0].id;
        }
        if (!tenantId) {
            res.status(400).json({ error: 'Tenant no identificado.' });
            return;
        }
        const result = await index_js_1.db.query(`SELECT da.*,
              COALESCE(s.name, da.supplier_name_manual, da.carrier_name, 'Proveedor Externo') AS supplier_display,
              u.full_name AS checked_in_by_name,
              wo.order_number AS work_order_number,
              wo.status AS work_order_status
       FROM delivery_appointments da
       LEFT JOIN suppliers s ON da.supplier_id = s.id
       LEFT JOIN users u ON da.checked_in_by_user_id = u.id
       LEFT JOIN work_orders wo ON da.work_order_id = wo.id
       WHERE da.tenant_id = $1
         AND (da.scheduled_date = CURRENT_DATE OR da.status IN ('ARRIVED', 'CALLED', 'IN_PROGRESS'))
         AND da.status NOT IN ('REJECTED', 'CANCELLED')
       ORDER BY
         CASE da.status
           WHEN 'CALLED' THEN 1
           WHEN 'ARRIVED' THEN 2
           WHEN 'IN_PROGRESS' THEN 3
           WHEN 'APPROVED' THEN 4
           WHEN 'PENDING' THEN 5
           ELSE 6
         END,
         COALESCE(da.arrived_at, da.created_at) ASC`, [tenantId]);
        const rows = result.rows;
        // Calcular número de fila en playa (solo para los que están esperando en playa ARRIVED)
        const waitingSorted = rows
            .filter(r => r.status === 'ARRIVED')
            .sort((a, b) => new Date(a.arrived_at || a.created_at).getTime() - new Date(b.arrived_at || b.created_at).getTime());
        const posMap = new Map();
        waitingSorted.forEach((r, idx) => posMap.set(r.id, idx + 1));
        const enriched = rows.map(r => ({
            ...r,
            queue_position: posMap.get(r.id) || null
        }));
        res.json(enriched);
    }
    catch (err) {
        console.error('❌ Error listando camiones en portería:', err);
        res.status(500).json({ error: 'Error obteniendo lista de camiones.' });
    }
});
/**
 * POST /api/gate/checkin
 * El Guardia de Portería registra la llegada de un camión (asociado a un turno del Turnero o ingreso nuevo),
 * cargando documentación básica, teléfono del chofer y cantidad de pallets.
 */
router.post('/checkin', auth_js_1.authMiddleware, (0, auth_js_1.requireRole)(['GUARD', 'RECEIVING', 'CENTRAL', 'SUPERADMIN']), async (req, res) => {
    const { appointmentId, supplierName, carrierName, driverName, driverPhone, driverDni, vehiclePlate, remitoNumber, purchaseOrderNumber, palletsCount, docsVerified, notes } = req.body;
    const cleanPhone = String(driverPhone || '').trim();
    const cleanPlate = String(vehiclePlate || '').trim().toUpperCase();
    const cleanDriver = String(driverName || '').trim();
    const pallets = Math.max(0, Number(palletsCount) || 0);
    if (!cleanPhone || !cleanPlate || !cleanDriver) {
        res.status(400).json({ error: 'Teléfono del chofer, Nombre del chofer y Patente son obligatorios para registrar el ingreso.' });
        return;
    }
    try {
        let tenantId = req.user.tenantId;
        if (!tenantId && req.user.role === 'SUPERADMIN') {
            const tFirst = await index_js_1.db.query('SELECT id FROM tenants ORDER BY created_at ASC LIMIT 1');
            if (tFirst.rows.length > 0)
                tenantId = tFirst.rows[0].id;
        }
        if (!tenantId) {
            res.status(400).json({ error: 'No hay planta asignada a este usuario.' });
            return;
        }
        let savedRecord = null;
        if (appointmentId) {
            // Actualizar turno existente del Turnero con los datos de portería
            const upd = await index_js_1.db.query(`UPDATE delivery_appointments
         SET driver_name = $1,
             driver_phone = $2,
             driver_dni = COALESCE($3, driver_dni),
             vehicle_plate = $4,
             carrier_name = COALESCE(NULLIF($5, ''), carrier_name),
             remito_number = COALESCE(NULLIF($6, ''), remito_number),
             purchase_order_number = COALESCE(NULLIF($7, ''), purchase_order_number),
             pallets_count = $8,
             docs_verified = $9,
             notes = COALESCE(NULLIF($10, ''), notes),
             status = 'ARRIVED',
             arrived_at = COALESCE(arrived_at, CURRENT_TIMESTAMP),
             checked_in_by_user_id = $11
         WHERE id = $12 AND tenant_id = $13
         RETURNING *`, [
                cleanDriver,
                cleanPhone,
                driverDni?.trim() || null,
                cleanPlate,
                carrierName?.trim() || '',
                remitoNumber?.trim() || '',
                purchaseOrderNumber?.trim() || '',
                pallets,
                Boolean(docsVerified),
                notes?.trim() || '',
                req.user.id,
                appointmentId,
                tenantId
            ]);
            if (upd.rows.length === 0) {
                res.status(404).json({ error: 'Turno no encontrado para registrar check-in.' });
                return;
            }
            savedRecord = upd.rows[0];
        }
        else {
            // Crear registro de ingreso en portería (complementando automáticamente el Turnero de hoy)
            const code = `ING-${Math.floor(1000 + Math.random() * 9000)}`;
            const nowSlot = new Date().toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit', hour12: false });
            const ins = await index_js_1.db.query(`INSERT INTO delivery_appointments (
           tenant_id, appointment_number, purchase_order_number, scheduled_date, scheduled_time_slot,
           dock_number, status, driver_name, driver_phone, driver_dni, vehicle_plate,
           carrier_name, remito_number, pallets_count, docs_verified, supplier_name_manual,
           notes, arrived_at, checked_in_by_user_id
         ) VALUES (
           $1, $2, $3, CURRENT_DATE, $4,
           'PLAYA-ESPERA', 'ARRIVED', $5, $6, $7, $8,
           $9, $10, $11, $12, $13,
           $14, CURRENT_TIMESTAMP, $15
         ) RETURNING *`, [
                tenantId,
                code,
                purchaseOrderNumber?.trim() || null,
                nowSlot,
                cleanDriver,
                cleanPhone,
                driverDni?.trim() || null,
                cleanPlate,
                carrierName?.trim() || 'Transporte Externo',
                remitoNumber?.trim() || null,
                pallets,
                Boolean(docsVerified),
                supplierName?.trim() || carrierName?.trim() || 'Proveedor Directo',
                notes?.trim() || 'Ingreso registrado en Portería',
                req.user.id
            ]);
            savedRecord = ins.rows[0];
        }
        // Actualizar pulso de actividad del guardia
        await index_js_1.db.query('UPDATE users SET last_activity_at = CURRENT_TIMESTAMP WHERE id = $1', [req.user.id]);
        // Calcular su posición actual en la fila de espera
        const queueRes = await index_js_1.db.query(`SELECT id FROM delivery_appointments
       WHERE tenant_id = $1 AND status = 'ARRIVED'
       ORDER BY COALESCE(arrived_at, created_at) ASC`, [tenantId]);
        const queuePosition = queueRes.rows.findIndex((r) => r.id === savedRecord.id) + 1;
        res.status(201).json({
            message: 'Camión registrado en playa de estacionamiento.',
            truck: savedRecord,
            queuePosition: queuePosition || 1,
            driverLink: `/chofer.html?tel=${encodeURIComponent(normalizePhoneDigits(cleanPhone))}`
        });
    }
    catch (err) {
        console.error('❌ Error en check-in de portería:', err);
        res.status(500).json({ error: 'Error registrando ingreso de camión.' });
    }
});
/**
 * POST /api/gate/trucks/:id/call
 * El Recepcionista (desde el Monitor o su terminal) llama al camión estacionado en playa
 * y le indica la puerta/muelle exacto donde debe ingresar a descargar.
 */
router.post('/trucks/:id/call', auth_js_1.authMiddleware, (0, auth_js_1.requireRole)(['RECEIVING', 'CENTRAL', 'SUPERADMIN', 'MONITOR']), async (req, res) => {
    const truckId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
    const dock = String(req.body.dock || 'MUELLE-IN-01').trim().toUpperCase();
    try {
        let tenantId = req.user.tenantId;
        if (!tenantId && req.user.role === 'SUPERADMIN') {
            const tFirst = await index_js_1.db.query('SELECT id FROM tenants ORDER BY created_at ASC LIMIT 1');
            if (tFirst.rows.length > 0)
                tenantId = tFirst.rows[0].id;
        }
        const upd = await index_js_1.db.query(`UPDATE delivery_appointments
       SET status = 'CALLED',
           called_dock = $1,
           dock_number = $1,
           called_at = CURRENT_TIMESTAMP,
           driver_ack_at = NULL
       WHERE id = $2 AND tenant_id = $3
       RETURNING *`, [dock, truckId, tenantId]);
        if (upd.rows.length === 0) {
            res.status(404).json({ error: 'Camión no encontrado.' });
            return;
        }
        res.json({
            message: `📢 Llamado enviado al chofer para ingresar a ${dock}.`,
            truck: upd.rows[0]
        });
    }
    catch (err) {
        console.error('❌ Error llamando camión:', err);
        res.status(500).json({ error: 'Error enviando llamado al chofer.' });
    }
});
/**
 * POST /api/gate/trucks/:id/start-unload
 * Confirma que el camión ya atracó en el muelle e inició la descarga.
 */
router.post('/trucks/:id/start-unload', auth_js_1.authMiddleware, (0, auth_js_1.requireRole)(['RECEIVING', 'CENTRAL', 'SUPERADMIN', 'MONITOR']), async (req, res) => {
    const truckId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
    const dock = req.body.dock ? String(req.body.dock).trim().toUpperCase() : null;
    try {
        let tenantId = req.user.tenantId;
        if (!tenantId && req.user.role === 'SUPERADMIN') {
            const tFirst = await index_js_1.db.query('SELECT id FROM tenants ORDER BY created_at ASC LIMIT 1');
            if (tFirst.rows.length > 0)
                tenantId = tFirst.rows[0].id;
        }
        const upd = await index_js_1.db.query(`UPDATE delivery_appointments
       SET status = 'IN_PROGRESS',
           dock_number = COALESCE($1, called_dock, dock_number),
           unloading_started_at = COALESCE(unloading_started_at, CURRENT_TIMESTAMP)
       WHERE id = $2 AND tenant_id = $3
       RETURNING *`, [dock, truckId, tenantId]);
        if (upd.rows.length === 0) {
            res.status(404).json({ error: 'Camión no encontrado.' });
            return;
        }
        res.json({ message: '🚚 Descarga iniciada en muelle.', truck: upd.rows[0] });
    }
    catch (err) {
        console.error('❌ Error iniciando descarga:', err);
        res.status(500).json({ error: 'Error iniciando descarga.' });
    }
});
/**
 * POST /api/gate/trucks/:id/complete
 * Marca la descarga del camión como finalizada y libera el muelle.
 */
router.post('/trucks/:id/complete', auth_js_1.authMiddleware, (0, auth_js_1.requireRole)(['RECEIVING', 'CENTRAL', 'SUPERADMIN', 'MONITOR']), async (req, res) => {
    const truckId = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
    try {
        let tenantId = req.user.tenantId;
        if (!tenantId && req.user.role === 'SUPERADMIN') {
            const tFirst = await index_js_1.db.query('SELECT id FROM tenants ORDER BY created_at ASC LIMIT 1');
            if (tFirst.rows.length > 0)
                tenantId = tFirst.rows[0].id;
        }
        const upd = await index_js_1.db.query(`UPDATE delivery_appointments
       SET status = 'COMPLETED',
           unloading_completed_at = CURRENT_TIMESTAMP
       WHERE id = $1 AND tenant_id = $2
       RETURNING *`, [truckId, tenantId]);
        if (upd.rows.length === 0) {
            res.status(404).json({ error: 'Camión no encontrado.' });
            return;
        }
        res.json({ message: '✅ Descarga finalizada y muelle liberado.', truck: upd.rows[0] });
    }
    catch (err) {
        console.error('❌ Error finalizando descarga:', err);
        res.status(500).json({ error: 'Error finalizando descarga.' });
    }
});
// ============================================================================
// ENDPOINTS PÚBLICOS PARA EL CAMIONERO (SIN LOGIN — SOLO POR TELÉFONO)
// ============================================================================
/**
 * GET /api/gate/public/status?phone=1155667788
 * Permite al camionero consultar su número en la fila y recibir el llamado a puerta en vivo.
 */
router.get('/public/status', async (req, res) => {
    const rawPhone = String(req.query.phone || '').trim();
    const digits = normalizePhoneDigits(rawPhone);
    if (digits.length < 6) {
        res.status(400).json({ error: 'Ingrese un número de teléfono válido (al menos 6 dígitos).' });
        return;
    }
    try {
        const suffix = digits.length > 8 ? digits.slice(-8) : digits;
        // Buscar el registro más reciente de hoy o activo que coincida con el teléfono
        const resTruck = await index_js_1.db.query(`SELECT da.*,
              COALESCE(s.name, da.supplier_name_manual, da.carrier_name, 'Proveedor') AS supplier_display,
              t.business_name AS plant_name
       FROM delivery_appointments da
       LEFT JOIN suppliers s ON da.supplier_id = s.id
       LEFT JOIN tenants t ON da.tenant_id = t.id
       WHERE da.driver_phone IS NOT NULL
         AND (
           regexp_replace(da.driver_phone, '\\D', '', 'g') = $1
           OR right(regexp_replace(da.driver_phone, '\\D', '', 'g'), $2) = $3
         )
         AND (da.scheduled_date >= CURRENT_DATE - INTERVAL '1 day' OR da.status IN ('ARRIVED', 'CALLED', 'IN_PROGRESS'))
       ORDER BY
         CASE da.status
           WHEN 'CALLED' THEN 1
           WHEN 'IN_PROGRESS' THEN 2
           WHEN 'ARRIVED' THEN 3
           WHEN 'APPROVED' THEN 4
           WHEN 'COMPLETED' THEN 5
           ELSE 6
         END,
         COALESCE(da.arrived_at, da.created_at) DESC
       LIMIT 1`, [digits, suffix.length, suffix]);
        if (resTruck.rows.length === 0) {
            res.status(404).json({
                found: false,
                error: 'No encontramos un camión registrado hoy con ese número de teléfono. Verifique en Portería.'
            });
            return;
        }
        const truck = resTruck.rows[0];
        // Calcular posición exacta en fila para el mismo tenant
        const queueRes = await index_js_1.db.query(`SELECT id FROM delivery_appointments
       WHERE tenant_id = $1 AND status = 'ARRIVED'
       ORDER BY COALESCE(arrived_at, created_at) ASC`, [truck.tenant_id]);
        const waitingIds = queueRes.rows.map((r) => r.id);
        const idx = waitingIds.indexOf(truck.id);
        const queuePosition = idx >= 0 ? idx + 1 : null;
        const trucksAhead = idx >= 0 ? idx : 0;
        const refTime = truck.arrived_at || truck.created_at;
        const waitMinutes = refTime ? Math.max(0, Math.round((Date.now() - new Date(refTime).getTime()) / 60000)) : 0;
        res.json({
            found: true,
            serverTime: new Date().toISOString(),
            truck: {
                id: truck.id,
                code: truck.appointment_number,
                plantName: truck.plant_name || 'Planta LogGame',
                supplier: truck.supplier_display,
                carrier: truck.carrier_name || '',
                driverName: truck.driver_name || 'Chofer',
                driverPhone: truck.driver_phone,
                vehiclePlate: truck.vehicle_plate || 'S/D',
                remitoNumber: truck.remito_number || null,
                palletsCount: Number(truck.pallets_count || 0),
                status: truck.status, // 'ARRIVED' | 'CALLED' | 'IN_PROGRESS' | 'COMPLETED' | 'APPROVED' | 'PENDING'
                calledDock: truck.called_dock || truck.dock_number || 'MUELLE-IN-01',
                arrivedAt: truck.arrived_at,
                calledAt: truck.called_at,
                driverAckAt: truck.driver_ack_at,
                waitMinutes,
                queuePosition,
                trucksAhead,
                totalWaitingInQueue: waitingIds.length
            }
        });
    }
    catch (err) {
        console.error('❌ Error consultando estado público de chofer:', err);
        res.status(500).json({ error: 'Error consultando turno en el sistema.' });
    }
});
/**
 * POST /api/gate/public/ack
 * El chofer confirma desde su celular que recibió el llamado y va hacia la puerta asignada.
 */
router.post('/public/ack', async (req, res) => {
    const { id, phone } = req.body;
    const digits = normalizePhoneDigits(phone);
    if (!id || digits.length < 6) {
        res.status(400).json({ error: 'Datos inválidos.' });
        return;
    }
    try {
        const upd = await index_js_1.db.query(`UPDATE delivery_appointments
       SET driver_ack_at = CURRENT_TIMESTAMP
       WHERE id = $1
         AND right(regexp_replace(COALESCE(driver_phone, ''), '\\D', '', 'g'), 6) = $2
       RETURNING id, driver_ack_at`, [id, digits.slice(-6)]);
        if (upd.rows.length === 0) {
            res.status(404).json({ error: 'Registro no encontrado.' });
            return;
        }
        res.json({ ok: true, driverAckAt: upd.rows[0].driver_ack_at });
    }
    catch (err) {
        res.status(500).json({ error: 'Error registrando confirmación.' });
    }
});
exports.default = router;
