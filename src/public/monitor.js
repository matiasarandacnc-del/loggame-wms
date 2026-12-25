// ============================================================================
// LOGGAME WMS — TORRE DE CONTROL & MONITOR DE PLANTA (3D ISOMÉTRICO + ANDON)
// ============================================================================
// Soporta dos modos visuales intercambiables en 1 clic:
//   1. '3d'   -> Mapa Planta 3D Isométrico estilo "Tiles Survive!" (Three.js)
//                con layout real de Centro de Distribución (Recepción izq.,
//                Oficina vidriada central, Racks paralelos atrás/centro,
//                Picking & Despacho derecha/frente).
//   2. 'corp' -> Tablero Andon / Corporativo para TVs de líderes de sector.
// ============================================================================

const MonitorState = {
  isOpen: false,
  mode: '3d', // '3d' | 'corp'
  sector: 'all', // 'all' | 'receiving' | 'warehouse' | 'picking'
  slaMinutes: 45,
  autoRotate: false,
  demoSimMode: false,
  data: null,
  pollTimer: null,
  rotateTimer: null,
  lastPickedTotal: null,
  lastPalletsCompleted: null,
  three: {
    initialized: false,
    scene: null,
    camera: null,
    renderer: null,
    rafId: null,
    clock: null,
    raycaster: null,
    mouse: null,
    clickZones: [],
    dynamicGroup: null,
    animatedForklifts: [],
    animatedWorkers: [],
    animatedTrucks: [],
    delayedTruckAnchors: [],
    zoneAnchors: {},
    camTarget: { x: 0, z: 2.5, zoom: 0.96 },
    camCurrent: { x: 0, z: 2.5, zoom: 0.96 },
    isDragging: false,
    dragStart: { x: 0, y: 0 },
    dragMoved: false,
    frustumSize: 48
  }
};

// Leer parámetros iniciales de URL (para dejar links fijos en TVs de líderes)
function parseMonitorUrlParams() {
  try {
    const params = new URLSearchParams(window.location.search);
    const sec = params.get('sector');
    const mod = params.get('mode');
    const sla = Number(params.get('sla'));
    if (sec && ['all', 'receiving', 'warehouse', 'picking'].includes(sec)) {
      MonitorState.sector = sec;
    }
    if (mod && ['3d', 'corp'].includes(mod)) {
      MonitorState.mode = mod;
    }
    if (Number.isFinite(sla) && sla >= 5 && sla <= 240) {
      MonitorState.slaMinutes = sla;
    }
  } catch (e) {}
}

// Abrir la Torre de Control (desde botón del Jefe o login directo rol MONITOR)
function openPlantMonitor(initialSector = null, initialMode = null) {
  parseMonitorUrlParams();
  if (initialSector) MonitorState.sector = initialSector;
  if (initialMode) MonitorState.mode = initialMode;

  MonitorState.isOpen = true;

  // Mostrar vista monitor y ocultar barra principal si es rol MONITOR
  showView('viewMonitor');

  const isMonitorOnlyRole = currentUser && currentUser.role === 'MONITOR';
  const btnBack = document.getElementById('btnMonitorBackToCentral');
  if (btnBack) {
    if (isMonitorOnlyRole) {
      btnBack.classList.add('hidden');
    } else {
      btnBack.classList.remove('hidden');
    }
  }

  const mainHeader = document.querySelector('body > header');
  if (mainHeader) {
    mainHeader.classList.add('hidden');
  }

  const slaSel = document.getElementById('monitorSlaSelect');
  if (slaSel) slaSel.value = String(MonitorState.slaMinutes);

  applyMonitorModeUI();
  applyMonitorSectorUI();

  // Inicializar 3D en el próximo frame para asegurar dimensiones reales del contenedor
  requestAnimationFrame(() => {
    if (MonitorState.mode === '3d') {
      initMonitor3DScene();
      resizeMonitor3D();
    }
    fetchMonitorLiveData();
  });

  // Polling en vivo cada 10 segundos
  if (MonitorState.pollTimer) clearInterval(MonitorState.pollTimer);
  MonitorState.pollTimer = setInterval(() => {
    if (MonitorState.isOpen) fetchMonitorLiveData();
  }, 10000);

  if (typeof refreshIcons === 'function') refreshIcons();
}

// Cerrar Torre de Control y volver al Panel del Jefe
function closePlantMonitor() {
  MonitorState.isOpen = false;
  if (MonitorState.pollTimer) {
    clearInterval(MonitorState.pollTimer);
    MonitorState.pollTimer = null;
  }
  if (MonitorState.rotateTimer) {
    clearInterval(MonitorState.rotateTimer);
    MonitorState.rotateTimer = null;
  }
  MonitorState.autoRotate = false;
  stopMonitor3DLoop();

  const mainHeader = document.querySelector('body > header');
  if (mainHeader) mainHeader.classList.remove('hidden');

  if (document.fullscreenElement && document.exitFullscreen) {
    document.exitFullscreen().catch(() => {});
  }

  if (currentUser && currentUser.role === 'SUPERADMIN') {
    showView('viewSuperadmin');
  } else if (currentUser && currentUser.role === 'CENTRAL') {
    showView('viewCentral');
    if (typeof loadCentralDashboard === 'function') loadCentralDashboard();
  } else {
    showView('viewOperative');
  }
}

// Cambiar entre Modo Planta 3D y Modo Corporativo
function setMonitorMode(mode) {
  MonitorState.mode = mode === 'corp' ? 'corp' : '3d';
  applyMonitorModeUI();
  if (MonitorState.mode === '3d') {
    requestAnimationFrame(() => {
      initMonitor3DScene();
      resizeMonitor3D();
      startMonitor3DLoop();
      updateMonitor3DEntities();
      focusMonitor3DCamera(MonitorState.sector);
    });
  } else {
    stopMonitor3DLoop();
    renderCorporateMonitorView();
  }
}

function applyMonitorModeUI() {
  const btnCorp = document.getElementById('btnMonitorModeCorp');
  const btn3d = document.getElementById('btnMonitorMode3D');
  const cont3d = document.getElementById('monitor3DContainer');
  const contCorp = document.getElementById('monitorCorpContainer');

  if (MonitorState.mode === '3d') {
    if (cont3d) cont3d.classList.remove('hidden');
    if (contCorp) contCorp.classList.add('hidden');
    if (btn3d) {
      btn3d.className = 'px-3 py-1.5 rounded-lg text-xs font-black transition flex items-center gap-1.5 bg-cyan-500 text-slate-950 shadow-[0_0_16px_rgba(6,182,212,0.55)] cursor-pointer';
    }
    if (btnCorp) {
      btnCorp.className = 'px-3 py-1.5 rounded-lg text-xs font-bold transition flex items-center gap-1.5 text-slate-300 hover:text-white hover:bg-slate-700/60 cursor-pointer';
    }
  } else {
    if (cont3d) cont3d.classList.add('hidden');
    if (contCorp) contCorp.classList.remove('hidden');
    if (btnCorp) {
      btnCorp.className = 'px-3 py-1.5 rounded-lg text-xs font-black transition flex items-center gap-1.5 bg-blue-600 text-white shadow-[0_0_14px_rgba(37,99,235,0.5)] cursor-pointer';
    }
    if (btn3d) {
      btn3d.className = 'px-3 py-1.5 rounded-lg text-xs font-bold transition flex items-center gap-1.5 text-slate-300 hover:text-white hover:bg-slate-700/60 cursor-pointer';
    }
  }
}

// Cambiar sector enfocado ('all', 'receiving', 'warehouse', 'picking')
function setMonitorSector(sector) {
  MonitorState.sector = sector;
  applyMonitorSectorUI();
  if (MonitorState.mode === '3d') {
    focusMonitor3DCamera(sector);
    renderMonitor3DSectorDrawer();
  } else {
    renderCorporateMonitorView();
  }
}

function applyMonitorSectorUI() {
  const map = {
    all: 'btnMonitorSecAll',
    receiving: 'btnMonitorSecReceiving',
    warehouse: 'btnMonitorSecWarehouse',
    picking: 'btnMonitorSecPicking'
  };
  Object.entries(map).forEach(([sec, id]) => {
    const el = document.getElementById(id);
    if (!el) return;
    if (sec === MonitorState.sector) {
      el.className = 'px-3.5 py-1.5 rounded-full text-xs font-black transition flex items-center gap-1.5 bg-white text-slate-950 shadow-md ring-2 ring-cyan-400 cursor-pointer';
    } else {
      el.className = 'px-3.5 py-1.5 rounded-full text-xs font-bold transition flex items-center gap-1.5 bg-slate-800/80 text-slate-200 hover:bg-slate-700 border border-slate-600/70 cursor-pointer';
    }
  });
}

function changeMonitorSla(val) {
  const num = Number(val);
  if (Number.isFinite(num) && num >= 5) {
    MonitorState.slaMinutes = num;
    fetchMonitorLiveData();
  }
}

function toggleMonitorFullscreen() {
  const el = document.getElementById('viewMonitor');
  if (!el) return;
  if (!document.fullscreenElement) {
    el.requestFullscreen?.().catch(() => {});
  } else {
    document.exitFullscreen?.().catch(() => {});
  }
}

function toggleMonitorAutoRotate() {
  MonitorState.autoRotate = !MonitorState.autoRotate;
  const btn = document.getElementById('btnMonitorAutoRotate');
  if (btn) {
    if (MonitorState.autoRotate) {
      btn.className = 'px-2.5 py-1.5 rounded-lg text-[11px] font-black bg-emerald-500/20 text-emerald-300 border border-emerald-400/50 flex items-center gap-1 cursor-pointer';
      btn.innerHTML = '<span>🔄 Rotando (20s)</span>';
    } else {
      btn.className = 'px-2.5 py-1.5 rounded-lg text-[11px] font-bold bg-slate-800/90 text-slate-300 hover:text-white border border-slate-700 flex items-center gap-1 cursor-pointer';
      btn.innerHTML = '<span>🔄 Rotar TV</span>';
    }
  }
  if (MonitorState.rotateTimer) {
    clearInterval(MonitorState.rotateTimer);
    MonitorState.rotateTimer = null;
  }
  if (MonitorState.autoRotate) {
    const seq = ['all', 'receiving', 'warehouse', 'picking'];
    MonitorState.rotateTimer = setInterval(() => {
      if (!MonitorState.isOpen) return;
      const idx = seq.indexOf(MonitorState.sector);
      const next = seq[(idx + 1) % seq.length];
      setMonitorSector(next);
    }, 20000);
  }
}

function toggleMonitorDemoSimulation() {
  MonitorState.demoSimMode = !MonitorState.demoSimMode;
  const btn = document.getElementById('btnMonitorDemoSim');
  if (btn) {
    if (MonitorState.demoSimMode) {
      btn.className = 'px-2.5 py-1.5 rounded-lg text-[11px] font-black bg-amber-400 text-slate-950 shadow-sm flex items-center gap-1 cursor-pointer';
      btn.innerHTML = '<span>✨ Demo Viva ON</span>';
    } else {
      btn.className = 'px-2.5 py-1.5 rounded-lg text-[11px] font-bold bg-slate-800/90 text-slate-300 hover:text-white border border-slate-700 flex items-center gap-1 cursor-pointer';
      btn.innerHTML = '<span>✨ Simular Demo</span>';
    }
  }
  fetchMonitorLiveData();
}

function copyMonitorTvLink() {
  const url = `${window.location.origin}${window.location.pathname}?sector=${MonitorState.sector}&mode=${MonitorState.mode}&sla=${MonitorState.slaMinutes}`;
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(url).then(() => {
      if (typeof showQuickNotificationToast === 'function') {
        showQuickNotificationToast(`📺 Enlace copiado para TV (${MonitorState.sector.toUpperCase()}): inicia sesión con usuario 'monitor'`);
      } else {
        alert(`Enlace copiado:\n${url}\n\nAbre este link en el televisor del sector e ingresa con el usuario 'monitor' (clave 123456).`);
      }
    }).catch(() => {
      prompt('Copia este enlace para el monitor del sector:', url);
    });
  } else {
    prompt('Copia este enlace para el monitor del sector:', url);
  }
}

// Datos simulados enriquecidos (solo cuando el Jefe activa el botón "✨ Simular Demo")
function buildDemoSimulationData(baseData) {
  const tenantName = baseData?.tenant?.name || 'Logística Demo SRL';
  return {
    timestamp: new Date().toISOString(),
    tenant: { name: `${tenantName} (MODO DEMO)` },
    slaMinutes: MonitorState.slaMinutes,
    summary: {
      healthStatus: 'ATTENTION',
      totalActivePersonnel: 10,
      totalOnlinePersonnel: 12,
      totalPersonnelRegistered: 13,
      totalOrdersActive: 11,
      totalOrdersPending: 19
    },
    receiving: {
      arrivedToday: 4,
      unloadingNow: 3,
      waitingInYard: 2,
      pendingArrivalToday: 3,
      completedToday: 2,
      avgUnloadMinutes: 38,
      maxDelayMinutes: 54,
      delayedTrucksCount: 1,
      activeWorkers: 2,
      onlineWorkers: 2,
      totalWorkers: 2,
      trucks: [
        { id: 'sim-1', code: 'TUR-2041', supplier: 'Cafés del Sur S.A.', carrier: 'TransLog Express', plate: 'AF 492 KL', driver: 'R. Morales', driverPhone: '1155441101', palletsCount: 24, dock: 'MUELLE-IN-01', timeSlot: '09:00', state: 'UNLOADING', elapsedMinutes: 32, isDelayed: false },
        { id: 'sim-2', code: 'TUR-2042', supplier: 'Distribuidora Norte', carrier: 'Fletes Sur', plate: 'AE 810 MP', driver: 'D. Giménez', driverPhone: '1155441102', palletsCount: 18, dock: 'MUELLE-IN-02', timeSlot: '10:30', state: 'UNLOADING', elapsedMinutes: 24, isDelayed: false },
        { id: 'sim-3', code: 'TUR-2043', supplier: 'Bebidas Andinas', carrier: 'Logística Cuyo', plate: 'AG 115 TR', driver: 'M. Paredes', driverPhone: '1155441103', palletsCount: 30, dock: 'MUELLE-IN-03', timeSlot: '11:00', state: 'UNLOADING', elapsedMinutes: 19, isDelayed: false },
        { id: 'sim-4', code: 'TUR-2044', supplier: 'Importadora Pacífico', carrier: 'Cargo Express', plate: 'AD 902 ZZ', driver: 'L. Cáceres', driverPhone: '1155441104', palletsCount: 22, queuePosition: 1, dock: 'PLAYA ESPERA', timeSlot: '11:30', state: 'WAITING', elapsedMinutes: 54, isDelayed: true },
        { id: 'sim-5', code: 'TUR-2045', supplier: 'Lácteos del Valle', carrier: 'FríoTrans', plate: 'AF 773 BV', driver: 'E. Sosa', driverPhone: '1155441105', palletsCount: 16, queuePosition: 2, dock: 'PLAYA ESPERA', timeSlot: '13:00', state: 'WAITING', elapsedMinutes: 18, isDelayed: false },
        { id: 'sim-6', code: 'TUR-2046', supplier: 'Molinos Central', carrier: 'Transporte Río', plate: 'S/D', driver: 'Pendiente', palletsCount: 20, dock: 'MUELLE-IN-01', timeSlot: '15:00', state: 'EXPECTED', elapsedMinutes: 0, isDelayed: false },
        { id: 'sim-7', code: 'TUR-2047', supplier: 'Alimentos Austral', carrier: 'Rutas Argentinas', plate: 'S/D', driver: 'Pendiente', palletsCount: 14, dock: 'MUELLE-IN-02', timeSlot: '16:30', state: 'EXPECTED', elapsedMinutes: 0, isDelayed: false },
        { id: 'sim-8', code: 'TUR-2048', supplier: 'Envases del Plata', carrier: 'Expreso Litoral', plate: 'S/D', driver: 'Pendiente', palletsCount: 28, dock: 'MUELLE-IN-04', timeSlot: '17:30', state: 'EXPECTED', elapsedMinutes: 0, isDelayed: false }
      ]
    },
    pickingDispatch: {
      pending: 12,
      pickingNow: 5,
      pickedReady: 6,
      pickedTotal: 34,
      confirmed: 9,
      dispatched: 28,
      remitosToday: 28,
      avgPickMinutes: 6.4,
      activePickers: 4,
      activeCheckers: 2,
      activeWorkers: 6,
      onlineWorkers: 7,
      totalWorkers: 7,
      orders: [
        { id: 'po-1', orderNumber: 'PED-8841', priority: 'HIGH', status: 'IN_PROGRESS', stage: 'PICKING', assignedUser: 'Carlos (Pickeador)', completedLines: 5, totalLines: 7, targetLocation: 'MUELLE-01', elapsedMinutes: 8 },
        { id: 'po-2', orderNumber: 'PED-8842', priority: 'HIGH', status: 'IN_PROGRESS', stage: 'PICKING', assignedUser: 'Lucía (Pickeadora)', completedLines: 3, totalLines: 6, targetLocation: 'MUELLE-02', elapsedMinutes: 6 },
        { id: 'po-3', orderNumber: 'PED-8843', priority: 'NORMAL', status: 'IN_PROGRESS', stage: 'PICKING', assignedUser: 'Martín (Pickeador)', completedLines: 2, totalLines: 4, targetLocation: 'MESA-A', elapsedMinutes: 4 },
        { id: 'po-4', orderNumber: 'PED-8844', priority: 'HIGH', status: 'PENDING', stage: 'PENDING', assignedUser: 'Sin asignar', completedLines: 0, totalLines: 9, targetLocation: 'MUELLE-01', elapsedMinutes: 14 },
        { id: 'po-5', orderNumber: 'PED-8845', priority: 'NORMAL', status: 'PENDING', stage: 'PENDING', assignedUser: 'Sin asignar', completedLines: 0, totalLines: 5, targetLocation: 'MUELLE-03', elapsedMinutes: 11 },
        { id: 'po-6', orderNumber: 'PED-8839', priority: 'NORMAL', status: 'COMPLETED', stage: 'PICKED_READY', assignedUser: 'Roberto Gomez', completedLines: 6, totalLines: 6, targetLocation: 'MESA-CONTROL-A', elapsedMinutes: 9 }
      ]
    },
    warehouse: {
      palletsMovingNow: 4,
      palletsPending: 5,
      palletsCompletedToday: 22,
      tasksInProgress: 2,
      tasksPending: 5,
      tasksCompletedTotal: 22,
      inventoryTasksPending: 3,
      inventoryTasksInProgress: 1,
      inventoryCompletedToday: 4,
      activeInventoryWorkers: 2,
      totalInventoryWorkers: 2,
      inventoryTasks: [
        { id: 'inv-1', orderNumber: 'INV-301', priority: 'HIGH', status: 'IN_PROGRESS', assignedUser: 'Romina (Líder Inv.)', locationsCount: 8, completedLines: 5, notes: 'Conteo ciego Pasillo A (quiebre detectado)', elapsedMinutes: 14 },
        { id: 'inv-2', orderNumber: 'INV-302', priority: 'NORMAL', status: 'PENDING', assignedUser: 'Gastón (Auditor Inv.)', locationsCount: 12, completedLines: 0, notes: 'Auditoría rotativa zona Bebidas', elapsedMinutes: 22 },
        { id: 'inv-3', orderNumber: 'INV-303', priority: 'HIGH', status: 'PENDING', assignedUser: 'Sin auditor asignado', locationsCount: 4, completedLines: 0, notes: 'Verificación vencimientos FEFO', elapsedMinutes: 9 }
      ],
      activeWorkers: 2,
      onlineWorkers: 2,
      totalWorkers: 2,
      totalBins: 40,
      occupiedBins: 31,
      blockedBins: 1,
      occupancyPct: 78,
      totalStockUnits: 14820,
      tasks: [
        { id: 'wt-1', orderNumber: 'REP-501', priority: 'HIGH', status: 'IN_PROGRESS', assignedUser: 'Marcos (Autoelevador)', palletsCount: 2, sourceLocation: 'A-04-03 (Altura)', targetLocation: '01-01-01 (Picking)', notes: 'Reposición automática quiebre SKU-104', elapsedMinutes: 5 },
        { id: 'wt-2', orderNumber: 'REP-502', priority: 'HIGH', status: 'IN_PROGRESS', assignedUser: 'Joaquín (Clarkista)', palletsCount: 2, sourceLocation: 'B-02-04 (Altura)', targetLocation: '01-02-01 (Picking)', notes: 'Bajada pallet completo', elapsedMinutes: 3 },
        { id: 'wt-3', orderNumber: 'REP-503', priority: 'HIGH', status: 'PENDING', assignedUser: 'En cola maquinista', palletsCount: 1, sourceLocation: 'A-01-04', targetLocation: '01-01-02', notes: 'Reposición preventiva', elapsedMinutes: 12 },
        { id: 'wt-4', orderNumber: 'REP-504', priority: 'NORMAL', status: 'PENDING', assignedUser: 'En cola maquinista', palletsCount: 2, sourceLocation: 'C-03-03', targetLocation: 'PULMON-B', notes: 'Traslado pulmón despacho', elapsedMinutes: 9 },
        { id: 'wt-5', orderNumber: 'REP-505', priority: 'NORMAL', status: 'PENDING', assignedUser: 'En cola maquinista', palletsCount: 2, sourceLocation: 'MUELLE-IN-01', targetLocation: 'B-05-02', notes: 'Guardado de recepción', elapsedMinutes: 7 }
      ]
    }
  };
}

// Fetch live data from /api/monitor/live
async function fetchMonitorLiveData() {
  const token = getAuthToken();
  if (!token) return;

  try {
    const res = await fetch(`/api/monitor/live?slaMinutes=${MonitorState.slaMinutes}`, {
      headers: { 'Authorization': `Bearer ${token}` }
    });
    if (!res.ok) return;
    let payload = await res.json();

    if (MonitorState.demoSimMode) {
      payload = buildDemoSimulationData(payload);
    }

    // Detectar incrementos reales para disparar popups +1 PEDIDO / +1 PALLET
    if (MonitorState.lastPickedTotal !== null && payload.pickingDispatch.pickedTotal > MonitorState.lastPickedTotal) {
      spawn3DFloatingPopup('picking', `+${payload.pickingDispatch.pickedTotal - MonitorState.lastPickedTotal} PEDIDO`);
    }
    if (MonitorState.lastPalletsCompleted !== null && payload.warehouse.tasksCompletedTotal > MonitorState.lastPalletsCompleted) {
      spawn3DFloatingPopup('warehouse', `+${payload.warehouse.tasksCompletedTotal - MonitorState.lastPalletsCompleted} PALLET`);
    }
    MonitorState.lastPickedTotal = payload.pickingDispatch.pickedTotal;
    MonitorState.lastPalletsCompleted = payload.warehouse.tasksCompletedTotal;

    MonitorState.data = payload;

    updateMonitorHeaderKPIs();

    if (MonitorState.mode === '3d') {
      updateMonitor3DEntities();
      updateMonitor3DKpiCards();
      renderMonitor3DSectorDrawer();
    } else {
      renderCorporateMonitorView();
    }
  } catch (err) {
    console.warn('Monitor polling error:', err);
  }
}

function updateMonitorHeaderKPIs() {
  const d = MonitorState.data;
  if (!d) return;

  const titleEl = document.getElementById('monitorTenantTitle');
  if (titleEl) titleEl.innerText = d.tenant?.name || 'Torre de Control';

  const clockEl = document.getElementById('monitorLiveClock');
  if (clockEl) {
    clockEl.innerText = new Date().toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  }
}

// ============================================================================
// MODO 1: TABLERO CORPORATIVO / ANDON (BOTONERA DE SECTORES PARA TV)
// ============================================================================
function renderCorporateMonitorView() {
  const cont = document.getElementById('monitorCorpContent');
  const d = MonitorState.data;
  if (!cont || !d) return;

  const showAll = MonitorState.sector === 'all';
  const showRec = showAll || MonitorState.sector === 'receiving';
  const showPick = showAll || MonitorState.sector === 'picking';
  const showWh = showAll || MonitorState.sector === 'warehouse';

  let html = '';

  // Resumen Superior Global cuando está en 'Planta Completa'
  if (showAll) {
    const healthCfg = d.summary.healthStatus === 'CRITICAL'
      ? { bg: 'from-rose-950/90 to-red-950/70 border-rose-500/50', dot: 'bg-rose-500 animate-ping', txt: 'ATENCIÓN CRÍTICA / DEMORAS', txtCol: 'text-rose-300' }
      : d.summary.healthStatus === 'ATTENTION'
        ? { bg: 'from-amber-950/80 to-slate-900 border-amber-500/40', dot: 'bg-amber-400 animate-pulse', txt: 'OPERACIÓN CON COLA ACTIVA', txtCol: 'text-amber-300' }
        : { bg: 'from-emerald-950/80 to-slate-900 border-emerald-500/40', dot: 'bg-emerald-400 animate-pulse', txt: 'PLANTA EN RITMO ÓPTIMO', txtCol: 'text-emerald-300' };

    html += `
      <div class="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-4">
        <div class="bg-gradient-to-br ${healthCfg.bg} border rounded-2xl p-4 flex items-center justify-between shadow-lg">
          <div>
            <div class="text-[10px] font-black uppercase tracking-widest text-slate-400">Estado de Planta</div>
            <div class="text-sm font-black ${healthCfg.txtCol} mt-1 flex items-center gap-2">
              <span class="w-2.5 h-2.5 rounded-full ${healthCfg.dot} inline-block"></span>
              <span>${healthCfg.txt}</span>
            </div>
          </div>
        </div>
        <div class="bg-slate-900/90 border border-slate-700/80 rounded-2xl p-4 shadow-lg">
          <div class="text-[10px] font-black uppercase tracking-widest text-slate-400">Personal Activo Ahora</div>
          <div class="text-3xl font-black text-cyan-300 mt-0.5">${d.summary.totalActivePersonnel} <span class="text-sm font-bold text-slate-500">/ ${d.summary.totalPersonnelRegistered} op.</span></div>
        </div>
        <div class="bg-slate-900/90 border border-slate-700/80 rounded-2xl p-4 shadow-lg">
          <div class="text-[10px] font-black uppercase tracking-widest text-slate-400">Tareas en Ejecución</div>
          <div class="text-3xl font-black text-emerald-400 mt-0.5">${d.summary.totalOrdersActive} <span class="text-sm font-bold text-slate-500">en curso</span></div>
        </div>
        <div class="bg-slate-900/90 border border-slate-700/80 rounded-2xl p-4 shadow-lg">
          <div class="text-[10px] font-black uppercase tracking-widest text-slate-400">Pendientes en Cola Total</div>
          <div class="text-3xl font-black ${d.summary.totalOrdersPending > 10 ? 'text-amber-400' : 'text-white'} mt-0.5">${d.summary.totalOrdersPending} <span class="text-sm font-bold text-slate-500">pend.</span></div>
        </div>
      </div>
    `;
  }

  html += `<div class="grid grid-cols-1 ${showAll ? 'xl:grid-cols-3' : 'max-w-6xl mx-auto'} gap-4">`;

  // ---------------------------------------------------------------------------
  // TARJETA SECTOR 1: INGRESO DE MERCADERÍA / RECEPCIÓN
  // ---------------------------------------------------------------------------
  if (showRec) {
    const r = d.receiving;
    const delayAlert = r.delayedTrucksCount > 0;
    const trucksHtml = r.trucks.length === 0
      ? `<div class="text-center py-6 text-slate-500 text-xs bg-slate-950/40 rounded-xl border border-slate-800">Sin camiones programados ni en muelle hoy.</div>`
      : r.trucks.slice(0, showAll ? 6 : 20).map(t => {
          const isRealAppt = Boolean(t.isAppointment) && !String(t.id).startsWith('sim-');
          const badge = t.state === 'COMPLETED'
            ? '<span class="px-2 py-0.5 rounded-full text-[10px] font-black bg-emerald-500/20 text-emerald-300 border border-emerald-500/30">DESCARGADO</span>'
            : t.state === 'CALLED'
              ? `<span class="px-2 py-0.5 rounded-full text-[10px] font-black bg-emerald-500/30 text-emerald-200 border border-emerald-400 animate-pulse">📢 LLAMADO → ${t.calledDock || t.dock}</span>`
              : t.state === 'UNLOADING'
                ? (t.isDelayed
                    ? '<span class="px-2 py-0.5 rounded-full text-[10px] font-black bg-rose-500/30 text-rose-200 border border-rose-500 animate-pulse">😡 DEMORADO</span>'
                    : '<span class="px-2 py-0.5 rounded-full text-[10px] font-black bg-sky-500/20 text-sky-300 border border-sky-500/40">EN DESCARGA</span>')
                : t.state === 'WAITING'
                  ? (t.isDelayed
                      ? `<span class="px-2 py-0.5 rounded-full text-[10px] font-black bg-rose-500/30 text-rose-200 border border-rose-500 animate-pulse">😡 FILA #${t.queuePosition || 1} SLA</span>`
                      : `<span class="px-2 py-0.5 rounded-full text-[10px] font-black bg-amber-500/20 text-amber-300 border border-amber-500/40">⏳ FILA #${t.queuePosition || 1}</span>`)
                  : '<span class="px-2 py-0.5 rounded-full text-[10px] font-black bg-slate-700 text-slate-300">POR LLEGAR</span>';

          let actionBar = '';
          if (isRealAppt && t.state === 'WAITING') {
            actionBar = `
              <div class="flex items-center gap-1.5 mt-2 pt-2 border-t border-slate-800/80">
                <select id="corpDockSel_${t.id}" class="bg-slate-900 border border-slate-700 text-slate-200 rounded-lg px-2 py-1 text-[10px] font-mono font-bold">
                  <option value="MUELLE-IN-01">MUELLE-IN-01</option>
                  <option value="MUELLE-IN-02">MUELLE-IN-02</option>
                  <option value="MUELLE-IN-03">MUELLE-IN-03</option>
                  <option value="MUELLE-IN-04">MUELLE-IN-04</option>
                </select>
                <button type="button" onclick="callTruckToDockFromMonitor('${t.id}', 'corpDockSel_${t.id}')" class="px-2.5 py-1 bg-emerald-600 hover:bg-emerald-500 text-white rounded-lg text-[10px] font-black cursor-pointer">
                  📢 Llamar a Puerta
                </button>
              </div>
            `;
          } else if (isRealAppt && t.state === 'CALLED') {
            actionBar = `
              <div class="flex items-center justify-between gap-2 mt-2 pt-2 border-t border-slate-800/80">
                <span class="text-[10px] ${t.driverAckAt ? 'text-emerald-300 font-bold' : 'text-amber-300'}">${t.driverAckAt ? '✅ Chofer confirmó que viene' : '📡 Esperando que ingrese a muelle...'}</span>
                <button type="button" onclick="startUnloadTruckFromMonitor('${t.id}')" class="px-2.5 py-1 bg-sky-600 hover:bg-sky-500 text-white rounded-lg text-[10px] font-black cursor-pointer">
                  🚚 Iniciar Descarga
                </button>
              </div>
            `;
          } else if (isRealAppt && t.state === 'UNLOADING') {
            actionBar = `
              <div class="flex items-center justify-end mt-2 pt-2 border-t border-slate-800/80">
                <button type="button" onclick="completeUnloadTruckFromMonitor('${t.id}')" class="px-2.5 py-1 bg-emerald-700 hover:bg-emerald-600 text-white rounded-lg text-[10px] font-black cursor-pointer">
                  ✅ Finalizar Descarga
                </button>
              </div>
            `;
          }

          return `
            <div class="p-2.5 rounded-xl bg-slate-950/60 border ${t.isDelayed ? 'border-rose-500/70' : t.state === 'CALLED' ? 'border-emerald-500/70' : 'border-slate-800'} text-xs">
              <div class="flex items-center justify-between gap-2">
                <div class="min-w-0">
                  <div class="font-bold text-white truncate">${t.supplier} <span class="font-mono text-[10px] text-slate-400">(${t.plate})</span></div>
                  <div class="text-[10px] text-slate-400">${t.dock} • Turno ${t.timeSlot}${t.palletsCount ? ` • <strong class="text-amber-300">${t.palletsCount} pal.</strong>` : ''}${t.driverPhone ? ` • 📱 ${t.driverPhone}` : ''}</div>
                </div>
                <div class="flex items-center gap-2 flex-shrink-0">
                  ${t.elapsedMinutes > 0 ? `<span class="font-mono font-black text-xs ${t.isDelayed ? 'text-rose-400' : 'text-slate-300'}">${t.elapsedMinutes}m</span>` : ''}
                  ${badge}
                </div>
              </div>
              ${actionBar}
            </div>
          `;
        }).join('');

    html += `
      <div class="bg-slate-900/95 border ${delayAlert ? 'border-rose-500/70 shadow-[0_0_25px_rgba(244,63,94,0.2)]' : 'border-slate-700/80'} rounded-3xl p-5 flex flex-col gap-4">
        <div class="flex items-center justify-between">
          <div class="flex items-center gap-2.5">
            <div class="w-10 h-10 rounded-2xl bg-sky-500/20 border border-sky-400/40 flex items-center justify-center text-xl">🚚</div>
            <div>
              <h3 class="text-base font-black text-white">1. Ingreso de Mercadería</h3>
              <p class="text-[11px] text-slate-400">Muelles de Recepción • SLA máx ${d.slaMinutes} min</p>
            </div>
          </div>
          ${showAll ? `<button onclick="setMonitorSector('receiving')" class="px-2.5 py-1 rounded-lg text-[11px] font-bold bg-slate-800 hover:bg-sky-600 text-slate-200 transition cursor-pointer">Ampliar ➔</button>` : ''}
        </div>

        <div class="grid grid-cols-2 sm:grid-cols-4 ${showAll ? 'xl:grid-cols-2' : ''} gap-2.5">
          <div class="bg-slate-950/70 border border-slate-800 rounded-2xl p-3">
            <div class="text-[10px] font-bold uppercase text-slate-400">Llegaron a Planta</div>
            <div class="text-3xl font-black text-sky-400 mt-1">${r.arrivedToday}</div>
            <div class="text-[10px] text-slate-400 mt-0.5">${r.unloadingNow} en descarga • ${r.waitingInYard} en playa</div>
          </div>
          <div class="bg-slate-950/70 border ${delayAlert ? 'border-rose-500/70 bg-rose-950/30' : 'border-slate-800'} rounded-2xl p-3">
            <div class="text-[10px] font-bold uppercase text-slate-400">Demora Descarga</div>
            <div class="text-3xl font-black ${delayAlert ? 'text-rose-400' : 'text-emerald-400'} mt-1">${r.avgUnloadMinutes}<span class="text-base">m</span></div>
            <div class="text-[10px] ${delayAlert ? 'text-rose-300 font-bold' : 'text-slate-400'} mt-0.5">${delayAlert ? `😡 ${r.delayedTrucksCount} fuera SLA (máx ${r.maxDelayMinutes}m)` : `Máx activa: ${r.maxDelayMinutes}m`}</div>
          </div>
          <div class="bg-slate-950/70 border border-slate-800 rounded-2xl p-3">
            <div class="text-[10px] font-bold uppercase text-slate-400">Vienen Hoy (Faltan)</div>
            <div class="text-3xl font-black text-amber-300 mt-1">${r.pendingArrivalToday}</div>
            <div class="text-[10px] text-slate-400 mt-0.5">Aún no se presentaron</div>
          </div>
          <div class="bg-slate-950/70 border border-slate-800 rounded-2xl p-3">
            <div class="text-[10px] font-bold uppercase text-slate-400">Personal / Completados</div>
            <div class="text-3xl font-black text-white mt-1">${r.activeWorkers}<span class="text-sm text-slate-500">/${r.totalWorkers}</span></div>
            <div class="text-[10px] text-emerald-400 mt-0.5">✓ ${r.completedToday} descargados hoy</div>
          </div>
        </div>

        <div class="space-y-1.5">
          <div class="text-[10px] font-black uppercase tracking-wider text-slate-400">Camiones & Turnos del Día</div>
          ${trucksHtml}
        </div>
      </div>
    `;
  }

  // ---------------------------------------------------------------------------
  // TARJETA SECTOR 2: PREPARACIÓN DE PEDIDOS (PICKING & DESPACHO)
  // ---------------------------------------------------------------------------
  if (showPick) {
    const p = d.pickingDispatch;
    const totalPipeline = Math.max(1, p.pending + p.pickingNow + p.pickedReady + p.dispatched);

    const ordersHtml = p.orders.length === 0
      ? `<div class="text-center py-6 text-slate-500 text-xs bg-slate-950/40 rounded-xl border border-slate-800">Sin pedidos pendientes ni en preparación.</div>`
      : p.orders.slice(0, showAll ? 5 : 15).map(o => {
          const stBadge = o.stage === 'PICKING'
            ? '<span class="px-2 py-0.5 rounded-full text-[10px] font-black bg-blue-500/20 text-blue-300 border border-blue-500/40">PICKEANDO</span>'
            : o.stage === 'PICKED_READY'
              ? '<span class="px-2 py-0.5 rounded-full text-[10px] font-black bg-purple-500/20 text-purple-300 border border-purple-500/40">A CONTROL</span>'
              : '<span class="px-2 py-0.5 rounded-full text-[10px] font-black bg-amber-500/20 text-amber-300 border border-amber-500/40">PENDIENTE</span>';

          return `
            <div class="flex items-center justify-between gap-2 p-2.5 rounded-xl bg-slate-950/60 border border-slate-800 text-xs">
              <div class="min-w-0">
                <div class="font-bold text-white flex items-center gap-1.5">
                  <span class="font-mono">${o.orderNumber}</span>
                  ${o.priority === 'HIGH' ? '<span class="text-[9px] px-1.5 py-0.2 bg-rose-500/30 text-rose-300 rounded font-black">URG</span>' : ''}
                </div>
                <div class="text-[10px] text-slate-400 truncate">${o.assignedUser} • Líneas: ${o.completedLines}/${o.totalLines}</div>
              </div>
              <div class="flex items-center gap-2 flex-shrink-0">
                <span class="font-mono text-[11px] text-slate-400">${o.elapsedMinutes}m</span>
                ${stBadge}
              </div>
            </div>
          `;
        }).join('');

    html += `
      <div class="bg-slate-900/95 border border-slate-700/80 rounded-3xl p-5 flex flex-col gap-4">
        <div class="flex items-center justify-between">
          <div class="flex items-center gap-2.5">
            <div class="w-10 h-10 rounded-2xl bg-emerald-500/20 border border-emerald-400/40 flex items-center justify-center text-xl">📦</div>
            <div>
              <h3 class="text-base font-black text-white">2. Preparado de Pedidos</h3>
              <p class="text-[11px] text-slate-400">Picking, Control & Despacho • Prom: ${p.avgPickMinutes || '—'} min</p>
            </div>
          </div>
          ${showAll ? `<button onclick="setMonitorSector('picking')" class="px-2.5 py-1 rounded-lg text-[11px] font-bold bg-slate-800 hover:bg-emerald-600 text-slate-200 transition cursor-pointer">Ampliar ➔</button>` : ''}
        </div>

        <!-- Embudo Completo en Vivo -->
        <div class="grid grid-cols-5 gap-1.5 text-center">
          <div class="bg-amber-500/10 border border-amber-500/30 rounded-xl p-2">
            <div class="text-[9px] font-black uppercase text-amber-300" title="Pedidos Pendientes">${showAll ? 'Pend.' : 'Pendientes'}</div>
            <div class="text-2xl font-black text-amber-400 mt-0.5">${p.pending}</div>
          </div>
          <div class="bg-blue-500/10 border border-blue-500/30 rounded-xl p-2">
            <div class="text-[9px] font-black uppercase text-blue-300" title="En Picking">${showAll ? 'Pick.' : 'Pickeando'}</div>
            <div class="text-2xl font-black text-blue-400 mt-0.5">${p.pickingNow}</div>
          </div>
          <div class="bg-indigo-500/10 border border-indigo-500/30 rounded-xl p-2">
            <div class="text-[9px] font-black uppercase text-indigo-300" title="Pickeados">${showAll ? 'Pick. OK' : 'Pickeados'}</div>
            <div class="text-2xl font-black text-indigo-300 mt-0.5">${p.pickedTotal}</div>
          </div>
          <div class="bg-purple-500/10 border border-purple-500/30 rounded-xl p-2">
            <div class="text-[9px] font-black uppercase text-purple-300" title="Confirmados">${showAll ? 'Conf.' : 'Confirmados'}</div>
            <div class="text-2xl font-black text-purple-300 mt-0.5">${p.confirmed}</div>
          </div>
          <div class="bg-emerald-500/10 border border-emerald-500/30 rounded-xl p-2">
            <div class="text-[9px] font-black uppercase text-emerald-300" title="Despachados">${showAll ? 'Desp.' : 'Despachados'}</div>
            <div class="text-2xl font-black text-emerald-400 mt-0.5">${p.dispatched}</div>
          </div>
        </div>

        <!-- Barra de Progreso del Embudo -->
        <div class="w-full h-2.5 bg-slate-800 rounded-full overflow-hidden flex">
          <div style="width:${Math.round((p.dispatched / totalPipeline) * 100)}%" class="bg-emerald-500 transition-all duration-500"></div>
          <div style="width:${Math.round((p.pickedReady / totalPipeline) * 100)}%" class="bg-purple-500 transition-all duration-500"></div>
          <div style="width:${Math.round((p.pickingNow / totalPipeline) * 100)}%" class="bg-blue-500 transition-all duration-500"></div>
          <div style="width:${Math.round((p.pending / totalPipeline) * 100)}%" class="bg-amber-500/80 transition-all duration-500"></div>
        </div>

        <!-- Personal Trabajando -->
        <div class="grid grid-cols-2 gap-2.5">
          <div class="bg-slate-950/70 border border-slate-800 rounded-2xl p-3 flex items-center justify-between">
            <div>
              <div class="text-[10px] font-bold uppercase text-slate-400">Trabajando Ahora</div>
              <div class="text-2xl font-black text-cyan-300">${p.activeWorkers} <span class="text-xs text-slate-500">/ ${p.totalWorkers}</span></div>
            </div>
            <div class="text-right text-[10px] text-slate-400">
              <div>Pickers: <strong class="text-white">${p.activePickers}</strong></div>
              <div>Control: <strong class="text-white">${p.activeCheckers}</strong></div>
            </div>
          </div>
          <div class="bg-slate-950/70 border border-slate-800 rounded-2xl p-3 flex items-center justify-between">
            <div>
              <div class="text-[10px] font-bold uppercase text-slate-400">Listos p/ Despacho</div>
              <div class="text-2xl font-black text-purple-300">${p.pickedReady}</div>
            </div>
            <div class="text-right text-[10px] text-slate-400">
              <div>En pulmón</div>
              <div class="text-emerald-400 font-bold">Remitos hoy: ${p.remitosToday}</div>
            </div>
          </div>
        </div>

        <div class="space-y-1.5">
          <div class="text-[10px] font-black uppercase tracking-wider text-slate-400">Pedidos Activos y en Cola</div>
          ${ordersHtml}
        </div>
      </div>
    `;
  }

  // ---------------------------------------------------------------------------
  // TARJETA SECTOR 3: ALMACÉN & AUTOELEVADORES (MAQUINISTAS)
  // ---------------------------------------------------------------------------
  if (showWh) {
    const w = d.warehouse;
    const tasksHtml = w.tasks.length === 0
      ? `<div class="text-center py-6 text-slate-500 text-xs bg-slate-950/40 rounded-xl border border-slate-800">Sin bajadas ni movimientos pendientes para maquinistas.</div>`
      : w.tasks.slice(0, showAll ? 5 : 15).map(t => {
          const badge = t.status === 'IN_PROGRESS'
            ? '<span class="px-2 py-0.5 rounded-full text-[10px] font-black bg-amber-400/20 text-amber-300 border border-amber-400/40">BAJANDO</span>'
            : '<span class="px-2 py-0.5 rounded-full text-[10px] font-black bg-slate-700 text-slate-200 border border-slate-600">PENDIENTE</span>';
          return `
            <div class="flex items-center justify-between gap-2 p-2.5 rounded-xl bg-slate-950/60 border border-slate-800 text-xs">
              <div class="min-w-0">
                <div class="font-bold text-white flex items-center gap-1.5">
                  <span class="font-mono">${t.orderNumber}</span>
                  <span class="text-[10px] text-amber-300 font-bold">(${t.palletsCount} pal.)</span>
                </div>
                <div class="text-[10px] text-slate-400 truncate">${t.sourceLocation} ➔ ${t.targetLocation} • ${t.assignedUser}</div>
              </div>
              <div class="flex items-center gap-2 flex-shrink-0">
                <span class="font-mono text-[11px] text-slate-400">${t.elapsedMinutes}m</span>
                ${badge}
              </div>
            </div>
          `;
        }).join('');

    const invList = Array.isArray(w.inventoryTasks) ? w.inventoryTasks : [];
    const invHtml = invList.length === 0
      ? `<div class="text-center py-3 text-slate-500 text-xs bg-slate-950/40 rounded-xl border border-slate-800">Sin conteos de inventario pendientes.</div>`
      : invList.slice(0, showAll ? 3 : 10).map(inv => {
          const iBadge = inv.status === 'IN_PROGRESS'
            ? '<span class="px-2 py-0.5 rounded-full text-[10px] font-black bg-emerald-500/20 text-emerald-300 border border-emerald-500/40">CONTANDO</span>'
            : '<span class="px-2 py-0.5 rounded-full text-[10px] font-black bg-teal-500/20 text-teal-200 border border-teal-500/40">PENDIENTE</span>';
          return `
            <div class="flex items-center justify-between gap-2 p-2 rounded-xl bg-slate-950/60 border border-emerald-900/50 text-xs">
              <div class="min-w-0">
                <div class="font-bold text-white flex items-center gap-1.5">
                  <span class="font-mono">${inv.orderNumber}</span>
                  <span class="text-[10px] text-emerald-300">(${inv.completedLines}/${inv.locationsCount} pos.)</span>
                </div>
                <div class="text-[10px] text-slate-400 truncate">${inv.assignedUser} • ${inv.notes}</div>
              </div>
              <div class="flex items-center gap-2 flex-shrink-0">
                <span class="font-mono text-[11px] text-slate-400">${inv.elapsedMinutes}m</span>
                ${iBadge}
              </div>
            </div>
          `;
        }).join('');

    html += `
      <div class="bg-slate-900/95 border border-slate-700/80 rounded-3xl p-5 flex flex-col gap-4">
        <div class="flex items-center justify-between">
          <div class="flex items-center gap-2.5">
            <div class="w-10 h-10 rounded-2xl bg-amber-500/20 border border-amber-400/40 flex items-center justify-center text-xl">🚜</div>
            <div>
              <h3 class="text-base font-black text-white">3. Almacén, Maquinistas & Inventario</h3>
              <p class="text-[11px] text-slate-400">Autoelevadores, Altura, Reposiciones & Conteos Cíclicos</p>
            </div>
          </div>
          ${showAll ? `<button onclick="setMonitorSector('warehouse')" class="px-2.5 py-1 rounded-lg text-[11px] font-bold bg-slate-800 hover:bg-amber-500 hover:text-slate-950 text-slate-200 transition cursor-pointer">Ampliar ➔</button>` : ''}
        </div>

        <div class="grid grid-cols-2 sm:grid-cols-3 ${showAll ? 'xl:grid-cols-2' : ''} gap-2.5">
          <div class="bg-slate-950/70 border border-slate-800 rounded-2xl p-3">
            <div class="text-[10px] font-bold uppercase text-slate-400">Pallets Bajando</div>
            <div class="text-3xl font-black text-amber-400 mt-1">${w.palletsMovingNow}</div>
            <div class="text-[10px] text-slate-400 mt-0.5">${w.tasksInProgress} tareas en curso</div>
          </div>
          <div class="bg-slate-950/70 border border-slate-800 rounded-2xl p-3">
            <div class="text-[10px] font-bold uppercase text-slate-400">Tareas Pend. Maquinista</div>
            <div class="text-3xl font-black ${w.tasksPending >= 5 ? 'text-rose-400' : 'text-white'} mt-1">${w.tasksPending}</div>
            <div class="text-[10px] text-slate-400 mt-0.5">${w.palletsPending} pallets en cola</div>
          </div>
          <div class="bg-slate-950/70 border border-slate-800 rounded-2xl p-3">
            <div class="text-[10px] font-bold uppercase text-slate-400">Maquinistas Activos</div>
            <div class="text-3xl font-black text-cyan-300 mt-1">${w.activeWorkers}<span class="text-sm text-slate-500">/${w.totalWorkers}</span></div>
            <div class="text-[10px] text-emerald-400 mt-0.5">✓ ${w.palletsCompletedToday} bajados hoy</div>
          </div>
          <div class="bg-slate-950/70 border border-emerald-800/70 rounded-2xl p-3">
            <div class="text-[10px] font-bold uppercase text-emerald-300">📊 Inventario / Conteos</div>
            <div class="text-3xl font-black text-emerald-400 mt-1">${w.inventoryTasksInProgress || 0}<span class="text-sm text-slate-400"> act. / ${w.inventoryTasksPending || 0} pend.</span></div>
            <div class="text-[10px] text-slate-400 mt-0.5">Auditores: ${w.activeInventoryWorkers || 0}/${w.totalInventoryWorkers || 0} • ✓ ${w.inventoryCompletedToday || 0} hoy</div>
          </div>
          <div class="bg-slate-950/70 border border-slate-800 rounded-2xl p-3 col-span-2 ${showAll ? '' : 'sm:col-span-2'}">
            <div class="flex items-center justify-between">
              <div>
                <div class="text-[10px] font-bold uppercase text-slate-400">Ocupación de Racks & Stock</div>
                <div class="text-2xl font-black text-indigo-300 mt-0.5">${w.occupancyPct}% <span class="text-xs font-normal text-slate-400">(${w.occupiedBins}/${w.totalBins} pos.)</span></div>
              </div>
              <div class="text-right text-[11px] text-slate-300">
                <div class="font-bold text-white">${w.totalStockUnits.toLocaleString('es-AR')} u.</div>
                <div class="text-[10px] ${w.blockedBins > 0 ? 'text-amber-300' : 'text-slate-500'}">${w.blockedBins} pos. bloqueadas</div>
              </div>
            </div>
          </div>
        </div>

        <div class="space-y-1.5">
          <div class="text-[10px] font-black uppercase tracking-wider text-slate-400">Cola de Autoelevadores / Reposiciones</div>
          ${tasksHtml}
        </div>

        <div class="space-y-1.5">
          <div class="text-[10px] font-black uppercase tracking-wider text-emerald-400">📊 Auditoría & Conteos de Inventario</div>
          ${invHtml}
        </div>
      </div>
    `;
  }

  html += `</div>`;
  cont.innerHTML = html;
}

// ============================================================================
// MODO 2: PLANTA VIVA 3D ISOMÉTRICA (ESTILO "TILES SURVIVE!" + LAYOUT REAL)
// ============================================================================
function initMonitor3DScene() {
  const t = MonitorState.three;
  const host = document.getElementById('monitor3DCanvasHost');
  if (!host) return;

  if (typeof THREE === 'undefined') {
    host.innerHTML = `
      <div class="w-full h-full flex items-center justify-center text-slate-300 p-8 text-center">
        <div>
          <div class="text-4xl mb-2">⚠️</div>
          <div class="font-bold">No se pudo cargar el motor gráfico 3D (Three.js).</div>
          <p class="text-xs text-slate-400 mt-1">Usa el modo Corporativo arriba a la derecha para ver todos los indicadores en vivo.</p>
        </div>
      </div>
    `;
    return;
  }

  if (t.initialized) {
    startMonitor3DLoop();
    return;
  }

  const width = host.clientWidth || window.innerWidth;
  const height = host.clientHeight || (window.innerHeight - 64);

  // 1. Escena con fondo verde césped vibrante y saturado (paleta exacta Tiles Survive!)
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x38a160);

  // 2. Cámara Ortográfica Isométrica
  const aspect = width / height;
  const d = t.frustumSize;
  const camera = new THREE.OrthographicCamera(
    (-d * aspect) / 2,
    (d * aspect) / 2,
    d / 2,
    -d / 2,
    1,
    300
  );
  camera.position.set(42, 42, 42);
  camera.lookAt(0, 0, 0);

  // 3. Renderer WebGL con sombras suaves (sin doble gamma para conservar colores ricos)
  const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
  renderer.setSize(width, height);
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;

  host.innerHTML = '';
  host.appendChild(renderer.domElement);

  // 4. Iluminación cálida diurna balanceada (contraste rico, sombras suaves tipo diorama)
  const hemiLight = new THREE.HemisphereLight(0xfffdf5, 0x2f6f47, 0.56);
  scene.add(hemiLight);

  const dirLight = new THREE.DirectionalLight(0xfff5db, 0.86);
  dirLight.position.set(34, 56, 20);
  dirLight.castShadow = true;
  dirLight.shadow.mapSize.width = 2048;
  dirLight.shadow.mapSize.height = 2048;
  dirLight.shadow.camera.near = 10;
  dirLight.shadow.camera.far = 160;
  const sd = 44;
  dirLight.shadow.camera.left = -sd;
  dirLight.shadow.camera.right = sd;
  dirLight.shadow.camera.top = sd;
  dirLight.shadow.camera.bottom = -sd;
  dirLight.shadow.bias = -0.0008;
  scene.add(dirLight);

  // Luz de relleno fría suave para dar volumen a las caras en sombra
  const fillLight = new THREE.DirectionalLight(0xbcd8ff, 0.22);
  fillLight.position.set(-35, 25, -25);
  scene.add(fillLight);

  t.scene = scene;
  t.camera = camera;
  t.renderer = renderer;
  t.clock = new THREE.Clock();
  t.raycaster = new THREE.Raycaster();
  t.mouse = new THREE.Vector2();
  t.dynamicGroup = new THREE.Group();
  scene.add(t.dynamicGroup);

  // Construir arquitectura estática del centro de distribución (fiel al plano)
  buildStaticWarehouseArchitecture(scene);

  // Anclas 3D para tarjetas KPI flotantes y popups (separadas limpiamente sin solaparse)
  t.zoneAnchors = {
    receiving: new THREE.Vector3(-13.8, 2.2, 6.2),
    warehouse: new THREE.Vector3(-2.5, 5.2, -9.2),
    picking: new THREE.Vector3(17.5, 4.0, 2.0),
    popupWarehouse: new THREE.Vector3(2.2, 3.8, -1.8),
    popupPicking: new THREE.Vector3(10.5, 3.2, 7.5)
  };

  // Eventos de interacción: clic para enfocar sector, drag para mover cámara, rueda para zoom
  const dom = renderer.domElement;
  dom.style.cursor = 'grab';

  dom.addEventListener('pointerdown', (e) => {
    t.isDragging = true;
    t.dragMoved = false;
    t.dragStart = { x: e.clientX, y: e.clientY };
    dom.style.cursor = 'grabbing';
  });

  window.addEventListener('pointermove', (e) => {
    if (!t.isDragging || !MonitorState.isOpen || MonitorState.mode !== '3d') return;
    const dx = e.clientX - t.dragStart.x;
    const dy = e.clientY - t.dragStart.y;
    if (Math.abs(dx) > 4 || Math.abs(dy) > 4) t.dragMoved = true;

    const factor = 0.045 / t.camCurrent.zoom;
    // Movimiento en plano XZ alineado a cámara isométrica (+X derecha-abajo, +Z izquierda-abajo)
    t.camTarget.x -= (dx * 0.707 + dy * 0.707) * factor;
    t.camTarget.z -= (-dx * 0.707 + dy * 0.707) * factor;
    t.camTarget.x = Math.max(-22, Math.min(22, t.camTarget.x));
    t.camTarget.z = Math.max(-22, Math.min(22, t.camTarget.z));
    t.dragStart = { x: e.clientX, y: e.clientY };
  });

  window.addEventListener('pointerup', (e) => {
    if (!t.isDragging) return;
    t.isDragging = false;
    dom.style.cursor = 'grab';
    if (!t.dragMoved && MonitorState.isOpen && MonitorState.mode === '3d') {
      handleMonitor3DClick(e);
    }
  });

  dom.addEventListener('wheel', (e) => {
    e.preventDefault();
    const delta = e.deltaY > 0 ? -0.1 : 0.1;
    t.camTarget.zoom = Math.max(0.7, Math.min(2.3, t.camTarget.zoom + delta));
  }, { passive: false });

  window.addEventListener('resize', resizeMonitor3D);

  t.initialized = true;
  focusMonitor3DCamera(MonitorState.sector);
  updateMonitor3DEntities();
  startMonitor3DLoop();
}

function resizeMonitor3D() {
  const t = MonitorState.three;
  const host = document.getElementById('monitor3DCanvasHost');
  if (!t.initialized || !host || !t.renderer || !t.camera) return;
  const w = host.clientWidth || window.innerWidth;
  const h = host.clientHeight || (window.innerHeight - 64);
  const aspect = w / h;
  const d = t.frustumSize;
  t.camera.left = (-d * aspect) / 2;
  t.camera.right = (d * aspect) / 2;
  t.camera.top = d / 2;
  t.camera.bottom = -d / 2;
  t.camera.updateProjectionMatrix();
  t.renderer.setSize(w, h);
}

// Texturas procedurales livianas en Canvas para dar detalle realista a racks y piso
function createProceduralTexture(kind) {
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 128;
  const ctx = c.getContext('2d');

  if (kind === 'cardboardRack') {
    ctx.fillStyle = '#c98d4f';
    ctx.fillRect(0, 0, 128, 128);
    // Cajas apiladas individuales con sombras suaves y cinta
    for (let y = 0; y < 4; y++) {
      for (let x = 0; x < 4; x++) {
        ctx.fillStyle = (x + y) % 2 === 0 ? '#d8a062' : '#c08446';
        ctx.fillRect(x * 32 + 2, y * 32 + 3, 28, 26);
        ctx.fillStyle = '#8b5a2b';
        ctx.fillRect(x * 32 + 2, y * 32 + 27, 28, 2);
        // Cinta de embalaje superior
        ctx.fillStyle = '#e8c18e';
        ctx.fillRect(x * 32 + 12, y * 32 + 4, 8, 5);
      }
      // Larguero metálico del rack
      ctx.fillStyle = '#5c4033';
      ctx.fillRect(0, y * 32, 128, 3);
    }
  } else if (kind === 'blueRack') {
    ctx.fillStyle = '#1449b8';
    ctx.fillRect(0, 0, 128, 128);
    for (let y = 0; y < 4; y++) {
      for (let x = 0; x < 4; x++) {
        ctx.fillStyle = (x + y) % 2 === 0 ? '#2563eb' : '#1d4ed8';
        ctx.fillRect(x * 32 + 3, y * 32 + 4, 26, 23);
        ctx.fillStyle = '#60a5fa';
        ctx.fillRect(x * 32 + 5, y * 32 + 5, 22, 3);
      }
      // Viga estructural azul oscuro
      ctx.fillStyle = '#0f2f7a';
      ctx.fillRect(0, y * 32, 128, 4);
    }
  } else if (kind === 'concreteFloor') {
    ctx.fillStyle = '#c8c0b4';
    ctx.fillRect(0, 0, 128, 128);
    ctx.strokeStyle = '#b7aea1';
    ctx.lineWidth = 2;
    ctx.strokeRect(0, 0, 64, 64);
    ctx.strokeRect(64, 0, 64, 64);
    ctx.strokeRect(0, 64, 64, 64);
    ctx.strokeRect(64, 64, 64, 64);
  }

  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  if (kind === 'concreteFloor') {
    tex.repeat.set(10, 8);
  } else {
    tex.repeat.set(3, 1.5);
  }
  return tex;
}

// ============================================================================
// CONSTRUCCIÓN ARQUITECTÓNICA DEL CENTRO DE DISTRIBUCIÓN (LAYOUT EXACTO)
// ============================================================================
function buildStaticWarehouseArchitecture(scene) {
  const t = MonitorState.three;
  t.clickZones = [];

  const cardboardTex = createProceduralTexture('cardboardRack');
  const blueRackTex = createProceduralTexture('blueRack');
  const floorTex = createProceduralTexture('concreteFloor');

  const mat = {
    grass: new THREE.MeshLambertMaterial({ color: 0x38a160 }),
    yard: new THREE.MeshLambertMaterial({ color: 0x998e84 }),
    floor: new THREE.MeshLambertMaterial({ map: floorTex }),
    wall: new THREE.MeshLambertMaterial({ color: 0xe6d6bc }),
    wallTop: new THREE.MeshLambertMaterial({ color: 0xcab695 }),
    dockDark: new THREE.MeshLambertMaterial({ color: 0x263142 }),
    dockFrame: new THREE.MeshLambertMaterial({ color: 0x7c8798 }),
    yellowGuide: new THREE.MeshLambertMaterial({ color: 0xf5c400 }),
    whiteLine: new THREE.MeshLambertMaterial({ color: 0xf1f5f9 }),
    tanBox: new THREE.MeshLambertMaterial({ color: 0xd09555 }),
    tanBoxDark: new THREE.MeshLambertMaterial({ color: 0xb87c3e }),
    tanRackMat: new THREE.MeshLambertMaterial({ map: cardboardTex }),
    blueRack: new THREE.MeshLambertMaterial({ map: blueRackTex }),
    blueRackLight: new THREE.MeshLambertMaterial({ map: blueRackTex, color: 0xdbeafe }),
    steel: new THREE.MeshLambertMaterial({ color: 0x475569 }),
    mezzWhite: new THREE.MeshLambertMaterial({ color: 0xdbe0e6 }),
    glass: new THREE.MeshLambertMaterial({ color: 0x5bc0eb, transparent: true, opacity: 0.42 }),
    glassFrame: new THREE.MeshLambertMaterial({ color: 0x1e293b }),
    tableTop: new THREE.MeshLambertMaterial({ color: 0xb8c2ce }),
    conveyor: new THREE.MeshLambertMaterial({ color: 0x3f4c5e }),
    treeLeaf1: new THREE.MeshLambertMaterial({ color: 0x199349 }),
    treeLeaf2: new THREE.MeshLambertMaterial({ color: 0x117037 }),
    treeTrunk: new THREE.MeshLambertMaterial({ color: 0x6b3510 }),
    roadDark: new THREE.MeshLambertMaterial({ color: 0x786f67 })
  };

  function addBox(w, h, d, x, y, z, material, cast = true, receive = true, parent = scene) {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), material);
    mesh.position.set(x, y, z);
    mesh.castShadow = cast;
    mesh.receiveShadow = receive;
    parent.add(mesh);
    return mesh;
  }

  // 1. Terreno verde amplio
  addBox(160, 0.5, 160, 0, -0.35, 0, mat.grass, false, true);

  // 2. Playa de maniobras exterior pavimentada (frente + izquierda + frente-derecha)
  addBox(46, 0.2, 42, 0, -0.05, 5, mat.yard, false, true);

  // Carril de espera de camiones a la izquierda-frente con líneas blancas pintadas
  addBox(22, 0.04, 6.2, -13, 0.06, 17.5, mat.roadDark, false, true);
  for (let i = 0; i < 9; i++) {
    addBox(0.18, 0.05, 2.8, -21 + i * 2.4, 0.07, 21.8, mat.whiteLine, false, false);
  }

  // 3. Piso Interior de la Nave Industrial (Forma de L / Centro de Distribución)
  // Nave principal trasera + izquierda + derecha
  addBox(38, 0.25, 24, 0, 0.1, -3, mat.floor, false, true);
  // Proyección frontal derecha (zona Despacho)
  addBox(18, 0.25, 8, 9, 0.1, 11, mat.floor, false, true);

  // Zonas clicables invisibles (para hacer clic en la planta y entrar al sector)
  const makeClickZone = (w, d, x, z, sectorKey) => {
    const mesh = new THREE.Mesh(
      new THREE.PlaneGeometry(w, d),
      new THREE.MeshBasicMaterial({ visible: false })
    );
    mesh.rotation.x = -Math.PI / 2;
    mesh.position.set(x, 0.35, z);
    mesh.userData = { sector: sectorKey };
    scene.add(mesh);
    t.clickZones.push(mesh);
  };
  makeClickZone(15, 22, -12, 4, 'receiving');
  makeClickZone(22, 16, 1, -7, 'warehouse');
  makeClickZone(18, 16, 10, 6, 'picking');

  // 4. Paredes perimetrales recortadas estilo maqueta (Cutaway walls)
  // Pared trasera larga
  addBox(38.6, 3.2, 0.5, 0, 1.7, -15.1, mat.wall);
  // Pared izquierda
  addBox(0.5, 3.2, 24.4, -19.1, 1.7, -3, mat.wall);
  // Pared derecha
  addBox(0.5, 3.2, 30.4, 19.1, 1.7, 0, mat.wall);
  // Pared frontal izquierda (con 4 portones de muelles de RECEPCIÓN)
  addBox(17.5, 2.2, 0.45, -10.3, 1.2, 9.1, mat.wall);
  // Pared frontal derecha (con 5 portones de muelles de DESPACHO)
  addBox(18.5, 2.2, 0.45, 9.8, 1.2, 15.1, mat.wall);
  // Pared divisoria interna entre Nave Almacén cartón y Nave Azul
  addBox(0.35, 2.6, 13, -3.2, 1.4, -8.5, mat.wallTop);

  // 5. PORTONES DE MUELLES — SECTOR 1: RECEPCIÓN (Frente Izquierdo, Z = 9.1)
  const inboundDockXs = [-16.2, -12.6, -9.0, -5.4];
  inboundDockXs.forEach((dx) => {
    addBox(2.4, 2.0, 0.65, dx, 1.05, 9.15, mat.dockFrame);
    addBox(1.85, 1.7, 0.72, dx, 0.9, 9.15, mat.dockDark, false, false);
    // Plataforma / rampa niveladora
    addBox(2.1, 0.08, 1.1, dx, 0.24, 8.2, mat.steel, false, true);
    // Líneas blancas guía en patio
    addBox(0.12, 0.04, 4.5, dx - 1.35, 0.07, 11.6, mat.whiteLine, false, false);
  });

  // Entrepiso / Mezzanine de clasificación en extremo izquierdo (fiel al plano)
  addBox(6.8, 0.2, 5.2, -15.2, 1.6, -1.5, mat.steel);
  addBox(6.8, 0.2, 5.2, -15.2, 3.0, -1.5, mat.steel);
  for (let r = 0; r < 4; r++) {
    addBox(5.8, 0.85, 0.85, -15.2, 0.7, -3.2 + r * 1.15, mat.tanBox);
    addBox(5.8, 0.85, 0.85, -15.2, 2.1, -3.2 + r * 1.15, mat.tanBoxDark);
    addBox(5.8, 0.65, 0.85, -15.2, 3.45, -3.2 + r * 1.15, mat.mezzWhite);
  }
  // Racks blancos pequeños atrás del entrepiso
  for (let r = 0; r < 4; r++) {
    addBox(5.2, 1.8, 0.65, -15.0, 1.1, -7.2 - r * 1.35, mat.mezzWhite);
  }
  // Pulmón de pallets recién descargados en recepción
  for (let bx = 0; bx < 4; bx++) {
    for (let bz = 0; bz < 3; bz++) {
      addBox(0.95, 0.85, 0.95, -15.8 + bx * 1.1, 0.65, 3.2 + bz * 1.15, mat.tanBox);
    }
  }

  // 6. OFICINA VIDRIADA DE SUPERVISIÓN CENTRAL (Centro-Frente, entre muelles)
  const officeGroup = new THREE.Group();
  officeGroup.position.set(-1.5, 0.25, 10.2);
  addBox(4.4, 0.15, 4.0, 0, 0.08, 0, mat.mezzWhite, false, true, officeGroup);
  addBox(4.2, 2.1, 3.8, 0, 1.15, 0, mat.glass, false, false, officeGroup);
  // Marcos superiores de vidrio
  addBox(4.4, 0.14, 0.14, 0, 2.25, 1.9, mat.glassFrame, false, false, officeGroup);
  addBox(4.4, 0.14, 0.14, 0, 2.25, -1.9, mat.glassFrame, false, false, officeGroup);
  addBox(0.14, 0.14, 4.0, 2.15, 2.25, 0, mat.glassFrame, false, false, officeGroup);
  addBox(0.14, 0.14, 4.0, -2.15, 2.25, 0, mat.glassFrame, false, false, officeGroup);
  // Escritorios internos
  addBox(1.1, 0.55, 0.6, -0.9, 0.4, -0.5, mat.steel, false, false, officeGroup);
  addBox(1.1, 0.55, 0.6, 0.9, 0.4, 0.5, mat.steel, false, false, officeGroup);
  scene.add(officeGroup);

  // 7. SECTOR 2: NAVE DE RACKS DE ALTA DENSIDAD (ALMACÉN)
  // A) Racks traseros izquierdos de cartón/pallets (4 pasillos paralelos largos con textura de cajas)
  for (let row = 0; row < 4; row++) {
    const rz = -13.3 + row * 2.55;
    addBox(11.2, 4.6, 1.45, -10.2, 2.5, rz, mat.tanRackMat);
    // Líneas verticales de columnas de rack para dar relieve
    for (let col = 0; col < 6; col++) {
      addBox(0.16, 4.85, 1.56, -15.4 + col * 2.08, 2.55, rz, mat.steel, false, false);
    }
  }

  // B) Racks centrales azules de alta densidad (4 hileras paralelas)
  for (let row = 0; row < 4; row++) {
    const rx = -1.2 + row * 2.15;
    addBox(1.25, 5.1, 9.6, rx, 2.75, -9.2, row % 2 === 0 ? mat.blueRack : mat.blueRackLight);
    for (let col = 0; col < 5; col++) {
      addBox(1.36, 5.25, 0.16, rx, 2.8, -13.6 + col * 2.2, mat.steel, false, false);
    }
  }

  // C) Racks traseros derechos azules de alta densidad (4 hileras paralelas)
  for (let row = 0; row < 4; row++) {
    const rx = 9.4 + row * 2.35;
    addBox(1.3, 4.8, 8.8, rx, 2.6, -9.6, row % 2 === 0 ? mat.blueRackLight : mat.blueRack);
    for (let col = 0; col < 5; col++) {
      addBox(1.4, 4.95, 0.16, rx, 2.65, -13.6 + col * 2.0, mat.steel, false, false);
    }
  }

  // 8. SECTOR 3: PICKING, MESAS DE CONTROL & MUELLES DE DESPACHO (Frente Derecho)
  // Rodillos de clasificación / cinta en el centro
  addBox(4.8, 0.55, 2.2, 4.0, 0.5, 4.2, mat.conveyor);
  for (let c = 0; c < 4; c++) {
    addBox(0.75, 0.5, 0.75, 2.3 + c * 1.1, 1.0, 4.2, mat.tanBox);
  }

  // Mesas de armado y control de pedidos (Picking & Packing)
  const tableCoords = [
    [8.2, 4.8], [11.6, 4.8], [15.2, 4.8],
    [8.2, 8.8], [11.6, 8.8], [15.2, 8.8]
  ];
  tableCoords.forEach(([tx, tz]) => {
    addBox(2.2, 0.75, 1.25, tx, 0.6, tz, mat.tableTop);
    addBox(0.55, 0.48, 0.55, tx - 0.5, 1.2, tz, mat.tanBox);
    addBox(0.5, 0.42, 0.5, tx + 0.45, 1.18, tz + 0.1, mat.tanBoxDark);
  });

  // 5 Portones de Despacho (Outbound) en frente derecho (Z = 15.1) con guías amarillas
  const outboundDockXs = [2.6, 5.8, 9.0, 12.2, 15.4];
  outboundDockXs.forEach((dx) => {
    addBox(2.3, 2.0, 0.65, dx, 1.05, 15.15, mat.dockFrame);
    addBox(1.8, 1.7, 0.72, dx, 0.9, 15.15, mat.dockDark, false, false);
    // Guías amarillas de seguridad (fiel a la foto)
    addBox(0.2, 0.12, 3.2, dx - 1.35, 0.12, 17.0, mat.yellowGuide, false, false);
    addBox(0.2, 0.12, 3.2, dx + 1.35, 0.12, 17.0, mat.yellowGuide, false, false);
  });

  // 9. ÁRBOLES LOW-POLY ESTILO TILES SURVIVE ALREDEDOR DE LA PLANTA
  function createPineTree(x, z, scale = 1) {
    const g = new THREE.Group();
    g.position.set(x, 0.1, z);
    g.scale.setScalar(scale);

    const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.3, 0.9, 6), mat.treeTrunk);
    trunk.position.y = 0.45;
    trunk.castShadow = true;
    g.add(trunk);

    const c1 = new THREE.Mesh(new THREE.ConeGeometry(1.15, 1.8, 7), mat.treeLeaf2);
    c1.position.y = 1.6;
    c1.castShadow = true;
    g.add(c1);

    const c2 = new THREE.Mesh(new THREE.ConeGeometry(0.88, 1.5, 7), mat.treeLeaf1);
    c2.position.y = 2.65;
    c2.castShadow = true;
    g.add(c2);

    const c3 = new THREE.Mesh(new THREE.ConeGeometry(0.55, 1.1, 7), mat.treeLeaf1);
    c3.position.y = 3.55;
    c3.castShadow = true;
    g.add(c3);

    scene.add(g);
  }

  const treePositions = [
    // Borde superior / trasero (bosque denso estilo Tiles Survive)
    [-25, -18, 1.15], [-21, -20, 1.0], [-18, -18.5, 1.2], [-14, -21, 0.95], [-11, -18.5, 1.15],
    [-7, -20, 1.05], [-3, -18.8, 1.2], [1, -21, 1.0], [5, -19, 1.1], [9, -20.5, 1.15],
    [13, -18.6, 1.05], [17, -20, 1.15], [21, -18.2, 1.2], [25, -17, 1.0],
    // Borde izquierdo
    [-24, -13, 1.05], [-27, -9, 1.15], [-24, -5, 1.1], [-26, -1, 0.95], [-24, 3, 1.15],
    [-27, 7, 1.0], [-24, 11, 1.1], [-26, 15, 1.05],
    // Borde derecho
    [22.5, -13, 1.1], [25.5, -9, 1.2], [23, -4, 1.05], [26.5, 0, 1.15], [23.5, 4, 1.1],
    [26, 8, 1.0], [23, 12, 1.15], [26.5, 15, 1.2], [23, 19, 1.05], [26, 22, 1.15],
    // Borde inferior izquierdo y derecho
    [-23, 25, 1.05], [-19, 28, 1.15], [-14, 27, 1.0], [16, 25, 1.05], [20, 24, 1.15], [24, 26, 1.0]
  ];
  treePositions.forEach(([tx, tz, sc]) => createPineTree(tx, tz, sc));
}

// ============================================================================
// CONSTRUCTORES DE ENTIDADES ANIMADAS LOW-POLY (CAMIONES, CLARKS, OPERARIOS)
// ============================================================================
function createBlueTruckMesh(hasCargo = true) {
  const g = new THREE.Group();
  const blueCab = new THREE.MeshLambertMaterial({ color: 0x1653cf });
  const blueBody = new THREE.MeshLambertMaterial({ color: 0x2268eb });
  const whiteCargo = new THREE.MeshLambertMaterial({ color: 0xdce7f5 });
  const windowMat = new THREE.MeshLambertMaterial({ color: 0x7dd3fc });
  const wheelMat = new THREE.MeshLambertMaterial({ color: 0x1e293b });
  const bumperMat = new THREE.MeshLambertMaterial({ color: 0xcbd5e1 });

  // Chasis
  const chassis = new THREE.Mesh(new THREE.BoxGeometry(1.55, 0.35, 3.6), wheelMat);
  chassis.position.set(0, 0.45, 0);
  chassis.castShadow = true;
  g.add(chassis);

  // Cabina azul
  const cab = new THREE.Mesh(new THREE.BoxGeometry(1.5, 1.25, 1.15), blueCab);
  cab.position.set(0, 1.15, 1.15);
  cab.castShadow = true;
  g.add(cab);

  // Parabrisas celeste
  const wind = new THREE.Mesh(new THREE.BoxGeometry(1.32, 0.52, 0.1), windowMat);
  wind.position.set(0, 1.32, 1.72);
  g.add(wind);

  // Paragolpes
  const bump = new THREE.Mesh(new THREE.BoxGeometry(1.58, 0.25, 0.2), bumperMat);
  bump.position.set(0, 0.55, 1.82);
  g.add(bump);

  // Caja trasera (blanca o caja azul abierta según carga)
  const box = new THREE.Mesh(
    new THREE.BoxGeometry(1.62, hasCargo ? 1.55 : 0.9, 2.35),
    hasCargo ? whiteCargo : blueBody
  );
  box.position.set(0, hasCargo ? 1.35 : 1.02, -0.68);
  box.castShadow = true;
  g.add(box);

  // 4 Ruedas
  const wheelGeo = new THREE.CylinderGeometry(0.34, 0.34, 0.26, 10);
  wheelGeo.rotateZ(Math.PI / 2);
  [[-0.78, 0.34, 1.1], [0.78, 0.34, 1.1], [-0.78, 0.34, -1.0], [0.78, 0.34, -1.0]].forEach(([wx, wy, wz]) => {
    const w = new THREE.Mesh(wheelGeo, wheelMat);
    w.position.set(wx, wy, wz);
    g.add(w);
  });

  return g;
}

function createYellowForkliftMesh(carryingPallet = true) {
  const g = new THREE.Group();
  const yellow = new THREE.MeshLambertMaterial({ color: 0xfacc15 });
  const dark = new THREE.MeshLambertMaterial({ color: 0x1e293b });
  const silver = new THREE.MeshLambertMaterial({ color: 0xcbd5e1 });
  const wood = new THREE.MeshLambertMaterial({ color: 0xb45309 });

  // Cuerpo amarillo
  const body = new THREE.Mesh(new THREE.BoxGeometry(1.0, 0.72, 1.35), yellow);
  body.position.set(0, 0.55, -0.15);
  body.castShadow = true;
  g.add(body);

  // Techo de jaula protectora
  const roof = new THREE.Mesh(new THREE.BoxGeometry(0.95, 0.08, 0.95), dark);
  roof.position.set(0, 1.65, -0.1);
  g.add(roof);
  [[-0.42, -0.5], [0.42, -0.5], [-0.42, 0.3], [0.42, 0.3]].forEach(([px, pz]) => {
    const post = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.85, 0.08), dark);
    post.position.set(px, 1.25, pz);
    g.add(post);
  });

  // Mástil delantero
  const mastL = new THREE.Mesh(new THREE.BoxGeometry(0.1, 1.7, 0.1), dark);
  mastL.position.set(-0.3, 1.05, 0.62);
  g.add(mastL);
  const mastR = new THREE.Mesh(new THREE.BoxGeometry(0.1, 1.7, 0.1), dark);
  mastR.position.set(0.3, 1.05, 0.62);
  g.add(mastR);

  // Horquillas
  const forkL = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.06, 0.95), dark);
  forkL.position.set(-0.28, 0.25, 1.1);
  g.add(forkL);
  const forkR = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.06, 0.95), dark);
  forkR.position.set(0.28, 0.25, 1.1);
  g.add(forkR);

  // Pallet cargado encima
  if (carryingPallet) {
    const palBase = new THREE.Mesh(new THREE.BoxGeometry(1.05, 0.14, 1.05), wood);
    palBase.position.set(0, 0.35, 1.15);
    g.add(palBase);
    const palLoad = new THREE.Mesh(new THREE.BoxGeometry(0.96, 0.9, 0.96), silver);
    palLoad.position.set(0, 0.88, 1.15);
    palLoad.castShadow = true;
    g.add(palLoad);
  }

  // Ruedas
  const wheelGeo = new THREE.CylinderGeometry(0.22, 0.22, 0.18, 8);
  wheelGeo.rotateZ(Math.PI / 2);
  [[-0.5, 0.22, 0.35], [0.5, 0.22, 0.35], [-0.5, 0.22, -0.55], [0.5, 0.22, -0.55]].forEach(([wx, wy, wz]) => {
    const w = new THREE.Mesh(wheelGeo, dark);
    w.position.set(wx, wy, wz);
    g.add(w);
  });

  return g;
}

function createWorkerMesh() {
  const g = new THREE.Group();
  const vest = new THREE.MeshLambertMaterial({ color: 0xa3e635 }); // Chaleco flúor
  const pants = new THREE.MeshLambertMaterial({ color: 0x1e293b });
  const skin = new THREE.MeshLambertMaterial({ color: 0xfdba74 });
  const helmet = new THREE.MeshLambertMaterial({ color: 0xfacc15 });

  const legs = new THREE.Mesh(new THREE.BoxGeometry(0.38, 0.55, 0.28), pants);
  legs.position.y = 0.28;
  legs.castShadow = true;
  g.add(legs);

  const torso = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.55, 0.3), vest);
  torso.position.y = 0.82;
  torso.castShadow = true;
  g.add(torso);

  const head = new THREE.Mesh(new THREE.SphereGeometry(0.22, 10, 10), skin);
  head.position.y = 1.28;
  g.add(head);

  const cap = new THREE.Mesh(new THREE.SphereGeometry(0.24, 10, 8, 0, Math.PI * 2, 0, Math.PI / 2), helmet);
  cap.position.y = 1.32;
  g.add(cap);

  return g;
}

// Reconstruye entidades dinámicas en la escena 3D según los datos reales del WMS
function updateMonitor3DEntities() {
  const t = MonitorState.three;
  const d = MonitorState.data;
  if (!t.initialized || !t.dynamicGroup || !d) return;

  // Limpiar grupo dinámico previo
  while (t.dynamicGroup.children.length > 0) {
    t.dynamicGroup.remove(t.dynamicGroup.children[0]);
  }
  t.animatedForklifts = [];
  t.animatedWorkers = [];
  t.animatedTrucks = [];
  t.delayedTruckAnchors = [];

  // 1. CAMIONES DE RECEPCIÓN EN MUELLES (Frente-Izquierda)
  const inboundDockXs = [-16.2, -12.6, -9.0, -5.4];
  const unloadingTrucks = d.receiving.trucks.filter(tr => tr.state === 'UNLOADING');
  const waitingTrucks = d.receiving.trucks.filter(tr => tr.state === 'WAITING');
  const expectedTrucks = d.receiving.trucks.filter(tr => tr.state === 'EXPECTED');

  // Camiones estacionados en los 4 muelles
  const dockedCount = Math.min(4, unloadingTrucks.length);
  for (let i = 0; i < dockedCount; i++) {
    const tr = unloadingTrucks[i];
    const truck = createBlueTruckMesh(true);
    truck.position.set(inboundDockXs[i], 0.05, 11.4);
    truck.rotation.y = 0; // Cabina mirando hacia el patio (+Z)
    t.dynamicGroup.add(truck);
    if (tr.isDelayed) {
      t.delayedTruckAnchors.push({ pos: new THREE.Vector3(inboundDockXs[i], 3.3, 11.4), mins: tr.elapsedMinutes, label: tr.supplier });
    }
  }

  // Camiones en cola en la playa (WAITING + primeros EXPECTED como fila de espera)
  const queueList = [...waitingTrucks, ...expectedTrucks.slice(0, 2)].slice(0, 5);
  queueList.forEach((tr, idx) => {
    const truck = createBlueTruckMesh(tr.state === 'WAITING');
    const qx = -5.5 - idx * 3.8;
    const qz = 16.8;
    truck.position.set(qx, 0.05, qz);
    truck.rotation.y = Math.PI / 2; // Mirando hacia la derecha (+X)
    t.dynamicGroup.add(truck);
    t.animatedTrucks.push({ mesh: truck, baseX: qx, phase: idx * 0.9 });

    if (tr.isDelayed) {
      t.delayedTruckAnchors.push({ pos: new THREE.Vector3(qx, 2.7, qz), mins: tr.elapsedMinutes, label: tr.supplier });
    }
  });

  // 2. CAMIONES DE DESPACHO (Frente-Derecha)
  const outboundDockXs = [2.6, 5.8, 9.0, 12.2, 15.4];
  const dispatchTrucksCount = Math.min(4, Math.max(1, Math.ceil((d.pickingDispatch.pickedReady + d.pickingDispatch.dispatched) / 8)));
  for (let i = 0; i < dispatchTrucksCount; i++) {
    const truck = createBlueTruckMesh(true);
    const dx = outboundDockXs[i % outboundDockXs.length];
    truck.position.set(dx, 0.05, 17.4);
    truck.rotation.y = 0;
    t.dynamicGroup.add(truck);
  }

  // 3. AUTOELEVADORES AMARILLOS EN PASILLOS DEL ALMACÉN
  const forkliftCount = Math.min(4, Math.max(1, d.warehouse.activeWorkers || d.warehouse.tasksInProgress || 1));
  const forkliftPaths = [
    { x1: -2.0, z1: -1.8, x2: 7.5, z2: -1.8, speed: 0.45 },
    { x1: 6.8, z1: -3.2, x2: 15.8, z2: -3.2, speed: 0.38 },
    { x1: -12.0, z1: 1.5, x2: -4.5, z2: 1.5, speed: 0.42 },
    { x1: 1.2, z1: -3.0, x2: 1.2, z2: 2.5, speed: 0.35 }
  ];
  const isForkliftActive = d.warehouse.palletsMovingNow > 0 || d.warehouse.activeWorkers > 0;

  for (let i = 0; i < forkliftCount; i++) {
    const p = forkliftPaths[i % forkliftPaths.length];
    const fk = createYellowForkliftMesh(isForkliftActive);
    fk.position.set(p.x1, 0.25, p.z1);
    t.dynamicGroup.add(fk);
    t.animatedForklifts.push({
      mesh: fk,
      ...p,
      moving: isForkliftActive,
      phase: i * 1.7
    });
  }

  // 4. OPERARIOS DE PICKING & CONTROL EN MOVIMIENTO (Frente-Derecha)
  const workerCount = Math.min(8, Math.max(1, d.pickingDispatch.activeWorkers || d.pickingDispatch.pickingNow || 1));
  const workerPaths = [
    { x1: 6.5, z1: 6.8, x2: 16.5, z2: 6.8, speed: 0.55 },
    { x1: 7.0, z1: 11.2, x2: 15.5, z2: 11.2, speed: 0.48 },
    { x1: 10.0, z1: 3.0, x2: 10.0, z2: 11.5, speed: 0.42 },
    { x1: 13.5, z1: 3.0, x2: 13.5, z2: 11.5, speed: 0.5 },
    { x1: 4.5, z1: 7.0, x2: 4.5, z2: 12.5, speed: 0.46 },
    { x1: 8.5, z1: 2.2, x2: 16.0, z2: 2.2, speed: 0.52 }
  ];
  const isPickingActive = d.pickingDispatch.pickingNow > 0 || d.pickingDispatch.activeWorkers > 0;

  for (let i = 0; i < workerCount; i++) {
    const wp = workerPaths[i % workerPaths.length];
    const worker = createWorkerMesh();
    worker.position.set(wp.x1, 0.25, wp.z1);
    t.dynamicGroup.add(worker);
    t.animatedWorkers.push({
      mesh: worker,
      ...wp,
      moving: isPickingActive,
      phase: i * 1.3
    });
  }

  // Renderizar alertas flotantes 😡 para camiones demorados
  render3DDelayedEmojisOverlay();
}

// Proyección de coordenadas 3D a píxeles 2D en pantalla
function project3DToScreen(vec3) {
  const t = MonitorState.three;
  if (!t.camera || !t.renderer) return null;
  const v = vec3.clone().project(t.camera);
  const w = t.renderer.domElement.clientWidth;
  const h = t.renderer.domElement.clientHeight;
  return {
    x: (v.x * 0.5 + 0.5) * w,
    y: (-v.y * 0.5 + 0.5) * h
  };
}

function focusMonitor3DCamera(sector) {
  const t = MonitorState.three;
  if (sector === 'receiving') {
    t.camTarget = { x: -10.5, z: 9.5, zoom: 1.5 };
  } else if (sector === 'warehouse') {
    t.camTarget = { x: 1.5, z: -6.5, zoom: 1.45 };
  } else if (sector === 'picking') {
    t.camTarget = { x: 10.5, z: 7.5, zoom: 1.5 };
  } else {
    t.camTarget = { x: -0.5, z: 3.0, zoom: 0.96 };
  }
}

function handleMonitor3DClick(event) {
  const t = MonitorState.three;
  if (!t.renderer || !t.camera || !t.raycaster) return;
  const rect = t.renderer.domElement.getBoundingClientRect();
  t.mouse.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
  t.mouse.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
  t.raycaster.setFromCamera(t.mouse, t.camera);
  const hits = t.raycaster.intersectObjects(t.clickZones, false);
  if (hits.length > 0 && hits[0].object.userData?.sector) {
    setMonitorSector(hits[0].object.userData.sector);
  }
}

// Actualizar texto dentro de las 3 tarjetas KPI oscuras flotantes (estilo mockup)
function updateMonitor3DKpiCards() {
  const d = MonitorState.data;
  if (!d) return;

  const r = d.receiving;
  const w = d.warehouse;
  const p = d.pickingDispatch;

  const elRec = document.getElementById('kpiPinReceivingText');
  if (elRec) {
    elRec.innerHTML = `En planta: <strong class="text-sky-300">${r.arrivedToday}</strong> | Demora: <strong class="${r.delayedTrucksCount > 0 ? 'text-rose-400' : 'text-emerald-300'}">${r.avgUnloadMinutes}m</strong> | Faltan hoy: <strong class="text-amber-300">${r.pendingArrivalToday}</strong>`;
  }

  const elWh = document.getElementById('kpiPinWarehouseText');
  if (elWh) {
    elWh.innerHTML = `Bajando: <strong class="text-amber-300">${w.palletsMovingNow} pal.</strong> | Maq: <strong class="text-cyan-300">${w.activeWorkers}</strong> | Pend: <strong class="text-white">${w.tasksPending}</strong> | Inv: <strong class="text-emerald-300">${(w.inventoryTasksInProgress || 0) + (w.inventoryTasksPending || 0)}</strong>`;
  }

  const elPick = document.getElementById('kpiPinPickingText');
  if (elPick) {
    elPick.innerHTML = `Pend: <strong class="text-amber-300">${p.pending}</strong> | Pick: <strong class="text-blue-300">${p.pickingNow}</strong> | Conf: <strong class="text-purple-300">${p.confirmed}</strong> | Desp: <strong class="text-emerald-300">${p.dispatched}</strong> | Gente: <strong class="text-cyan-300">${p.activeWorkers}</strong>`;
  }
}

// Posicionar las 3 tarjetas KPI flotantes y emojis 😡 sobre sus anclas 3D cada frame
function sync3DOverlaysPositions() {
  const t = MonitorState.three;
  if (!t.initialized) return;

  const mapPins = [
    { id: 'kpiPinReceiving', anchor: t.zoneAnchors.receiving, offsetY: -65 },
    { id: 'kpiPinWarehouse', anchor: t.zoneAnchors.warehouse, offsetY: -60 },
    { id: 'kpiPinPicking', anchor: t.zoneAnchors.picking, offsetY: -65 }
  ];

  const cw = t.renderer?.domElement?.clientWidth || window.innerWidth;
  const ch = t.renderer?.domElement?.clientHeight || window.innerHeight;

  mapPins.forEach(item => {
    const el = document.getElementById(item.id);
    if (!el || !item.anchor) return;
    const pt = project3DToScreen(item.anchor);
    if (!pt) return;
    const safeX = Math.max(150, Math.min(cw - 155, pt.x));
    const safeY = Math.max(92, Math.min(ch - 35, pt.y + item.offsetY));
    el.style.transform = `translate3d(${Math.round(safeX)}px, ${Math.round(safeY)}px, 0) translate(-50%, -100%)`;
  });

  // Posicionar emojis 😡 sobre camiones demorados (con margen seguro y sin conflicto con animate-bounce)
  t.delayedTruckAnchors.forEach((anch, idx) => {
    const el = document.getElementById(`angryBubble_${idx}`);
    if (!el) return;
    const pt = project3DToScreen(anch.pos);
    if (!pt) return;
    const safeX = Math.max(40, Math.min(cw - 40, pt.x));
    const safeY = Math.max(70, Math.min(ch - 30, pt.y));
    el.style.transform = `translate3d(${Math.round(safeX)}px, ${Math.round(safeY)}px, 0) translate(-50%, -100%)`;
  });
}

function render3DDelayedEmojisOverlay() {
  const host = document.getElementById('monitor3DEmojiOverlay');
  if (!host) return;
  const anchors = MonitorState.three.delayedTruckAnchors;
  host.innerHTML = anchors.map((a, idx) => `
    <div id="angryBubble_${idx}" onclick="setMonitorSector('receiving')"
         class="absolute top-0 left-0 pointer-events-auto cursor-pointer"
         title="Camión demorado: ${a.label} (${a.mins} min)">
      <div class="flex flex-col items-center animate-bounce">
        <div class="w-11 h-11 rounded-full bg-white border-2 border-rose-500 shadow-[0_6px_18px_rgba(244,63,94,0.55)] flex items-center justify-center text-2xl relative leading-none">
          <span>😡</span>
          <span class="absolute -bottom-3 bg-rose-600 text-white text-[9px] font-black px-1.5 py-0.5 rounded-full font-mono shadow leading-none">${a.mins}m</span>
        </div>
        <div class="w-0 h-0 border-l-[6px] border-l-transparent border-r-[6px] border-r-transparent border-t-[8px] border-t-white mt-2"></div>
      </div>
    </div>
  `).join('');
}

// Popup flotante "+1 PALLET" / "+1 PEDIDO" estilo Tiles Survive!
function spawn3DFloatingPopup(zoneKey, text) {
  const host = document.getElementById('monitor3DPopupOverlay');
  const anchorKey = zoneKey === 'warehouse' ? 'popupWarehouse' : zoneKey === 'picking' ? 'popupPicking' : zoneKey;
  const anchor = MonitorState.three.zoneAnchors?.[anchorKey] || MonitorState.three.zoneAnchors?.[zoneKey];
  if (!host || !anchor || MonitorState.mode !== '3d') return;
  const pt = project3DToScreen(anchor);
  if (!pt) return;

  const div = document.createElement('div');
  div.className = 'absolute top-0 left-0 pointer-events-none font-black text-lg sm:text-xl tracking-tight text-lime-300 drop-shadow-[0_3px_2px_rgba(0,0,0,0.95)] transition-all duration-1000 ease-out';
  div.style.webkitTextStroke = '1px #14532d';
  div.style.transform = `translate3d(${Math.round(pt.x)}px, ${Math.round(pt.y)}px, 0) translate(-50%, -50%) scale(0.8)`;
  div.style.opacity = '1';
  div.innerText = text;
  host.appendChild(div);

  requestAnimationFrame(() => {
    div.style.transform = `translate3d(${Math.round(pt.x)}px, ${Math.round(pt.y - 70)}px, 0) translate(-50%, -50%) scale(1.18)`;
    div.style.opacity = '0';
  });

  setTimeout(() => div.remove(), 1100);
}

// Panel lateral deslizable al entrar en un sector específico en Modo Planta 3D
function renderMonitor3DSectorDrawer() {
  const drawer = document.getElementById('monitor3DSectorDrawer');
  const d = MonitorState.data;
  if (!drawer) return;

  if (MonitorState.sector === 'all' || !d) {
    drawer.classList.add('translate-x-[120%]', 'opacity-0', 'pointer-events-none');
    return;
  }

  drawer.classList.remove('translate-x-[120%]', 'opacity-0', 'pointer-events-none');

  let title = '';
  let body = '';

  if (MonitorState.sector === 'receiving') {
    const r = d.receiving;
    title = '🚚 Sector Recepción (Muelles)';
    body = `
      <div class="grid grid-cols-2 gap-2 text-center">
        <div class="bg-slate-800/90 rounded-xl p-2.5 border border-slate-700">
          <div class="text-[10px] text-slate-400 font-bold uppercase">En Planta</div>
          <div class="text-2xl font-black text-sky-400">${r.arrivedToday}</div>
        </div>
        <div class="bg-slate-800/90 rounded-xl p-2.5 border ${r.delayedTrucksCount > 0 ? 'border-rose-500' : 'border-slate-700'}">
          <div class="text-[10px] text-slate-400 font-bold uppercase">Demora Prom.</div>
          <div class="text-2xl font-black ${r.delayedTrucksCount > 0 ? 'text-rose-400' : 'text-emerald-400'}">${r.avgUnloadMinutes}m</div>
        </div>
        <div class="bg-slate-800/90 rounded-xl p-2.5 border border-slate-700">
          <div class="text-[10px] text-slate-400 font-bold uppercase">Faltan Hoy</div>
          <div class="text-2xl font-black text-amber-300">${r.pendingArrivalToday}</div>
        </div>
        <div class="bg-slate-800/90 rounded-xl p-2.5 border border-slate-700">
          <div class="text-[10px] text-slate-400 font-bold uppercase">Personal</div>
          <div class="text-2xl font-black text-white">${r.activeWorkers}/${r.totalWorkers}</div>
        </div>
      </div>
      <div class="space-y-1.5 mt-3">
        <div class="text-[10px] font-black uppercase text-slate-400">Detalle de Camiones y Llamado a Puerta</div>
        ${r.trucks.length === 0 ? '<div class="text-xs text-slate-400 py-3 text-center">Sin camiones registrados hoy.</div>' : r.trucks.map(tr => {
          const isRealAppt = Boolean(tr.isAppointment) && !String(tr.id).startsWith('sim-');
          let ctrlHtml = '';
          if (isRealAppt && tr.state === 'WAITING') {
            ctrlHtml = `
              <div class="flex items-center gap-1.5 mt-1.5 pt-1.5 border-t border-slate-800">
                <select id="d3DockSel_${tr.id}" class="bg-slate-900 border border-slate-700 text-slate-200 rounded px-1.5 py-0.5 text-[10px] font-mono font-bold">
                  <option value="MUELLE-IN-01">MUELLE-IN-01</option>
                  <option value="MUELLE-IN-02">MUELLE-IN-02</option>
                  <option value="MUELLE-IN-03">MUELLE-IN-03</option>
                  <option value="MUELLE-IN-04">MUELLE-IN-04</option>
                </select>
                <button type="button" onclick="callTruckToDockFromMonitor('${tr.id}', 'd3DockSel_${tr.id}')" class="px-2 py-0.5 bg-emerald-600 hover:bg-emerald-500 text-white rounded text-[10px] font-black cursor-pointer">
                  📢 Llamar
                </button>
              </div>
            `;
          } else if (isRealAppt && tr.state === 'CALLED') {
            ctrlHtml = `
              <div class="flex items-center justify-between gap-1 mt-1.5 pt-1.5 border-t border-slate-800">
                <span class="text-[10px] text-emerald-300 font-bold">📢 ${tr.calledDock || tr.dock}${tr.driverAckAt ? ' (✅ En camino)' : ''}</span>
                <button type="button" onclick="startUnloadTruckFromMonitor('${tr.id}')" class="px-2 py-0.5 bg-sky-600 hover:bg-sky-500 text-white rounded text-[10px] font-black cursor-pointer">🚚 Descargar</button>
              </div>
            `;
          } else if (isRealAppt && tr.state === 'UNLOADING') {
            ctrlHtml = `
              <div class="flex justify-end mt-1.5 pt-1.5 border-t border-slate-800">
                <button type="button" onclick="completeUnloadTruckFromMonitor('${tr.id}')" class="px-2 py-0.5 bg-emerald-700 hover:bg-emerald-600 text-white rounded text-[10px] font-black cursor-pointer">✅ Finalizar</button>
              </div>
            `;
          }
          return `
            <div class="p-2 rounded-xl bg-slate-950/70 border ${tr.isDelayed ? 'border-rose-500' : tr.state === 'CALLED' ? 'border-emerald-500' : 'border-slate-800'} text-xs">
              <div class="flex items-center justify-between gap-2">
                <div class="min-w-0">
                  <div class="font-bold text-white truncate">${tr.queuePosition ? `<span class="text-amber-300 font-mono">#${tr.queuePosition}</span> ` : ''}${tr.supplier}</div>
                  <div class="text-[10px] text-slate-400">${tr.dock} • ${tr.plate}${tr.palletsCount ? ` • ${tr.palletsCount} pal.` : ''}${tr.driverPhone ? ` • 📱${tr.driverPhone}` : ''}</div>
                </div>
                <div class="text-right flex-shrink-0">
                  <div class="font-mono font-black ${tr.isDelayed ? 'text-rose-400' : 'text-sky-300'}">${tr.elapsedMinutes > 0 ? tr.elapsedMinutes + 'm' : tr.state}</div>
                  <div class="text-[9px] text-slate-400">${tr.isDelayed ? '😡 FUERA SLA' : tr.state}</div>
                </div>
              </div>
              ${ctrlHtml}
            </div>
          `;
        }).join('')}
      </div>
    `;
  } else if (MonitorState.sector === 'warehouse') {
    const w = d.warehouse;
    const invList = Array.isArray(w.inventoryTasks) ? w.inventoryTasks : [];
    title = '🚜 Almacén, Maquinistas & Inventario';
    body = `
      <div class="grid grid-cols-2 gap-2 text-center">
        <div class="bg-slate-800/90 rounded-xl p-2.5 border border-slate-700">
          <div class="text-[10px] text-slate-400 font-bold uppercase">Pallets Bajando</div>
          <div class="text-2xl font-black text-amber-400">${w.palletsMovingNow}</div>
        </div>
        <div class="bg-slate-800/90 rounded-xl p-2.5 border border-slate-700">
          <div class="text-[10px] text-slate-400 font-bold uppercase">Pend. Maquinista</div>
          <div class="text-2xl font-black text-white">${w.tasksPending}</div>
        </div>
        <div class="bg-slate-800/90 rounded-xl p-2.5 border border-slate-700">
          <div class="text-[10px] text-slate-400 font-bold uppercase">Maquinistas</div>
          <div class="text-2xl font-black text-cyan-300">${w.activeWorkers}/${w.totalWorkers}</div>
        </div>
        <div class="bg-slate-800/90 rounded-xl p-2.5 border border-emerald-700/80">
          <div class="text-[10px] text-emerald-300 font-bold uppercase">📊 Inventario</div>
          <div class="text-xl font-black text-emerald-400">${w.inventoryTasksInProgress || 0} act / ${w.inventoryTasksPending || 0} pend</div>
        </div>
        <div class="bg-slate-800/90 rounded-xl p-2 border border-slate-700">
          <div class="text-[10px] text-slate-400 font-bold uppercase">Auditores Inv.</div>
          <div class="text-lg font-black text-emerald-300">${w.activeInventoryWorkers || 0}/${w.totalInventoryWorkers || 0}</div>
        </div>
        <div class="bg-slate-800/90 rounded-xl p-2 border border-slate-700">
          <div class="text-[10px] text-slate-400 font-bold uppercase">Ocupación</div>
          <div class="text-lg font-black text-indigo-300">${w.occupancyPct}%</div>
        </div>
      </div>
      <div class="space-y-1.5 mt-3">
        <div class="text-[10px] font-black uppercase text-emerald-400">📊 Conteos de Inventario</div>
        ${invList.length === 0 ? '<div class="text-xs text-slate-400 py-2 text-center">Sin conteos pendientes.</div>' : invList.map(inv => `
          <div class="p-2 rounded-xl bg-slate-950/70 border border-emerald-900/60 flex items-center justify-between gap-2 text-xs">
            <div class="min-w-0">
              <div class="font-bold text-white font-mono">${inv.orderNumber} <span class="text-emerald-300 text-[10px]">(${inv.completedLines}/${inv.locationsCount})</span></div>
              <div class="text-[10px] text-slate-400 truncate">${inv.assignedUser} • ${inv.notes}</div>
            </div>
            <span class="px-1.5 py-0.5 rounded text-[9px] font-black ${inv.status === 'IN_PROGRESS' ? 'bg-emerald-500/20 text-emerald-300' : 'bg-slate-700 text-slate-300'}">${inv.status === 'IN_PROGRESS' ? 'ACTIVO' : 'COLA'}</span>
          </div>
        `).join('')}
      </div>
      <div class="space-y-1.5 mt-3">
        <div class="text-[10px] font-black uppercase text-slate-400">Tareas de Autoelevadores</div>
        ${w.tasks.length === 0 ? '<div class="text-xs text-slate-400 py-3 text-center">Sin tareas pendientes para maquinistas.</div>' : w.tasks.map(tk => `
          <div class="p-2 rounded-xl bg-slate-950/70 border border-slate-800 flex items-center justify-between gap-2 text-xs">
            <div class="min-w-0">
              <div class="font-bold text-white">${tk.orderNumber} <span class="text-amber-300 text-[10px]">(${tk.palletsCount} pal.)</span></div>
              <div class="text-[10px] text-slate-400 truncate">${tk.sourceLocation} ➔ ${tk.targetLocation}</div>
            </div>
            <span class="px-1.5 py-0.5 rounded text-[9px] font-black ${tk.status === 'IN_PROGRESS' ? 'bg-amber-400/20 text-amber-300' : 'bg-slate-700 text-slate-300'}">${tk.status === 'IN_PROGRESS' ? 'BAJANDO' : 'COLA'}</span>
          </div>
        `).join('')}
      </div>
    `;
  } else if (MonitorState.sector === 'picking') {
    const p = d.pickingDispatch;
    title = '📦 Sector Picking & Despacho';
    body = `
      <div class="grid grid-cols-3 gap-1.5 text-center">
        <div class="bg-slate-800/95 border border-amber-500/40 rounded-xl p-2.5">
          <div class="text-[9px] font-black text-amber-300">PENDIENTES</div>
          <div class="text-xl font-black text-amber-400">${p.pending}</div>
        </div>
        <div class="bg-slate-800/95 border border-blue-500/40 rounded-xl p-2.5">
          <div class="text-[9px] font-black text-blue-300">PICKEANDO</div>
          <div class="text-xl font-black text-blue-400">${p.pickingNow}</div>
        </div>
        <div class="bg-slate-800/95 border border-indigo-500/40 rounded-xl p-2.5">
          <div class="text-[9px] font-black text-indigo-300">PICKEADOS</div>
          <div class="text-xl font-black text-indigo-300">${p.pickedTotal}</div>
        </div>
        <div class="bg-slate-800/95 border border-purple-500/40 rounded-xl p-2.5">
          <div class="text-[9px] font-black text-purple-300">CONFIRMADOS</div>
          <div class="text-xl font-black text-purple-300">${p.confirmed}</div>
        </div>
        <div class="bg-slate-800/95 border border-emerald-500/40 rounded-xl p-2.5">
          <div class="text-[9px] font-black text-emerald-300">DESPACHADOS</div>
          <div class="text-xl font-black text-emerald-400">${p.dispatched}</div>
        </div>
        <div class="bg-slate-800/95 border border-cyan-500/40 rounded-xl p-2.5">
          <div class="text-[9px] font-black text-cyan-300">TRABAJANDO</div>
          <div class="text-xl font-black text-cyan-300">${p.activeWorkers}</div>
        </div>
      </div>
      <div class="space-y-1.5 mt-3">
        <div class="text-[10px] font-black uppercase text-slate-400">Pedidos en Operación</div>
        ${p.orders.length === 0 ? '<div class="text-xs text-slate-400 py-3 text-center">Sin pedidos en cola.</div>' : p.orders.map(o => `
          <div class="p-2 rounded-xl bg-slate-950/70 border border-slate-800 flex items-center justify-between gap-2 text-xs">
            <div class="min-w-0">
              <div class="font-bold text-white font-mono">${o.orderNumber}</div>
              <div class="text-[10px] text-slate-400 truncate">${o.assignedUser} • ${o.completedLines}/${o.totalLines} ítems</div>
            </div>
            <span class="px-1.5 py-0.5 rounded text-[9px] font-black ${o.stage === 'PICKING' ? 'bg-blue-500/20 text-blue-300' : o.stage === 'PICKED_READY' ? 'bg-purple-500/20 text-purple-300' : 'bg-amber-500/20 text-amber-300'}">${o.stage === 'PICKING' ? 'PICK' : o.stage === 'PICKED_READY' ? 'CONTROL' : 'PEND'}</span>
          </div>
        `).join('')}
      </div>
    `;
  }

  drawer.innerHTML = `
    <div class="flex items-center justify-between border-b border-slate-700/80 pb-2.5 mb-3">
      <h4 class="font-black text-sm text-white">${title}</h4>
      <button onclick="setMonitorSector('all')" class="text-xs font-bold text-slate-400 hover:text-white px-2 py-1 rounded-lg bg-slate-800 cursor-pointer">✕ Planta Completa</button>
    </div>
    <div class="overflow-y-auto flex-1 pr-1">${body}</div>
  `;
}

// Loop de animación suave 60 FPS
function startMonitor3DLoop() {
  const t = MonitorState.three;
  if (t.rafId) return;

  let demoPopupCounter = 0;

  const animate = () => {
    if (!MonitorState.isOpen || MonitorState.mode !== '3d') {
      t.rafId = null;
      return;
    }
    t.rafId = requestAnimationFrame(animate);

    const elapsed = t.clock ? t.clock.getElapsedTime() : 0;

    // 1. Interpolación suave de cámara hacia el sector seleccionado
    t.camCurrent.x += (t.camTarget.x - t.camCurrent.x) * 0.08;
    t.camCurrent.z += (t.camTarget.z - t.camCurrent.z) * 0.08;
    t.camCurrent.zoom += (t.camTarget.zoom - t.camCurrent.zoom) * 0.08;

    t.camera.position.set(t.camCurrent.x + 42, 42, t.camCurrent.z + 42);
    t.camera.lookAt(t.camCurrent.x, 0, t.camCurrent.z);
    if (Math.abs(t.camera.zoom - t.camCurrent.zoom) > 0.001) {
      t.camera.zoom = t.camCurrent.zoom;
      t.camera.updateProjectionMatrix();
    }

    // 2. Animación de autoelevadores amarillos
    t.animatedForklifts.forEach(fk => {
      if (!fk.moving) return;
      const s = (Math.sin(elapsed * fk.speed + fk.phase) + 1) * 0.5;
      const nx = fk.x1 + (fk.x2 - fk.x1) * s;
      const nz = fk.z1 + (fk.z2 - fk.z1) * s;
      const dx = nx - fk.mesh.position.x;
      const dz = nz - fk.mesh.position.z;
      if (Math.abs(dx) + Math.abs(dz) > 0.0005) {
        fk.mesh.rotation.y = Math.atan2(dx, dz);
      }
      fk.mesh.position.x = nx;
      fk.mesh.position.z = nz;
    });

    // 3. Animación de operarios de picking con ligero rebote al caminar
    t.animatedWorkers.forEach(w => {
      if (!w.moving) return;
      const s = (Math.sin(elapsed * w.speed + w.phase) + 1) * 0.5;
      const nx = w.x1 + (w.x2 - w.x1) * s;
      const nz = w.z1 + (w.z2 - w.z1) * s;
      const dx = nx - w.mesh.position.x;
      const dz = nz - w.mesh.position.z;
      if (Math.abs(dx) + Math.abs(dz) > 0.0005) {
        w.mesh.rotation.y = Math.atan2(dx, dz);
      }
      w.mesh.position.x = nx;
      w.mesh.position.z = nz;
      w.mesh.position.y = 0.25 + Math.abs(Math.sin(elapsed * 7 + w.phase)) * 0.14;
    });

    // 4. Micro-vibración de motor en camiones en cola
    t.animatedTrucks.forEach(tr => {
      tr.mesh.position.y = 0.05 + Math.sin(elapsed * 14 + tr.phase) * 0.015;
    });

    // 5. Popups periódicos sutiles en modo Demo o actividad viva
    demoPopupCounter++;
    if (MonitorState.demoSimMode && demoPopupCounter % 220 === 0) {
      spawn3DFloatingPopup('warehouse', '+1 PALLET');
    }
    if (MonitorState.demoSimMode && demoPopupCounter % 290 === 0) {
      spawn3DFloatingPopup('picking', '+1 PEDIDO');
    }

    t.renderer.render(t.scene, t.camera);
    sync3DOverlaysPositions();
  };

  animate();
}

function stopMonitor3DLoop() {
  const t = MonitorState.three;
  if (t.rafId) {
    cancelAnimationFrame(t.rafId);
    t.rafId = null;
  }
}

// Acciones en vivo de Llamado a Puerta y Descarga (desde Monitor 3D, Corporativo o Turnero)
async function callTruckToDockFromMonitor(truckId, selectElId) {
  const dock = document.getElementById(selectElId)?.value || 'MUELLE-IN-01';
  await executeCallTruckToDock(truckId, dock);
}

async function callTruckToDockPrompt(truckId, label) {
  const dock = prompt(`¿A qué puerta / muelle de descarga deseas llamar a "${label}"?`, 'MUELLE-IN-01');
  if (!dock) return;
  await executeCallTruckToDock(truckId, dock.trim().toUpperCase());
}

async function executeCallTruckToDock(truckId, dock) {
  const token = getAuthToken();
  if (!token) return;
  try {
    const res = await fetch(`/api/gate/trucks/${truckId}/call`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`
      },
      body: JSON.stringify({ dock })
    });
    const data = await res.json();
    if (!res.ok) {
      alert(data.error || 'No se pudo llamar al camión.');
      return;
    }
    if (typeof showQuickNotificationToast === 'function') {
      showQuickNotificationToast(`📢 Llamado enviado al chofer → Ingresar a ${dock}`);
    }
    if (MonitorState.isOpen) fetchMonitorLiveData();
    if (typeof loadAppointmentsList === 'function') loadAppointmentsList();
    if (typeof loadGuardTrucks === 'function') loadGuardTrucks();
  } catch (e) {
    alert('Error conectando con el servidor.');
  }
}

async function startUnloadTruckFromMonitor(truckId) {
  const token = getAuthToken();
  if (!token) return;
  try {
    const res = await fetch(`/api/gate/trucks/${truckId}/start-unload`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
      body: JSON.stringify({})
    });
    if (res.ok) {
      if (typeof showQuickNotificationToast === 'function') showQuickNotificationToast('🚚 Descarga iniciada en muelle');
      if (MonitorState.isOpen) fetchMonitorLiveData();
      if (typeof loadAppointmentsList === 'function') loadAppointmentsList();
    }
  } catch (e) {}
}

async function completeUnloadTruckFromMonitor(truckId) {
  const token = getAuthToken();
  if (!token) return;
  try {
    const res = await fetch(`/api/gate/trucks/${truckId}/complete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
      body: JSON.stringify({})
    });
    if (res.ok) {
      if (typeof showQuickNotificationToast === 'function') showQuickNotificationToast('✅ Descarga finalizada y muelle liberado');
      if (MonitorState.isOpen) fetchMonitorLiveData();
      if (typeof loadAppointmentsList === 'function') loadAppointmentsList();
    }
  } catch (e) {}
}

window.openPlantMonitor = openPlantMonitor;
window.closePlantMonitor = closePlantMonitor;
window.setMonitorMode = setMonitorMode;
window.setMonitorSector = setMonitorSector;
window.changeMonitorSla = changeMonitorSla;
window.toggleMonitorFullscreen = toggleMonitorFullscreen;
window.toggleMonitorAutoRotate = toggleMonitorAutoRotate;
window.toggleMonitorDemoSimulation = toggleMonitorDemoSimulation;
window.copyMonitorTvLink = copyMonitorTvLink;
window.focusMonitor3DCamera = focusMonitor3DCamera;
window.callTruckToDockFromMonitor = callTruckToDockFromMonitor;
window.callTruckToDockPrompt = callTruckToDockPrompt;
window.startUnloadTruckFromMonitor = startUnloadTruckFromMonitor;
window.completeUnloadTruckFromMonitor = completeUnloadTruckFromMonitor;
