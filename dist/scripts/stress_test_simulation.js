"use strict";
/**
 * SmartWMS - Suite de Pruebas de Estrés y Simulación Concurrente Masiva
 * Ejecuta validaciones de concurrencia, atomic locking, flujos cruzados con quiebre/reposición,
 * tareas simultáneas de inventario y telemetría de esfuerzo para Machine Learning.
 */
Object.defineProperty(exports, "__esModule", { value: true });
const BASE_URL = process.env.API_BASE_URL || 'http://localhost:3000';
const assertions = [];
function assert(name, condition, details = '', elapsedMs) {
    assertions.push({ name, passed: condition, details, elapsedMs });
    if (condition) {
        console.log(`  ✅ [PASS] ${name}${elapsedMs ? ` (${elapsedMs}ms)` : ''}${details ? ` - ${details}` : ''}`);
    }
    else {
        console.error(`  ❌ [FAIL] ${name}${details ? ` - ${details}` : ''}`);
    }
}
async function apiRequest(endpoint, method = 'GET', body, token) {
    const url = `${BASE_URL}${endpoint}`;
    const headers = {
        'Content-Type': 'application/json',
    };
    if (token) {
        headers['Authorization'] = `Bearer ${token}`;
    }
    const start = performance.now();
    try {
        const res = await fetch(url, {
            method,
            headers,
            body: body ? JSON.stringify(body) : undefined,
        });
        const durationMs = Math.round(performance.now() - start);
        let data = null;
        const contentType = res.headers.get('content-type') || '';
        if (contentType.includes('application/json')) {
            data = await res.json();
        }
        else {
            data = await res.text();
        }
        return { status: res.status, data, durationMs };
    }
    catch (err) {
        const durationMs = Math.round(performance.now() - start);
        return { status: 0, data: { error: err.message }, durationMs };
    }
}
async function runSimulation() {
    console.log('======================================================================');
    console.log('🚀 INICIANDO SUITE DE PRUEBAS CONCURRENTES Y ESTRÉS - SMARTWMS');
    console.log(`🎯 Servidor Objetivo: ${BASE_URL}`);
    console.log(`⏰ Inicio: ${new Date().toISOString()}`);
    console.log('======================================================================\n');
    // -------------------------------------------------------------------------
    // PASO 0: Verificación de Health y Preparación del Tenant DEMO
    // -------------------------------------------------------------------------
    console.log('--- PASO 0: Healthcheck y Configuración de Cuota y Tenant ---');
    const healthRes = await apiRequest('/api/health');
    assert('Healthcheck del Servidor HTTP 200', healthRes.status === 200, JSON.stringify(healthRes.data), healthRes.durationMs);
    // Login Superadmin para asegurar cupo y settings
    const superadminLogin = await apiRequest('/api/auth/login', 'POST', {
        username: 'superadmin',
        password: 'admin123',
    });
    assert('Login Superadmin exitoso', superadminLogin.status === 200, `Token Superadmin OK`, superadminLogin.durationMs);
    const superToken = superadminLogin.data?.token;
    // Obtener ID del tenant demo
    const tenantsRes = await apiRequest('/api/superadmin/tenants', 'GET', undefined, superToken);
    const demoTenant = tenantsRes.data?.find((t) => t.subdomain === 'demo');
    assert('Tenant Demo localizado', !!demoTenant, `Tenant ID: ${demoTenant?.id}`);
    // Configurar cupo alto (500 órdenes) y settings con auto_create_inventory_count_on_shortage = true
    const planUpdateRes = await apiRequest(`/api/superadmin/tenants/${demoTenant.id}/plan`, 'PATCH', {
        dailyOrderLimit: 500,
        settings: {
            require_location_scan: true,
            auto_create_replenishment_on_shortage: true,
            auto_create_inventory_count_on_shortage: true,
            dispatch_control_mode: 'PACKAGES',
        },
    }, superToken);
    assert('Ampliación de cuota y settings en Demo', planUpdateRes.status === 200, 'Cupo elevado a 500', planUpdateRes.durationMs);
    // Login inicial como Supervisor Central
    const centralLogin = await apiRequest('/api/auth/login', 'POST', {
        username: 'central',
        password: '123456',
    });
    assert('Login Supervisor Central (central)', centralLogin.status === 200, `ID: ${centralLogin.data?.user?.id}`, centralLogin.durationMs);
    const centralToken = centralLogin.data?.token;
    // Resetear base de pruebas para empezar desde un estado limpio
    const resetRes = await apiRequest('/api/orders/reset-demo', 'POST', {}, centralToken);
    assert('Reset de órdenes y contadores para entorno limpio', resetRes.status === 200, resetRes.data?.message, resetRes.durationMs);
    // -------------------------------------------------------------------------
    // PASO 1: Equipo de 10 Colaboradores Virtuales
    // -------------------------------------------------------------------------
    console.log('\n--- PASO 1: Aprovisionamiento y Autenticación del Equipo de 10 Colaboradores ---');
    const virtualTeam = [
        // 3 Pickeadores
        { username: 'picker1', password: '123456', role: 'PICKER', fullName: 'Carlos (Pickeador 1)' },
        { username: 'picker2', password: '123456', role: 'PICKER', fullName: 'Lucía (Pickeadora 2)' },
        { username: 'picker3', password: '123456', role: 'PICKER', fullName: 'Martín (Pickeador 3)' },
        // 2 Líderes / Operarios de Inventario
        { username: 'lider1', password: '123456', role: 'INVENTORY_LEAD', fullName: 'Romina (Líder Inventario 1)' },
        { username: 'lider2', password: '123456', role: 'INVENTORY_LEAD', fullName: 'Gastón (Auditor Inventario 2)' },
        // 2 Operadores de Autoelevador
        { username: 'clark1', password: '123456', role: 'FORKLIFT', fullName: 'Marcos (Clarkista 1)' },
        { username: 'clark2', password: '123456', role: 'FORKLIFT', fullName: 'Joaquín (Clarkista 2)' },
        // 2 Controladores de Despacho
        { username: 'control1', password: '123456', role: 'CHECKER', fullName: 'Elena (Control Despacho 1)' },
        { username: 'control2', password: '123456', role: 'CHECKER', fullName: 'Facundo (Control Despacho 2)' },
        // 1 Supervisor Central
        { username: 'central', password: '123456', role: 'CENTRAL', fullName: 'Jefe de Operaciones (Central)' },
    ];
    // Listar usuarios existentes para no reintentar duplicados
    const existingUsersRes = await apiRequest('/api/auth/users', 'GET', undefined, centralToken);
    const existingUsernames = new Set(existingUsersRes.data.map((u) => u.username));
    // Crear los usuarios faltantes
    for (const member of virtualTeam) {
        if (member.username === 'central')
            continue;
        if (!existingUsernames.has(member.username)) {
            const createRes = await apiRequest('/api/auth/users', 'POST', {
                username: member.username,
                password: member.password,
                fullName: member.fullName,
                role: member.role,
            }, centralToken);
            assert(`Creación de Colaborador [${member.role}] ${member.username}`, createRes.status === 201 || createRes.status === 409, undefined, createRes.durationMs);
        }
    }
    // Login de los 10 colaboradores en paralelo
    console.log('  ⚡ Ejecutando login simultáneo de los 10 colaboradores...');
    const loginStart = performance.now();
    const loginPromises = virtualTeam.map(async (member) => {
        const res = await apiRequest('/api/auth/login', 'POST', {
            username: member.username,
            password: member.password,
        });
        if (res.status === 200) {
            member.token = res.data.token;
            member.id = res.data.user.id;
        }
        return { member, res };
    });
    const loginResults = await Promise.all(loginPromises);
    const loginTotalElapsed = Math.round(performance.now() - loginStart);
    const allLoggedIn = loginResults.every((lr) => lr.res.status === 200 && lr.member.token);
    assert(`Autenticación concurrente de 10 colaboradores (Total: ${loginTotalElapsed}ms)`, allLoggedIn, `${loginResults.length}/10 sesiones activadas`);
    // Diccionario rápido de tokens por usuario
    const userMap = new Map();
    virtualTeam.forEach((m) => userMap.set(m.username, m));
    // -------------------------------------------------------------------------
    // PASO 2: Escenario A - Competencia y Concurrencia (Atomic Lock)
    // -------------------------------------------------------------------------
    console.log('\n--- PASO 2: Escenario A - Competencia y Concurrencia (Atomic Lock en Asignación) ---');
    console.log('  🎯 Objetivo: 3 pickeadores compiten en el mismo milisegundo por la orden ORD-RACE-001.');
    // Crear orden de picking para la carrera
    const raceOrderNumber = `ORD-RACE-${Date.now().toString().slice(-4)}`;
    const createRaceOrder = await apiRequest('/api/orders', 'POST', {
        orderNumber: raceOrderNumber,
        taskType: 'PICKING',
        priority: 'HIGH',
        notes: 'Orden de prueba de concurrencia y bloqueo atómico',
        lines: [
            {
                sku: 'SKU-RACE-01',
                description: 'Taladro Percutor Inalámbrico',
                sourceLocation: 'PAS-01-RACK-01-N1',
                expectedQty: 2,
            },
        ],
    }, centralToken);
    assert('Creación de orden concurrente ORD-RACE', createRaceOrder.status === 201, `ID: ${createRaceOrder.data?.order?.id}`, createRaceOrder.durationMs);
    const raceOrderId = createRaceOrder.data?.order?.id;
    // Lanzar las 3 peticiones al mismo instante usando Promise.all
    console.log('  ⚡ Disparando 3 peticiones simultáneas de assign...');
    const racePickers = ['picker1', 'picker2', 'picker3'];
    const raceStart = performance.now();
    const racePromises = racePickers.map(async (username) => {
        const user = userMap.get(username);
        const reqStart = performance.now();
        const res = await apiRequest(`/api/orders/${raceOrderId}/assign`, 'POST', {}, user.token);
        const reqMs = Math.round(performance.now() - reqStart);
        return { username, status: res.status, body: res.data, reqMs };
    });
    const raceResults = await Promise.all(racePromises);
    const totalRaceMs = Math.round(performance.now() - raceStart);
    const successes = raceResults.filter((r) => r.status === 200);
    const conflicts = raceResults.filter((r) => r.status === 409);
    raceResults.forEach((r) => {
        console.log(`    - [${r.username}] HTTP ${r.status} en ${r.reqMs}ms: ${r.status === 200 ? '✅ Ganó la orden' : `❌ Conflicto 409: "${r.body?.error}"`}`);
    });
    assert('Exactamente 1 pickeador gana la asignación (HTTP 200)', successes.length === 1, `Ganador: ${successes[0]?.username}`, totalRaceMs);
    assert('Los otros 2 pickeadores reciben Conflicto (HTTP 409)', conflicts.length === 2, `Bloqueos concurrentes atómicos confirmados`);
    // Verificar en BD / API que la orden fue asignada al ganador
    const checkRaceOrder = await apiRequest(`/api/orders/${raceOrderId}`, 'GET', undefined, centralToken);
    const winnerUser = userMap.get(successes[0].username);
    assert('Consistencia en Base de Datos: La orden quedó asignada al ganador', checkRaceOrder.data.assigned_user_id === winnerUser.id && checkRaceOrder.data.status === 'IN_PROGRESS', `Asignado: ${checkRaceOrder.data.assigned_user_name} (${checkRaceOrder.data.status})`);
    // El ganador completa su línea y orden para liberar
    const raceLineId = checkRaceOrder.data.lines[0].id;
    await apiRequest(`/api/orders/lines/${raceLineId}/confirm`, 'POST', {
        confirmedQty: 2,
        scannedLocation: 'PAS-01-RACK-01-N1',
    }, winnerUser.token);
    const completeRace = await apiRequest(`/api/orders/${raceOrderId}/complete`, 'POST', {
        dropoffLocation: 'PULMON-DOCK-RACE',
    }, winnerUser.token);
    assert('Finalización de la orden ganadora de carrera', completeRace.status === 200, `Esfuerzo: ${completeRace.data?.durationSeconds}s`, completeRace.durationMs);
    // -------------------------------------------------------------------------
    // PASO 3: Escenario B - Flujo Completo con Quiebre y Asistencia Cruzada
    // -------------------------------------------------------------------------
    console.log('\n--- PASO 3: Escenario B - Flujo Completo con Quiebre y Asistencia Cruzada ---');
    console.log('  🎯 Objetivo: Quiebre de stock -> AWAITING_LOCATION -> Central fija altura -> Autoelevador OUT/IN -> Repriorización HIGH -> Cierre.');
    const shortageOrderNum = `ORD-FLOW-${Date.now().toString().slice(-4)}`;
    const createFlowOrder = await apiRequest('/api/orders', 'POST', {
        orderNumber: shortageOrderNum,
        taskType: 'PICKING',
        priority: 'NORMAL',
        notes: 'Orden de flujo asistido con quiebre',
        lines: [
            {
                sku: 'SKU-CERV-IPA',
                description: 'Caja Cerveza IPA 24x330ml',
                sourceLocation: 'PAS-02-RACK-05-N1',
                expectedQty: 10,
            },
        ],
    }, centralToken);
    assert('Creación de orden de picking para flujo cruzado', createFlowOrder.status === 201, `ID: ${createFlowOrder.data?.order?.id}`, createFlowOrder.durationMs);
    const flowOrderId = createFlowOrder.data?.order?.id;
    // Picker 1 toma la orden
    const picker1 = userMap.get('picker1');
    const assignPickerRes = await apiRequest(`/api/orders/${flowOrderId}/assign`, 'POST', {}, picker1.token);
    assert('Picker1 toma la orden de picking', assignPickerRes.status === 200, undefined, assignPickerRes.durationMs);
    // Obtener la línea de la orden
    const flowOrderDetails = await apiRequest(`/api/orders/${flowOrderId}`, 'GET', undefined, picker1.token);
    const flowLine = flowOrderDetails.data.lines[0];
    assert('Lectura de línea de picking', !!flowLine, `Línea ID: ${flowLine.id}, Esperado: ${flowLine.expected_qty}`);
    // Picker 1 declara faltante (shortage): encontró 3 de 10 unidades
    console.log('  ⚡ Picker1 declara quiebre de stock (encontró 3 de 10 unidades)...');
    const shortageRes = await apiRequest(`/api/orders/lines/${flowLine.id}/shortage`, 'POST', {
        actualQtyFound: 3,
        notes: 'Faltante en nivel 1. Se requieren 7 unidades adicionales desde reserva.',
    }, picker1.token);
    assert('Registro de faltante (POST shortage)', shortageRes.status === 200, `Faltante: ${shortageRes.data?.missingQty} unidades`, shortageRes.durationMs);
    const replenishmentOrder = shortageRes.data?.replenishmentOrder;
    const inventoryAuditOrder = shortageRes.data?.inventoryOrder;
    assert('Orden de reposición generada automáticamente', !!replenishmentOrder, `Número: ${replenishmentOrder?.order_number}`);
    assert('Orden de auditoría de inventario generada automáticamente', !!inventoryAuditOrder, `Número: ${inventoryAuditOrder?.order_number}`);
    // Verificar estado AWAITING_LOCATION en la orden de reposición
    const repCheckRes = await apiRequest(`/api/orders/${replenishmentOrder.id}`, 'GET', undefined, centralToken);
    assert('Orden de reposición creada en estado AWAITING_LOCATION', repCheckRes.data?.status === 'AWAITING_LOCATION', `Estado: ${repCheckRes.data?.status}`);
    // Verificar que ningún autoelevador la ve mientras esté en AWAITING_LOCATION
    const clark1 = userMap.get('clark1');
    const clarkPendingBefore = await apiRequest('/api/orders?status=PENDING&filterByMyRole=true', 'GET', undefined, clark1.token);
    const repVisibleBefore = clarkPendingBefore.data.some((o) => o.id === replenishmentOrder.id);
    assert('Ningún autoelevador ve la orden mientras está en AWAITING_LOCATION', repVisibleBefore === false, `Órdenes visibles para Clark: ${clarkPendingBefore.data.length}`);
    // Supervisor Central define la coordenada en altura
    console.log('  ⚡ Supervisor Central asigna coordenada en altura PAS-02-RACK-05-N4...');
    const setSourceRes = await apiRequest(`/api/orders/${replenishmentOrder.id}/set-source-location`, 'PATCH', {
        sourceLocation: 'PAS-02-RACK-05-N4',
        palletId: 'PAL-IPA-1092',
    }, centralToken);
    assert('Central asigna coordenada de origen en altura (PATCH set-source-location)', setSourceRes.status === 200 && setSourceRes.data?.status === 'PENDING', `Nuevo estado: ${setSourceRes.data?.status}, Origen: ${setSourceRes.data?.sourceLocation}`, setSourceRes.durationMs);
    // Ahora el autoelevador debe verla disponible en su listado PENDING
    const clarkPendingAfter = await apiRequest('/api/orders?status=PENDING&filterByMyRole=true', 'GET', undefined, clark1.token);
    const repVisibleAfter = clarkPendingAfter.data.some((o) => o.id === replenishmentOrder.id);
    assert('Autoelevador clark1 ahora SÍ ve la tarea de reposición liberada', repVisibleAfter === true, undefined, clarkPendingAfter.durationMs);
    // Clark 1 toma la tarea de reposición
    const clarkAssignRes = await apiRequest(`/api/orders/${replenishmentOrder.id}/assign`, 'POST', {}, clark1.token);
    assert('Clark1 toma la tarea de reposición', clarkAssignRes.status === 200, undefined, clarkAssignRes.durationMs);
    // Detalle de líneas de reposición
    const repDetails = await apiRequest(`/api/orders/${replenishmentOrder.id}`, 'GET', undefined, clark1.token);
    const repLine = repDetails.data.lines[0];
    assert('Línea de reposición cargada', !!repLine, `Origen: ${repLine.source_location}, Destino: ${repLine.target_location}`);
    // Clark 1 confirma Paso 1: OUT (Retiro en altura)
    console.log('  ⚡ Clark1 confirma Paso 1 OUT (Retiro)...');
    const confirmOutRes = await apiRequest(`/api/orders/lines/${repLine.id}/confirm`, 'POST', {
        step: 'OUT',
        scannedLocation: 'PAS-02-RACK-05-N4',
    }, clark1.token);
    assert('Paso 1 OUT (Retiro en altura) confirmado exitosamente', confirmOutRes.status === 200 && confirmOutRes.data?.nextStep === 'IN', `Próximo paso: ${confirmOutRes.data?.nextStep}`, confirmOutRes.durationMs);
    // Clark 1 confirma Paso 2: IN (Entrega en zona de picking)
    console.log('  ⚡ Clark1 confirma Paso 2 IN (Entrega)...');
    const confirmInRes = await apiRequest(`/api/orders/lines/${repLine.id}/confirm`, 'POST', {
        step: 'IN',
        scannedTargetLocation: repLine.target_location,
    }, clark1.token);
    assert('Paso 2 IN (Entrega en picking) confirmado exitosamente', confirmInRes.status === 200 && confirmInRes.data?.nextStep === 'FINISHED', `Próximo paso: ${confirmInRes.data?.nextStep}`, confirmInRes.durationMs);
    // Clark 1 completa la orden de transferencia
    const repCompleteRes = await apiRequest(`/api/orders/${replenishmentOrder.id}/complete`, 'POST', {}, clark1.token);
    assert('Clark1 completa la orden de reposición', repCompleteRes.status === 200, `Duración: ${repCompleteRes.data?.durationSeconds}s`, repCompleteRes.durationMs);
    // Verificar que la orden de picking original se repriorizó a HIGH
    const originalOrderCheck = await apiRequest(`/api/orders/${flowOrderId}`, 'GET', undefined, centralToken);
    const isHighPriority = originalOrderCheck.data?.priority === 'HIGH';
    const hasReplacedNote = String(originalOrderCheck.data?.notes || '').includes('MERCADERÍA REAPROVISIONADA');
    assert('Orden de picking original repriorizada automáticamente a HIGH', isHighPriority && hasReplacedNote, `Prioridad: ${originalOrderCheck.data?.priority}, Notas: "${originalOrderCheck.data?.notes}"`);
    // Picker 1 completa la recolección y registra ubicación de dejada
    console.log('  ⚡ Picker1 finaliza la recolección y registra dejada en EXPEDICION-DOCK-02...');
    const flowCompleteRes = await apiRequest(`/api/orders/${flowOrderId}/complete`, 'POST', {
        dropoffLocation: 'EXPEDICION-DOCK-02',
    }, picker1.token);
    assert('Picker1 finaliza orden original con ubicación de dejada registrada', flowCompleteRes.status === 200, `Estado final: ${flowCompleteRes.data?.finalStatus}, Dejada: EXPEDICION-DOCK-02, Esfuerzo: ${flowCompleteRes.data?.durationSeconds}s`, flowCompleteRes.durationMs);
    // -------------------------------------------------------------------------
    // PASO 4: Escenario C - Tareas de Inventario en Paralelo
    // -------------------------------------------------------------------------
    console.log('\n--- PASO 4: Escenario C - Tareas de Inventario en Paralelo (lider1 y lider2) ---');
    // Usamos la orden de auditoría generada por el quiebre y creamos una segunda orden de inventario
    const invOrder1Id = inventoryAuditOrder.id;
    const inv2Number = `ORD-INV-PARAL-${Date.now().toString().slice(-4)}`;
    const createInv2 = await apiRequest('/api/orders', 'POST', {
        orderNumber: inv2Number,
        taskType: 'INVENTORY',
        priority: 'NORMAL',
        notes: 'Auditoría cíclica pasillo 03',
        lines: [
            {
                sku: 'SKU-VINO-MALBEC',
                description: 'Vino Tinto Malbec Reserva 750ml',
                sourceLocation: 'PAS-03-RACK-01-N2',
                expectedQty: 24,
            },
        ],
    }, centralToken);
    assert('Creación de segunda orden de inventario', createInv2.status === 201, `ID: ${createInv2.data?.order?.id}`, createInv2.durationMs);
    const invOrder2Id = createInv2.data?.order?.id;
    const lider1 = userMap.get('lider1');
    const lider2 = userMap.get('lider2');
    // Asignación concurrente de tareas de inventario
    console.log('  ⚡ Lider1 y Lider2 toman sus órdenes de inventario en paralelo...');
    const invAssignStart = performance.now();
    const [assignInv1, assignInv2] = await Promise.all([
        apiRequest(`/api/orders/${invOrder1Id}/assign`, 'POST', {}, lider1.token),
        apiRequest(`/api/orders/${invOrder2Id}/assign`, 'POST', {}, lider2.token),
    ]);
    const invAssignMs = Math.round(performance.now() - invAssignStart);
    assert('Lider1 toma Orden 1 de Inventario', assignInv1.status === 200, undefined, assignInv1.durationMs);
    assert('Lider2 toma Orden 2 de Inventario', assignInv2.status === 200, undefined, assignInv2.durationMs);
    assert('Asignación paralela de inventario sin bloqueos mutuos', assignInv1.status === 200 && assignInv2.status === 200, `Total: ${invAssignMs}ms`);
    // Obtener líneas para confirmar conteos físicos
    const inv1Details = await apiRequest(`/api/orders/${invOrder1Id}`, 'GET', undefined, lider1.token);
    const inv2Details = await apiRequest(`/api/orders/${invOrder2Id}`, 'GET', undefined, lider2.token);
    const inv1Line = inv1Details.data.lines[0];
    const inv2Line = inv2Details.data.lines[0];
    // Confirmar auditorías físicas en paralelo
    console.log('  ⚡ Lider1 y Lider2 confirman conteos físicos en paralelo...');
    const [confirmInv1, confirmInv2] = await Promise.all([
        apiRequest(`/api/orders/lines/${inv1Line.id}/confirm`, 'POST', {
            confirmedQty: 3,
            scannedLocation: inv1Line.source_location,
        }, lider1.token),
        apiRequest(`/api/orders/lines/${inv2Line.id}/confirm`, 'POST', {
            confirmedQty: 24,
            scannedLocation: inv2Line.source_location,
        }, lider2.token),
    ]);
    assert('Lider1 confirma auditoría física de quiebre', confirmInv1.status === 200, `Contadas: 3 unidades`, confirmInv1.durationMs);
    assert('Lider2 confirma auditoría cíclica', confirmInv2.status === 200, `Contadas: 24 unidades`, confirmInv2.durationMs);
    // Completar ambas órdenes en paralelo
    const [completeInv1, completeInv2] = await Promise.all([
        apiRequest(`/api/orders/${invOrder1Id}/complete`, 'POST', {}, lider1.token),
        apiRequest(`/api/orders/${invOrder2Id}/complete`, 'POST', {}, lider2.token),
    ]);
    assert('Lider1 finaliza orden de auditoría', completeInv1.status === 200, `Esfuerzo: ${completeInv1.data?.durationSeconds}s`, completeInv1.durationMs);
    assert('Lider2 finaliza orden de inventario cíclica', completeInv2.status === 200, `Esfuerzo: ${completeInv2.data?.durationSeconds}s`, completeInv2.durationMs);
    // -------------------------------------------------------------------------
    // PASO 5: Operación de Despacho (control1 y control2)
    // -------------------------------------------------------------------------
    console.log('\n--- PASO 5: Validación Operativa de Controladores de Despacho ---');
    const dispatchOrderNum = `ORD-DISPATCH-${Date.now().toString().slice(-4)}`;
    const createDispatch = await apiRequest('/api/orders', 'POST', {
        orderNumber: dispatchOrderNum,
        taskType: 'DISPATCH',
        priority: 'HIGH',
        notes: 'Control final de carga muelle 1',
        lines: [
            {
                sku: 'SKU-DISP-PACKS',
                description: 'Pallet Consolidado Cliente Mayorista',
                sourceLocation: 'EXPEDICION-DOCK-02',
                expectedQty: 4,
            },
        ],
    }, centralToken);
    assert('Creación de orden de despacho', createDispatch.status === 201, undefined, createDispatch.durationMs);
    const dispatchId = createDispatch.data?.order?.id;
    const control1 = userMap.get('control1');
    const control2 = userMap.get('control2');
    const assignDispatchRes = await apiRequest(`/api/orders/${dispatchId}/assign`, 'POST', {}, control1.token);
    assert('Controlador control1 toma la orden de despacho', assignDispatchRes.status === 200, undefined, assignDispatchRes.durationMs);
    const dispatchDetails = await apiRequest(`/api/orders/${dispatchId}`, 'GET', undefined, control1.token);
    const dispatchLine = dispatchDetails.data.lines[0];
    const confirmDispatchRes = await apiRequest(`/api/orders/lines/${dispatchLine.id}/confirm`, 'POST', {
        confirmedQty: 4,
        packagesCount: 4,
        scannedLocation: 'EXPEDICION-DOCK-02',
    }, control1.token);
    assert('Controlador 1 confirma bultos cargados', confirmDispatchRes.status === 200, `Bultos: 4`, confirmDispatchRes.durationMs);
    const completeDispatchRes = await apiRequest(`/api/orders/${dispatchId}/complete`, 'POST', { dropoffLocation: 'CAMION-PATENTE-AE123CD' }, control1.token);
    assert('Controlador 1 completa despacho a camión', completeDispatchRes.status === 200, `Esfuerzo: ${completeDispatchRes.data?.durationSeconds}s`, completeDispatchRes.durationMs);
    // -------------------------------------------------------------------------
    // PASO 6: Escenario D - Telemetría de Esfuerzo y Dataset de Machine Learning
    // -------------------------------------------------------------------------
    console.log('\n--- PASO 6: Escenario D - Telemetría de Esfuerzo y Dataset Machine Learning ---');
    // Listar todas las órdenes del tenant
    const allOrdersRes = await apiRequest('/api/orders', 'GET', undefined, centralToken);
    assert('Consulta del listado consolidado de órdenes', allOrdersRes.status === 200, `Total: ${allOrdersRes.data.length} órdenes`, allOrdersRes.durationMs);
    const orders = allOrdersRes.data;
    const completedOrders = orders.filter((o) => ['COMPLETED', 'WITH_ISSUE'].includes(o.status));
    console.log(`  📊 Analizando ${completedOrders.length} órdenes finalizadas en la sesión...`);
    let allDurationValid = true;
    let minDuration = 999999;
    let maxDuration = 0;
    completedOrders.forEach((o) => {
        const dur = Number(o.duration_seconds);
        if (!dur || dur <= 0) {
            allDurationValid = false;
            console.error(`    ❌ Orden ${o.order_number} tiene duration_seconds inválido: ${o.duration_seconds}`);
        }
        else {
            if (dur < minDuration)
                minDuration = dur;
            if (dur > maxDuration)
                maxDuration = dur;
            console.log(`    - [${o.task_type}] ${o.order_number} -> Duración: ${dur}s | Ítems: ${o.total_items_count} | Ubicaciones: ${o.distinct_locations_count} | Operario: ${o.assigned_user_name || 'N/A'}`);
        }
    });
    assert('Todas las órdenes finalizadas registraron duración en segundos (duration_seconds > 0)', allDurationValid && completedOrders.length > 0, `Muestras: ${completedOrders.length}, Rango: [${minDuration}s - ${maxDuration}s]`);
    // Consultar endpoint de telemetría de turnos y Machine Learning
    const shiftRes = await apiRequest('/api/orders/metrics/shift-prediction', 'GET', undefined, centralToken);
    assert('Endpoint GET /api/orders/metrics/shift-prediction responde HTTP 200', shiftRes.status === 200, undefined, shiftRes.durationMs);
    const shiftData = shiftRes.data;
    assert('totalHistoricalSamples coincide con las órdenes completadas', shiftData?.totalHistoricalSamples >= completedOrders.length, `Muestras: ${shiftData?.totalHistoricalSamples}`);
    assert('Promedio de segundos por orden calculado (avgSecondsPerOrder > 0)', shiftData?.benchmarks?.avgSecondsPerOrder > 0, `Promedio: ${shiftData?.benchmarks?.avgSecondsPerOrder} seg (${shiftData?.benchmarks?.avgMinutesPerOrder} min)`);
    assert('Estimación de órdenes por turno de 8hs calculada (> 0)', shiftData?.benchmarks?.estimatedOrdersPerOperatorShift > 0, `Capacidad estimada: ${shiftData?.benchmarks?.estimatedOrdersPerOperatorShift} órdenes/operario/turno`);
    assert('El dataset para Machine Learning contiene registros válidos', Array.isArray(shiftData?.dataset) && shiftData.dataset.length > 0, `${shiftData?.dataset?.length} filas`);
    // Consultar endpoint de exportación CSV para Scikit-learn / XGBoost
    const csvRes = await apiRequest('/api/orders/metrics/ml-dataset.csv', 'GET', undefined, centralToken);
    assert('Descarga de Dataset CSV (GET /api/orders/metrics/ml-dataset.csv)', csvRes.status === 200, undefined, csvRes.durationMs);
    const csvContent = String(csvRes.data || '');
    const csvLines = csvContent.split('\n').filter((l) => l.trim().length > 0);
    const csvHeader = csvLines[0] || '';
    const expectedColumns = ['order_id', 'order_number', 'task_type', 'duration_seconds'];
    const headerOk = expectedColumns.every((col) => csvHeader.includes(col));
    assert('Estructura de cabecera CSV correcta para features de ML', headerOk, `Cabecera: ${csvHeader}`);
    assert('CSV contiene líneas de datos con variables de esfuerzo pobladas', csvLines.length > 1, `${csvLines.length - 1} registros de entrenamiento`);
    // -------------------------------------------------------------------------
    // REPORTE FINAL CONSOLIDADO
    // -------------------------------------------------------------------------
    console.log('\n======================================================================');
    console.log('📋 REPORTE DE RESULTADOS - SIMULACIÓN CONCURRENTE Y PRUEBA DE ESTRÉS');
    console.log('======================================================================');
    const totalTests = assertions.length;
    const passedTests = assertions.filter((a) => a.passed).length;
    const failedTests = assertions.filter((a) => !a.passed).length;
    const successRate = ((passedTests / totalTests) * 100).toFixed(1);
    console.log(`Total Aserciones Evaluadas:  ${totalTests}`);
    console.log(`Exitosas:                    ${passedTests} (✅ ${successRate}%)`);
    console.log(`Fallidas:                    ${failedTests}`);
    console.log('----------------------------------------------------------------------');
    console.log('Resumen de Colaboradores Participantes (10 Activos):');
    virtualTeam.forEach((m) => {
        console.log(`  - [${m.role.padEnd(14)}] ${m.username.padEnd(10)}: Token activo, ID ${m.id}`);
    });
    console.log('----------------------------------------------------------------------');
    console.log(`Métricas ML Turno (Productivo: 7hs / 25200 seg):`);
    console.log(`  - Órdenes Analizadas:       ${shiftData?.totalHistoricalSamples}`);
    console.log(`  - Tiempo Promedio / Orden:  ${shiftData?.benchmarks?.avgSecondsPerOrder} seg`);
    console.log(`  - Capacidad Turno 8 Horas:  ${shiftData?.benchmarks?.estimatedOrdersPerOperatorShift} órdenes/operario`);
    console.log('======================================================================');
    if (failedTests > 0) {
        console.error(`\n❌ ERROR: Hubo ${failedTests} aserciones fallidas.`);
        process.exit(1);
    }
    else {
        console.log(`\n🌟 TODAS LAS PRUEBAS CONCURRENTES Y VARIABLES FINALIZARON EXITOSAMENTE AL 100%.`);
        process.exit(0);
    }
}
runSimulation().catch((err) => {
    console.error('Error fatal no capturado en la simulación:', err);
    process.exit(1);
});
