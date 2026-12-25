let currentUser = null;
let currentTenant = null;
let activeWorkOrder = null;
let currentLineIndex = 0;
let selectedFile = null;
let liveInterval = null;
let cachedUsers = [];
let cachedAllOrders = [];
let forkliftStep = 'OUT'; // 'OUT' (retiro) o 'IN' (entrega)
let orderStopwatchInterval = null;
let activeOrderStartTime = null;
let mlBenchmarks = null;

// Funciones de Sesión Aislada por Pestaña (sessionStorage)
// Permite tener múltiples pestañas/pantallas abiertas con distintos operarios simultáneos sin que se pisen
function getAuthToken() {
  return sessionStorage.getItem('wms_token');
}

function setAuthToken(token) {
  sessionStorage.setItem('wms_token', token);
  // Limpiar localStorage para que no contamine otras pantallas del mismo navegador
  try { localStorage.removeItem('wms_token'); } catch (e) {}
}

function removeAuthToken() {
  sessionStorage.removeItem('wms_token');
  try { localStorage.removeItem('wms_token'); } catch (e) {}
}

// Inicialización
document.addEventListener('DOMContentLoaded', () => {
  if (window.lucide) {
    lucide.createIcons();
  }
  checkSession();

  // Iniciar sincronización automática de fondo cada 3.5 segundos
  if (liveInterval) clearInterval(liveInterval);
  liveInterval = setInterval(backgroundLiveRefresh, 3500);

  // Iniciar Heartbeat de actividad de usuario cada 20 segundos
  setInterval(sendHeartbeat, 20000);

  // Escuchar interacciones para actualizar presencia
  let lastInteraction = 0;
  ['click', 'touchstart', 'keydown'].forEach(evt => {
    window.addEventListener(evt, () => {
      const now = Date.now();
      if (now - lastInteraction > 15000) {
        lastInteraction = now;
        sendHeartbeat();
      }
    }, { passive: true });
  });

  // Atajo de teclado global (Ctrl+K o F2 para OK-Code Box)
  window.addEventListener('keydown', (e) => {
    if (((e.ctrlKey || e.metaKey) && (e.key.toLowerCase() === 'k' || e.code === 'KeyK')) || e.key === 'F2') {
      e.preventDefault();
      focusSapCommandBar();
    } else if (e.key === 'F3') {
      const modal = document.getElementById('modalSapTransaction');
      if (modal && !modal.classList.contains('hidden')) {
        e.preventDefault();
        closeSapTransactionModal();
      }
    }
  });

  // Cerrar dropdown de sugerencias al hacer click fuera del comando
  document.addEventListener('click', (e) => {
    const sapWrapper = document.getElementById('sapCommandBarWrapper');
    const dropdown = document.getElementById('sapTxSuggestionsDropdown');
    if (sapWrapper && dropdown && !sapWrapper.contains(e.target)) {
      dropdown.classList.add('hidden');
    }
  });

  // Soporte de escaneo directo con lector láser / pistola RF y tecla Enter
  const scanInput = document.getElementById('opScannedLocationInput');
  const qtyInput = document.getElementById('opConfirmedQtyInput');

  if (scanInput) {
    scanInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        const val = scanInput.value.trim();
        if (!val) return;

        if (activeWorkOrder && activeWorkOrder.task_type === 'TRANSFER') {
          if (forkliftStep === 'OUT') confirmForkliftStep('OUT');
          else if (forkliftStep === 'IN') confirmForkliftStep('IN');
        } else {
          // En picking/inventario, pasar foco a cantidad real para confirmar o editar
          if (qtyInput) {
            qtyInput.focus();
            qtyInput.select();
          } else {
            confirmCurrentLine();
          }
        }
      }
    });
  }

  if (qtyInput) {
    qtyInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        confirmCurrentLine();
      }
    });
  }
});

async function sendHeartbeat() {
  const token = sessionStorage.getItem('wms_token') || localStorage.getItem('wms_token');
  if (!token || !currentUser) return;

  try {
    await fetch('/api/auth/heartbeat', {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${token}` }
    });
  } catch (e) {
    // Silencioso
  }
}

function refreshIcons() {
  if (window.lucide) {
    setTimeout(() => lucide.createIcons(), 50);
  }
}

// 1. Manejo de Sesión
async function checkSession() {
  const token = getAuthToken();
  if (!token) {
    showView('viewAuth');
    return;
  }

  try {
    const res = await fetch('/api/auth/me', {
      headers: { 'Authorization': `Bearer ${token}` }
    });

    if (!res.ok) {
      logout();
      return;
    }

    const data = await res.json();
    currentUser = data.user;
    if (currentUser) {
      currentUser.allowedTransactions = Array.isArray(currentUser.allowedTransactions)
        ? currentUser.allowedTransactions
        : (Array.isArray(currentUser.allowed_transactions) ? currentUser.allowed_transactions : []);
    }
    currentTenant = data.user.tenant_id ? {
      name: data.user.business_name,
      subdomain: data.user.subdomain,
      plan: data.user.plan_type,
      settings: data.user.settings || {},
      hasWmsStockModule: Boolean(data.user.has_wms_stock_module),
      quota: data.quota
    } : null;

    try { updateHeaderUI(); } catch (e) { console.warn('Error en updateHeaderUI:', e); }
    try { checkWmsStockModuleVisibility(); } catch (e) { console.warn('Error en checkWmsStockModuleVisibility:', e); }
    try { loadSapTransactionsCatalog(); } catch (e) { console.warn('Error en loadSapTransactionsCatalog:', e); }

    // Redirigir según rol
    if (currentUser.role === 'SUPERADMIN') {
      showView('viewSuperadmin');
      loadSuperadminData();
    } else if (currentUser.role === 'MONITOR') {
      if (typeof openPlantMonitor === 'function') {
        openPlantMonitor();
      } else {
        showView('viewMonitor');
      }
      return;
    } else if (currentUser.role === 'GUARD') {
      if (typeof openGuardTerminal === 'function') {
        openGuardTerminal();
      } else {
        showView('viewGuard');
      }
      return;
    } else if (currentUser.role === 'CENTRAL') {
      showView('viewCentral');
      loadCentralDashboard();
      try { syncGeneralSettingsUI(); } catch (e) {}
    } else {
      showView('viewOperative');
      loadOperativeTerminal();
      if (typeof initGamificationForUser === 'function') {
        initGamificationForUser(currentUser);
      }
    }

    // Ofrecer Capacitación Interactiva en el Primer Ingreso
    try { checkFirstTimeUserTraining(); } catch (e) {}
  } catch (err) {
    console.error('Error verificando sesión:', err);
    logout();
  }
}

function updateHeaderUI() {
  const userProfile = document.getElementById('userProfileBadge');
  const quotaCont = document.getElementById('quotaContainer');
  const tenantBadge = document.getElementById('headerTenantBadge');
  const liveSync = document.getElementById('liveSyncIndicator');
  const sapBar = document.getElementById('sapCommandBarWrapper');

  if (currentUser) {
    if (sapBar) {
      sapBar.classList.remove('hidden');
      sapBar.classList.add('block');
    }
    if (userProfile) {
      userProfile.classList.remove('hidden');
      userProfile.classList.add('flex');
    }
    if (liveSync) {
      liveSync.classList.remove('hidden');
      liveSync.classList.add('flex');
    }

    const name = currentUser.full_name || currentUser.fullName || currentUser.username || 'Usuario';
    const fullNameEl = document.getElementById('userFullName');
    const roleBadgeEl = document.getElementById('userRoleBadge');
    const avatarEl = document.getElementById('userAvatar');

    if (fullNameEl) fullNameEl.innerText = name;
    if (roleBadgeEl) roleBadgeEl.innerText = currentUser.role || 'USER';
    if (avatarEl) avatarEl.innerText = name.charAt(0).toUpperCase();

    if (currentTenant) {
      if (tenantBadge) tenantBadge.innerText = `${currentTenant.name || 'Empresa'} (${currentTenant.plan || 'Plan'})`;
      if (currentTenant.quota) {
        if (quotaCont) {
          quotaCont.classList.remove('hidden');
          quotaCont.classList.add('flex');
        }
        const quotaUsageEl = document.getElementById('quotaUsageText');
        const planBadgeEl = document.getElementById('planBadge');
        if (quotaUsageEl) quotaUsageEl.innerText = `${currentTenant.quota.usedToday ?? 0}/${currentTenant.quota.limit ?? '∞'}`;
        if (planBadgeEl) planBadgeEl.innerText = currentTenant.plan || 'DEMO';
      } else {
        if (quotaCont) quotaCont.classList.add('hidden');
      }
    } else {
      if (tenantBadge) tenantBadge.innerText = 'Superadmin Global';
      if (quotaCont) quotaCont.classList.add('hidden');
    }
  } else {
    if (sapBar) {
      sapBar.classList.add('hidden');
      sapBar.classList.remove('block');
    }
    if (userProfile) userProfile.classList.add('hidden');
    if (quotaCont) quotaCont.classList.add('hidden');
    if (liveSync) liveSync.classList.add('hidden');
    if (tenantBadge) tenantBadge.innerText = 'Modo Invitado';
  }
  refreshIcons();
}

function logout() {
  if (typeof MonitorState !== 'undefined' && MonitorState.isOpen) {
    MonitorState.isOpen = false;
    if (MonitorState.pollTimer) { clearInterval(MonitorState.pollTimer); MonitorState.pollTimer = null; }
    if (MonitorState.rotateTimer) { clearInterval(MonitorState.rotateTimer); MonitorState.rotateTimer = null; }
    if (typeof stopMonitor3DLoop === 'function') stopMonitor3DLoop();
  }
  removeAuthToken();
  currentUser = null;
  currentTenant = null;
  clearSapCommandInput();
  closeSapTransactionModal();
  updateHeaderUI();
  showView('viewAuth');
}

function showView(viewId) {
  ['viewAuth', 'viewSuperadmin', 'viewCentral', 'viewOperative', 'viewMonitor', 'viewGuard'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.classList.add('hidden');
  });
  const target = document.getElementById(viewId);
  if (target) target.classList.remove('hidden');

  // Asegurar que la cabecera global vuelva a mostrarse fuera del Monitor
  const mainHeader = document.querySelector('body > header');
  if (mainHeader && viewId !== 'viewMonitor') {
    mainHeader.classList.remove('hidden');
  }

  // Ajustar ancho del contenedor principal: en Panel Central se aprovecha el 100% de la pantalla PC
  const mainCont = document.getElementById('mainContentContainer');
  if (mainCont) {
    if (viewId === 'viewCentral') {
      mainCont.classList.remove('max-w-7xl');
      mainCont.classList.add('w-full', 'max-w-none');
    } else {
      mainCont.classList.remove('max-w-none');
    }
  }

  refreshIcons();
}

// Pantalla Completa para Panel Central en PC (F11 / Botón Pantalla Completa)
function toggleCentralFullscreen() {
  if (!document.fullscreenElement) {
    const el = document.documentElement;
    if (el.requestFullscreen) {
      el.requestFullscreen().catch(() => {});
    } else if (el.webkitRequestFullscreen) {
      el.webkitRequestFullscreen();
    }
  } else {
    if (document.exitFullscreen) {
      document.exitFullscreen().catch(() => {});
    } else if (document.webkitExitFullscreen) {
      document.webkitExitFullscreen();
    }
  }
}

document.addEventListener('fullscreenchange', updateFullscreenButtonState);
document.addEventListener('webkitfullscreenchange', updateFullscreenButtonState);

function updateFullscreenButtonState() {
  const btnText = document.getElementById('btnFullscreenText');
  const btn = document.getElementById('btnToggleCentralFullscreen');
  if (!btn || !btnText) return;
  const isFs = !!document.fullscreenElement;
  btnText.innerText = isFs ? 'Salir de Pantalla Completa' : 'Pantalla Completa';
  const icon = btn.querySelector('i');
  if (icon) {
    icon.setAttribute('data-lucide', isFs ? 'minimize-2' : 'maximize');
    refreshIcons();
  }
}

// Sincronización en tiempo real automática (Background Polling)
async function backgroundLiveRefresh() {
  if (!currentUser) return;

  if (currentUser.role === 'CENTRAL') {
    loadCollaborators(true);
    loadTenantOrders(true);
  } else if (currentUser.role !== 'SUPERADMIN' && !activeWorkOrder) {
    // Si el operario no está en medio de una pantalla activa, refrescar órdenes pendientes
    loadOperativeTerminal(true);
  }
}

// 2. Auth: Login & Register Tenant
function switchAuthTab(tab) {
  if (tab === 'login') {
    document.getElementById('authLoginForm').classList.remove('hidden');
    document.getElementById('authRegisterForm').classList.add('hidden');
    document.getElementById('tabBtnLogin').className = 'py-3.5 border-b-2 border-blue-600 text-blue-600 bg-white';
    document.getElementById('tabBtnRegister').className = 'py-3.5 text-slate-500 hover:text-slate-800';
  } else {
    document.getElementById('authLoginForm').classList.add('hidden');
    document.getElementById('authRegisterForm').classList.remove('hidden');
    document.getElementById('tabBtnRegister').className = 'py-3.5 border-b-2 border-emerald-600 text-emerald-600 bg-white';
    document.getElementById('tabBtnLogin').className = 'py-3.5 text-slate-500 hover:text-slate-800';
  }
  refreshIcons();
}

async function handleLogin() {
  const usernameInput = document.getElementById('loginUsername');
  const passwordInput = document.getElementById('loginPassword');
  const username = usernameInput ? usernameInput.value.trim() : '';
  const password = passwordInput ? passwordInput.value : '';

  if (!username || !password) {
    alert('Por favor ingrese usuario y contraseña.');
    return;
  }

  const btnLogin = document.getElementById('btnSubmitLogin');
  const originalHtml = btnLogin ? btnLogin.innerHTML : '';
  if (btnLogin) {
    btnLogin.disabled = true;
    btnLogin.innerHTML = `
      <span class="inline-block w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin mr-1"></span>
      <span>Verificando credenciales...</span>
    `;
  }

  try {
    const res = await fetch('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password })
    });

    const data = await res.json();
    if (!res.ok) {
      if (btnLogin) {
        btnLogin.disabled = false;
        btnLogin.innerHTML = originalHtml;
      }
      alert(data.error || 'Error al iniciar sesión');
      return;
    }

    setAuthToken(data.token);
    showQuickNotificationToast(`✅ Bienvenido, ${data.user.fullName || data.user.full_name} (${data.user.role})`);
    await checkSession();
  } catch (err) {
    alert('No se pudo conectar con el servidor.');
  } finally {
    if (btnLogin) {
      btnLogin.disabled = false;
      btnLogin.innerHTML = originalHtml || `<span>Iniciar Sesión</span><i data-lucide="arrow-right" class="w-4 h-4"></i>`;
      refreshIcons();
    }
  }
}

async function handleRegisterTenant() {
  const businessName = document.getElementById('regBusinessName').value.trim();
  const subdomain = document.getElementById('regSubdomain').value.trim();
  const adminUsername = document.getElementById('regAdminUser').value.trim();
  const adminPassword = document.getElementById('regAdminPass').value;

  if (!businessName || !subdomain || !adminUsername || !adminPassword) {
    alert('Complete todos los campos para el alta de la empresa.');
    return;
  }

  try {
    const res = await fetch('/api/auth/register-tenant', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        businessName,
        subdomain,
        adminUsername,
        adminPassword,
        adminFullName: adminUsername
      })
    });

    const data = await res.json();
    if (!res.ok) {
      alert(data.error || 'Error en el registro');
      return;
    }

    alert('¡Empresa creada exitosamente con 5 operaciones demo diarias!');
    setAuthToken(data.token);
    checkSession();
  } catch (err) {
    alert('Error al conectar con el servidor.');
  }
}

// 3. Tablero Superadmin
async function loadSuperadminData() {
  const token = getAuthToken();
  try {
    const mRes = await fetch('/api/superadmin/metrics', { headers: { 'Authorization': `Bearer ${token}` } });
    const mData = await mRes.json();

    document.getElementById('statTotalTenants').innerText = mData.totalTenants;
    document.getElementById('statActiveTenants').innerText = mData.activeTenants;
    document.getElementById('statTodayOrders').innerText = mData.ordersProcessedToday;
    document.getElementById('statAllTimeOrders').innerText = mData.allTimeOrders;

    const tRes = await fetch('/api/superadmin/tenants', { headers: { 'Authorization': `Bearer ${token}` } });
    const tenants = await tRes.json();

    const tbody = document.getElementById('superadminTenantsTable');
    tbody.innerHTML = '';

    tenants.forEach(t => {
      const tr = document.createElement('tr');
      tr.className = 'hover:bg-slate-50 transition';
      tr.innerHTML = `
        <td class="p-3">
          <div class="font-bold text-slate-900">${t.business_name}</div>
          <div class="text-[11px] font-mono text-slate-500">${t.subdomain}</div>
        </td>
        <td class="p-3">
          <span class="px-2 py-0.5 rounded text-[10px] font-bold ${
            t.plan_type === 'ENTERPRISE' ? 'bg-purple-100 text-purple-800' :
            t.plan_type === 'PRO' ? 'bg-blue-100 text-blue-800' : 'bg-amber-100 text-amber-800'
          }">
            ${t.plan_type}
          </span>
        </td>
        <td class="p-3 font-bold text-slate-800">
          ${t.daily_order_limit} ops / día
        </td>
        <td class="p-3">
          <span class="font-bold ${t.orders_today >= t.daily_order_limit ? 'text-red-600' : 'text-slate-700'}">
            ${t.orders_today}
          </span>
          <span class="text-slate-400">/ ${t.daily_order_limit}</span>
        </td>
        <td class="p-3 text-slate-600">${t.user_count}</td>
        <td class="p-3">
          <span class="px-2 py-0.5 rounded text-[10px] font-semibold ${t.is_active ? 'bg-emerald-100 text-emerald-800' : 'bg-red-100 text-red-800'}">
            ${t.is_active ? 'Activo' : 'Suspendido'}
          </span>
        </td>
        <td class="p-3 text-center">
          <label class="inline-flex items-center gap-1.5 cursor-pointer select-none bg-slate-50 hover:bg-indigo-50 border border-slate-200 hover:border-indigo-300 px-2.5 py-1 rounded-xl transition" title="Activar o pausar el módulo de Almacén, Ubicaciones y Stock para esta empresa">
            <input type="checkbox" onchange="toggleTenantWmsStockModule('${t.id}', this.checked)" ${t.has_wms_stock_module ? 'checked' : ''} class="w-4 h-4 text-indigo-600 rounded focus:ring-indigo-500">
            <span class="text-[11px] font-bold ${t.has_wms_stock_module ? 'text-indigo-800' : 'text-slate-400'}">
              ${t.has_wms_stock_module ? '✓ Habilitado' : 'Desactivado'}
            </span>
          </label>
        </td>
        <td class="p-3 text-right">
          <div class="flex items-center justify-end gap-1.5">
            <button onclick="openManageTenantAdminsModal('${t.id}', '${t.business_name}')" class="px-2 py-1 bg-slate-100 text-slate-800 border border-slate-300 rounded text-[11px] font-bold hover:bg-slate-200 flex items-center gap-1" title="Gestionar usuario y clave del Jefe de Central">
              <i data-lucide="key" class="w-3 h-3 text-blue-600"></i> Claves Jefe
            </button>
            <button onclick="openSuperadminPlanModal('${t.id}', '${t.business_name}', '${t.plan_type}', ${t.daily_order_limit})" class="px-2 py-1 bg-blue-50 text-blue-700 border border-blue-200 rounded text-[11px] font-bold hover:bg-blue-100">
              Cupo / Plan
            </button>
          </div>
        </td>
      `;
      tbody.appendChild(tr);
    });

    refreshIcons();
  } catch (err) {
    console.error('Error cargando superadmin:', err);
  }
}

function openSuperadminPlanModal(id, name, plan, limit) {
  document.getElementById('editTenantId').value = id;
  document.getElementById('editTenantName').innerText = name;
  document.getElementById('editPlanType').value = plan;
  document.getElementById('editDailyLimit').value = limit;
  document.getElementById('modalSuperadminPlan').classList.remove('hidden');
}

async function toggleTenantWmsStockModule(tenantId, enabled) {
  const token = getAuthToken();
  try {
    const res = await fetch(`/api/superadmin/tenants/${tenantId}/wms-module`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`
      },
      body: JSON.stringify({ enabled })
    });
    const data = await res.json();
    if (res.ok) {
      showQuickNotificationToast(`📦 ${data.message}`);
      loadSuperadminData();
    } else {
      alert(data.error || 'Error al actualizar módulo.');
      loadSuperadminData();
    }
  } catch (err) {
    alert('Error de conexión.');
    loadSuperadminData();
  }
}

function openNewTenantModal() {
  document.getElementById('newTenantBusinessName').value = '';
  document.getElementById('newTenantSubdomain').value = '';
  document.getElementById('newTenantPlanType').value = 'PRO';
  document.getElementById('newTenantDailyLimit').value = '200';
  document.getElementById('newTenantAdminFullName').value = '';
  document.getElementById('newTenantAdminUsername').value = '';
  document.getElementById('newTenantAdminPassword').value = '';
  document.getElementById('modalNewTenant').classList.remove('hidden');
  refreshIcons();
}

async function submitNewTenant() {
  const token = getAuthToken();
  const businessName = document.getElementById('newTenantBusinessName').value.trim();
  const subdomain = document.getElementById('newTenantSubdomain').value.trim();
  const planType = document.getElementById('newTenantPlanType').value;
  const dailyOrderLimit = parseInt(document.getElementById('newTenantDailyLimit').value, 10) || 5;
  const adminFullName = document.getElementById('newTenantAdminFullName').value.trim();
  const adminUsername = document.getElementById('newTenantAdminUsername').value.trim();
  const adminPassword = document.getElementById('newTenantAdminPassword').value;

  if (!businessName || !subdomain || !adminUsername || !adminPassword) {
    alert('Por favor complete todos los campos obligatorios (*).');
    return;
  }

  try {
    const res = await fetch('/api/superadmin/tenants', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`
      },
      body: JSON.stringify({
        businessName,
        subdomain,
        planType,
        dailyOrderLimit,
        adminFullName,
        adminUsername,
        adminPassword
      })
    });

    const data = await res.json();
    if (!res.ok) {
      alert(`⚠️ ${data.error || 'Error creando la empresa'}`);
      return;
    }

    closeModal('modalNewTenant');
    alert(`🎉 ¡Empresa "${data.tenant.business_name}" creada con éxito!\nAcceso Central: @${data.adminUser.username}`);
    loadSuperadminData();
  } catch (err) {
    alert('Error al conectar con el servidor.');
  }
}

async function saveTenantPlan() {
  const token = getAuthToken();
  const id = document.getElementById('editTenantId').value;
  const planType = document.getElementById('editPlanType').value;
  const dailyOrderLimit = parseInt(document.getElementById('editDailyLimit').value, 10);

  try {
    const res = await fetch(`/api/superadmin/tenants/${id}/plan`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`
      },
      body: JSON.stringify({ planType, dailyOrderLimit })
    });

    if (!res.ok) {
      alert('Error actualizando plan');
      return;
    }

    closeModal('modalSuperadminPlan');
    loadSuperadminData();
    alert('¡Plan y cupo actualizados con éxito!');
  } catch (err) {
    alert('Error al conectar con servidor.');
  }
}

// 3.1 Gestión de Jefes de Central y Reseteo de Contraseñas (Superadmin)
async function openManageTenantAdminsModal(tenantId, tenantName) {
  document.getElementById('manageAdminsTenantId').value = tenantId;
  document.getElementById('manageAdminsTenantName').innerText = tenantName;
  document.getElementById('addAdminFormBox').classList.add('hidden');

  const token = getAuthToken();
  const listContainer = document.getElementById('tenantAdminsList');
  listContainer.innerHTML = '<div class="text-xs text-slate-400 py-3 text-center">Cargando administradores...</div>';

  document.getElementById('modalManageTenantAdmins').classList.remove('hidden');

  try {
    const res = await fetch(`/api/superadmin/tenants/${tenantId}/admins`, {
      headers: { 'Authorization': `Bearer ${token}` }
    });

    const admins = await res.json();
    listContainer.innerHTML = '';

    if (admins.length === 0) {
      listContainer.innerHTML = '<div class="text-xs text-amber-700 bg-amber-50 p-3 rounded-lg">Esta empresa no tiene un usuario con rol CENTRAL registrado aún.</div>';
      return;
    }

    admins.forEach(adm => {
      const card = document.createElement('div');
      card.className = 'p-3 bg-slate-50 border border-slate-200 rounded-xl space-y-2 text-xs';
      card.innerHTML = `
        <div class="flex items-center justify-between">
          <div>
            <div class="font-bold text-slate-900">${adm.full_name}</div>
            <div class="text-[11px] font-mono text-blue-700">Usuario: @${adm.username}</div>
          </div>
          <button onclick="toggleEditAdminBox('${adm.id}')" class="px-2.5 py-1 bg-white border border-slate-300 rounded text-[11px] font-bold text-slate-700 hover:bg-slate-100 flex items-center gap-1 shadow-sm">
            <i data-lucide="key" class="w-3 h-3 text-amber-600"></i> Cambiar Clave
          </button>
        </div>

        <!-- Formulario desplegable para cambiar contraseña o usuario -->
        <div id="editAdminBox-${adm.id}" class="hidden pt-2 border-t border-slate-200 space-y-2 bg-white p-3 rounded-lg mt-2">
          <div class="font-bold text-slate-800 text-[11px]">Modificar Acceso de ${adm.full_name}:</div>
          <div class="grid grid-cols-2 gap-2">
            <div>
              <label class="block text-[10px] font-bold text-slate-500 uppercase">Nombre</label>
              <input type="text" id="editAdminName-${adm.id}" class="w-full border rounded px-2 py-1 text-xs" value="${adm.full_name}">
            </div>
            <div>
              <label class="block text-[10px] font-bold text-slate-500 uppercase">Usuario</label>
              <input type="text" id="editAdminUser-${adm.id}" class="w-full border rounded px-2 py-1 text-xs font-mono" value="${adm.username}">
            </div>
          </div>
          <div>
            <label class="block text-[10px] font-bold text-slate-500 uppercase">Nueva Contraseña (Dejar en blanco para no cambiarla)</label>
            <input type="password" id="editAdminPass-${adm.id}" class="w-full border rounded px-2 py-1 text-xs font-mono" placeholder="Nueva contraseña...">
          </div>
          <div class="flex justify-end gap-2 pt-1">
            <button onclick="toggleEditAdminBox('${adm.id}')" type="button" class="px-2 py-1 text-slate-500 hover:text-slate-700 font-bold text-[11px]">Cancelar</button>
            <button onclick="saveAdminCredentials('${tenantId}', '${adm.id}')" type="button" class="px-3 py-1 bg-emerald-600 hover:bg-emerald-700 text-white font-bold rounded text-[11px] shadow">
              Guardar Credenciales
            </button>
          </div>
        </div>
      `;
      listContainer.appendChild(card);
    });

    refreshIcons();
  } catch (err) {
    listContainer.innerHTML = '<div class="text-xs text-red-500">Error cargando administradores.</div>';
  }
}

function toggleEditAdminBox(userId) {
  const box = document.getElementById(`editAdminBox-${userId}`);
  if (box) {
    box.classList.toggle('hidden');
    refreshIcons();
  }
}

async function saveAdminCredentials(tenantId, userId) {
  const token = getAuthToken();
  const fullName = document.getElementById(`editAdminName-${userId}`).value.trim();
  const username = document.getElementById(`editAdminUser-${userId}`).value.trim();
  const newPassword = document.getElementById(`editAdminPass-${userId}`).value;

  if (!username || !fullName) {
    alert('Nombre y usuario son obligatorios.');
    return;
  }

  try {
    const res = await fetch(`/api/superadmin/tenants/${tenantId}/admins/${userId}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`
      },
      body: JSON.stringify({ fullName, username, newPassword: newPassword || undefined })
    });

    const data = await res.json();
    if (!res.ok) {
      alert(`⚠️ ${data.error || 'Error al guardar credenciales'}`);
      return;
    }

    alert('🎉 ' + data.message + (data.passwordReset ? '\nNueva clave registrada con éxito.' : ''));
    openManageTenantAdminsModal(tenantId, document.getElementById('manageAdminsTenantName').innerText);
  } catch (err) {
    alert('Error al conectar con servidor.');
  }
}

function toggleAddAdminForm() {
  const box = document.getElementById('addAdminFormBox');
  box.classList.toggle('hidden');
}

async function submitNewTenantAdmin() {
  const token = getAuthToken();
  const tenantId = document.getElementById('manageAdminsTenantId').value;
  const fullName = document.getElementById('newAdminFullName').value.trim();
  const username = document.getElementById('newAdminUsername').value.trim();
  const password = document.getElementById('newAdminPassword').value;

  if (!fullName || !username || !password) {
    alert('Complete todos los campos del nuevo administrador.');
    return;
  }

  try {
    const res = await fetch(`/api/superadmin/tenants/${tenantId}/admins`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`
      },
      body: JSON.stringify({ fullName, username, password })
    });

    const data = await res.json();
    if (!res.ok) {
      alert(`⚠️ ${data.error || 'Error al crear administrador'}`);
      return;
    }

    alert('🎉 ¡Nuevo Jefe de Central agregado exitosamente!');
    document.getElementById('newAdminFullName').value = '';
    document.getElementById('newAdminUsername').value = '';
    document.getElementById('newAdminPassword').value = '';
    document.getElementById('addAdminFormBox').classList.add('hidden');

    openManageTenantAdminsModal(tenantId, document.getElementById('manageAdminsTenantName').innerText);
    loadSuperadminData();
  } catch (err) {
    alert('Error al conectar con el servidor.');
  }
}

// =========================================================================
// 4. PERSONALIZACIÓN DINÁMICA DE LAYOUT DEL PANEL CENTRAL DE OPERACIONES
// =========================================================================
const CENTRAL_MODULES_DEF = [
  { id: 'staff', name: 'Monitoreo de Personal en Vivo', desc: '6 columnas por rol, presencia activa y reasignación táctil', icon: 'users', color: 'blue' },
  { id: 'orders', name: 'Órdenes de Almacén', desc: 'Tabla de órdenes de trabajo, avances, estados y filtros', icon: 'clipboard-list', color: 'indigo' },
  { id: 'telemetry', name: 'Telemetría de Esfuerzo & IA (8H)', desc: 'Tiempos reales, estimador de dotación y predicción', icon: 'brain-circuit', color: 'purple' },
  { id: 'rules', name: 'Reglas Operativas y Automatizaciones', desc: 'Validar escaneo, reposición e inventario automático', icon: 'sliders', color: 'emerald' },
  { id: 'alerts', name: 'Quiebres de Stock / Avisos Urgentes', desc: 'Bandeja de pedidos que requieren definir coordenada en altura', icon: 'bell', color: 'amber' }
];

const DEFAULT_CENTRAL_LAYOUT_ORDER = ['staff', 'alerts', 'telemetry', 'rules', 'orders'];
let activeDraggedCardId = null;

function getCentralLayoutConfig() {
  const userKey = 'wms_central_layout_' + (currentUser?.id || currentUser?.username || 'default');
  const stored = localStorage.getItem(userKey) || localStorage.getItem('wms_central_layout_config');
  if (stored) {
    try {
      const parsed = JSON.parse(stored);
      if (Array.isArray(parsed.order) && parsed.order.length > 0) {
        DEFAULT_CENTRAL_LAYOUT_ORDER.forEach(id => {
          if (!parsed.order.includes(id)) parsed.order.push(id);
        });
        return {
          order: parsed.order,
          hidden: Array.isArray(parsed.hidden) ? parsed.hidden : []
        };
      }
    } catch (e) {}
  }
  return {
    order: [...DEFAULT_CENTRAL_LAYOUT_ORDER],
    hidden: []
  };
}

function saveCentralLayoutConfig(config) {
  const userKey = 'wms_central_layout_' + (currentUser?.id || currentUser?.username || 'default');
  try {
    localStorage.setItem(userKey, JSON.stringify(config));
    localStorage.setItem('wms_central_layout_config', JSON.stringify(config));
  } catch (e) {}
  applyCentralLayout();
}

function applyCentralLayout() {
  const container = document.getElementById('centralModuleDashboard');
  if (!container) return;

  // Limpiar cualquier residuo visual de arrastre o transparencia en todas las tarjetas
  container.querySelectorAll(':scope > .central-dashboard-card').forEach(c => {
    c.classList.remove('opacity-40', 'opacity-50', 'ring-2', 'ring-indigo-500', 'ring-indigo-400', 'scale-[0.99]', 'border-indigo-500', 'bg-indigo-50/20', 'border-t-4');
  });

  const config = getCentralLayoutConfig();
  const cardMap = {};

  container.querySelectorAll(':scope > .central-dashboard-card').forEach(card => {
    const modId = card.getAttribute('data-module-id');
    if (modId) cardMap[modId] = card;
  });

  config.order.forEach(modId => {
    const card = cardMap[modId];
    if (card) {
      container.appendChild(card);
      const isHidden = config.hidden.includes(modId);
      if (modId === 'alerts') {
        if (isHidden) card.classList.add('hidden');
      } else {
        if (isHidden) card.classList.add('hidden');
        else card.classList.remove('hidden');
      }
    }
  });

  initCentralCardsDragAndDrop();
  refreshIcons();
}

function moveCentralCard(moduleId, direction) {
  const config = getCentralLayoutConfig();
  const idx = config.order.indexOf(moduleId);
  if (idx === -1) return;

  const newIdx = idx + direction;
  if (newIdx < 0 || newIdx >= config.order.length) return;

  const temp = config.order[idx];
  config.order[idx] = config.order[newIdx];
  config.order[newIdx] = temp;

  saveCentralLayoutConfig(config);

  const modDef = CENTRAL_MODULES_DEF.find(m => m.id === moduleId);
  const name = modDef ? modDef.name : moduleId;
  showQuickNotificationToast(`🎨 Módulo "${name}" ${direction < 0 ? 'subido' : 'bajado'} de posición.`);
}

function cleanupAllCardDragStyles() {
  document.querySelectorAll('.central-dashboard-card, .collab-column, .collab-card').forEach(c => {
    c.classList.remove('opacity-40', 'opacity-50', 'opacity-30', 'scale-95', 'scale-[0.99]', 'ring-2', 'ring-indigo-500', 'ring-indigo-400', 'border-indigo-500', 'bg-indigo-50/20', 'bg-indigo-50/50', 'border-t-4');
  });
}

// Limpiador global de seguridad para evitar que cualquier elemento quede nublado al soltar el ratón
window.addEventListener('dragend', cleanupAllCardDragStyles);
window.addEventListener('drop', cleanupAllCardDragStyles);

function initCentralCardsDragAndDrop() {
  const container = document.getElementById('centralModuleDashboard');
  if (!container) return;

  const cards = container.querySelectorAll(':scope > .central-dashboard-card');
  cards.forEach(card => {
    const modId = card.getAttribute('data-module-id');
    if (!modId) return;

    // IMPORTANTE: NO hacer la tarjeta completa arrastrable (evita que arrastres internos activen opacidad nublada)
    card.removeAttribute('draggable');

    // Solo la manija específica .card-drag-handle activa el arrastre del módulo
    const dragHandle = card.querySelector('.card-drag-handle');
    if (dragHandle) {
      dragHandle.setAttribute('draggable', 'true');

      dragHandle.ondragstart = (e) => {
        e.stopPropagation();
        activeDraggedCardId = modId;
        e.dataTransfer.setData('text/x-central-module', modId);
        e.dataTransfer.setData('text/plain', modId);
        e.dataTransfer.effectAllowed = 'move';
        card.classList.add('opacity-40', 'ring-2', 'ring-indigo-500', 'scale-[0.99]');
      };

      dragHandle.ondragend = (e) => {
        e.stopPropagation();
        activeDraggedCardId = null;
        cleanupAllCardDragStyles();
      };
    }

    card.ondragover = (e) => {
      // Solo reaccionar si lo que se arrastra es un módulo central
      if (activeDraggedCardId && activeDraggedCardId !== modId) {
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        card.classList.add('border-indigo-500', 'bg-indigo-50/20', 'border-t-4');
      }
    };

    card.ondragleave = () => {
      card.classList.remove('border-indigo-500', 'bg-indigo-50/20', 'border-t-4');
    };

    card.ondrop = (e) => {
      card.classList.remove('border-indigo-500', 'bg-indigo-50/20', 'border-t-4');
      const draggedId = e.dataTransfer.getData('text/x-central-module') || activeDraggedCardId;
      if (!draggedId || draggedId === modId || !CENTRAL_MODULES_DEF.some(m => m.id === draggedId)) {
        cleanupAllCardDragStyles();
        return;
      }
      e.preventDefault();

      const config = getCentralLayoutConfig();
      const fromIdx = config.order.indexOf(draggedId);
      const toIdx = config.order.indexOf(modId);

      if (fromIdx !== -1 && toIdx !== -1) {
        config.order.splice(fromIdx, 1);
        config.order.splice(toIdx, 0, draggedId);
        saveCentralLayoutConfig(config);

        const modDef = CENTRAL_MODULES_DEF.find(m => m.id === draggedId);
        const name = modDef ? modDef.name : draggedId;
        showQuickNotificationToast(`🎨 Módulo "${name}" reposicionado.`);
      }
      cleanupAllCardDragStyles();
    };
  });
}

function openLayoutCustomizerModal() {
  renderLayoutCustomizerList();
  openModal('modalLayoutCustomizer');
  refreshIcons();
}

function renderLayoutCustomizerList() {
  const listEl = document.getElementById('layoutCustomizerModulesList');
  if (!listEl) return;

  const config = getCentralLayoutConfig();
  listEl.innerHTML = '';

  config.order.forEach((modId, index) => {
    const modDef = CENTRAL_MODULES_DEF.find(m => m.id === modId) || { id: modId, name: modId, desc: '', icon: 'boxes', color: 'slate' };
    const isHidden = config.hidden.includes(modId);
    const isFirst = index === 0;
    const isLast = index === config.order.length - 1;

    const item = document.createElement('div');
    item.className = `p-3 rounded-2xl border transition-all flex items-center justify-between gap-3 ${isHidden ? 'bg-slate-50 border-slate-200 opacity-60' : 'bg-white border-slate-200 shadow-2xs hover:border-indigo-300'}`;
    item.setAttribute('data-module-id', modId);

    item.innerHTML = `
      <div class="flex items-center gap-3 min-w-0">
        <span class="cursor-grab text-slate-300 hover:text-slate-600 p-1" title="Arrastrar para ordenar">
          <i data-lucide="grip-vertical" class="w-4 h-4"></i>
        </span>
        <div class="w-8 h-8 rounded-xl bg-indigo-100 text-indigo-700 flex items-center justify-center flex-shrink-0 font-bold">
          <i data-lucide="${modDef.icon}" class="w-4 h-4"></i>
        </div>
        <div class="min-w-0">
          <div class="flex items-center gap-2">
            <span class="font-bold text-slate-900 text-xs">${index + 1}. ${modDef.name}</span>
            ${isHidden ? '<span class="px-1.5 py-0.5 rounded text-[9px] font-black bg-rose-100 text-rose-800">OCULTO</span>' : '<span class="px-1.5 py-0.5 rounded text-[9px] font-black bg-emerald-100 text-emerald-800">VISIBLE</span>'}
          </div>
          <p class="text-[11px] text-slate-500 truncate">${modDef.desc}</p>
        </div>
      </div>

      <div class="flex items-center gap-2 flex-shrink-0">
        <label class="flex items-center gap-1.5 cursor-pointer text-[11px] font-bold text-slate-600 select-none mr-2">
          <input type="checkbox" onchange="toggleModuleVisibility('${modId}', this.checked)" ${!isHidden ? 'checked' : ''} class="rounded text-indigo-600 focus:ring-indigo-500">
          <span>Ver</span>
        </label>
        <button type="button" onclick="moveCentralCard('${modId}', -1); renderLayoutCustomizerList();" ${isFirst ? 'disabled class="p-1.5 text-slate-300 cursor-not-allowed"' : 'class="p-1.5 hover:bg-slate-100 rounded-lg text-slate-600 hover:text-indigo-600 font-bold transition shadow-2xs"'} title="Subir">
          <i data-lucide="arrow-up" class="w-3.5 h-3.5"></i>
        </button>
        <button type="button" onclick="moveCentralCard('${modId}', 1); renderLayoutCustomizerList();" ${isLast ? 'disabled class="p-1.5 text-slate-300 cursor-not-allowed"' : 'class="p-1.5 hover:bg-slate-100 rounded-lg text-slate-600 hover:text-indigo-600 font-bold transition shadow-2xs"'} title="Bajar">
          <i data-lucide="arrow-down" class="w-3.5 h-3.5"></i>
        </button>
      </div>
    `;
    listEl.appendChild(item);
  });

  // Sección de Columnas de Personal Operativo (6 roles)
  const colDivider = document.createElement('div');
  colDivider.className = 'pt-3 pb-1 border-t border-slate-200 mt-4';
  colDivider.innerHTML = `
    <div class="flex items-center justify-between">
      <span class="text-[11px] font-black uppercase tracking-wider text-slate-700 flex items-center gap-1.5">
        <i data-lucide="users" class="w-3.5 h-3.5 text-blue-600"></i> Columnas de Personal Operativo (6 Roles)
      </span>
      <button type="button" onclick="resetCollabColumnsOrder(); renderLayoutCustomizerList();" class="text-[10px] text-slate-400 hover:text-rose-600 underline font-semibold">
        Restaurar Orden
      </button>
    </div>
    <p class="text-[10px] text-slate-400 mt-0.5">Organiza el orden de las columnas de izquierda a derecha según la prioridad de tu nave.</p>
  `;
  listEl.appendChild(colDivider);

  const activeColOrder = getCollabColumnsOrder();
  activeColOrder.forEach((roleKey, idx) => {
    const sec = ROLE_SECTIONS.find(s => s.role === roleKey);
    if (!sec) return;
    const isFirst = idx === 0;
    const isLast = idx === activeColOrder.length - 1;

    const colItem = document.createElement('div');
    colItem.className = 'p-2.5 rounded-xl border border-slate-200 bg-slate-50 flex items-center justify-between gap-2 transition hover:bg-white';
    colItem.innerHTML = `
      <div class="flex items-center gap-2.5 min-w-0">
        <span class="w-5 h-5 rounded-md bg-white border border-slate-200 text-slate-700 text-[10px] font-black flex items-center justify-center flex-shrink-0">
          ${idx + 1}
        </span>
        <div class="w-6 h-6 rounded-lg ${sec.avatarBg} flex items-center justify-center flex-shrink-0 text-xs font-black shadow-2xs">
          <i data-lucide="${sec.icon}" class="w-3 h-3"></i>
        </div>
        <div class="min-w-0">
          <div class="font-bold text-slate-800 text-xs truncate">${sec.tabName}</div>
          <div class="text-[10px] text-slate-400 truncate">${sec.title}</div>
        </div>
      </div>
      <div class="flex items-center gap-1 flex-shrink-0">
        <button type="button" onclick="moveCollabColumn('${sec.role}', -1); renderLayoutCustomizerList();" ${isFirst ? 'disabled class="p-1 text-slate-300 cursor-not-allowed"' : 'class="p-1 hover:bg-slate-200 rounded text-slate-600 font-bold transition text-xs"'} title="Mover hacia la izquierda">
          <i data-lucide="arrow-up" class="w-3.5 h-3.5"></i>
        </button>
        <button type="button" onclick="moveCollabColumn('${sec.role}', 1); renderLayoutCustomizerList();" ${isLast ? 'disabled class="p-1 text-slate-300 cursor-not-allowed"' : 'class="p-1 hover:bg-slate-200 rounded text-slate-600 font-bold transition text-xs"'} title="Mover hacia la derecha">
          <i data-lucide="arrow-down" class="w-3.5 h-3.5"></i>
        </button>
      </div>
    `;
    listEl.appendChild(colItem);
  });

  refreshIcons();
}

function toggleModuleVisibility(moduleId, isVisible) {
  const config = getCentralLayoutConfig();
  if (isVisible) {
    config.hidden = config.hidden.filter(id => id !== moduleId);
  } else {
    if (!config.hidden.includes(moduleId)) {
      config.hidden.push(moduleId);
    }
  }
  saveCentralLayoutConfig(config);
  renderLayoutCustomizerList();
  showQuickNotificationToast(`Módulo ${isVisible ? 'visible' : 'ocultado'}.`);
}

function applyLayoutPreset(presetKey) {
  let order = [];
  if (presetKey === 'ordersFirst') {
    order = ['orders', 'staff', 'alerts', 'telemetry', 'rules'];
  } else if (presetKey === 'staffFirst') {
    order = ['staff', 'orders', 'alerts', 'telemetry', 'rules'];
  } else if (presetKey === 'telemetryFirst') {
    order = ['telemetry', 'orders', 'staff', 'alerts', 'rules'];
  }
  const config = { order, hidden: [] };
  saveCentralLayoutConfig(config);
  renderLayoutCustomizerList();
  showQuickNotificationToast('🎨 Plantilla de layout aplicada con éxito.');
}

function resetCentralLayoutToDefault() {
  const config = {
    order: [...DEFAULT_CENTRAL_LAYOUT_ORDER],
    hidden: []
  };
  saveCentralLayoutConfig(config);
  resetCollabColumnsOrder();
  renderLayoutCustomizerList();
  showQuickNotificationToast('🔄 Layout y orden de columnas restablecidos.');
}

// 4. Panel Central / Supervisor
async function loadCentralDashboard() {
  applyCentralLayout();
  loadCollaborators();
  loadTenantOrders();
  loadShiftPredictionMetrics();
}

function formatDuration(sec) {
  if (!sec || sec <= 0) return '-';
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  if (m === 0) return `${s}s`;
  return `${m}m ${s < 10 ? '0' : ''}${s}s`;
}

// 4.0 Telemetría de Esfuerzo & Machine Learning (Individual por Empresa, Minimizado a Demanda)
let isMlTelemetryCollapsed = true; // Por defecto minimizado según preferencia del usuario

function toggleMlTelemetryCollapse(forceState) {
  if (forceState !== undefined) {
    isMlTelemetryCollapsed = forceState;
  } else {
    isMlTelemetryCollapsed = !isMlTelemetryCollapsed;
  }

  const details = document.getElementById('mlTelemetryDetails');
  const lbl = document.getElementById('lblToggleMlTelemetry');
  const icon = document.getElementById('iconToggleMlTelemetry');
  const miniPills = document.getElementById('mlMiniSummaryPills');

  if (details) {
    if (isMlTelemetryCollapsed) {
      details.classList.add('hidden');
      if (lbl) lbl.innerText = 'Desplegar';
      if (icon) {
        icon.classList.remove('rotate-180');
        icon.classList.add('rotate-0');
      }
      if (miniPills) miniPills.classList.remove('hidden');
    } else {
      details.classList.remove('hidden');
      if (lbl) lbl.innerText = 'Plegar';
      if (icon) {
        icon.classList.remove('rotate-0');
        icon.classList.add('rotate-180');
      }
      if (miniPills) miniPills.classList.add('hidden');
    }
  }
  refreshIcons();
}

async function downloadMlDatasetCsv() {
  const token = getAuthToken();
  try {
    const res = await fetch('/api/orders/metrics/ml-dataset.csv', {
      headers: { 'Authorization': `Bearer ${token}` }
    });
    if (!res.ok) {
      alert('Error descargando el dataset de telemetría.');
      return;
    }
    const blob = await res.blob();
    const url = window.URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `loggame_ml_dataset_${currentTenant?.subdomain || 'empresa'}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.URL.revokeObjectURL(url);
  } catch (err) {
    alert('No se pudo descargar el dataset de Machine Learning.');
  }
}

async function loadShiftPredictionMetrics() {
  const token = getAuthToken();
  try {
    const res = await fetch('/api/orders/metrics/shift-prediction', {
      headers: { 'Authorization': `Bearer ${token}` }
    });
    if (!res.ok) return;

    const data = await res.json();
    mlBenchmarks = data.benchmarks;

    // Actualizar nombre de empresa para evidenciar que es individual por empresa
    const badge = document.getElementById('mlTenantBadge');
    if (badge && data.tenant) {
      badge.innerText = `🏢 ${data.tenant.businessName || 'Empresa Activa'}`;
      badge.title = `Métricas individuales exclusivas de ${data.tenant.businessName} (subdominio: ${data.tenant.subdomain || 'demo'})`;
    }

    // Actualizar pastillas rápidas del modo minimizado (a demanda)
    const miniAvg = document.getElementById('mlMiniAvg');
    const miniCap = document.getElementById('mlMiniCapacity');
    const miniSamp = document.getElementById('mlMiniSamples');
    if (miniAvg) miniAvg.innerText = `${data.benchmarks.avgMinutesPerOrder} min prom.`;
    if (miniCap) miniCap.innerText = `~${data.benchmarks.estimatedOrdersPerOperatorShift} ped/turno`;
    if (miniSamp) miniSamp.innerText = `${data.totalHistoricalSamples} muestra${data.totalHistoricalSamples !== 1 ? 's' : ''}`;

    // Actualizar tarjetas del panel desplegado
    const avgEl = document.getElementById('mlAvgTimeOrder');
    const capEl = document.getElementById('mlCapacityShift');
    const sampEl = document.getElementById('mlSamplesCount');
    if (avgEl) avgEl.innerText = `${data.benchmarks.avgMinutesPerOrder} min`;
    if (capEl) capEl.innerText = `~${data.benchmarks.estimatedOrdersPerOperatorShift} ped.`;
    if (sampEl) sampEl.innerText = data.totalHistoricalSamples;

    calculateRequiredOperators();
  } catch (err) {
    console.error('Error cargando telemetría:', err);
  }
}

function calculateRequiredOperators() {
  if (!mlBenchmarks) return;
  const goal = parseInt(document.getElementById('calcOrdersGoal').value, 10) || 1;
  const capacityPerOp = mlBenchmarks.estimatedOrdersPerOperatorShift || 1;
  const operators = Math.ceil(goal / capacityPerOp);
  document.getElementById('calcOperatorsNeeded').innerText = `${operators} operario${operators > 1 ? 's' : ''}`;
}

function syncGeneralSettingsUI() {
  if (!currentTenant || !currentTenant.settings) return;
  const s = currentTenant.settings;
  const chkScan = document.getElementById('chkRequireScan');
  if (chkScan) chkScan.checked = Boolean(s.require_location_scan);
  const chkRep = document.getElementById('chkAutoReplenish');
  if (chkRep) chkRep.checked = s.auto_create_replenishment_on_shortage !== false;
  const chkInv = document.getElementById('chkAutoInventory');
  if (chkInv) chkInv.checked = Boolean(s.auto_create_inventory_count_on_shortage);
  const chkNeg = document.getElementById('chkAllowNegativeStock');
  if (chkNeg) chkNeg.checked = Boolean(s.allow_negative_stock);
  const selStrat = document.getElementById('selectPickingStrategy');
  if (selStrat) selStrat.value = s.picking_strategy || currentTenant.picking_strategy || 'FIFO';
}

async function saveGeneralSettings() {
  const token = getAuthToken();
  const requireLocationScan = document.getElementById('chkRequireScan')?.checked ?? false;
  const autoReplenishment = document.getElementById('chkAutoReplenish')?.checked ?? true;
  const autoInventoryCount = document.getElementById('chkAutoInventory')?.checked ?? false;
  const allowNegativeStock = document.getElementById('chkAllowNegativeStock')?.checked ?? false;
  const pickingStrategy = document.getElementById('selectPickingStrategy')?.value || 'FIFO';

  try {
    const res = await fetch('/api/auth/tenant/settings', {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`
      },
      body: JSON.stringify({ requireLocationScan, autoReplenishment, autoInventoryCount, allowNegativeStock, pickingStrategy })
    });

    if (res.ok) {
      const data = await res.json();
      currentTenant.settings = data.settings;
      currentTenant.picking_strategy = data.settings.picking_strategy;
      showQuickNotificationToast(`✅ Configuración guardada: Stock Negativo [${allowNegativeStock ? 'Permitido' : 'Bloqueado'}] - Estrategia [${pickingStrategy}]`);
    }
  } catch (err) {
    console.error('Error guardando configuraciones:', err);
  }
}

// 4.1 Monitoreo de Colaboradores Ordenado y Agrupado por Perfiles (Tablero 6 Columnas con Drag & Drop y Touch)
let selectedCollabRoleFilter = 'ALL';
let collabViewMode = 'compact'; // 'compact' o 'detailed'
let isCollabPanelCollapsed = false;
let collabSortMode = 'BUSY_FIRST'; // 'BUSY_FIRST', 'AVAILABLE_FIRST', 'ACTIVE_FIRST', 'ALPHA'
const collapsedRoleSections = new Set();

let draggedUserId = null;
let draggedUserRole = null;
let draggedUserName = null;
let draggedColumnRole = null;
let touchClone = null;
let touchStartX = 0;
let touchStartY = 0;
let isTouchDragging = false;

const DEFAULT_COLLAB_COLUMNS_ORDER = ['CENTRAL', 'PICKER', 'FORKLIFT', 'CHECKER', 'INVENTORY_LEAD', 'RECEIVING', 'GUARD'];

function getCollabColumnsOrder() {
  try {
    const saved = localStorage.getItem('wms_collab_columns_order');
    if (saved) {
      const parsed = JSON.parse(saved);
      if (Array.isArray(parsed) && parsed.length) {
        const order = parsed.filter(r => DEFAULT_COLLAB_COLUMNS_ORDER.includes(r));
        DEFAULT_COLLAB_COLUMNS_ORDER.forEach(r => {
          if (!order.includes(r)) order.push(r);
        });
        return order;
      }
    }
  } catch (e) {}
  return [...DEFAULT_COLLAB_COLUMNS_ORDER];
}

function saveCollabColumnsOrder(order) {
  try {
    localStorage.setItem('wms_collab_columns_order', JSON.stringify(order));
  } catch (e) {}
}

function moveCollabColumn(role, direction) {
  const currentOrder = getCollabColumnsOrder();
  const idx = currentOrder.indexOf(role);
  if (idx === -1) return;
  const targetIdx = idx + direction;
  if (targetIdx < 0 || targetIdx >= currentOrder.length) return;
  const temp = currentOrder[idx];
  currentOrder[idx] = currentOrder[targetIdx];
  currentOrder[targetIdx] = temp;
  saveCollabColumnsOrder(currentOrder);
  renderCollaborators();
}

function reorderCollabColumnBefore(sourceRole, targetRole) {
  if (!sourceRole || !targetRole || sourceRole === targetRole) return;
  const currentOrder = getCollabColumnsOrder();
  const sourceIdx = currentOrder.indexOf(sourceRole);
  const targetIdx = currentOrder.indexOf(targetRole);
  if (sourceIdx === -1 || targetIdx === -1) return;
  currentOrder.splice(sourceIdx, 1);
  const newTargetIdx = currentOrder.indexOf(targetRole);
  currentOrder.splice(newTargetIdx, 0, sourceRole);
  saveCollabColumnsOrder(currentOrder);
  renderCollaborators();
}

function resetCollabColumnsOrder() {
  localStorage.removeItem('wms_collab_columns_order');
  renderCollaborators();
  showQuickNotificationToast('🔄 Columnas restauradas al orden predeterminado.');
}

function changeCollabSort(mode) {
  collabSortMode = mode;
  renderCollaborators();
}

function sortUsers(usersList) {
  return [...usersList].sort((a, b) => {
    if (collabSortMode === 'BUSY_FIRST') {
      if (a.status === 'BUSY' && b.status !== 'BUSY') return -1;
      if (b.status === 'BUSY' && a.status !== 'BUSY') return 1;
      if (a.status === 'AVAILABLE' && b.status !== 'AVAILABLE') return -1;
      if (b.status === 'AVAILABLE' && a.status !== 'AVAILABLE') return 1;
    } else if (collabSortMode === 'AVAILABLE_FIRST') {
      if (a.status === 'AVAILABLE' && b.status !== 'AVAILABLE') return -1;
      if (b.status === 'AVAILABLE' && a.status !== 'AVAILABLE') return 1;
      if (a.status === 'BUSY' && b.status !== 'BUSY') return -1;
      if (b.status === 'BUSY' && a.status !== 'BUSY') return 1;
    } else if (collabSortMode === 'ACTIVE_FIRST') {
      const aSec = (a.seconds_since_activity !== null && a.seconds_since_activity !== undefined) ? a.seconds_since_activity : 999999;
      const bSec = (b.seconds_since_activity !== null && b.seconds_since_activity !== undefined) ? b.seconds_since_activity : 999999;
      if (aSec !== bSec) return aSec - bSec;
    }
    return (a.full_name || '').localeCompare(b.full_name || '');
  });
}

function showQuickNotificationToast(msg, isError = false) {
  let toastContainer = document.getElementById('toastNotificationContainer');
  if (!toastContainer) {
    toastContainer = document.createElement('div');
    toastContainer.id = 'toastNotificationContainer';
    toastContainer.className = 'fixed top-5 right-5 z-50 flex flex-col gap-2 pointer-events-none';
    document.body.appendChild(toastContainer);
  }

  const toast = document.createElement('div');
  toast.className = `px-4 py-2.5 rounded-xl shadow-xl text-xs font-bold flex items-center gap-2 border transition-all duration-300 transform translate-y-2 opacity-0 pointer-events-auto ${
    isError ? 'bg-red-900 text-white border-red-700' : 'bg-slate-900 text-white border-slate-700'
  }`;
  toast.innerHTML = `<span>${msg}</span>`;
  toastContainer.appendChild(toast);

  requestAnimationFrame(() => {
    toast.classList.remove('translate-y-2', 'opacity-0');
  });

  setTimeout(() => {
    toast.classList.add('opacity-0', 'translate-y-2');
    setTimeout(() => toast.remove(), 350);
  }, 3200);
}

async function handleRoleTransfer(userId, targetRole, targetTitle) {
  const user = cachedUsers.find(u => u.id === userId);
  if (!user) return;
  if (user.role === targetRole) return; // Ya pertenece a este perfil

  // PROTECCIÓN JEFE CENTRAL: La cuenta supervisora central no debe ser degradada a operario de piso
  if (user.username === 'central' && targetRole !== 'CENTRAL') {
    alert(`🔒 Acción Denegada:\n\nEl usuario "${user.full_name}" (@${user.username}) es la Jefatura de Operaciones / Supervisor Central.\n\nNo debe ser reasignado a tareas de operario de piso (picking, clarkista, despacho) para no perder sus permisos de administración del almacén.\n\nSi deseas que el Jefe ejecute una tarea u orden operativa, puedes asignarle la orden directamente desde la tabla de pedidos sin modificar su rol directivo.`);
    return;
  }

  // REGLA ESTRICTA DE SEGURIDAD OPERATIVA: AUTOELEVADORES
  if (targetRole === 'FORKLIFT' && user.role !== 'FORKLIFT') {
    alert(`⛔ Operación Denegada por Seguridad:\n\nLa posición de Operador de Autoelevador requiere carnet habilitante y certificación técnica de manejo de maquinaria pesada.\n\nNo se permite transferir a "${user.full_name}" a Autoelevador.`);
    return;
  }

  const prevRole = user.role;
  const prevSec = ROLE_SECTIONS.find(s => s.role === prevRole);
  const ok = confirm(`¿Reasignar a "${user.full_name}"?\n\nDe: ${prevSec ? prevSec.tabName : prevRole}\nA: ${targetTitle}\n\n(Ideal para balancear la carga operativa entre áreas)`);
  if (!ok) return;

  // Actualización optimista inmediata en pantalla
  user.role = targetRole;
  renderCollaborators();

  const token = getAuthToken();
  try {
    const res = await fetch(`/api/auth/users/${userId}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`
      },
      body: JSON.stringify({ role: targetRole })
    });

    const data = await res.json();
    if (!res.ok) {
      user.role = prevRole;
      renderCollaborators();
      alert(data.error || 'No se pudo reasignar el colaborador.');
      return;
    }

    showQuickNotificationToast(`🔄 ${user.full_name} reasignado con éxito a ${targetTitle}.`);
    loadCollaborators();
  } catch (err) {
    user.role = prevRole;
    renderCollaborators();
    alert('Error de conexión al reasignar colaborador.');
  }
}

function toggleCollabViewMode() {
  collabViewMode = collabViewMode === 'compact' ? 'detailed' : 'compact';
  const lbl = document.getElementById('lblCollabViewMode');
  if (lbl) lbl.innerText = collabViewMode === 'compact' ? 'Vista Compacta' : 'Vista Detallada';
  renderCollaborators();
}

function toggleCollaboratorsPanelCollapse() {
  isCollabPanelCollapsed = !isCollabPanelCollapsed;
  const wrapper = document.getElementById('collaboratorsContainerWrapper');
  const lbl = document.getElementById('lblToggleCollabPanel');
  if (wrapper) {
    if (isCollabPanelCollapsed) {
      wrapper.classList.add('hidden');
      if (lbl) lbl.innerText = 'Desplegar Personal';
    } else {
      wrapper.classList.remove('hidden');
      if (lbl) lbl.innerText = 'Plegar Personal';
    }
  }
  refreshIcons();
}

function toggleRoleSectionCollapse(role) {
  if (collapsedRoleSections.has(role)) {
    collapsedRoleSections.delete(role);
  } else {
    collapsedRoleSections.add(role);
  }
  renderCollaborators();
}

const ROLE_SECTIONS = [
  {
    role: 'CENTRAL',
    tabName: 'Central / Supervisión',
    title: 'Supervisor Central y Jefatura de Operaciones',
    badge: 'SUPERVISOR CENTRAL',
    icon: 'shield-check',
    headerBg: 'bg-slate-100',
    headerText: 'text-slate-800',
    badgeClass: 'bg-slate-200 text-slate-800 border-slate-300',
    avatarBg: 'bg-slate-100 text-slate-800 border-slate-300'
  },
  {
    role: 'PICKER',
    tabName: 'Pickeadores',
    title: 'Pickeadores (Preparación y Recolección)',
    badge: 'PICKEADOR',
    icon: 'shopping-cart',
    headerBg: 'bg-blue-50',
    headerText: 'text-blue-800',
    badgeClass: 'bg-blue-100 text-blue-800 border-blue-200',
    avatarBg: 'bg-blue-50 text-blue-700 border-blue-200'
  },
  {
    role: 'FORKLIFT',
    tabName: 'Autoelevadores',
    title: 'Operadores de Autoelevador (Clarkistas y Altura)',
    badge: 'AUTOELEVADOR',
    icon: 'truck',
    headerBg: 'bg-amber-50',
    headerText: 'text-amber-800',
    badgeClass: 'bg-amber-100 text-amber-800 border-amber-200',
    avatarBg: 'bg-amber-50 text-amber-700 border-amber-200'
  },
  {
    role: 'CHECKER',
    tabName: 'Control Despacho',
    title: 'Controladores de Despacho y Muelle',
    badge: 'CONTROL DESPACHO',
    icon: 'clipboard-check',
    headerBg: 'bg-purple-50',
    headerText: 'text-purple-800',
    badgeClass: 'bg-purple-100 text-purple-800 border-purple-200',
    avatarBg: 'bg-purple-50 text-purple-700 border-purple-200'
  },
  {
    role: 'INVENTORY_LEAD',
    tabName: 'Inventario',
    title: 'Líderes y Auditores de Inventario',
    badge: 'INVENTARIO',
    icon: 'boxes',
    headerBg: 'bg-emerald-50',
    headerText: 'text-emerald-800',
    badgeClass: 'bg-emerald-100 text-emerald-800 border-emerald-200',
    avatarBg: 'bg-emerald-50 text-emerald-700 border-emerald-200'
  },
  {
    role: 'RECEIVING',
    tabName: 'Control de Ingreso',
    title: 'Controladores de Ingreso y Recepción (Muelle Inbound)',
    badge: 'CONTROL INGRESO',
    icon: 'package-check',
    headerBg: 'bg-teal-50',
    headerText: 'text-teal-800',
    badgeClass: 'bg-teal-100 text-teal-800 border-teal-200',
    avatarBg: 'bg-teal-50 text-teal-700 border-teal-200'
  },
  {
    role: 'GUARD',
    tabName: 'Guardia Portería',
    title: 'Guardias de Portería (Registro Camiones, Pallets y Fila)',
    badge: 'GUARDIA',
    icon: 'shield-check',
    headerBg: 'bg-sky-50',
    headerText: 'text-sky-900',
    badgeClass: 'bg-sky-100 text-sky-900 border-sky-300',
    avatarBg: 'bg-sky-50 text-sky-700 border-sky-200'
  }
];

function filterCollaboratorsByRole(role) {
  selectedCollabRoleFilter = role;
  renderCollaborators();
}

function renderCollaborators() {
  const container = document.getElementById('collaboratorsSections');
  const tabsContainer = document.getElementById('collabRoleFilterBar');
  const globalStatusBar = document.getElementById('ordersGlobalStatusBar');
  if (!container || !cachedUsers) return;

  const orders = cachedAllOrders || [];

  // 0. Renderizar barra global de estado de pedidos si existe el contenedor
  if (globalStatusBar) {
    const gPending = orders.filter(o => o.status === 'PENDING' || o.status === 'AWAITING_LOCATION').length;
    const gInProgress = orders.filter(o => o.status === 'IN_PROGRESS').length;
    const gCompleted = orders.filter(o => o.status === 'COMPLETED' && (!o.total_discrepancy_qty || Number(o.total_discrepancy_qty) === 0)).length;
    const gWithStatus = orders.filter(o => o.status === 'WITH_ISSUE' || Number(o.total_discrepancy_qty || 0) > 0 || (o.notes && o.notes.includes('QUIEBRE'))).length;

    globalStatusBar.innerHTML = `
      <div class="flex items-center gap-2">
        <span class="font-black uppercase tracking-wider text-slate-800 text-xs flex items-center gap-1.5">
          <i data-lucide="layers" class="w-4 h-4 text-blue-600"></i> Estado General de Pedidos:
        </span>
      </div>
      <div class="flex flex-wrap items-center gap-2">
        <span class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-bold bg-amber-50 text-amber-900 border border-amber-200 shadow-2xs">
          <span class="w-2 h-2 rounded-full bg-amber-400"></span> Pendientes de Tratamiento: <strong>${gPending}</strong>
        </span>
        <span class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-bold bg-blue-50 text-blue-900 border border-blue-200 shadow-2xs">
          <span class="w-2 h-2 rounded-full bg-blue-500 animate-pulse"></span> En Curso: <strong>${gInProgress}</strong>
        </span>
        <span class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-bold bg-emerald-50 text-emerald-900 border border-emerald-200 shadow-2xs">
          <span class="w-2 h-2 rounded-full bg-emerald-500"></span> Finalizados (100%): <strong>${gCompleted}</strong>
        </span>
        <span class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-bold ${gWithStatus > 0 ? 'bg-orange-100 text-orange-950 border border-orange-300 animate-pulse shadow-2xs' : 'bg-slate-50 text-slate-700 border border-slate-200'}">
          <span class="w-2 h-2 rounded-full ${gWithStatus > 0 ? 'bg-orange-500' : 'bg-slate-400'}"></span> Finalizados con Algún Status: <strong>${gWithStatus}</strong>
        </span>
      </div>
    `;
  }

  // 1. Renderizar pestañas de filtro por rol con conteo
  if (tabsContainer) {
    const totalUsers = cachedUsers.length;
    let tabsHtml = `
      <button onclick="filterCollaboratorsByRole('ALL')" class="px-3 py-1.5 rounded-lg text-xs font-bold transition flex items-center gap-1.5 ${
        selectedCollabRoleFilter === 'ALL'
          ? 'bg-slate-900 text-white shadow-sm'
          : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
      }">
        <span>Todos los Perfiles</span>
        <span class="px-1.5 py-0.2 rounded-full text-[10px] ${selectedCollabRoleFilter === 'ALL' ? 'bg-slate-800 text-slate-200' : 'bg-slate-200 text-slate-700'}">${totalUsers}</span>
      </button>
    `;

    ROLE_SECTIONS.forEach(sec => {
      const count = cachedUsers.filter(u => u.role === sec.role).length;
      if (count === 0 && selectedCollabRoleFilter !== sec.role) return;
      const isActive = selectedCollabRoleFilter === sec.role;
      tabsHtml += `
        <button onclick="filterCollaboratorsByRole('${sec.role}')" class="px-3 py-1.5 rounded-lg text-xs font-bold transition flex items-center gap-1.5 ${
          isActive
            ? 'bg-slate-900 text-white shadow-sm'
            : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
        }">
          <span>${sec.tabName}</span>
          <span class="px-1.5 py-0.2 rounded-full text-[10px] ${isActive ? 'bg-slate-800 text-slate-200' : 'bg-slate-200 text-slate-700'}">${count}</span>
        </button>
      `;
    });

    tabsContainer.innerHTML = tabsHtml;
  }

  // 2. Renderizar tablero de 6 Columnas por Perfil (Kanban con Scroll máx 4 usuarios, Drag & Drop y Reordenamiento libre)
  container.innerHTML = '';
  container.className = 'grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3 items-start';

  const colOrder = getCollabColumnsOrder();
  const visibleSections = ROLE_SECTIONS.filter(sec => {
    if (selectedCollabRoleFilter !== 'ALL' && selectedCollabRoleFilter !== sec.role) return false;
    return true; // Mostrar las 6 columnas para permitir arrastrar y reasignar entre ellas
  }).sort((a, b) => {
    const idxA = colOrder.indexOf(a.role);
    const idxB = colOrder.indexOf(b.role);
    return (idxA !== -1 ? idxA : 99) - (idxB !== -1 ? idxB : 99);
  });

  if (visibleSections.length === 0) {
    container.innerHTML = `<div class="col-span-full p-8 text-center text-xs text-slate-400">No hay perfiles seleccionados.</div>`;
    return;
  }

  visibleSections.forEach((sec, colIdx) => {
    const isFirst = colIdx === 0;
    const isLast = colIdx === visibleSections.length - 1;

    let roleUsers = cachedUsers.filter(u => u.role === sec.role);
    // Ordenar según el criterio seleccionado (En tarea primero, Libres, Activos, o Alfabético)
    roleUsers = sortUsers(roleUsers);

    const activeCount = roleUsers.filter(u => {
      const s = u.seconds_since_activity;
      return s !== null && s !== undefined && s <= 60;
    }).length;

    // Calcular pedidos correspondientes a este perfil operativo
    const roleOrders = orders.filter(o => {
      if (sec.role === 'PICKER') return o.task_type === 'PICKING';
      if (sec.role === 'FORKLIFT') return o.task_type === 'TRANSFER';
      if (sec.role === 'CHECKER') return o.task_type === 'DISPATCH';
      if (sec.role === 'INVENTORY_LEAD') return o.task_type === 'INVENTORY';
      if (sec.role === 'RECEIVING') return o.task_type === 'RECEIVING';
      return true; // Para CENTRAL muestra el total
    });

    const pPending = roleOrders.filter(o => o.status === 'PENDING' || o.status === 'AWAITING_LOCATION').length;
    const pInProgress = roleOrders.filter(o => o.status === 'IN_PROGRESS').length;
    const pCompleted = roleOrders.filter(o => o.status === 'COMPLETED' && (!o.total_discrepancy_qty || Number(o.total_discrepancy_qty) === 0)).length;
    const pWithStatus = roleOrders.filter(o => o.status === 'WITH_ISSUE' || Number(o.total_discrepancy_qty || 0) > 0 || (o.notes && o.notes.includes('QUIEBRE'))).length;

    // Estructura de la Columna
    const columnEl = document.createElement('div');
    columnEl.className = 'collab-column bg-white rounded-2xl border border-slate-200/90 shadow-2xs hover:shadow-xs p-2.5 flex flex-col justify-between transition dropzone-col select-none min-w-0';
    columnEl.dataset.role = sec.role;

    // Zona de Drop con Mouse
    columnEl.ondragover = (e) => {
      e.preventDefault();
      // Si se está arrastrando una columna completa
      if (draggedColumnRole) {
        if (draggedColumnRole !== sec.role) {
          e.dataTransfer.dropEffect = 'move';
          columnEl.classList.add('ring-2', 'ring-indigo-500', 'bg-indigo-50/50');
        }
        return;
      }

      // Si se está arrastrando un colaborador
      if (sec.role === 'FORKLIFT' && draggedUserRole !== 'FORKLIFT') {
        e.dataTransfer.dropEffect = 'none';
        columnEl.classList.add('ring-2', 'ring-red-400', 'bg-red-50/50');
      } else {
        e.dataTransfer.dropEffect = 'move';
        columnEl.classList.add('ring-2', 'ring-blue-500', 'bg-blue-50/60');
      }
    };

    columnEl.ondragleave = () => {
      columnEl.classList.remove('ring-2', 'ring-blue-500', 'bg-blue-50/60', 'ring-red-400', 'bg-red-50/50', 'ring-indigo-500', 'bg-indigo-50/50');
    };

    columnEl.ondrop = (e) => {
      e.preventDefault();
      columnEl.classList.remove('ring-2', 'ring-blue-500', 'bg-blue-50/60', 'ring-red-400', 'bg-red-50/50', 'ring-indigo-500', 'bg-indigo-50/50');

      // 1. Reordenamiento de Columna
      const droppedColRole = e.dataTransfer.getData('text/x-wms-column') || draggedColumnRole;
      if (droppedColRole) {
        if (droppedColRole !== sec.role) {
          reorderCollabColumnBefore(droppedColRole, sec.role);
        }
        draggedColumnRole = null;
        return;
      }

      // 2. Reasignación de Colaborador
      const userId = e.dataTransfer.getData('text/plain') || draggedUserId;
      if (!userId) return;
      handleRoleTransfer(userId, sec.role, sec.title);
    };

    // Encabezado de Columna con Botones de Reordenamiento y Manija de Arrastre
    const headerEl = document.createElement('div');
    headerEl.className = 'pb-2 mb-2 border-b border-slate-100 flex-shrink-0 cursor-default';
    headerEl.innerHTML = `
      <div class="flex items-center justify-between gap-1 mb-1">
        <div class="flex items-center gap-1 min-w-0 flex-1">
          <span class="col-drag-handle flex items-center justify-center p-0.5 text-slate-300 hover:text-slate-700 cursor-grab active:cursor-grabbing rounded hover:bg-slate-100 transition flex-shrink-0" draggable="true" title="Arrastrar para mover columna '${sec.tabName}'">
            <span class="text-xs font-mono font-bold leading-none select-none">⠿</span>
          </span>
          <div class="w-5 h-5 rounded-md ${sec.avatarBg} flex items-center justify-center flex-shrink-0 text-xs font-black shadow-2xs">
            <i data-lucide="${sec.icon}" class="w-3 h-3"></i>
          </div>
          <h4 class="text-[11px] font-black uppercase tracking-wider text-slate-800 truncate" title="${sec.title}">
            ${sec.tabName}
          </h4>
        </div>
        <div class="flex items-center gap-0.5 flex-shrink-0">
          <button type="button" onclick="event.stopPropagation(); moveCollabColumn('${sec.role}', -1)" ${isFirst ? 'disabled class="opacity-20 cursor-not-allowed p-0.5 text-slate-400 text-[10px]"' : 'class="p-0.5 hover:bg-slate-100 text-slate-500 hover:text-slate-900 rounded transition text-[10px]"'} title="Mover columna a la izquierda">
            ◀
          </button>
          <button type="button" onclick="event.stopPropagation(); moveCollabColumn('${sec.role}', 1)" ${isLast ? 'disabled class="opacity-20 cursor-not-allowed p-0.5 text-slate-400 text-[10px]"' : 'class="p-0.5 hover:bg-slate-100 text-slate-500 hover:text-slate-900 rounded transition text-[10px]"'} title="Mover columna a la derecha">
            ▶
          </button>
          ${sec.role === 'FORKLIFT' ? `<span class="text-[9px] font-bold text-amber-900 bg-amber-100 border border-amber-300 px-1 py-0.2 rounded" title="Operador certificado de maquinaria en altura. Reasignación restringida.">🔒</span>` : ''}
          <span class="font-bold text-slate-700 bg-slate-100 px-1.5 py-0.2 rounded text-[10px]">${roleUsers.length}</span>
          ${activeCount > 0 ? `<span class="px-1.5 py-0.2 rounded-full text-[9px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-200">${activeCount}🟢</span>` : ''}
        </div>
      </div>

      <!-- Resumen de Pedidos del Perfil -->
      <div class="flex items-center justify-between text-[9px] text-slate-500 font-mono bg-slate-50 px-2 py-0.5 rounded-md border border-slate-200/70">
        <span title="Pendientes">${pPending} pend.</span>
        <span title="En curso" class="${pInProgress > 0 ? 'text-blue-700 font-bold' : ''}">${pInProgress} curso</span>
        <span title="Finalizados">${pCompleted} fin.</span>
        ${pWithStatus > 0 ? `<span class="text-orange-600 font-bold" title="Con Faltante / Quiebre">${pWithStatus}!</span>` : ''}
      </div>
    `;

    // Handler de Arrastre para la Columna
    const dragHandle = headerEl.querySelector('.col-drag-handle');
    if (dragHandle) {
      dragHandle.ondragstart = (e) => {
        e.stopPropagation();
        draggedColumnRole = sec.role;
        e.dataTransfer.setData('text/x-wms-column', sec.role);
        columnEl.classList.add('opacity-40', 'ring-2', 'ring-indigo-400');
      };
      dragHandle.ondragend = (e) => {
        if (e && e.stopPropagation) e.stopPropagation();
        draggedColumnRole = null;
        columnEl.classList.remove('opacity-40', 'ring-2', 'ring-indigo-400');
        document.querySelectorAll('.collab-column').forEach(c => {
          c.classList.remove('ring-2', 'ring-indigo-500', 'bg-indigo-50/50');
        });
        cleanupAllCardDragStyles();
      };
    }

    columnEl.appendChild(headerEl);

    // Contenedor de Tarjetas (Máximo 4 usuarios visibles sin scroll, con scroll interno si hay más de 4)
    const cardsContainer = document.createElement('div');
    cardsContainer.className = 'cards-scroll-container space-y-1.5 overflow-y-auto max-h-[300px] pr-1 flex-1 min-h-[140px]';
    cardsContainer.dataset.role = sec.role;

    if (roleUsers.length === 0) {
      cardsContainer.innerHTML = `
        <div class="h-28 border-2 border-dashed border-slate-200 rounded-xl flex flex-col items-center justify-center text-[10px] text-slate-400 font-medium text-center p-2">
          <i data-lucide="user-x" class="w-4 h-4 text-slate-300 mb-1"></i>
          <span>Sin personal</span>
          ${sec.role === 'FORKLIFT' ? '<span class="text-[9px] text-amber-600 font-semibold mt-0.5">🔒 Solo certificados</span>' : '<span class="text-[9px] text-blue-500 font-bold mt-0.5">Arrastra aquí</span>'}
        </div>
      `;
    } else {
      roleUsers.forEach(u => {
        const secTime = u.seconds_since_activity;

        // Estado de presencia
        let dotClass = 'bg-slate-300';
        let compactPresencePill = '';

        if (secTime !== null && secTime !== undefined && secTime <= 60) {
          dotClass = 'bg-emerald-500 animate-pulse';
          compactPresencePill = `<span class="text-[9px] font-bold text-emerald-700 bg-emerald-50 px-1 py-0.2 rounded border border-emerald-200/70 flex items-center gap-0.5"><span class="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-ping"></span> Activo</span>`;
        } else if (secTime !== null && secTime !== undefined && secTime <= 300) {
          dotClass = 'bg-amber-400';
          const mins = Math.max(1, Math.floor(secTime / 60));
          compactPresencePill = `<span class="text-[9px] font-semibold text-amber-700 bg-amber-50 px-1 py-0.2 rounded border border-amber-200/70">${mins}m</span>`;
        } else {
          dotClass = 'bg-slate-300';
          compactPresencePill = `<span class="text-[9px] font-normal text-slate-400">Offline</span>`;
        }

        // Estado operativo
        let compactTaskPill = '';
        if (u.status === 'BUSY') {
          compactTaskPill = `
            <span class="inline-flex items-center gap-1 font-bold text-blue-700 bg-blue-50 px-1.5 py-0.2 rounded border border-blue-200 truncate max-w-[95px]" title="${u.active_order_number || 'En Tarea'}">
              <span class="w-1.5 h-1.5 rounded-full bg-blue-600 animate-pulse"></span> ${u.active_order_number || 'En Tarea'}
            </span>
          `;
        } else if (u.status === 'AVAILABLE') {
          compactTaskPill = `<span class="inline-flex items-center gap-1 font-semibold text-emerald-700 text-[10px]"><span class="w-1.5 h-1.5 rounded-full bg-emerald-500"></span> Libre</span>`;
        } else {
          compactTaskPill = `<span class="inline-flex items-center gap-1 font-semibold text-amber-700 text-[10px]"><span class="w-1.5 h-1.5 rounded-full bg-amber-500"></span> Pausa</span>`;
        }

        const card = document.createElement('div');
        card.draggable = true;
        card.dataset.userId = u.id;
        card.dataset.userRole = u.role;
        card.dataset.userName = u.full_name;
        card.className = 'collab-card bg-white rounded-xl border border-slate-200/90 shadow-2xs hover:shadow-xs p-2 flex flex-col justify-between transition cursor-grab active:cursor-grabbing hover:border-blue-400 group select-none touch-manipulation hover:-translate-y-0.5';

        card.innerHTML = `
          <div class="flex items-center justify-between gap-1 min-w-0">
            <div class="flex items-center gap-1.5 min-w-0 flex-1">
              ${u.username === 'central'
                ? `<span class="text-blue-600 text-xs flex-shrink-0 cursor-default" title="Cuenta Central Administradora (Protegida)">🛡️</span>`
                : `<span class="text-slate-300 group-hover:text-slate-500 text-xs cursor-grab flex-shrink-0" title="Arrastrar para reasignar rol">⠿</span>`}
              <div class="relative flex-shrink-0">
                <div class="w-6 h-6 rounded-full ${sec.avatarBg} font-black text-[10px] flex items-center justify-center border shadow-2xs">
                  ${u.full_name.charAt(0).toUpperCase()}
                </div>
                <span class="absolute -bottom-0.5 -right-0.5 w-1.5 h-1.5 rounded-full ${dotClass}"></span>
              </div>
              <div class="min-w-0 flex-1">
                <div class="font-bold text-slate-800 text-[11px] truncate leading-tight group-hover:text-blue-600 transition flex items-center gap-1" title="${u.full_name}${u.email ? ' (' + u.email + ')' : ''}">
                  <span class="truncate">${u.full_name}</span>
                  ${u.gamification_enabled ? '<span class="px-1 py-0.2 rounded text-[8px] font-extrabold bg-emerald-100 text-emerald-800 border border-emerald-200" title="Modo Gamificación / Táctico Activo">🎮 TÁCTICO</span>' : ''}
                </div>
                <div class="text-[9px] text-slate-400 font-mono leading-none truncate flex items-center gap-1">
                  <span>@${u.username}</span>
                  ${u.email ? `<span class="text-[8px] text-slate-400" title="${u.email}">✉️</span>` : ''}
                </div>
              </div>
            </div>
            <button onclick="openEditCollaboratorModal('${u.id}')" class="text-slate-300 hover:text-blue-600 p-0.5 rounded hover:bg-slate-100 transition flex-shrink-0" title="Gestionar credenciales de ${u.full_name}">
              <i data-lucide="key" class="w-3 h-3"></i>
            </button>
          </div>

          <div class="mt-1.5 pt-1 border-t border-slate-100 flex items-center justify-between text-[9px]">
            ${compactTaskPill}
            ${compactPresencePill}
          </div>
        `;

        // Listeners de Arrastre con Mouse (HTML5 Drag & Drop)
        card.ondragstart = (e) => {
          if (u.username === 'central') {
            e.preventDefault();
            alert('🔒 La cuenta de Jefatura de Operaciones (@central) es la supervisora del almacén y está blindada contra reasignación a tareas de operario de piso.\n\nSi deseas que el Jefe ejecute una orden o tarea puntual (OT, picking), asígnala directamente desde la tabla de pedidos sin modificar su rol directivo.');
            return false;
          }
          e.stopPropagation();
          draggedUserId = u.id;
          draggedUserRole = u.role;
          draggedUserName = u.full_name;
          e.dataTransfer.setData('text/plain', u.id);
          card.classList.add('opacity-40', 'scale-95');
        };
        card.ondragend = (e) => {
          if (e && e.stopPropagation) e.stopPropagation();
          card.classList.remove('opacity-40', 'scale-95');
          document.querySelectorAll('.dropzone-col').forEach(c => c.classList.remove('ring-2', 'ring-blue-500', 'bg-blue-50/60', 'ring-red-400', 'bg-red-50/50'));
          cleanupAllCardDragStyles();
        };

        // Listeners de Arrastre Táctil / Touch (Móviles, Tablets, Pantallas Touch)
        card.addEventListener('touchstart', (e) => {
          if (u.username === 'central') return;
          const touch = e.touches[0];
          touchStartX = touch.clientX;
          touchStartY = touch.clientY;
          isTouchDragging = false;
          draggedUserId = u.id;
          draggedUserRole = u.role;
          draggedUserName = u.full_name;
        }, { passive: true });

        card.addEventListener('touchmove', (e) => {
          const touch = e.touches[0];
          const dx = Math.abs(touch.clientX - touchStartX);
          const dy = Math.abs(touch.clientY - touchStartY);

          if (!isTouchDragging && (dx > 8 || dy > 8)) {
            isTouchDragging = true;
            touchClone = card.cloneNode(true);
            touchClone.style.position = 'fixed';
            touchClone.style.zIndex = '99999';
            touchClone.style.pointerEvents = 'none';
            touchClone.style.opacity = '0.9';
            touchClone.style.transform = 'scale(0.95)';
            touchClone.style.boxShadow = '0 10px 25px rgba(0,0,0,0.2)';
            touchClone.style.width = `${card.offsetWidth}px`;
            document.body.appendChild(touchClone);
            card.classList.add('opacity-30');
          }

          if (isTouchDragging && touchClone) {
            e.preventDefault();
            touchClone.style.left = `${touch.clientX - (card.offsetWidth / 2)}px`;
            touchClone.style.top = `${touch.clientY - 20}px`;

            const elemBelow = document.elementFromPoint(touch.clientX, touch.clientY);
            const dropCol = elemBelow?.closest('.dropzone-col');
            document.querySelectorAll('.dropzone-col').forEach(c => {
              if (c === dropCol) {
                if (c.dataset.role === 'FORKLIFT' && draggedUserRole !== 'FORKLIFT') {
                  c.classList.add('ring-2', 'ring-red-400', 'bg-red-50/50');
                } else {
                  c.classList.add('ring-2', 'ring-blue-500', 'bg-blue-50/60');
                }
              } else {
                c.classList.remove('ring-2', 'ring-blue-500', 'bg-blue-50/60', 'ring-red-400', 'bg-red-50/50');
              }
            });
          }
        }, { passive: false });

        card.addEventListener('touchend', (e) => {
          if (isTouchDragging) {
            if (touchClone) {
              touchClone.remove();
              touchClone = null;
            }
            card.classList.remove('opacity-30');
            document.querySelectorAll('.dropzone-col').forEach(c => c.classList.remove('ring-2', 'ring-blue-500', 'bg-blue-50/60', 'ring-red-400', 'bg-red-50/50'));

            const touch = e.changedTouches[0];
            const elemBelow = document.elementFromPoint(touch.clientX, touch.clientY);
            const dropCol = elemBelow?.closest('.dropzone-col');
            if (dropCol && dropCol.dataset.role) {
              const targetRole = dropCol.dataset.role;
              const targetSec = ROLE_SECTIONS.find(s => s.role === targetRole);
              handleRoleTransfer(draggedUserId, targetRole, targetSec ? targetSec.title : targetRole);
            }
            isTouchDragging = false;
          }
        });

        cardsContainer.appendChild(card);
      });
    }

    columnEl.appendChild(cardsContainer);

    // Pie de Columna informativo
    const footerEl = document.createElement('div');
    footerEl.className = 'mt-2 pt-1.5 border-t border-slate-100 text-[9px] text-center font-medium flex-shrink-0';
    footerEl.innerHTML = sec.role === 'FORKLIFT'
      ? '<span class="text-amber-700 font-semibold flex items-center justify-center gap-1"><i data-lucide="shield-check" class="w-3 h-3 text-amber-600"></i> Solo Personal Certificado</span>'
      : '<span class="text-slate-400 flex items-center justify-center gap-1"><i data-lucide="arrow-down-up" class="w-3 h-3 text-slate-300"></i> Arrastra para reasignar</span>';
    columnEl.appendChild(footerEl);

    container.appendChild(columnEl);
  });

  refreshIcons();
}

async function loadCollaborators(silent = false) {
  const token = getAuthToken();
  try {
    const [usersRes, ordersRes] = await Promise.all([
      fetch('/api/auth/users', { headers: { 'Authorization': `Bearer ${token}` } }),
      fetch('/api/orders', { headers: { 'Authorization': `Bearer ${token}` } })
    ]);

    if (usersRes.ok) {
      cachedUsers = await usersRes.json();
    }
    if (ordersRes.ok) {
      cachedAllOrders = await ordersRes.json();
    }

    renderCollaborators();
  } catch (err) {
    if (!silent) console.error('Error cargando colaboradores:', err);
  }
}

async function loadTenantOrders(silent = false) {
  const token = getAuthToken();
  const taskType = document.getElementById('filterTaskType').value;
  const status = document.getElementById('filterStatus').value;

  let url = '/api/orders?';
  if (taskType) url += `taskType=${taskType}&`;
  if (status) url += `status=${status}&`;

  try {
    const res = await fetch(url, { headers: { 'Authorization': `Bearer ${token}` } });
    const orders = await res.json();

    if (!taskType && !status) {
      cachedAllOrders = orders;
      renderCollaborators();
    }

    const tbody = document.getElementById('ordersTableBody');
    tbody.innerHTML = '';

    if (orders.length === 0) {
      tbody.innerHTML = `<tr><td colspan="8" class="p-6 text-center text-slate-400">No hay órdenes registradas con este criterio.</td></tr>`;
      return;
    }

    orders.forEach(o => {
      const tr = document.createElement('tr');
      tr.className = 'hover:bg-slate-50 transition';
      tr.innerHTML = `
        <td class="p-3 font-mono font-bold text-slate-900">${o.order_number}</td>
        <td class="p-3">
          <span class="px-2 py-0.5 rounded text-[10px] font-bold ${
            o.task_type === 'PICKING' ? 'bg-blue-100 text-blue-800' :
            o.task_type === 'TRANSFER' ? 'bg-purple-100 text-purple-800' :
            o.task_type === 'INVENTORY' ? 'bg-emerald-100 text-emerald-800' : 'bg-slate-200 text-slate-800'
          }">
            ${o.task_type}
          </span>
        </td>
        <td class="p-3">
          <span class="text-[10px] font-bold ${o.priority === 'HIGH' ? 'text-red-600' : 'text-slate-600'}">
            ${o.priority}
          </span>
        </td>
        <td class="p-3 text-slate-700 font-medium">
          ${o.status === 'AWAITING_LOCATION' ? `
            <span class="text-amber-800 font-bold bg-amber-100 px-2 py-0.5 rounded text-[10px]">
              ⚠️ Requiere Coordenada
            </span>
          ` : o.assigned_user_name ? `
            <div class="flex items-center gap-1.5 flex-wrap">
              <span class="font-bold text-blue-700 text-xs">${o.assigned_user_name}</span>
              <button onclick="openAssignModal('${o.id}', '${o.order_number}', '${o.assigned_user_id || ''}')" title="Reasignar o liberar tarea" class="text-blue-600 hover:text-blue-900 text-[10px] font-bold bg-blue-50 hover:bg-blue-100 border border-blue-200 px-1.5 py-0.5 rounded transition">
                Reasignar
              </button>
            </div>
          ` : `
            <button onclick="openAssignModal('${o.id}', '${o.order_number}')" class="text-emerald-700 hover:text-emerald-900 font-bold text-[11px] bg-emerald-50 hover:bg-emerald-100 px-2 py-0.5 rounded border border-emerald-200 transition">
              + Asignar a...
            </button>
          `}
        </td>
        <td class="p-3">
          <div class="flex items-center gap-1.5">
            <span class="font-bold">${o.completed_lines || 0}/${o.total_lines || 0}</span>
            <div class="w-16 bg-slate-200 rounded-full h-1.5 overflow-hidden">
              <div class="bg-blue-600 h-1.5" style="width: ${o.total_lines > 0 ? (o.completed_lines / o.total_lines * 100) : 0}%"></div>
            </div>
          </div>
        </td>
        <td class="p-3 font-bold text-slate-800">${o.packages_count || 0}</td>
        <td class="p-3 font-mono text-slate-600 font-bold">
          ${o.duration_seconds ? formatDuration(o.duration_seconds) : o.status === 'IN_PROGRESS' ? '<span class="text-blue-600 animate-pulse">⏱️ En curso</span>' : '-'}
        </td>
        <td class="p-3">
          ${(() => {
            const discQty = Number(o.total_discrepancy_qty || 0);
            if (o.status === 'DISPATCHED') {
              return `<div class="flex items-center gap-1.5 flex-wrap">
                <span class="px-2 py-0.5 rounded text-[10px] font-bold bg-purple-100 text-purple-900 border border-purple-300">🚚 Despachado (${o.packages_count || 1} bultos)</span>
              </div>`;
            }
            if (o.status === 'COMPLETED') {
              if (discQty > 0) {
                return `<span class="px-2 py-0.5 rounded text-[10px] font-bold bg-amber-100 text-amber-800 border border-amber-300">🟠 Completa con Faltante (-${discQty} UN)</span>`;
              }
              return `<span class="px-2 py-0.5 rounded text-[10px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-300">🟢 100% Completa</span>`;
            }
            if (o.status === 'WITH_ISSUE') {
              return `<span class="px-2 py-0.5 rounded text-[10px] font-bold bg-amber-100 text-amber-800 border border-amber-300 animate-pulse">⚠️ En Curso (Quiebre)</span>`;
            }
            if (o.status === 'IN_PROGRESS') {
              if (Number(o.lines_with_shortage || 0) > 0) {
                return `<span class="px-2 py-0.5 rounded text-[10px] font-bold bg-amber-100 text-amber-800 border border-amber-300 animate-pulse">⚠️ En Curso (Quiebre)</span>`;
              }
              return `<span class="px-2 py-0.5 rounded text-[10px] font-bold bg-blue-100 text-blue-800 border border-blue-200">🔵 En Curso</span>`;
            }
            if (o.status === 'PENDING') {
              if (Number(o.lines_with_shortage || 0) > 0) {
                return `<span class="px-2 py-0.5 rounded text-[10px] font-bold bg-amber-100 text-amber-800 border border-amber-300 animate-pulse">⚠️ En Curso (Quiebre)</span>`;
              }
              return `<span class="px-2 py-0.5 rounded text-[10px] font-bold bg-slate-100 text-slate-700 border border-slate-200">🟡 Pendiente</span>`;
            }
            if (o.status === 'AWAITING_LOCATION') {
              return `<span class="px-2 py-0.5 rounded text-[10px] font-bold bg-amber-100 text-amber-800 border border-amber-300 animate-pulse">🔔 Espera Coordenada</span>`;
            }
            if (o.status === 'CANCELLED') {
              return `<span class="px-2 py-0.5 rounded text-[10px] font-bold bg-slate-100 text-slate-500 border border-slate-200">⚪ Cancelada (Sin Stock)</span>`;
            }
            return `<span class="px-2 py-0.5 rounded text-[10px] font-bold bg-slate-100 text-slate-700">${o.status}</span>`;
          })()}
        </td>
        <td class="p-3 text-right">
          ${o.status === 'AWAITING_LOCATION' ? `
            <div class="flex items-center justify-end gap-1.5">
              <button onclick="openEscalateInventoryDirect('${o.id}', '${o.order_number}')" class="px-2 py-1 bg-white border border-emerald-500 text-emerald-700 hover:bg-emerald-50 rounded font-bold text-[11px] shadow-xs flex items-center gap-1" title="Derivar a auditoría física">
                <i data-lucide="clipboard-check" class="w-3 h-3 text-emerald-600"></i> Inventariar
              </button>
              <button onclick="openSetSourceLocationModal('${o.id}')" class="px-2 py-1 bg-amber-600 text-white rounded font-bold text-[11px] shadow hover:bg-amber-700 flex items-center gap-1" title="Definir de qué rack retirar">
                <i data-lucide="map-pin" class="w-3 h-3"></i> Reponer
              </button>
            </div>
          ` : `
            <div class="flex items-center justify-end gap-2 flex-wrap">
              ${o.task_type === 'PICKING' && ['PENDING', 'IN_PROGRESS', 'WITH_ISSUE'].includes(o.status) ? `
                <button onclick="forceReplenishOrder('${o.id}', '${o.order_number}')" class="px-2 py-1 bg-amber-500 hover:bg-amber-600 text-white rounded font-bold text-[10px] flex items-center gap-1 shadow-2xs transition" title="Evaluar bines de picking y forzar reposición preventiva inmediata">
                  <i data-lucide="zap" class="w-3 h-3"></i> Reponer OT
                </button>
              ` : ''}
              ${o.status === 'DISPATCHED' ? `
                <button onclick="viewOrderRemito('${o.id}')" class="px-2 py-1 bg-purple-50 text-purple-700 hover:bg-purple-100 border border-purple-200 rounded font-bold text-[10px] flex items-center gap-1 shadow-2xs" title="Ver Remito Digital Oficial">
                  <i data-lucide="file-text" class="w-3 h-3 text-purple-600"></i> Remito
                </button>
              ` : ''}
              <button onclick="viewOrderDetail('${o.id}')" class="text-blue-600 hover:text-blue-800 font-bold text-[11px]">
                Ver Líneas
              </button>
            </div>
          `}
        </td>
      `;
      tbody.appendChild(tr);
    });

    // Actualizar bandeja de órdenes AWAITING_LOCATION
    renderPendingLocationBanner(orders);
  } catch (err) {
    if (!silent) console.error('Error cargando órdenes:', err);
  }
}

// 4.0 Renderizar Bandeja de Reposiciones Pendientes de Ubicación
function renderPendingLocationBanner(orders) {
  const awaiting = orders.filter(o => o.status === 'AWAITING_LOCATION');
  const box = document.getElementById('pendingLocationBox');
  const countBadge = document.getElementById('pendingLocationCount');
  const list = document.getElementById('pendingLocationList');

  if (awaiting.length === 0) {
    box.classList.add('hidden');
    return;
  }

  box.classList.remove('hidden');
  countBadge.innerText = `${awaiting.length} requerida${awaiting.length > 1 ? 's' : ''}`;
  list.innerHTML = '';

  awaiting.forEach(o => {
    const card = document.createElement('div');
    card.className = 'p-3 bg-white border border-amber-300 rounded-lg flex flex-wrap items-center justify-between gap-2 text-xs shadow-sm';
    card.innerHTML = `
      <div>
        <div class="font-bold text-amber-950 font-mono">${o.order_number}</div>
        <div class="text-[11px] text-amber-800">${o.notes || 'Quiebre de stock en picking'}</div>
      </div>
      <div class="flex items-center gap-2">
        <button onclick="openEscalateInventoryDirect('${o.id}', '${o.order_number}')" class="px-3 py-1.5 bg-white border border-emerald-500 hover:bg-emerald-50 text-emerald-800 font-bold rounded-lg text-xs shadow-xs flex items-center gap-1.5">
          <i data-lucide="clipboard-check" class="w-3.5 h-3.5 text-emerald-600"></i>
          <span>Mandar a Inventariar</span>
        </button>
        <button onclick="openSetSourceLocationModal('${o.id}')" class="px-3 py-1.5 bg-amber-600 hover:bg-amber-700 text-white font-bold rounded-lg text-xs shadow flex items-center gap-1.5">
          <i data-lucide="map-pin" class="w-3.5 h-3.5"></i>
          <span>Indicar Ubicación en Altura</span>
        </button>
      </div>
    `;
    list.appendChild(card);
  });

  refreshIcons();
}

async function openEscalateInventoryDirect(orderId, orderNum = '') {
  const reason = prompt(`¿Deseas mandar ${orderNum || 'este quiebre'} a AUDITORÍA DE INVENTARIO para que el equipo cuente físicamente el rack?\n\nIndique el motivo (opcional):`, 'Verificado en depósito sin stock en reserva');
  if (reason === null) return;

  const token = getAuthToken();
  try {
    const res = await fetch(`/api/orders/${orderId}/escalate-to-inventory`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`
      },
      body: JSON.stringify({ reason: reason || 'Derivado a auditoría física por el Jefe de Operaciones' })
    });

    const data = await res.json();
    if (!res.ok) {
      alert(`⚠️ ${data.error || 'Error al derivar a auditoría'}`);
      return;
    }

    alert(`🔍 ${data.message}\nSe creó la orden de auditoría #${data.inventoryOrderNumber} para el Líder de Inventario.`);
    loadCentralDashboard();
  } catch (err) {
    alert('Error al conectar con servidor.');
  }
}

// 4.0.1 Modal para indicar coordenada de origen y cantidad de reposición
let currentMinRequiredQty = 1;

function setReplenishSuggestion(multiplier) {
  const input = document.getElementById('setLocReplenishQtyInput');
  if (input) {
    input.value = Math.max(1, Math.round(currentMinRequiredQty * multiplier));
  }
}

function setReplenishCustom(qty) {
  const input = document.getElementById('setLocReplenishQtyInput');
  if (input) {
    input.value = qty;
  }
}

async function openSetSourceLocationModal(orderId) {
  const token = getAuthToken();
  try {
    const res = await fetch(`/api/orders/${orderId}`, {
      headers: { 'Authorization': `Bearer ${token}` }
    });
    const order = await res.json();
    const firstLine = (order.lines && order.lines[0]) || {};

    const reqQty = Number(firstLine.expected_qty) || 1;
    currentMinRequiredQty = reqQty;

    document.getElementById('setLocOrderId').value = order.id;
    document.getElementById('setLocOrderNum').innerText = order.order_number;
    document.getElementById('setLocSkuText').innerText = firstLine.sku || 'N/A';
    document.getElementById('setLocTargetText').innerText = firstLine.target_location || 'Zona Picking';
    document.getElementById('setLocQtyText').innerText = `${reqQty} UN (Faltante declarado)`;
    
    // Configurar input y sugerencias de reposición inteligente
    const qtyInput = document.getElementById('setLocReplenishQtyInput');
    if (qtyInput) {
      qtyInput.value = reqQty;
      qtyInput.min = reqQty;
    }
    const sExact = document.getElementById('suggExactQty');
    const sDouble = document.getElementById('suggDoubleQty');
    const sFour = document.getElementById('suggFourQty');
    if (sExact) sExact.innerText = reqQty;
    if (sDouble) sDouble.innerText = reqQty * 2;
    if (sFour) sFour.innerText = reqQty * 4;

    document.getElementById('setLocSourceInput').value = '';
    document.getElementById('setLocPalletInput').value = '';

    // Llenar selector de operadores de autoelevador
    const select = document.getElementById('setLocForkliftUserSelect');
    select.innerHTML = '<option value="">Sin asignar (Visible para cualquier autoelevador)</option>';

    cachedUsers.filter(u => u.role === 'FORKLIFT').forEach(u => {
      const opt = document.createElement('option');
      opt.value = u.id;
      opt.innerText = `${u.full_name} (${u.status === 'AVAILABLE' ? '🟢 Libre' : '🔵 Ocupado'})`;
      select.appendChild(opt);
    });

    document.getElementById('modalSetSourceLocation').classList.remove('hidden');
    refreshIcons();
  } catch (err) {
    alert('Error al obtener datos de la reposición.');
  }
}

async function submitSourceLocation() {
  const token = getAuthToken();
  const orderId = document.getElementById('setLocOrderId').value;
  const sourceLocation = document.getElementById('setLocSourceInput').value.trim();
  const palletId = document.getElementById('setLocPalletInput').value.trim();
  const assignedUserId = document.getElementById('setLocForkliftUserSelect').value || null;
  const replenishQty = Number(document.getElementById('setLocReplenishQtyInput')?.value) || currentMinRequiredQty;

  if (!sourceLocation) {
    alert('Por favor ingrese la coordenada de origen (ej: PAS-04-RACK-12-N4).');
    return;
  }

  if (replenishQty < currentMinRequiredQty) {
    if (!confirm(`La cantidad a reponer (${replenishQty} UN) es menor al faltante requerido por el pedido (${currentMinRequiredQty} UN). ¿Deseas continuar igualmente?`)) {
      return;
    }
  }

  try {
    const res = await fetch(`/api/orders/${orderId}/set-source-location`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`
      },
      body: JSON.stringify({ sourceLocation, palletId, assignedUserId, replenishQty })
    });

    const data = await res.json();
    if (!res.ok) {
      alert(data.error || 'Error al guardar coordenada');
      return;
    }

    closeModal('modalSetSourceLocation');
    alert('✅ ' + data.message + (replenishQty ? ` Cantidad asignada al autoelevador: ${replenishQty} UN.` : ''));
    loadCentralDashboard();
  } catch (err) {
    alert('Error al conectar con servidor.');
  }
}

// 4.0.3 Derivar Quiebre Total a Auditoría de Inventario (Jefe de Operaciones valida que no hay más stock)
async function escalateShortageToInventory() {
  const orderId = document.getElementById('setLocOrderId').value;
  const reason = prompt('Indique el motivo de la derivación a auditoría (ej: Verificado físicamente en racks de altura, no queda stock):', 'Verificado en depósito sin stock en reserva');

  if (reason === null) return;

  const token = getAuthToken();
  try {
    const res = await fetch(`/api/orders/${orderId}/escalate-to-inventory`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`
      },
      body: JSON.stringify({ reason })
    });

    const data = await res.json();
    if (!res.ok) {
      alert(data.error || 'Error al derivar a auditoría');
      return;
    }

    closeModal('modalSetSourceLocation');
    alert(`🔍 ${data.message} (Orden: ${data.inventoryOrderNumber})`);
    loadCentralDashboard();
  } catch (err) {
    alert('Error al conectar con servidor.');
  }
}

// 4.1 Ver Detalle de Orden (Líneas)
async function viewOrderDetail(orderId) {
  const token = getAuthToken();
  try {
    const res = await fetch(`/api/orders/${orderId}`, {
      headers: { 'Authorization': `Bearer ${token}` }
    });
    if (!res.ok) {
      alert('No se pudo cargar el detalle de la orden.');
      return;
    }
    const order = await res.json();

    document.getElementById('detailOrderNumber').innerText = order.order_number;
    document.getElementById('detailOrderTypeBadge').innerText = order.task_type;
    document.getElementById('detailAssignedUser').innerText = order.assigned_user_name || 'Sin asignar';
    document.getElementById('detailOrderNotes').innerText = order.notes || 'Sin observaciones';

    const tbody = document.getElementById('detailLinesTableBody');
    tbody.innerHTML = '';

    (order.lines || []).forEach(l => {
      const disc = Number(l.discrepancy_qty || 0);
      const tr = document.createElement('tr');
      tr.className = 'hover:bg-slate-50';
      tr.innerHTML = `
        <td class="p-2.5">
          <div class="font-mono font-bold text-slate-800">${l.sku || 'N/A'}</div>
          <div class="text-[11px] text-slate-500">${l.description || ''}</div>
          ${l.pallet_id ? `<div class="text-[10px] text-amber-700 font-bold">Pallet: ${l.pallet_id}</div>` : ''}
        </td>
        <td class="p-2.5 font-mono text-slate-700 font-bold">
          <div class="flex items-center gap-1.5 flex-wrap">
            <span>${l.source_location}</span>
            <span class="px-1.5 py-0.5 rounded text-[10px] font-mono font-bold bg-amber-50 text-amber-800 border border-amber-200" title="Orden Recorrido Picking (Sort fld pick: de menor a mayor)">
              #${l.picking_sort_order ?? 9999}
            </span>
          </div>
        </td>
        <td class="p-2.5 font-mono text-slate-500">${l.target_location || '-'}</td>
        <td class="p-2.5 font-bold text-blue-600">${l.expected_qty}</td>
        <td class="p-2.5 font-bold text-emerald-600">${l.confirmed_qty}</td>
        <td class="p-2.5">
          ${disc > 0 ? `
            <span class="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-bold bg-red-100 text-red-800 border border-red-300">
              ⚠️ -${disc} UN
            </span>
          ` : `<span class="text-slate-400 font-bold">0</span>`}
        </td>
        <td class="p-2.5">
          <span class="px-1.5 py-0.5 rounded text-[10px] font-bold ${
            l.status === 'COMPLETED' ? (disc > 0 ? 'bg-amber-100 text-amber-800 border border-amber-300' : 'bg-emerald-100 text-emerald-800 border border-emerald-300') :
            l.status === 'SHORTAGE' ? 'bg-red-100 text-red-800 border border-red-300' :
            l.status === 'IN_TRANSIT' ? 'bg-purple-100 text-purple-800' : 'bg-slate-100 text-slate-700'
          }">
            ${l.status === 'COMPLETED' && disc > 0 ? 'Con Faltante' : l.status}
          </span>
        </td>
      `;
      tbody.appendChild(tr);
    });

    document.getElementById('modalOrderDetail').classList.remove('hidden');
    refreshIcons();
  } catch (err) {
    alert('Error al consultar detalle.');
  }
}

// 4.2 Resetear Pruebas a 0/5
async function resetDemoData() {
  if (!confirm('¿Deseas reiniciar las órdenes de prueba y dejar el cupo diario en 0/5?')) return;

  const token = getAuthToken();
  try {
    const res = await fetch('/api/orders/reset-demo', {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${token}` }
    });
    const data = await res.json();
    alert(data.message);
    checkSession();
  } catch (err) {
    alert('Error al resetear pruebas.');
  }
}

// 4.3 Asignación Directa de Orden a un Colaborador
function openAssignModal(orderId, orderNum, currentUserId = null) {
  document.getElementById('assignOrderId').value = orderId;
  document.getElementById('assignOrderNumberDisplay').innerText = orderNum;

  const select = document.getElementById('assignUserSelect');
  select.innerHTML = '';

  // Opción para liberar o desasignar la orden
  const unassignOpt = document.createElement('option');
  unassignOpt.value = 'UNASSIGN';
  unassignOpt.innerText = '⚪ -- Desasignar / Liberar Orden (Sin asignar) --';
  select.appendChild(unassignOpt);

  // Listar operarios y colaboradores activos (excluyendo superadmin y central)
  const operarios = (cachedUsers || []).filter(u => u.role !== 'SUPERADMIN' && u.username !== 'central');

  operarios.forEach(u => {
    const opt = document.createElement('option');
    opt.value = u.id;
    const isSelected = currentUserId && (u.id === currentUserId);
    opt.selected = isSelected;
    opt.innerText = `${u.full_name} (@${u.username}) • Rol: ${u.role} • ${u.status === 'AVAILABLE' ? '🟢 Disponible' : '🔵 En Tarea'}`;
    select.appendChild(opt);
  });

  // Si no había ninguno seleccionado y hay operarios, mantener o preseleccionar
  if (!currentUserId && operarios.length > 0) {
    // Si no está asignado, dejar seleccionada la opción de primer operario o mantener
    select.selectedIndex = 1;
  }

  document.getElementById('modalAssignOrder').classList.remove('hidden');
  refreshIcons();
}

async function confirmOrderAssignment() {
  const token = getAuthToken();
  const orderId = document.getElementById('assignOrderId').value;
  const userId = document.getElementById('assignUserSelect').value;

  if (!orderId) {
    alert('ID de orden inválido.');
    return;
  }

  try {
    const res = await fetch(`/api/orders/${orderId}/assign`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`
      },
      body: JSON.stringify({ userId })
    });

    const data = await res.json();

    if (!res.ok) {
      alert(data.error || 'Error asignando la orden');
      return;
    }

    closeModal('modalAssignOrder');
    await loadTenantOrders(true);
    await loadCollaborators(true);
    showQuickNotificationToast(`✅ ${data.message || 'Asignación actualizada con éxito.'}`);
  } catch (err) {
    console.error('Error al conectar con servidor:', err);
    alert('Error al conectar con el servidor.');
  }
}

async function unassignCurrentOrder() {
  const select = document.getElementById('assignUserSelect');
  if (select) {
    select.value = 'UNASSIGN';
  }
  await confirmOrderAssignment();
}

function getActiveProjectPrefix() {
  let prefix = 'LOGI';
  if (currentTenant && currentTenant.subdomain) {
    prefix = currentTenant.subdomain.replace(/[^a-zA-Z0-9]/g, '').slice(0, 4).toUpperCase();
  } else if (currentTenant && currentTenant.name) {
    prefix = currentTenant.name.replace(/[^a-zA-Z0-9]/g, '').slice(0, 4).toUpperCase();
  } else if (currentUser && currentUser.tenant_prefix) {
    prefix = currentUser.tenant_prefix.toUpperCase();
  }
  return prefix || 'LOGI';
}

// 4.2 Agregar Colaborador
function openNewCollaboratorModal() {
  document.getElementById('newCollabName').value = '';
  document.getElementById('newCollabUsername').value = '';
  document.getElementById('newCollabEmail').value = '';
  document.getElementById('newCollabPassword').value = '';

  const prefix = getActiveProjectPrefix();
  const prefixBadge = document.getElementById('newCollabPrefixBadge');
  if (prefixBadge) prefixBadge.innerText = prefix + '_';

  const updatePreview = () => {
    const rawVal = document.getElementById('newCollabUsername').value.trim().toLowerCase();
    const clean = rawVal.replace(new RegExp('^' + prefix.toLowerCase() + '_?'), '').replace(/^_+/, '');
    const previewEl = document.getElementById('newCollabPreview');
    if (previewEl) {
      previewEl.innerText = clean ? `${prefix.toLowerCase()}_${clean}` : `${prefix.toLowerCase()}_...`;
    }
  };

  const userInp = document.getElementById('newCollabUsername');
  if (userInp) {
    userInp.oninput = updatePreview;
    updatePreview();
  }

  document.getElementById('modalNewCollaborator').classList.remove('hidden');
}

async function submitNewCollaborator() {
  const token = getAuthToken();
  const fullName = document.getElementById('newCollabName').value.trim();
  const rawUsername = document.getElementById('newCollabUsername').value.trim();
  const email = document.getElementById('newCollabEmail').value.trim();
  const password = document.getElementById('newCollabPassword').value;
  const role = document.getElementById('newCollabRole').value;

  if (!fullName || !rawUsername || !password) {
    alert('Complete los campos obligatorios: Nombre, Usuario y Contraseña.');
    return;
  }

  const prefix = getActiveProjectPrefix().toLowerCase();
  const cleanSuffix = rawUsername.toLowerCase().replace(new RegExp('^' + prefix + '_?'), '').replace(/^_+/, '');
  if (!cleanSuffix) {
    alert(`Por favor ingrese un nombre de usuario después del prefijo obligatorio ${prefix.toUpperCase()}_`);
    return;
  }
  const finalUsername = `${prefix}_${cleanSuffix}`;

  try {
    let defaultTxs = ['LS24'];
    if (role === 'PICKER') defaultTxs = ['LT03', 'LT12', 'LS24', 'LS26'];
    else if (role === 'FORKLIFT') defaultTxs = ['LT01', 'LT12', 'LS24', 'LS02N'];
    else if (role === 'CHECKER') defaultTxs = ['VL06O', 'LS24', 'MB51', 'MMBE'];
    else if (role === 'RECEIVING') defaultTxs = ['MIGO', 'LT01', 'LS24', 'MMBE'];
    else if (role === 'GUARD') defaultTxs = [];
    else if (role === 'MONITOR') defaultTxs = [];
    else if (role === 'INVENTORY_LEAD') defaultTxs = ['LS24', 'LS26', 'MIGO', 'MMBE', 'MB51', 'LS02N'];
    else defaultTxs = ['LS02N', 'LS24', 'LS26', 'LT01', 'LT03', 'LT12', 'MIGO', 'MMBE', 'MB51', 'VL06O'];

    const res = await fetch('/api/auth/users', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`
      },
      body: JSON.stringify({ fullName, username: finalUsername, email: email || undefined, password, role, allowedTransactions: defaultTxs })
    });

    const data = await res.json();
    if (!res.ok) {
      alert(data.error || 'Error al crear colaborador');
      return;
    }

    closeModal('modalNewCollaborator');
    loadCollaborators();
    alert(`🎉 Colaborador ${fullName} (@${data.username || finalUsername}) registrado con éxito.` + (email ? `\nCorreo vinculado: ${email}` : ''));
  } catch (err) {
    alert('Error conectando con el servidor.');
  }
}

// 4.3 Gestionar Credenciales y Datos de Colaborador (Jefe de Operaciones)
function openEditCollaboratorModal(userId) {
  if (!cachedUsers) return;
  const user = cachedUsers.find(u => u.id === userId);
  if (!user) {
    alert('Colaborador no encontrado.');
    return;
  }

  document.getElementById('editCollabId').value = user.id;
  document.getElementById('editCollabName').value = user.full_name || '';
  document.getElementById('editCollabUsername').value = user.username || '';
  document.getElementById('editCollabEmail').value = user.email || '';
  document.getElementById('editCollabRole').value = user.role || 'PICKER';
  document.getElementById('editCollabRole').disabled = (user.username === 'central');
  document.getElementById('editCollabActive').value = user.is_active ? 'true' : 'false';
  document.getElementById('editCollabPassword').value = '';

  const prefix = getActiveProjectPrefix();
  const editBadge = document.getElementById('editCollabPrefixBadge');
  if (editBadge) editBadge.innerText = prefix + '_';

  // Cargar lista de roles calificados (polifuncionalidad)
  const userQualRoles = Array.isArray(user.qualified_roles) && user.qualified_roles.length > 0
    ? user.qualified_roles
    : [user.role || 'PICKER'];

  document.querySelectorAll('input[name="collabQualRole"]').forEach(cb => {
    cb.checked = userQualRoles.includes(cb.value);
  });

  const autoReassignChk = document.getElementById('editCollabAutoReassign');
  if (autoReassignChk) {
    autoReassignChk.checked = user.auto_reassignment_enabled !== false;
  }

  const gamifyChk = document.getElementById('editCollabGamification');
  if (gamifyChk) {
    gamifyChk.checked = Boolean(user.gamification_enabled);
  }

  // Cargar lista de transacciones autorizadas para este usuario
  const userAllowed = Array.isArray(user.allowed_transactions) 
    ? user.allowed_transactions 
    : ['LS02N','LS24','LS26','LT01','LT03','LT12','MIGO','MMBE','MB51','VL06O'];

  document.querySelectorAll('input[name="collabTxAuth"]').forEach(cb => {
    cb.checked = userAllowed.includes(cb.value);
  });

  document.getElementById('modalEditCollaborator').classList.remove('hidden');
  refreshIcons();
}

function selectAllCollabQualRoles(all) {
  const currentRole = document.getElementById('editCollabRole')?.value || 'PICKER';
  document.querySelectorAll('input[name="collabQualRole"]').forEach(cb => {
    cb.checked = all || cb.value === currentRole;
  });
}

function selectAllCollabTxs(selectAll) {
  document.querySelectorAll('input[name="collabTxAuth"]').forEach(cb => {
    cb.checked = selectAll;
  });
}

function applyRolePresetCollabTxs() {
  const role = document.getElementById('editCollabRole')?.value || 'PICKER';
  let suggested = [];
  if (role === 'PICKER') {
    suggested = ['LT03', 'LT12', 'LS24', 'LS26'];
  } else if (role === 'FORKLIFT') {
    suggested = ['LT01', 'LT12', 'LS24', 'LS02N'];
  } else if (role === 'CHECKER') {
    suggested = ['VL06O', 'LS24', 'MB51', 'MMBE'];
  } else if (role === 'RECEIVING') {
    suggested = ['MIGO', 'LT01', 'LS24', 'MMBE'];
  } else if (role === 'INVENTORY_LEAD') {
    suggested = ['LS24', 'LS26', 'MIGO', 'MMBE', 'MB51', 'LS02N'];
  } else {
    suggested = ['LS02N', 'LS24', 'LS26', 'LT01', 'LT03', 'LT12', 'MIGO', 'MMBE', 'MB51', 'VL06O'];
  }

  document.querySelectorAll('input[name="collabTxAuth"]').forEach(cb => {
    cb.checked = suggested.includes(cb.value);
  });
}

async function saveCollaboratorEdits() {
  const token = getAuthToken();
  const userId = document.getElementById('editCollabId').value;
  const fullName = document.getElementById('editCollabName').value.trim();
  const username = document.getElementById('editCollabUsername').value.trim();
  const email = document.getElementById('editCollabEmail').value.trim();
  const role = document.getElementById('editCollabRole').value;
  const isActive = document.getElementById('editCollabActive').value === 'true';
  const newPassword = document.getElementById('editCollabPassword').value;

  if (!fullName || !username) {
    alert('El Nombre y el Usuario son campos requeridos.');
    return;
  }

  if (username === 'central' && role !== 'CENTRAL') {
    alert('🔒 La cuenta Jefe de Operaciones (@central) es la supervisora del almacén y debe conservar el rol CENTRAL.');
    return;
  }

  const prefix = getActiveProjectPrefix().toLowerCase();
  let finalUsername = username.toLowerCase();
  if (finalUsername !== 'central' && finalUsername !== 'superadmin') {
    if (!finalUsername.startsWith(prefix + '_')) {
      const stripped = finalUsername.replace(new RegExp('^' + prefix + '_?'), '').replace(/^_+/, '');
      finalUsername = `${prefix}_${stripped}`;
    }
  }

  // Recopilar las transacciones seleccionadas
  const checkedTxs = Array.from(document.querySelectorAll('input[name="collabTxAuth"]:checked')).map(cb => cb.value);

  // Recopilar roles calificados (polifuncionalidad)
  const checkedQualRoles = Array.from(document.querySelectorAll('input[name="collabQualRole"]:checked')).map(cb => cb.value);
  if (role && !checkedQualRoles.includes(role)) {
    checkedQualRoles.push(role);
  }
  const autoReassignmentEnabled = document.getElementById('editCollabAutoReassign')?.checked ?? true;
  const gamificationEnabled = document.getElementById('editCollabGamification')?.checked ?? false;

  try {
    const payload = {
      fullName,
      username: finalUsername,
      email: email || '',
      role,
      isActive,
      allowedTransactions: checkedTxs,
      qualifiedRoles: checkedQualRoles,
      autoReassignmentEnabled,
      gamificationEnabled,
      newPassword: newPassword || undefined
    };

    const res = await fetch(`/api/auth/users/${userId}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`
      },
      body: JSON.stringify(payload)
    });

    const data = await res.json();
    if (!res.ok) {
      alert(`⚠️ ${data.error || 'Error al guardar los cambios'}`);
      return;
    }

    // Si se modificó al usuario actual en sesión, actualizar sus permisos de inmediato
    if (currentUser && currentUser.id === userId) {
      currentUser.allowed_transactions = checkedTxs;
      if (typeof fetchSapUserPermissions === 'function') {
        fetchSapUserPermissions();
      }
    }

    closeModal('modalEditCollaborator');
    await loadCollaborators();
    alert('🎉 ' + data.message + (data.passwordReset ? '\nNueva contraseña establecida con éxito.' : ''));
  } catch (err) {
    alert('Error al conectar con el servidor.');
  }
}

// 5. Carga Masiva (Batch Input Excel / CSV)
function openBatchUploadModal() {
  document.getElementById('modalBatchUpload').classList.remove('hidden');
  document.getElementById('batchFileInput').value = '';
  document.getElementById('batchFileNameDisplay').innerText = 'Haz click para seleccionar archivo .xlsx o .csv';
  document.getElementById('btnSubmitBatch').disabled = true;
  selectedFile = null;
}

function handleFileSelected(input) {
  if (input.files && input.files[0]) {
    selectedFile = input.files[0];
    document.getElementById('batchFileNameDisplay').innerText = `📄 ${selectedFile.name} (${(selectedFile.size / 1024).toFixed(1)} KB)`;
    document.getElementById('btnSubmitBatch').disabled = false;
  }
}

// Descargar plantilla oficial de Órdenes de Trabajo en Excel (.xlsx)
function downloadWorkOrdersTemplateExcel() {
  const link = document.createElement('a');
  link.href = '/Plantilla_Carga_Masiva_Ordenes_LogGame.xlsx';
  link.download = 'Plantilla_Carga_Masiva_Ordenes_LogGame.xlsx';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}

// Descargar plantilla oficial de Órdenes de Trabajo en CSV (.csv)
function downloadWorkOrdersTemplateCsv() {
  const link = document.createElement('a');
  link.href = '/Plantilla_Carga_Masiva_Ordenes_LogGame.csv';
  link.download = 'Plantilla_Carga_Masiva_Ordenes_LogGame.csv';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}

async function submitBatchUpload() {
  if (!selectedFile) return;

  const token = getAuthToken();
  const formData = new FormData();
  formData.append('file', selectedFile);

  try {
    document.getElementById('btnSubmitBatch').innerText = 'Procesando archivo...';
    document.getElementById('btnSubmitBatch').disabled = true;

    const res = await fetch('/api/orders/upload-batch', {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${token}` },
      body: formData
    });

    const data = await res.json();
    if (!res.ok) {
      alert(data.error || 'Error procesando archivo');
      document.getElementById('btnSubmitBatch').innerText = 'Procesar Carga Masiva';
      document.getElementById('btnSubmitBatch').disabled = false;
      return;
    }

    alert(data.message);
    closeModal('modalBatchUpload');
    checkSession();
  } catch (err) {
    alert('Error al subir archivo.');
    document.getElementById('btnSubmitBatch').innerText = 'Procesar Carga Masiva';
    document.getElementById('btnSubmitBatch').disabled = false;
  }
}

// =========================================================================
// MOTOR DE OPERACIÓN OFFLINE PARA PICKING (TRABAJO SIN SEÑAL & AUTO-SYNC)
// =========================================================================
const WMS_OFFLINE_ORDER_KEY = 'wms_offline_active_order';
const WMS_OFFLINE_QUEUE_KEY = 'wms_offline_actions_queue';
const WMS_SIMULATED_OFFLINE_KEY = 'wms_simulated_offline_active';

let isSyncingOfflineQueue = false;

// 1. Detección de Estado de Red
function isDeviceOffline() {
  const isSimulated = localStorage.getItem(WMS_SIMULATED_OFFLINE_KEY) === 'true';
  return !navigator.onLine || isSimulated;
}

function toggleSimulatedOfflineMode() {
  const current = localStorage.getItem(WMS_SIMULATED_OFFLINE_KEY) === 'true';
  const next = !current;
  localStorage.setItem(WMS_SIMULATED_OFFLINE_KEY, next ? 'true' : 'false');
  updateOfflineIndicatorUI();
  if (next) {
    showQuickNotificationToast('📶 Modo Sin Señal Simulado ACTIVADO. Puedes probar picks offline.');
  } else {
    showQuickNotificationToast('🌐 Modo En Línea RESTAURADO. Sincronizando con el servidor...');
    processOfflineQueue(true);
  }
}

// 2. Manejo de Cola de Acciones Offline
function getOfflineQueue() {
  try {
    return JSON.parse(localStorage.getItem(WMS_OFFLINE_QUEUE_KEY) || '[]');
  } catch (e) {
    return [];
  }
}

function saveOfflineQueue(queue) {
  try {
    localStorage.setItem(WMS_OFFLINE_QUEUE_KEY, JSON.stringify(queue));
  } catch (e) {}
  updateOfflineIndicatorUI();
}

function enqueueOfflineAction(action) {
  const queue = getOfflineQueue();
  queue.push({
    ...action,
    id: 'ACT_' + Date.now() + '_' + Math.random().toString(36).substr(2, 5),
    timestamp: Date.now()
  });
  saveOfflineQueue(queue);
}

// 3. Persistencia del Pedido Activo en LocalStorage
function saveActiveOrderOfflineState() {
  if (!activeWorkOrder) return;
  try {
    const bundle = {
      order: activeWorkOrder,
      currentLineIndex,
      currentActiveHu,
      forkliftStep: typeof forkliftStep !== 'undefined' ? forkliftStep : 'OUT',
      cachedAt: Date.now(),
      user: currentUser ? { id: currentUser.id, username: currentUser.username, fullName: currentUser.full_name } : null
    };
    localStorage.setItem(WMS_OFFLINE_ORDER_KEY, JSON.stringify(bundle));
  } catch (e) {
    console.error('Error guardando pedido activo en offline storage:', e);
  }
  updateOfflineIndicatorUI();
}

function clearActiveOrderOfflineState() {
  localStorage.removeItem(WMS_OFFLINE_ORDER_KEY);
  updateOfflineIndicatorUI();
}

function getActiveOrderOfflineState() {
  try {
    const raw = localStorage.getItem(WMS_OFFLINE_ORDER_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch (e) {
    return null;
  }
}

// 4. Preparar el pedido al ser tomado para que quede 100% listo para operar offline
function prepareOrderForOfflinePicking(order) {
  if (!order) return;
  activeWorkOrder = order;

  // Asegurar que exista al menos 1 Unidad de Carga local si es PICKING
  if (order.task_type === 'PICKING' && !currentActiveHu) {
    currentActiveHu = {
      id: `HU-LOCAL-1`,
      hu_code: `UC-${order.order_number}-01`,
      sequence_number: 1,
      status: 'OPEN'
    };
    const seqEl = document.getElementById('opHuSequenceNum');
    const codeEl = document.getElementById('opHuCodeDisplay');
    if (seqEl) seqEl.innerText = '1';
    if (codeEl) codeEl.innerText = currentActiveHu.hu_code;
  }

  saveActiveOrderOfflineState();
  updateOfflineIndicatorUI();
}

// 5. Actualización Visual de la Barra de Red
function updateOfflineIndicatorUI(isSyncing = false) {
  const bar = document.getElementById('opNetworkStatusBar');
  const dot = document.getElementById('opNetworkStatusDot');
  const text = document.getElementById('opNetworkStatusText');
  const badge = document.getElementById('opOfflineQueueBadge');
  const btnSync = document.getElementById('opBtnForceSync');
  const btnSimText = document.getElementById('opSimOfflineBtnText');
  if (!bar || !text) return;

  const offline = isDeviceOffline();
  const queue = getOfflineQueue();
  const queueCount = queue.length;
  const isSimulated = localStorage.getItem(WMS_SIMULATED_OFFLINE_KEY) === 'true';

  if (btnSimText) {
    btnSimText.innerText = isSimulated ? 'Desactivar Simulación' : 'Simular Sin Señal';
  }

  if (badge) {
    if (queueCount > 0) {
      badge.innerText = `${queueCount} pendiente${queueCount > 1 ? 's' : ''}`;
      badge.classList.remove('hidden');
    } else {
      badge.classList.add('hidden');
    }
  }

  if (btnSync) {
    if (queueCount > 0) {
      btnSync.classList.remove('hidden');
      btnSync.classList.add('flex');
    } else {
      btnSync.classList.add('hidden');
      btnSync.classList.remove('flex');
    }
  }

  if (isSyncing) {
    bar.className = 'p-2.5 rounded-xl border flex items-center justify-between text-xs bg-blue-50 border-blue-200 text-blue-900 shadow-2xs transition-all duration-200';
    if (dot) dot.className = 'w-2.5 h-2.5 rounded-full bg-blue-600 animate-spin';
    text.innerHTML = `<strong>Sincronizando...</strong> Transmitiendo ${queueCount} cambio(s) al servidor`;
    return;
  }

  if (offline) {
    bar.className = 'p-2.5 rounded-xl border flex items-center justify-between text-xs bg-amber-50 border-amber-300 text-amber-950 shadow-2xs transition-all duration-200';
    if (dot) dot.className = 'w-2.5 h-2.5 rounded-full bg-amber-500 animate-pulse';
    text.innerHTML = `<strong>📶 Modo Offline Activo (Sin Señal)</strong> • Los picks se guardan localmente`;
  } else {
    bar.className = 'p-2.5 rounded-xl border flex items-center justify-between text-xs bg-emerald-50 border-emerald-200 text-emerald-800 shadow-2xs transition-all duration-200';
    if (dot) dot.className = 'w-2.5 h-2.5 rounded-full bg-emerald-500 animate-pulse';
    text.innerHTML = `<strong>🟢 Conectado a la Red</strong> (En Línea)`;
  }
}

// 6. Reanudar Pedido Guardado en Modo Offline
function resumeOfflineOrder(cached) {
  if (!cached || !cached.order) return;
  activeWorkOrder = cached.order;
  currentLineIndex = (typeof cached.currentLineIndex === 'number' && cached.currentLineIndex >= 0)
    ? cached.currentLineIndex
    : activeWorkOrder.lines.findIndex((l) => l.status === 'PENDING' || l.status === 'IN_TRANSIT');

  if (cached.currentActiveHu) {
    currentActiveHu = cached.currentActiveHu;
    const seqEl = document.getElementById('opHuSequenceNum');
    const codeEl = document.getElementById('opHuCodeDisplay');
    if (seqEl) seqEl.innerText = currentActiveHu.sequence_number;
    if (codeEl) codeEl.innerText = currentActiveHu.hu_code;
  }

  if (currentLineIndex === -1) {
    promptDropoffLocation();
    return;
  }

  document.getElementById('opNoTaskMessage').classList.add('hidden');
  document.getElementById('opActiveTaskContainer').classList.remove('hidden');
  document.getElementById('opActiveOrderStrip')?.classList.remove('hidden');

  startOrderStopwatch(activeWorkOrder.started_at);
  renderActiveLine();
  focusScanLocationInput();
  updateOfflineIndicatorUI();
  showQuickNotificationToast(`📶 Pedido #${activeWorkOrder.order_number} reanudado en Modo Offline.`);
}

// 7. Procesamiento y Sincronización Automática de la Cola Offline
async function processOfflineQueue(manualTrigger = false) {
  if (isSyncingOfflineQueue) return;
  const queue = getOfflineQueue();
  if (queue.length === 0) {
    if (manualTrigger) showQuickNotificationToast('✅ No hay operaciones pendientes de sincronización.');
    updateOfflineIndicatorUI();
    return;
  }

  if (isDeviceOffline() && !manualTrigger) {
    updateOfflineIndicatorUI();
    return;
  }

  isSyncingOfflineQueue = true;
  updateOfflineIndicatorUI(true);

  const token = getAuthToken();
  let successCount = 0;
  const remainingQueue = [];

  for (let i = 0; i < queue.length; i++) {
    const action = queue[i];
    try {
      if (action.type === 'CREATE_HU') {
        const res = await fetch(`/api/orders/${action.orderId}/handling-units`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
          body: JSON.stringify({ action: 'CREATE' })
        });
        if (!res.ok && res.status >= 500) {
          remainingQueue.push(action);
          continue;
        }
      } else if (action.type === 'CONFIRM_LINE') {
        const res = await fetch(`/api/orders/lines/${action.lineId}/confirm`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
          body: JSON.stringify(action.payload)
        });
        if (!res.ok && res.status >= 500) {
          remainingQueue.push(action);
          continue;
        }
      } else if (action.type === 'COMPLETE_ORDER') {
        const res = await fetch(`/api/orders/${action.orderId}/complete`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
          body: JSON.stringify(action.payload)
        });
        if (!res.ok && res.status >= 500) {
          remainingQueue.push(action);
          continue;
        }
      }
      successCount++;
    } catch (netErr) {
      console.warn('Error de red al procesar acción offline:', action, netErr);
      remainingQueue.push(action);
      break;
    }
  }

  saveOfflineQueue(remainingQueue);
  isSyncingOfflineQueue = false;
  updateOfflineIndicatorUI();

  if (successCount > 0) {
    if (remainingQueue.length === 0) {
      clearActiveOrderOfflineState();
      showQuickNotificationToast(`✅ ¡Sincronización completada! (${successCount} acciones transmitidas a Central)`);
      if (currentUser && currentUser.role !== 'SUPERADMIN' && currentUser.role !== 'SUPPLIER') {
        loadOperativeTerminal(true);
      }
    } else {
      showQuickNotificationToast(`📶 Se transmitieron ${successCount} acciones. Quedan ${remainingQueue.length} pendientes.`);
    }
  }
}

// Listeners de Red para Auto-Sincronización
window.addEventListener('online', () => {
  console.log('🌐 Señal de red recuperada. Iniciando auto-sincronización...');
  updateOfflineIndicatorUI();
  processOfflineQueue();
});

window.addEventListener('offline', () => {
  console.warn('📶 Señal de red perdida. Modo Offline de Picking activado automáticamente.');
  updateOfflineIndicatorUI();
  showQuickNotificationToast('📶 Señal de red perdida. Modo Offline activo: puedes continuar pickeando normalmente.');
});

// Chequeo periódico cada 12 segundos para enviar cola pendiente
setInterval(() => {
  if (!isDeviceOffline() && getOfflineQueue().length > 0) {
    processOfflineQueue();
  }
}, 12000);

// 6. Terminal Operativa Móvil / PWA (Pickeador y Autoelevador)
async function loadOperativeTerminal(silent = false) {
  document.getElementById('opUserName').innerText = currentUser.full_name;
  document.getElementById('opUserRole').innerText = currentUser.role;

  updateOfflineIndicatorUI();

  // Si estamos offline o sin red, comprobar si hay una orden en curso guardada localmente
  const cachedOffline = getActiveOrderOfflineState();
  if (cachedOffline && cachedOffline.order && (!currentUser || cachedOffline.user?.id === currentUser?.id)) {
    if (isDeviceOffline() || activeWorkOrder) {
      resumeOfflineOrder(cachedOffline);
      return;
    }
  }

  const btnOpRemito = document.getElementById('btnOpNewRemito');
  const btnOpRecMon = document.getElementById('btnOpReceivingMonitor');
  if (btnOpRemito) {
    if (currentUser.role === 'RECEIVING' || currentUser.role === 'CENTRAL') {
      btnOpRemito.classList.remove('hidden');
    } else {
      btnOpRemito.classList.add('hidden');
    }
  }
  if (btnOpRecMon) {
    if (currentUser.role === 'RECEIVING' || currentUser.role === 'CENTRAL') {
      btnOpRecMon.classList.remove('hidden');
    } else {
      btnOpRecMon.classList.add('hidden');
    }
  }

  const token = getAuthToken();

  try {
    // 1. Si el usuario ya tiene una orden activa en curso asignada
    const res = await fetch('/api/orders?assignedToMe=true&status=IN_PROGRESS', {
      headers: { 'Authorization': `Bearer ${token}` }
    });
    const inProgressOrders = await res.json();

    if (inProgressOrders.length > 0) {
      startExecutingOrder(inProgressOrders[0].id);
      return;
    }

    // 2. Si no tiene en curso, listar pendientes FILTRADAS ESTRICTAMENTE POR SU ROL
    const pendingRes = await fetch('/api/orders?status=PENDING&filterByMyRole=true', {
      headers: { 'Authorization': `Bearer ${token}` }
    });
    const pendingOrders = await pendingRes.json();

    const noTaskCard = document.getElementById('opNoTaskMessage');
    const standbyCard = document.getElementById('opGameModeStandby');
    const list = document.getElementById('opPendingOrdersList');
    list.innerHTML = '';

    const isGameMode = Boolean(window.gamificationEnabledForCurrentSession ?? currentUser.gamification_enabled);

    if (isGameMode) {
      // EN MODO JUEGO: El operario NO puede elegir tareas del pool general.
      // Solo puede ver y comenzar misiones asignadas directamente por Jefatura de Operaciones.
      const assignedToMe = pendingOrders.filter(o => o.assigned_user_id === currentUser.id);

      if (assignedToMe.length === 0) {
        // En espera de misión por parte de Jefatura (Standby táctico)
        if (noTaskCard) noTaskCard.classList.add('hidden');
        if (standbyCard) standbyCard.classList.remove('hidden');
        document.getElementById('opActiveTaskContainer').classList.add('hidden');
        document.getElementById('opActiveOrderStrip')?.classList.add('hidden');
        if (typeof resetTacticalHudToStandby === 'function') resetTacticalHudToStandby();
        refreshIcons();
        return;
      }

      // Si tiene una orden asignada por la Jefatura, mantener HUD en reposo hasta que el operario presione Iniciar
      if (typeof resetTacticalHudToStandby === 'function') resetTacticalHudToStandby();
      if (standbyCard) standbyCard.classList.add('hidden');
      if (noTaskCard) noTaskCard.classList.remove('hidden');

      assignedToMe.forEach(o => {
        const item = document.createElement('div');
        item.id = `card-order-${o.id}`;
        item.className = 'p-4 bg-slate-900 border-2 border-emerald-500 rounded-2xl flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 shadow-[0_0_20px_rgba(16,185,129,0.25)]';
        item.innerHTML = `
          <div>
            <div class="flex items-center gap-1.5 flex-wrap">
              <span class="font-black text-sm text-white font-mono">${o.order_number}</span>
              <span class="px-2 py-0.5 rounded-full text-[10px] font-mono font-black bg-emerald-950 text-emerald-400 border border-emerald-500/50">🎯 MISIÓN ASIGNADA POR JEFATURA</span>
              <span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-500/20 text-amber-300 border border-amber-500/40">Prioridad: ${o.priority}</span>
            </div>
            <div class="text-[11px] text-slate-300 font-mono mt-1">${o.task_type} • ${o.total_lines || 0} línea(s) de objetivo</div>
          </div>
          <button onclick="claimAndStartOrder('${o.id}', this)" class="btn-claim-task w-full sm:w-auto px-5 py-3 bg-emerald-600 hover:bg-emerald-500 active:scale-95 text-white font-black rounded-xl text-xs transition shadow-lg flex items-center justify-center gap-2 border border-emerald-400 touch-manipulation">
            <i data-lucide="play" class="w-4 h-4"></i>
            <span>INICIAR MISIÓN</span>
          </button>
        `;
        list.appendChild(item);
      });

      document.getElementById('opActiveTaskContainer').classList.add('hidden');
      document.getElementById('opActiveOrderStrip')?.classList.add('hidden');
      refreshIcons();
      return;
    }

    // Modo Estándar WMS (Puede elegir de la lista general de pendientes de su rol)
    if (standbyCard) standbyCard.classList.add('hidden');
    if (noTaskCard) noTaskCard.classList.remove('hidden');

    if (pendingOrders.length === 0) {
      list.innerHTML = `<div class="text-xs text-slate-400 text-center py-2">No hay órdenes pendientes para tu rol (${currentUser.role}).</div>`;
    } else {
      pendingOrders.forEach(o => {
        const item = document.createElement('div');
        item.id = `card-order-${o.id}`;

        const isReadyForDispatch = o.task_type === 'PICKING' && o.status === 'COMPLETED';
        const packagesCount = o.packages_count || 1;

        if (isReadyForDispatch) {
          item.className = 'p-3 bg-purple-50/90 border-2 border-purple-300 rounded-xl flex items-center justify-between hover:border-purple-600 transition shadow-2xs';
          item.innerHTML = `
            <div>
              <div class="flex items-center gap-1.5 flex-wrap">
                <span class="font-bold text-xs text-slate-900">${o.order_number}</span>
                <span class="px-2 py-0.5 rounded-full text-[10px] font-black bg-purple-200 text-purple-900">📦 ${packagesCount} bulto(s)</span>
                <span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800">100% Pickeado</span>
              </div>
              <div class="text-[10px] text-purple-700 font-bold uppercase mt-0.5">Listo para Control & Despacho • Destino: ${o.target_location || 'Muelle Central'}</div>
            </div>
            <button onclick="openDispatchControlModal('${o.id}')" class="px-3.5 py-1.5 bg-purple-600 hover:bg-purple-700 text-white rounded-lg text-xs font-bold transition shadow-xs flex items-center gap-1">
              <i data-lucide="clipboard-check" class="w-3.5 h-3.5"></i>
              <span>Auditar y Despachar</span>
            </button>
          `;
        } else {
          const isAssignedToMe = o.assigned_user_id === currentUser.id;
          item.className = isAssignedToMe
            ? 'p-3 bg-amber-50/90 border-2 border-amber-400 rounded-xl flex items-center justify-between hover:border-amber-600 transition shadow-xs'
            : 'p-3 bg-slate-50 border border-slate-200 rounded-xl flex items-center justify-between hover:border-blue-500 transition';
          item.innerHTML = `
            <div>
              <div class="flex items-center gap-1.5 flex-wrap">
                <span class="font-bold text-xs text-slate-900">${o.order_number}</span>
                ${isAssignedToMe ? '<span class="px-2 py-0.5 rounded-full text-[10px] font-black bg-amber-200 text-amber-900 border border-amber-300">⭐ ASIGNADA POR JEFATURA</span>' : '<span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-200 text-slate-700">Libre para tomar</span>'}
              </div>
              <div class="text-[10px] text-blue-600 font-bold uppercase mt-0.5">${o.task_type} • Prioridad: ${o.priority} • ${o.total_lines || 0} línea(s)</div>
            </div>
            <button onclick="claimAndStartOrder('${o.id}', this)" class="btn-claim-task px-3.5 py-1.5 ${isAssignedToMe ? 'bg-amber-600 hover:bg-amber-700 text-white font-black ring-2 ring-amber-300' : 'bg-blue-600 hover:bg-blue-700 text-white font-bold'} rounded-lg text-xs transition shadow-sm flex items-center gap-1.5">
              <i data-lucide="${isAssignedToMe ? 'play' : 'hand'}" class="w-3.5 h-3.5"></i>
              <span>${isAssignedToMe ? 'Iniciar Mi Tarea' : 'Tomar Tarea'}</span>
            </button>
          `;
        }
        list.appendChild(item);
      });
    }

    document.getElementById('opNoTaskMessage').classList.remove('hidden');
    document.getElementById('opActiveTaskContainer').classList.add('hidden');
  document.getElementById('opActiveOrderStrip')?.classList.add('hidden');
    refreshIcons();
  } catch (err) {
    if (!silent) console.error('Error cargando terminal:', err);
  }
}

async function claimAndStartOrder(orderId, btnElement = null) {
  const token = getAuthToken();

  // 1. Bloqueo visual inmediato del botón para evitar clicks dobles
  if (btnElement) {
    btnElement.disabled = true;
    btnElement.innerHTML = '<span class="inline-block animate-spin mr-1">⏳</span> Verificando...';
    btnElement.classList.remove('bg-blue-600', 'hover:bg-blue-700');
    btnElement.classList.add('bg-slate-400', 'cursor-not-allowed');
  }

  try {
    const res = await fetch(`/api/orders/${orderId}/assign`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`
      },
      body: JSON.stringify({ userId: currentUser.id })
    });

    const data = await res.json();

    // 2. Si otro operario ganó la carrera o la tomó justo antes:
    if (res.status === 409 || res.status === 403) {
      // Eliminar inmediatamente la tarjeta de la vista sin esperar el refresh de 3.5s
      const card = document.getElementById(`card-order-${orderId}`);
      if (card) {
        card.classList.add('opacity-40', 'pointer-events-none');
        setTimeout(() => card.remove(), 400);
      }

      alert('⚠️ Esta tarea acaba de ser tomada por otro operario y ya no está disponible.');
      loadOperativeTerminal(true);
      return;
    }

    if (!res.ok) {
      alert(data.error || 'No se pudo tomar la orden.');
      loadOperativeTerminal(true);
      return;
    }

    // 3. Ganador único: inicia la ejecución de la tarea
    startExecutingOrder(orderId);
  } catch (err) {
    alert('Error de conexión al asignar orden.');
    loadOperativeTerminal(true);
  }
}

function startOrderStopwatch(startedAt) {
  stopOrderStopwatch();
  activeOrderStartTime = startedAt ? new Date(startedAt).getTime() : Date.now();

  const updateDisplay = () => {
    const elapsedSec = Math.floor((Date.now() - activeOrderStartTime) / 1000);
    const m = Math.floor(elapsedSec / 60);
    const s = elapsedSec % 60;
    const txt = `${m < 10 ? '0' : ''}${m}:${s < 10 ? '0' : ''}${s}`;
    const el = document.getElementById('opTimerText');
    if (el) el.innerText = txt;
  };

  updateDisplay();
  orderStopwatchInterval = setInterval(updateDisplay, 1000);
}

function stopOrderStopwatch() {
  if (orderStopwatchInterval) {
    clearInterval(orderStopwatchInterval);
    orderStopwatchInterval = null;
  }
}

async function startExecutingOrder(orderId) {
  const token = getAuthToken();

  // Si no hay señal o si ya tenemos el pedido en curso guardado localmente:
  if (isDeviceOffline()) {
    const cached = getActiveOrderOfflineState();
    if (cached && cached.order && (cached.order.id === orderId || !orderId)) {
      resumeOfflineOrder(cached);
      return;
    }
  }

  try {
    const res = await fetch(`/api/orders/${orderId}`, {
      headers: { 'Authorization': `Bearer ${token}` }
    });

    const data = await res.json();

    // Si la orden está bloqueada por otro operario:
    if (!res.ok) {
      alert(`⚠️ ${data.error || 'No tienes acceso a esta orden.'}`);
      document.getElementById('opActiveTaskContainer').classList.add('hidden');
      document.getElementById('opActiveOrderStrip')?.classList.add('hidden');
      document.getElementById('opNoTaskMessage').classList.remove('hidden');
      loadOperativeTerminal(true);
      return;
    }

    activeWorkOrder = data;

    // Encontrar la primera línea pendiente o en tránsito
    currentLineIndex = activeWorkOrder.lines.findIndex((l) => l.status === 'PENDING' || l.status === 'IN_TRANSIT');
    if (currentLineIndex === -1) {
      // Todas completas, solicitar ubicación de entrega
      promptDropoffLocation();
      return;
    }

    document.getElementById('opNoTaskMessage').classList.add('hidden');
    document.getElementById('opActiveTaskContainer').classList.remove('hidden');
    document.getElementById('opActiveOrderStrip')?.classList.remove('hidden');

    startOrderStopwatch(activeWorkOrder.started_at);
    renderActiveLine();
    focusScanLocationInput();

    // ¡DEJAR TODO PREPARADO PARA TRABAJAR Y CONCLUIRLO SI PIERDE SEÑAL!
    prepareOrderForOfflinePicking(activeWorkOrder);
  } catch (err) {
    console.warn('Error de red al consultar orden, buscando respaldo local offline...', err);
    const cached = getActiveOrderOfflineState();
    if (cached && cached.order && (cached.order.id === orderId || !orderId)) {
      resumeOfflineOrder(cached);
    } else {
      alert('Sin conexión con el servidor y no se encontró copia local de esta orden.');
    }
  }
}

function renderActiveLine() {
  const line = activeWorkOrder.lines[currentLineIndex];
  const total = activeWorkOrder.lines.length;

  document.getElementById('opOrderTypeBadge').innerText = activeWorkOrder.task_type;
  document.getElementById('opOrderNumBadge').innerText = activeWorkOrder.order_number;
  document.getElementById('opOrderNotes').innerText = activeWorkOrder.notes || 'Sin observaciones';
  document.getElementById('opActiveOrderStrip')?.classList.remove('hidden');

  document.getElementById('opLineStep').innerText = `${currentLineIndex + 1} de ${total}`;
  document.getElementById('opTargetLocation').innerText = line.source_location;

  const pickSortBadge = document.getElementById('opPickSortBadge');
  if (pickSortBadge) {
    const sortVal = line.picking_sort_order ?? 9999;
    pickSortBadge.innerText = `Sort: #${sortVal}`;
    pickSortBadge.title = `Orden de recorrido de picking: ${sortVal}`;
  }

  // Actualizar minimapa / radar táctico si el modo juego está activo
  if (typeof updateTacticalRadarLocation === 'function') {
    updateTacticalRadarLocation(line.source_location);
  }

  // Configurar e inicializar Tag Holográfico de Pasillo AR (Foto / Dibujo)
  if (typeof setupAisleTagForCurrentLine === 'function') {
    setupAisleTagForCurrentLine(line);
  }

  // Si tiene destino (traslado)
  if (line.target_location) {
    document.getElementById('opTargetDestinationBox').classList.remove('hidden');
    document.getElementById('opTargetDestination').innerText = line.target_location;
  } else {
    document.getElementById('opTargetDestinationBox').classList.add('hidden');
  }

  // Pallet LPN
  if (line.pallet_id) {
    document.getElementById('opPalletBadge').classList.remove('hidden');
    document.getElementById('opPalletIdText').innerText = line.pallet_id;
  } else {
    document.getElementById('opPalletBadge').classList.add('hidden');
  }

  document.getElementById('opSkuText').innerText = line.sku || 'N/A';
  document.getElementById('opProductDesc').innerText = line.description || 'Producto';
  document.getElementById('opExpectedQty').innerText = `${line.expected_qty} UN`;

  document.getElementById('opConfirmedQtyInput').value = line.expected_qty;
  document.getElementById('opScannedLocationInput').value = '';

  // Configurar interfaz según si es Autoelevador (TRANSFER) o Picking
  const btnStandard = document.getElementById('btnStandardConfirm');
  const btnForkOut = document.getElementById('btnForkliftOut');
  const btnForkIn = document.getElementById('btnForkliftIn');
  const btnShortage = document.getElementById('btnReportShortage');

  if (activeWorkOrder.task_type === 'TRANSFER') {
    btnStandard.classList.add('hidden');
    btnShortage.classList.add('hidden');

    if (line.status === 'IN_TRANSIT') {
      forkliftStep = 'IN';
      btnForkOut.classList.add('hidden');
      btnForkIn.classList.remove('hidden');
      document.getElementById('scanLocationSection').querySelector('label').innerText = 'Escanear Ubicación Destino (IN)';
      document.getElementById('opTargetLocation').innerText = line.target_location;
    } else {
      forkliftStep = 'OUT';
      btnForkOut.classList.remove('hidden');
      btnForkIn.classList.add('hidden');
      document.getElementById('scanLocationSection').querySelector('label').innerText = 'Escanear Ubicación Origen (OUT)';
      document.getElementById('opTargetLocation').innerText = line.source_location;
    }
  } else {
    btnStandard.classList.remove('hidden');
    btnShortage.classList.remove('hidden');
    btnForkOut.classList.add('hidden');
    btnForkIn.classList.add('hidden');
    document.getElementById('scanLocationSection').querySelector('label').innerText = 'Escanear Ubicación Física (Rack)';
  }

  // Sincronizar Unidad de Carga (HU) activa si es tarea de PICKING
  const huContainer = document.getElementById('opHuContainer');
  if (huContainer) {
    if (activeWorkOrder.task_type === 'PICKING') {
      huContainer.classList.remove('hidden');
      syncActiveHandlingUnit(activeWorkOrder.id);
    } else {
      huContainer.classList.add('hidden');
    }
  }

  refreshIcons();
  focusScanLocationInput();
}

// Pone el foco y cursor automáticamente en el campo de escaneo de rack
function focusScanLocationInput() {
  const scanInput = document.getElementById('opScannedLocationInput');
  if (scanInput) {
    const container = document.getElementById('opActiveTaskContainer');
    if (container && !container.classList.contains('hidden')) {
      setTimeout(() => {
        scanInput.focus();
        scanInput.select();
      }, 60);
      setTimeout(() => {
        if (document.activeElement !== scanInput) {
          scanInput.focus();
        }
      }, 250);
    }
  }
}

// =========================================================================
// GESTIÓN DE UNIDADES DE CARGA (HU) EN PICKING
// =========================================================================
let currentActiveHu = null;

async function syncActiveHandlingUnit(orderId) {
  const token = getAuthToken();
  try {
    const res = await fetch(`/api/orders/${orderId}/handling-units`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`
      },
      body: JSON.stringify({ action: 'GET_ACTIVE' })
    });
    if (res.ok) {
      const data = await res.json();
      currentActiveHu = data.hu;
      const seqEl = document.getElementById('opHuSequenceNum');
      const codeEl = document.getElementById('opHuCodeDisplay');
      if (seqEl) seqEl.innerText = data.hu.sequence_number;
      if (codeEl) codeEl.innerText = data.hu.hu_code;
    }
  } catch (e) {
    console.error('Error sincronizando Unidad de Carga:', e);
  }
}

async function promptCreateNewHandlingUnit() {
  if (!activeWorkOrder) return;
  const currentSeq = currentActiveHu ? currentActiveHu.sequence_number : 1;
  const nextSeq = currentSeq + 1;

  if (!confirm(`📦 ¿Deseas cerrar el bulto actual (#${currentSeq}) y abrir la Unidad de Carga #${nextSeq} para este pedido?`)) {
    return;
  }

  // Si estamos en modo offline o sin señal:
  if (isDeviceOffline()) {
    const localHu = {
      id: `HU-LOCAL-${nextSeq}-${Date.now()}`,
      hu_code: `UC-${activeWorkOrder.order_number}-${String(nextSeq).padStart(2, '0')}`,
      sequence_number: nextSeq,
      status: 'OPEN'
    };
    currentActiveHu = localHu;

    enqueueOfflineAction({
      type: 'CREATE_HU',
      orderId: activeWorkOrder.id,
      payload: { action: 'CREATE', localHuCode: localHu.hu_code, sequenceNumber: nextSeq },
      timestamp: Date.now()
    });

    saveActiveOrderOfflineState();

    const seqEl = document.getElementById('opHuSequenceNum');
    const codeEl = document.getElementById('opHuCodeDisplay');
    if (seqEl) seqEl.innerText = localHu.sequence_number;
    if (codeEl) codeEl.innerText = localHu.hu_code;

    showQuickNotificationToast(`📦 ¡Bulto #${nextSeq} abierto (Offline)! Rótulo: ${localHu.hu_code}`);
    refreshIcons();
    return;
  }

  const token = getAuthToken();
  try {
    const res = await fetch(`/api/orders/${activeWorkOrder.id}/handling-units`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`
      },
      body: JSON.stringify({ action: 'CREATE' })
    });

    const data = await res.json();
    if (!res.ok) {
      alert(data.error || 'Error al crear nueva Unidad de Carga.');
      return;
    }

    currentActiveHu = data.hu;
    saveActiveOrderOfflineState();

    const seqEl = document.getElementById('opHuSequenceNum');
    const codeEl = document.getElementById('opHuCodeDisplay');
    if (seqEl) seqEl.innerText = data.hu.sequence_number;
    if (codeEl) codeEl.innerText = data.hu.hu_code;

    showQuickNotificationToast(`📦 ¡Bulto #${data.packagesCount} abierto! Rótulo: ${data.hu.hu_code}`);
    refreshIcons();
  } catch (err) {
    console.warn('Error de red al crear Unidad de Carga, cambiando a Modo Offline...', err);
    const localHu = {
      id: `HU-LOCAL-${nextSeq}-${Date.now()}`,
      hu_code: `UC-${activeWorkOrder.order_number}-${String(nextSeq).padStart(2, '0')}`,
      sequence_number: nextSeq,
      status: 'OPEN'
    };
    currentActiveHu = localHu;

    enqueueOfflineAction({
      type: 'CREATE_HU',
      orderId: activeWorkOrder.id,
      payload: { action: 'CREATE', localHuCode: localHu.hu_code, sequenceNumber: nextSeq },
      timestamp: Date.now()
    });

    saveActiveOrderOfflineState();

    const seqEl = document.getElementById('opHuSequenceNum');
    const codeEl = document.getElementById('opHuCodeDisplay');
    if (seqEl) seqEl.innerText = localHu.sequence_number;
    if (codeEl) codeEl.innerText = localHu.hu_code;

    showQuickNotificationToast(`📦 ¡Bulto #${nextSeq} abierto (Offline)!`);
    refreshIcons();
  }
}

// =========================================================================
// CONTROL DE DESPACHO, REEMBALAJE Y REMITO DIGITAL (CHECKER)
// =========================================================================
let currentDispatchOrderId = null;
let currentDispatchData = null;

async function openDispatchControlModal(orderId) {
  currentDispatchOrderId = orderId;
  const token = getAuthToken();

  try {
    const [orderRes, husRes] = await Promise.all([
      fetch(`/api/orders/${orderId}`, { headers: { 'Authorization': `Bearer ${token}` } }),
      fetch(`/api/orders/${orderId}/handling-units`, { headers: { 'Authorization': `Bearer ${token}` } })
    ]);

    if (!orderRes.ok) {
      const err = await orderRes.json().catch(() => ({}));
      alert('Error cargando orden para despacho: ' + (err.error || 'Orden no encontrada o no accesible'));
      return;
    }

    const order = await orderRes.json();
    let husData = { handlingUnits: [], unassignedItems: [] };
    if (husRes.ok) {
      husData = await husRes.json().catch(() => ({ handlingUnits: [], unassignedItems: [] }));
    }

    const safeHus = Array.isArray(husData.handlingUnits) ? husData.handlingUnits : [];
    currentDispatchData = {
      order,
      handlingUnits: safeHus,
      unassigned: Array.isArray(husData.unassignedItems) ? husData.unassignedItems : []
    };

    if (document.getElementById('dispOrderNumberText')) {
      document.getElementById('dispOrderNumberText').innerText = order.order_number;
    }
    if (document.getElementById('dispDestinationText')) {
      document.getElementById('dispDestinationText').innerText = order.target_location || 'Muelle Central de Salida';
    }
    
    const activePackages = safeHus.filter(h => h.status !== 'DAMAGED').length || (order.packages_count || 1);
    if (document.getElementById('dispPackagesCountBadge')) {
      document.getElementById('dispPackagesCountBadge').innerText = activePackages;
    }

    renderDispatchHandlingUnits();
    openModal('modalDispatchControl');
    refreshIcons();
  } catch (err) {
    console.error('Error al abrir control de despacho:', err);
    alert('Error al abrir control de despacho: ' + (err.message || err));
  }
}

function renderDispatchHandlingUnits() {
  const container = document.getElementById('dispHandlingUnitsList');
  if (!container || !currentDispatchData) return;

  const hus = currentDispatchData.handlingUnits || [];
  const activeHus = hus.filter(h => h.status !== 'DAMAGED');
  container.innerHTML = '';

  if (activeHus.length === 0) {
    container.innerHTML = `
      <div class="p-4 bg-slate-50 border border-dashed rounded-xl text-center text-slate-400">
        No hay Unidades de Carga registradas aún. Haz clic en <strong>+ Agregar Bulto / UC</strong> para rotular el pedido.
      </div>
    `;
    return;
  }

  const totalBultos = activeHus.length;

  // Mostrar / Ocultar botón de Unificar Carga en 1 Bulto si hay más de 1
  const btnUnify = document.getElementById('btnUnifyAllCargo');
  if (btnUnify) {
    if (totalBultos > 1) {
      btnUnify.classList.remove('hidden');
    } else {
      btnUnify.classList.add('hidden');
    }
  }

  activeHus.forEach((hu) => {
    const items = hu.items || [];
    const huCard = document.createElement('div');
    huCard.setAttribute('data-hu-id', hu.id);
    huCard.className = 'p-3 bg-white border-2 border-slate-200 rounded-xl shadow-2xs space-y-2.5 transition-all duration-150 disp-hu-card';

    // Eventos Drag & Drop de Escritorio / Mouse
    huCard.ondragover = (e) => {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      huCard.classList.add('border-purple-600', 'bg-purple-50/60', 'ring-2', 'ring-purple-300');
    };
    huCard.ondragleave = () => {
      huCard.classList.remove('border-purple-600', 'bg-purple-50/60', 'ring-2', 'ring-purple-300');
    };
    huCard.ondrop = async (e) => {
      e.preventDefault();
      huCard.classList.remove('border-purple-600', 'bg-purple-50/60', 'ring-2', 'ring-purple-300');
      const lineId = e.dataTransfer.getData('text/plain') || activeDraggedLineId;
      if (lineId) {
        await moveItemToHu(lineId, hu.id);
      }
    };

    const qrMini = (typeof window.generateQrSvg === 'function')
      ? window.generateQrSvg(hu.hu_code, 42)
      : '';

    let itemsHtml = '';
    if (items.length === 0) {
      itemsHtml = `
        <div class="p-3 bg-slate-50 border border-dashed border-slate-300 rounded-lg text-center flex items-center justify-between">
          <span class="text-[11px] text-slate-400 italic">Bulto vacío (Arrastra o mueve productos aquí)</span>
          <button type="button" onclick="deleteEmptyHu('${hu.id}')" class="px-2 py-1 bg-red-50 hover:bg-red-100 text-red-700 border border-red-200 rounded text-[10px] font-bold flex items-center gap-1 transition" title="Eliminar este bulto vacío">
            <i data-lucide="trash-2" class="w-3 h-3 text-red-600"></i>
            <span>Quitar Bulto Vacío</span>
          </button>
        </div>
      `;
    } else {
      itemsHtml = items.map(item => `
        <div draggable="true" 
             data-line-id="${item.id}"
             data-hu-id="${hu.id}"
             class="disp-draggable-item flex items-center justify-between p-2 rounded-lg bg-slate-50 hover:bg-purple-50/40 border border-slate-200 hover:border-purple-300 transition text-xs cursor-grab active:cursor-grabbing select-none group"
             ondragstart="onProductDragStart(event, '${item.id}')"
             ondragend="onProductDragEnd(event)">
          <div class="flex items-center gap-2 min-w-0">
            <span class="text-slate-400 font-bold text-sm leading-none cursor-grab group-hover:text-purple-600" title="Arrastra este producto a otro bulto">⠿</span>
            <div class="min-w-0">
              <div class="font-bold text-slate-900 truncate">${item.sku} - ${item.description}</div>
              <div class="text-[10px] text-slate-500 font-medium">Cantidad: <strong class="text-slate-800">${item.confirmed_qty} UN</strong></div>
            </div>
          </div>
          <div class="flex items-center gap-1 flex-shrink-0">
            <button type="button" 
                    onclick="openTouchMovePicker('${item.id}', '${item.sku.replace(/'/g, "\\'")}', '${item.description.replace(/'/g, "\\'")}', '${hu.id}')" 
                    class="px-2.5 py-1.5 bg-white active:bg-purple-100 text-purple-700 border border-purple-200 hover:border-purple-400 rounded-lg text-xs font-bold shadow-2xs flex items-center gap-1 transition" 
                    title="Tocar para mover a otro bulto o crear una nueva UC">
              <i data-lucide="arrow-right-left" class="w-3.5 h-3.5 text-purple-600"></i>
              <span>Mover</span>
            </button>
          </div>
        </div>
      `).join('');
    }

    huCard.innerHTML = `
      <div class="flex items-center justify-between border-b pb-2 flex-wrap gap-2">
        <div class="flex items-center gap-2.5 min-w-0">
          <div class="p-0.5 bg-white border border-slate-300 rounded shadow-2xs flex-shrink-0 cursor-pointer" onclick="showOrderPackageLabels(currentDispatchOrderId, '${hu.id}')" title="Clic para ampliar e imprimir rótulo">
            ${qrMini}
          </div>
          <div class="min-w-0">
            <div class="flex items-center gap-1.5 flex-wrap">
              <span class="px-2 py-0.5 rounded text-[10px] font-black bg-purple-900 text-white">BULTO ${hu.sequence_number}/${totalBultos}</span>
              <span class="font-mono font-bold text-xs text-slate-900 truncate">${hu.hu_code}</span>
            </div>
            <div class="text-[10px] text-slate-500 font-medium">Zona de Carga • Arrastra productos aquí</div>
          </div>
        </div>
        <div class="flex items-center gap-1.5 flex-shrink-0">
          <button type="button" onclick="showOrderPackageLabels(currentDispatchOrderId, '${hu.id}')" class="px-2 py-1 bg-purple-100 hover:bg-purple-200 text-purple-900 rounded text-[10px] font-bold flex items-center gap-1 transition" title="Ver e imprimir rótulo individual con QR">
            <i data-lucide="tag" class="w-3 h-3 text-purple-700"></i>
            <span>🏷️ Rótulo ${hu.sequence_number}/${totalBultos}</span>
          </button>
          <button type="button" onclick="markHuAsDamaged('${hu.id}', '${hu.hu_code}')" class="px-2 py-1 bg-red-50 hover:bg-red-100 text-red-700 border border-red-200 rounded text-[10px] font-bold flex items-center gap-1 transition" title="Marcar caja dañada y transferir contenido a una caja nueva con nuevo rótulo">
            <i data-lucide="shield-alert" class="w-3 h-3 text-red-600"></i>
            <span>Caja Dañada</span>
          </button>
        </div>
      </div>
      <div class="space-y-1.5">
        ${itemsHtml}
      </div>
    `;
    container.appendChild(huCard);
  });

  // Zona Dropzone para CREAR NUEVA UC AUTOMÁTICA al soltar
  const newHuDropzone = document.createElement('div');
  newHuDropzone.className = 'disp-new-hu-dropzone p-3 border-2 border-dashed border-purple-300 hover:border-purple-600 hover:bg-purple-50/70 bg-purple-50/30 rounded-xl text-center text-purple-700 transition flex items-center justify-between cursor-pointer shadow-2xs gap-2';
  newHuDropzone.setAttribute('title', 'Arrastra un producto aquí para crear una nueva UC y moverlo, o toca para agregar bulto');
  newHuDropzone.ondragover = (e) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    newHuDropzone.classList.add('border-purple-600', 'bg-purple-100', 'ring-2', 'ring-purple-400');
  };
  newHuDropzone.ondragleave = () => {
    newHuDropzone.classList.remove('border-purple-600', 'bg-purple-100', 'ring-2', 'ring-purple-400');
  };
  newHuDropzone.ondrop = async (e) => {
    e.preventDefault();
    newHuDropzone.classList.remove('border-purple-600', 'bg-purple-100', 'ring-2', 'ring-purple-400');
    const lineId = e.dataTransfer.getData('text/plain') || activeDraggedLineId;
    if (lineId) {
      await createAndMoveItem(lineId);
    }
  };
  newHuDropzone.onclick = () => addDispatchNewHu();

  newHuDropzone.innerHTML = `
    <div class="flex items-center gap-2.5">
      <div class="p-1.5 bg-purple-600 text-white rounded-lg flex-shrink-0">
        <i data-lucide="package-plus" class="w-4 h-4"></i>
      </div>
      <div class="text-left">
        <div class="font-black text-xs text-purple-950">➕ Crear Nueva UC Automática</div>
        <div class="text-[10px] text-purple-600">Arrastra aquí un producto para generar un nuevo bulto y moverlo</div>
      </div>
    </div>
    <span class="text-[11px] font-bold text-purple-700 bg-white px-2 py-0.5 rounded border border-purple-200 shadow-2xs flex-shrink-0">+ Nuevo Bulto</span>
  `;
  container.appendChild(newHuDropzone);

  // Vincular eventos touch a cada producto para colectoras y móviles táctiles
  container.querySelectorAll('.disp-draggable-item').forEach(el => {
    const lineId = el.getAttribute('data-line-id');
    if (lineId) attachTouchDragSupport(el, lineId);
  });

  refreshIcons();
}

// Variables globales para Drag & Drop y Touch
let activeDraggedLineId = null;
let touchDraggedLineId = null;

function onProductDragStart(e, lineId) {
  activeDraggedLineId = lineId;
  e.dataTransfer.setData('text/plain', lineId);
  e.currentTarget.classList.add('opacity-40', 'scale-95');
}

function onProductDragEnd(e) {
  activeDraggedLineId = null;
  e.currentTarget.classList.remove('opacity-40', 'scale-95');
}

// Soporte Touch completo (Dedos en Colectoras / Smartphones / Tablets)
function attachTouchDragSupport(el, lineId) {
  el.addEventListener('touchstart', (e) => {
    touchDraggedLineId = lineId;
    el.classList.add('opacity-50', 'ring-2', 'ring-purple-400');
    if (navigator.vibrate) navigator.vibrate(15);
  }, { passive: true });

  el.addEventListener('touchmove', (e) => {
    if (!touchDraggedLineId) return;
    const touch = e.touches[0];
    const target = document.elementFromPoint(touch.clientX, touch.clientY);
    const dropzone = target ? target.closest('.disp-hu-card, .disp-new-hu-dropzone') : null;

    document.querySelectorAll('.disp-hu-card, .disp-new-hu-dropzone').forEach(c => {
      c.classList.remove('border-purple-600', 'bg-purple-100', 'ring-2', 'ring-purple-400');
    });
    if (dropzone) {
      dropzone.classList.add('border-purple-600', 'bg-purple-100', 'ring-2', 'ring-purple-400');
    }
  }, { passive: true });

  el.addEventListener('touchend', async (e) => {
    el.classList.remove('opacity-50', 'ring-2', 'ring-purple-400');
    const touch = e.changedTouches[0];
    const target = document.elementFromPoint(touch.clientX, touch.clientY);
    const dropzone = target ? target.closest('.disp-hu-card, .disp-new-hu-dropzone') : null;

    document.querySelectorAll('.disp-hu-card, .disp-new-hu-dropzone').forEach(c => {
      c.classList.remove('border-purple-600', 'bg-purple-100', 'ring-2', 'ring-purple-400');
    });

    if (dropzone && touchDraggedLineId) {
      if (navigator.vibrate) navigator.vibrate(25);
      const isNewHuZone = dropzone.classList.contains('disp-new-hu-dropzone');
      const targetHuId = dropzone.getAttribute('data-hu-id');

      if (isNewHuZone) {
        await createAndMoveItem(touchDraggedLineId);
      } else if (targetHuId) {
        await moveItemToHu(touchDraggedLineId, targetHuId);
      }
    }
    touchDraggedLineId = null;
  });
}

// Selector Touch Rápido (Bottom Sheet / Modal para tocar sin arrastrar)
let currentTouchPickerData = null;

function openTouchMovePicker(lineId, sku, description, currentHuId) {
  if (!currentDispatchData) return;
  const targetHus = (currentDispatchData.handlingUnits || []).filter(h => h.id !== currentHuId && h.status !== 'DAMAGED');
  const totalBultos = (currentDispatchData.handlingUnits || []).filter(h => h.status !== 'DAMAGED').length;

  const titleEl = document.getElementById('touchPickerItemTitle');
  if (titleEl) titleEl.innerText = `${sku} - ${description}`;

  const listEl = document.getElementById('touchPickerOptionsList');
  if (!listEl) return;

  let optionsHtml = '';
  targetHus.forEach(h => {
    optionsHtml += `
      <button type="button" 
              onclick="executeTouchMoveItem('${lineId}', '${h.id}', 'Bulto #${h.sequence_number}')" 
              class="w-full p-3 bg-slate-50 hover:bg-purple-50 active:bg-purple-100 border-2 border-slate-200 hover:border-purple-500 rounded-xl text-left transition flex items-center justify-between shadow-2xs group">
        <div class="flex items-center gap-2.5 min-w-0">
          <span class="px-2 py-1 bg-purple-900 text-white rounded-md font-black text-[11px] flex-shrink-0">BULTO ${h.sequence_number}/${totalBultos}</span>
          <div class="min-w-0">
            <div class="font-mono font-bold text-xs text-slate-800 truncate">${h.hu_code}</div>
            <div class="text-[10px] text-slate-500 font-medium">Mover a esta Unidad de Carga</div>
          </div>
        </div>
        <span class="text-xs font-black text-purple-700 flex-shrink-0 group-hover:translate-x-0.5 transition-transform">Mover aquí →</span>
      </button>
    `;
  });

  // Opción destacada para CREAR NUEVA UC AUTOMÁTICA
  optionsHtml += `
    <button type="button" 
            onclick="executeTouchCreateAndMove('${lineId}')" 
            class="w-full p-3 bg-gradient-to-r from-purple-700 to-indigo-700 hover:from-purple-800 hover:to-indigo-800 text-white rounded-xl text-left transition flex items-center justify-between shadow-sm">
      <div class="flex items-center gap-2.5 min-w-0">
        <div class="p-1 bg-white/20 rounded-lg flex-shrink-0">
          <i data-lucide="plus-circle" class="w-4 h-4 text-amber-300"></i>
        </div>
        <div>
          <div class="font-black text-xs text-white">➕ Crear Nueva UC Automática</div>
          <div class="text-[10px] text-purple-200">Abre un nuevo bulto y traslada este producto</div>
        </div>
      </div>
      <span class="text-[11px] font-black bg-amber-400 text-slate-950 px-2 py-0.5 rounded shadow-2xs flex-shrink-0">Nuevo Bulto</span>
    </button>
  `;

  listEl.innerHTML = optionsHtml;
  openModal('modalTouchMovePicker');
  refreshIcons();
}

async function executeTouchMoveItem(lineId, targetHuId, huLabel) {
  closeModal('modalTouchMovePicker');
  await moveItemToHu(lineId, targetHuId);
}

async function executeTouchCreateAndMove(lineId) {
  closeModal('modalTouchMovePicker');
  await createAndMoveItem(lineId);
}

// Acción: Mover ítem a una UC existente
async function moveItemToHu(lineId, targetHuId) {
  if (!currentDispatchOrderId) return;
  const token = getAuthToken();
  try {
    const res = await fetch(`/api/orders/${currentDispatchOrderId}/dispatch/repack`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`
      },
      body: JSON.stringify({
        action: 'MOVE_ITEM',
        lineId,
        targetHuId
      })
    });
    if (res.ok) {
      showQuickNotificationToast(`📦 Producto trasladado de Unidad de Carga con éxito.`);
      openDispatchControlModal(currentDispatchOrderId);
    } else {
      const err = await res.json();
      alert(err.error || 'Error al mover producto.');
    }
  } catch (e) {
    alert('Error al mover ítem.');
  }
}

// Acción: Crear nueva UC automática y mover el ítem en 1 solo paso
async function createAndMoveItem(lineId) {
  if (!currentDispatchOrderId) return;
  const token = getAuthToken();
  try {
    const res = await fetch(`/api/orders/${currentDispatchOrderId}/dispatch/repack`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`
      },
      body: JSON.stringify({
        action: 'CREATE_AND_MOVE',
        lineId
      })
    });
    if (res.ok) {
      showQuickNotificationToast(`📦 ¡Nueva Unidad de Carga creada y producto trasladado!`);
      openDispatchControlModal(currentDispatchOrderId);
    } else {
      const err = await res.json();
      alert(err.error || 'Error al crear y mover.');
    }
  } catch (e) {
    alert('Error al crear nueva UC.');
  }
}

// Acción: Unificar Toda la Carga en 1 solo bulto
async function unifyAllCargo() {
  if (!currentDispatchOrderId) return;
  if (!confirm(`🔗 ¿Deseas UNIFICAR toda la carga del pedido en 1 solo bulto?\n\nTodos los productos se consolidarán en el Bulto #1 y se eliminarán los bultos vacíos adicionales.`)) {
    return;
  }
  const token = getAuthToken();
  try {
    const res = await fetch(`/api/orders/${currentDispatchOrderId}/dispatch/repack`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`
      },
      body: JSON.stringify({ action: 'UNIFY_ALL' })
    });
    if (res.ok) {
      showQuickNotificationToast(`🔗 ¡Carga unificada exitosamente en 1 Bulto!`);
      openDispatchControlModal(currentDispatchOrderId);
    } else {
      const err = await res.json();
      alert(err.error || 'Error al unificar carga.');
    }
  } catch (e) {
    alert('Error al unificar carga.');
  }
}

// Acción: Eliminar Bulto Vacío
async function deleteEmptyHu(huId) {
  if (!currentDispatchOrderId) return;
  const token = getAuthToken();
  try {
    const res = await fetch(`/api/orders/${currentDispatchOrderId}/dispatch/repack`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`
      },
      body: JSON.stringify({ action: 'DELETE_EMPTY_HU', targetHuId: huId })
    });
    if (res.ok) {
      showQuickNotificationToast(`🗑️ Bulto vacío eliminado.`);
      openDispatchControlModal(currentDispatchOrderId);
    } else {
      const err = await res.json();
      alert(err.error || 'Error al eliminar bulto.');
    }
  } catch (e) {
    alert('Error al eliminar bulto.');
  }
}

async function markHuAsDamaged(huId, huCode) {
  if (!confirm(`⚠️ ¿Confirmas marcar la Unidad de Carga ${huCode} como DAÑADA?\n\nEl sistema creará automáticamente un nuevo bulto de reemplazo con nuevo rótulo y reacomodará los productos en la nueva caja.`)) {
    return;
  }

  const token = getAuthToken();
  try {
    const res = await fetch(`/api/orders/${currentDispatchOrderId}/dispatch/repack`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`
      },
      body: JSON.stringify({
        action: 'MARK_DAMAGED',
        damagedHuId: huId
      })
    });
    if (res.ok) {
      showQuickNotificationToast(`📦 Reembalaje realizado: Caja dada de baja y reemplazada por nuevo bulto.`);
      openDispatchControlModal(currentDispatchOrderId);
    }
  } catch (e) {
    alert('Error al procesar reembalaje.');
  }
}

async function submitDispatchConfirmation() {
  if (!currentDispatchOrderId) return;
  const carrierName = document.getElementById('dispCarrierInput').value.trim();
  const driverName = document.getElementById('dispDriverInput').value.trim();
  const vehiclePlate = document.getElementById('dispPlateInput').value.trim();
  const notes = document.getElementById('dispNotesInput').value.trim();

  const token = getAuthToken();
  try {
    const res = await fetch(`/api/orders/${currentDispatchOrderId}/dispatch/confirm`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`
      },
      body: JSON.stringify({
        carrierName,
        driverName,
        vehiclePlate,
        notes
      })
    });

    const data = await res.json();
    if (!res.ok) {
      alert(data.error || 'Error al confirmar despacho.');
      return;
    }

    closeModal('modalDispatchControl');
    showRemitoViewer(data.remito);
    loadOperativeTerminal(true);
    if (currentUser.role === 'CENTRAL') {
      loadTenantOrders(true);
      loadCollaborators(true);
    }
  } catch (e) {
    alert('Error al confirmar despacho.');
  }
}

function showRemitoViewer(remito) {
  const printArea = document.getElementById('remitoPrintArea');
  if (!printArea || !remito) return;

  currentViewingRemito = remito;
  window.__lastViewingRemito = remito;
  window.currentViewingRemito = remito;
  if (remito.work_order_id) {
    currentDispatchOrderId = remito.work_order_id;
  }
  const modalEl = document.getElementById('modalRemitoViewer');
  if (modalEl) {
    try { modalEl.dataset.remito = JSON.stringify(remito); } catch (e) {}
  }

  // Garantizar que siempre haya al menos una Unidad de Carga para visualización e impresión de rótulos
  if (!Array.isArray(remito.handlingUnits) || remito.handlingUnits.length === 0) {
    const totalPks = Number(remito.packages_count) || 1;
    const orderTag = remito.orderNumber || remito.order_number || remito.remito_number || 'EXP';
    remito.handlingUnits = Array.from({ length: totalPks }, (_, i) => ({
      id: `HU-AUTO-${i + 1}`,
      hu_code: `UC-${orderTag}-${String(i + 1).padStart(2, '0')}`,
      sequence_number: i + 1,
      status: 'OPEN',
      items: []
    }));
  }

  const hus = remito.handlingUnits || [];
  let husTableHtml = '';

  let totalUnits = 0;
  const totalBultos = remito.packages_count || hus.length || 1;

  hus.forEach(hu => {
    const items = hu.items || [];
    const itemsStr = items.map(it => {
      totalUnits += Number(it.qty || it.confirmed_qty || 0);
      return `<div class="py-0.5"><strong class="font-bold text-slate-900">${it.sku}</strong> - ${it.description} <span class="inline-block bg-slate-100 text-slate-800 px-1.5 py-0.5 rounded font-black text-[11px]">(x${it.qty || it.confirmed_qty})</span></div>`;
    }).join('') || '<span class="italic text-slate-400">Sin detalle</span>';

    const qrSvg = (typeof window.generateQrSvg === 'function')
      ? window.generateQrSvg(hu.hu_code, 65)
      : `<div class="p-1 border font-mono text-[9px]">${hu.hu_code}</div>`;

    husTableHtml += `
      <tr class="border-b border-slate-200">
        <td class="p-2.5 text-center align-middle w-24">
          <span class="inline-block bg-purple-900 text-white font-black text-xs px-2.5 py-1 rounded-md shadow-2xs">
            BULTO ${hu.sequence_number}/${totalBultos}
          </span>
        </td>
        <td class="p-2.5 align-middle">
          <div class="flex items-center gap-3">
            <div class="border border-slate-200 rounded p-1 bg-white shadow-2xs flex-shrink-0">
              ${qrSvg}
            </div>
            <div>
              <div class="text-[9px] text-slate-400 uppercase font-black tracking-wide">Código QR Unidad de Carga</div>
              <div class="font-mono font-black text-sm text-slate-900">${hu.hu_code}</div>
              <div class="text-[10px] text-slate-500 font-medium">Escaneable en Muelle / Recepción</div>
            </div>
          </div>
        </td>
        <td class="p-2.5 align-middle">${itemsStr}</td>
        <td class="p-2.5 text-center align-middle">
          <span class="inline-block bg-emerald-50 text-emerald-800 border border-emerald-200 text-[10px] font-black px-2 py-0.5 rounded">
            ✓ CONFORME
          </span>
        </td>
      </tr>
    `;
  });

  const formattedDate = new Date().toLocaleString('es-AR', {
    day: '2-digit', month: '2-digit', year: 'numeric',
    hour: '2-digit', minute: '2-digit'
  });

  printArea.innerHTML = `
    <!-- Cabecera Oficial del Remito -->
    <div class="flex items-start justify-between border-b-2 border-slate-900 pb-4">
      <div>
        <div class="text-xl font-black text-slate-900 uppercase tracking-tight">${remito.businessName || 'LOGGAME LOGÍSTICA'}</div>
        <div class="text-[11px] text-slate-600 font-semibold">Centro de Distribución & Muelle Central de Expedición</div>
        <div class="text-[10px] text-slate-500">Documento Oficial de Entrega y Custodia de Carga</div>
      </div>
      <div class="text-right">
        <div class="inline-block bg-slate-900 text-white font-mono font-black text-sm px-3 py-1 rounded">
          REMITO Nº: ${remito.remito_number}
        </div>
        <div class="text-[11px] text-slate-600 font-bold mt-1">Fecha de Emisión: ${formattedDate}</div>
        <div class="text-[11px] text-blue-700 font-bold">Orden Asociada: #${remito.orderNumber || remito.order_number}</div>
      </div>
    </div>

    <!-- Datos del Transporte y Destino -->
    <div class="grid grid-cols-2 gap-4 p-3.5 bg-slate-50 rounded-xl border border-slate-200 text-xs">
      <div>
        <div class="text-[10px] font-black uppercase text-slate-400">Datos de Expedición</div>
        <div class="font-bold text-slate-800">Transporte / Expreso: <span class="font-normal">${remito.carrier_name || 'Transporte Propio'}</span></div>
        <div class="font-bold text-slate-800">Chofer: <span class="font-normal">${remito.driver_name || 'N/A'}</span></div>
        <div class="font-bold text-slate-800">Patente / Dominio: <span class="font-normal uppercase font-mono">${remito.vehicle_plate || 'N/A'}</span></div>
      </div>
      <div>
        <div class="text-[10px] font-black uppercase text-slate-400">Control y Despacho</div>
        <div class="font-bold text-slate-800">Controlador Responsable: <span class="font-normal">${remito.dispatchedByName || remito.dispatched_by_user_name || 'Controlador de Despacho'}</span></div>
        <div class="font-bold text-slate-800">Total Bultos / UCs: <span class="font-black text-purple-700">${remito.packages_count} bultos</span></div>
        <div class="font-bold text-slate-800">Observaciones: <span class="font-normal italic">${remito.notes || 'Sin observaciones'}</span></div>
      </div>
    </div>

    <!-- Detalle de Unidades de Carga (Bultos y Rótulos con QR) -->
    <div class="space-y-1.5">
      <div class="text-[11px] font-black uppercase tracking-wider text-slate-800">Detalle de Unidades de Carga (Rótulos Validados)</div>
      <table class="w-full text-left text-xs border border-slate-200 rounded-lg overflow-hidden">
        <thead class="bg-slate-100 text-[10px] uppercase font-black text-slate-600 border-b">
          <tr>
            <th class="p-2 text-center">Bulto</th>
            <th class="p-2">Rótulo UC (Código Escaneable & QR)</th>
            <th class="p-2">Mercadería Contenida</th>
            <th class="p-2 text-center">Estado</th>
          </tr>
        </thead>
        <tbody>
          ${husTableHtml}
        </tbody>
      </table>
    </div>

    <!-- Firmas y Recepción Conforme -->
    <div class="grid grid-cols-2 gap-8 pt-8 border-t border-slate-300 text-center">
      <div class="space-y-1">
        <div class="border-b border-slate-400 pb-12 font-mono text-[10px] text-slate-400">FIRMA Y SELLO DESPACHO</div>
        <div class="font-bold text-slate-900">${remito.dispatchedByName || remito.dispatched_by_user_name || 'Control de Muelle'}</div>
        <div class="text-[10px] text-slate-500">Responsable Expedición LogGame</div>
      </div>
      <div class="space-y-1">
        <div class="border-b border-slate-400 pb-12 font-mono text-[10px] text-slate-400">FIRMA Y ACLARACIÓN RECEPTOR</div>
        <div class="font-bold text-slate-900">${remito.driver_name || 'Transportista / Cliente'}</div>
        <div class="text-[10px] text-slate-500">Recibí conforme en muelle de carga</div>
      </div>
    </div>
  `;

  openModal('modalRemitoViewer');
  refreshIcons();
}

function printRemitoDigital() {
  window.print();
}

// =========================================================================
// RÓTULOS DE PALLET Y BULTOS CON QR ESCANEABLE
// =========================================================================
let currentLabelsData = null;
let currentViewingRemito = null;

function printLabelsFromRemito() {
  let remito = currentViewingRemito || window.__lastViewingRemito || window.currentViewingRemito;
  if (!remito) {
    const modalEl = document.getElementById('modalRemitoViewer');
    if (modalEl && modalEl.dataset && modalEl.dataset.remito) {
      try { remito = JSON.parse(modalEl.dataset.remito); } catch (e) {}
    }
  }

  if (remito) {
    const orderId = remito.work_order_id || remito.order_id || remito.id || remito.order_number || remito.orderNumber;
    showOrderPackageLabels(orderId);
  } else if (currentDispatchOrderId) {
    showOrderPackageLabels(currentDispatchOrderId);
  } else if (activeWorkOrder) {
    showOrderPackageLabels(activeWorkOrder.id);
  } else {
    // Fallback inteligente: extraer datos de la orden directamente del DOM impreso del remito
    const printArea = document.getElementById('remitoPrintArea');
    const orderMatch = printArea ? printArea.innerText.match(/Orden Asociada:\s*#?([^\n\r]+)/i) : null;
    const rtoMatch = printArea ? printArea.innerText.match(/REMITO Nº:\s*([^\n\r]+)/i) : null;
    if (orderMatch || rtoMatch) {
      const orderTag = (orderMatch ? orderMatch[1].trim() : (rtoMatch ? rtoMatch[1].trim() : 'ORD-AUTO'));
      currentLabelsData = {
        order: {
          id: orderTag,
          order_number: orderTag,
          target_location: 'Muelle Central de Expedición'
        },
        activeHus: [{
          id: 'HU-1',
          hu_code: `UC-${orderTag}-01`,
          sequence_number: 1,
          status: 'OPEN',
          items: []
        }],
        filterHuId: null
      };
      renderPackageLabels();
      openModal('modalPackageLabels');
      refreshIcons();
      return;
    }
    alert('No se identificó la orden para generar rótulos.');
  }
}

async function showOrderPackageLabels(orderId, filterHuId = null) {
  let remito = currentViewingRemito || window.__lastViewingRemito || window.currentViewingRemito;
  if (!remito) {
    const modalEl = document.getElementById('modalRemitoViewer');
    if (modalEl && modalEl.dataset && modalEl.dataset.remito) {
      try { remito = JSON.parse(modalEl.dataset.remito); } catch (e) {}
    }
  }

  const targetId = orderId 
    || (remito && (remito.work_order_id || remito.order_id || remito.id || remito.order_number || remito.orderNumber))
    || currentDispatchOrderId 
    || (currentDispatchData && currentDispatchData.order && currentDispatchData.order.id)
    || (activeWorkOrder ? activeWorkOrder.id : null);

  // Optimización instantánea: Si ya tenemos el remito en pantalla con sus UCs y productos
  if (remito && Array.isArray(remito.handlingUnits) && remito.handlingUnits.length > 0) {
    const order = {
      id: remito.work_order_id || remito.order_id || remito.id || targetId || 'ORD-DIGITAL',
      order_number: remito.orderNumber || remito.order_number || (targetId ? String(targetId) : 'REMITO'),
      target_location: remito.order_destination || remito.carrier_name || 'Muelle Central de Expedición'
    };
    const activeHus = remito.handlingUnits.filter(h => h.status !== 'DAMAGED');
    if (activeHus.length > 0) {
      currentLabelsData = { order, activeHus, filterHuId };
      renderPackageLabels();
      openModal('modalPackageLabels');
      refreshIcons();
      return;
    }
  }

  if (!targetId) {
    alert('No se identificó la orden para generar rótulos.');
    return;
  }

  const token = getAuthToken();
  try {
    const [orderRes, husRes] = await Promise.all([
      fetch(`/api/orders/${targetId}`, { headers: { 'Authorization': `Bearer ${token}` } }),
      fetch(`/api/orders/${targetId}/handling-units`, { headers: { 'Authorization': `Bearer ${token}` } })
    ]);

    if (!orderRes.ok || !husRes.ok) {
      alert('Error cargando información para los rótulos.');
      return;
    }

    const order = await orderRes.json();
    const husData = await husRes.json();
    const activeHus = (husData.handlingUnits || []).filter(h => h.status !== 'DAMAGED');

    if (activeHus.length === 0) {
      alert('Esta orden aún no tiene Unidades de Carga / Bultos registrados.');
      return;
    }

    currentLabelsData = { order, activeHus, filterHuId };
    renderPackageLabels();
    openModal('modalPackageLabels');
    refreshIcons();
  } catch (err) {
    console.error('Error al generar rótulos:', err);
    alert('Error al generar rótulos de pallet/bulto: ' + (err.message || err));
  }
}

function renderPackageLabels() {
  if (!currentLabelsData) return;
  const { order, activeHus, filterHuId } = currentLabelsData;
  const totalBultos = activeHus.length;

  const subheader = document.getElementById('labelsSubheaderText');
  if (subheader) {
    subheader.innerText = `Orden #${order.order_number} • Total: ${totalBultos} Bulto(s) declarado(s) • Destino: ${order.target_location || 'Muelle Central'}`;
  }

  const pillsContainer = document.getElementById('labelsFilterPills');
  if (pillsContainer) {
    let pillsHtml = `
      <button type="button" onclick="filterLabelsView(null)" class="px-2.5 py-1 rounded-lg text-xs font-bold transition ${filterHuId === null ? 'bg-slate-900 text-white' : 'bg-white text-slate-700 border hover:bg-slate-100'}">
        Todos (${totalBultos})
      </button>
    `;
    activeHus.forEach(h => {
      const isSelected = filterHuId === h.id;
      pillsHtml += `
        <button type="button" onclick="filterLabelsView('${h.id}')" class="px-2.5 py-1 rounded-lg text-xs font-bold transition ${isSelected ? 'bg-purple-900 text-white' : 'bg-white text-purple-900 border border-purple-200 hover:bg-purple-50'}">
          Bulto ${h.sequence_number}/${totalBultos}
        </button>
      `;
    });
    pillsContainer.innerHTML = pillsHtml;
  }

  const printArea = document.getElementById('labelsPrintArea');
  if (!printArea) return;

  const husToRender = filterHuId 
    ? activeHus.filter(h => h.id === filterHuId)
    : activeHus;

  const nowFormatted = new Date().toLocaleString('es-AR', {
    day: '2-digit', month: '2-digit', year: 'numeric',
    hour: '2-digit', minute: '2-digit'
  });

  printArea.innerHTML = husToRender.map(hu => {
    const items = hu.items || [];
    let itemsRows = '';
    let totalPieces = 0;

    if (items.length === 0) {
      itemsRows = `
        <tr>
          <td colspan="3" class="p-2 text-center text-slate-400 italic">Sin mercadería asignada</td>
        </tr>
      `;
    } else {
      itemsRows = items.map(it => {
        const qty = Number(it.confirmed_qty || it.qty || it.expected_qty || 0);
        totalPieces += qty;
        return `
          <tr class="border-b border-slate-200">
            <td class="p-2 font-mono font-bold text-slate-900">${it.sku}</td>
            <td class="p-2 text-slate-700">${it.description}</td>
            <td class="p-2 text-center font-black text-slate-900">${qty} UN</td>
          </tr>
        `;
      }).join('');
    }

    const qrSvg = (typeof window.generateQrSvg === 'function')
      ? window.generateQrSvg(hu.hu_code, 150)
      : `<div class="p-4 font-mono font-bold text-center">${hu.hu_code}</div>`;

    return `
      <div class="package-label-card border-3 border-slate-900 rounded-2xl p-5 sm:p-6 bg-white text-slate-900 shadow-md space-y-4 max-w-xl mx-auto">
        <!-- Encabezado de Rótulo -->
        <div class="flex items-start justify-between border-b-2 border-slate-900 pb-3">
          <div>
            <div class="text-sm font-black uppercase tracking-wider text-slate-900">LOGGAME LOGÍSTICA • CD CENTRAL</div>
            <div class="text-[10px] text-slate-600 font-bold">RÓTULO OFICIAL DE IDENTIFICACIÓN DE PALLET / BULTO</div>
          </div>
          <div class="text-right">
            <span class="text-xs font-mono font-black bg-slate-100 border border-slate-300 px-2.5 py-1 rounded">
              PEDIDO #${order.order_number}
            </span>
          </div>
        </div>

        <!-- Cartel Gigante Identificador de Bulto: BULTO 1/2, BULTO 2/2 -->
        <div class="bg-slate-900 text-white rounded-xl p-3.5 flex items-center justify-between shadow-inner">
          <div>
            <div class="text-[10px] uppercase font-black tracking-widest text-amber-400">Identificación de Carga</div>
            <div class="text-2xl sm:text-3xl font-black tracking-wider">
              BULTO ${hu.sequence_number} / ${totalBultos}
            </div>
          </div>
          <div class="text-right">
            <div class="text-[10px] uppercase font-bold text-slate-300">Destino / Muelle</div>
            <div class="text-sm font-black text-white uppercase">${order.target_location || 'MUELLE CENTRAL DE EXPEDICIÓN'}</div>
          </div>
        </div>

        <!-- Código QR Escaneable y Detalle de Unidad de Carga -->
        <div class="grid grid-cols-1 sm:grid-cols-12 gap-4 items-center bg-slate-50 p-4 rounded-xl border border-slate-200">
          <div class="sm:col-span-5 flex flex-col items-center justify-center p-2 bg-white border-2 border-slate-900 rounded-xl shadow-xs">
            ${qrSvg}
            <div class="font-mono font-black text-xs tracking-wider text-slate-900 mt-1.5 text-center">${hu.hu_code}</div>
            <div class="text-[9px] text-slate-500 font-bold uppercase tracking-tight">QR Escaneable Colectora</div>
          </div>
          <div class="sm:col-span-7 space-y-1.5 text-xs">
            <div>
              <span class="text-[10px] font-black uppercase text-slate-500 block">Código Unidad de Carga (UC):</span>
              <span class="font-mono font-black text-base text-purple-900 select-all">${hu.hu_code}</span>
            </div>
            <div class="grid grid-cols-2 gap-2 pt-1">
              <div>
                <span class="text-[10px] font-bold text-slate-500 block">Fecha y Hora:</span>
                <span class="font-bold text-slate-800">${nowFormatted}</span>
              </div>
              <div>
                <span class="text-[10px] font-bold text-slate-500 block">Total en Bulto:</span>
                <span class="font-black text-emerald-700">${totalPieces} UN</span>
              </div>
            </div>
            <div class="pt-1 text-[11px] text-slate-600 bg-white p-2 rounded border border-slate-200">
              <span class="font-bold text-slate-800">Nota de Expedición:</span> 
              <span>Verificar código UC con colectora antes de cargar al camión.</span>
            </div>
          </div>
        </div>

        <!-- Detalle de Productos Contenidos en este Bulto Específico -->
        <div class="space-y-1">
          <div class="flex items-center justify-between text-[11px] font-black uppercase text-slate-800">
            <span>Mercadería Contenida en Bulto ${hu.sequence_number}/${totalBultos}</span>
            <span class="text-purple-700 font-bold">${items.length} SKU(s)</span>
          </div>
          <table class="w-full text-left text-xs border border-slate-300 rounded-lg overflow-hidden">
            <thead class="bg-slate-100 text-[10px] uppercase font-black text-slate-700 border-b border-slate-300">
              <tr>
                <th class="p-2">SKU</th>
                <th class="p-2">Descripción del Producto</th>
                <th class="p-2 text-center w-20">Cantidad</th>
              </tr>
            </thead>
            <tbody>
              ${itemsRows}
            </tbody>
          </table>
        </div>

        <!-- Pie de Rótulo / Validación de Seguridad -->
        <div class="pt-2 border-t border-slate-300 flex items-center justify-between text-[10px] text-slate-500 font-mono">
          <div>SEGURIDAD: UC-VERIFIED-${hu.sequence_number}-${order.order_number}</div>
          <div class="font-bold uppercase text-slate-700">LOGGAME LOGÍSTICA DIGITAL</div>
        </div>
      </div>
    `;
  }).join('');

  refreshIcons();
}

function filterLabelsView(huId) {
  if (!currentLabelsData) return;
  currentLabelsData.filterHuId = huId;
  renderPackageLabels();
}

function printPackageLabels() {
  window.print();
}

function showCurrentHuLabel() {
  if (!activeWorkOrder) {
    alert('No hay orden activa de picking');
    return;
  }
  showOrderPackageLabels(activeWorkOrder.id, currentActiveHu ? currentActiveHu.id : null);
}

async function viewOrderRemito(orderId) {
  currentDispatchOrderId = orderId;
  const token = getAuthToken();
  try {
    const res = await fetch(`/api/orders/${orderId}/dispatch/remito`, {
      headers: { 'Authorization': `Bearer ${token}` }
    });
    if (!res.ok) {
      alert('Esta orden aún no cuenta con remito digital emitido.');
      return;
    }
    const remito = await res.json();
    showRemitoViewer(remito);
  } catch (e) {
    alert('Error obteniendo remito.');
  }
}

// 6.1 Confirmación de Autoelevador (Paso OUT y Paso IN)
async function confirmForkliftStep(step) {
  const line = activeWorkOrder.lines[currentLineIndex];
  const token = getAuthToken();
  const scanned = document.getElementById('opScannedLocationInput').value.trim();

  try {
    const payload = {
      step,
      scannedLocation: step === 'OUT' ? scanned : null,
      scannedTargetLocation: step === 'IN' ? scanned : null
    };

    const res = await fetch(`/api/orders/lines/${line.id}/confirm`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`
      },
      body: JSON.stringify(payload)
    });

    const data = await res.json();
    if (!res.ok) {
      alert(data.error || 'Error al validar escaneo de autoelevador');
      return;
    }

    if (step === 'OUT') {
      alert('✅ Retiro (OUT) confirmado con éxito. Ahora traslade el pallet a la ubicación de destino.');
    } else {
      alert('🎉 ¡Entrega (IN) confirmada! Pallet ubicado con éxito.');
    }

    startExecutingOrder(activeWorkOrder.id);
  } catch (err) {
    alert('Error al confirmar paso del autoelevador.');
  }
}

// 6.2 Confirmación Estándar de Picking / Inventario (Con Soporte 100% Offline)
function confirmLineLocally(line, confirmedQty, scannedLocation, packagesCount) {
  // 1. Marcar línea completa en memoria
  line.status = 'COMPLETED';
  line.confirmed_qty = Number(confirmedQty);
  line.scanned_location = scannedLocation;
  if (currentActiveHu) {
    line.hu_code = currentActiveHu.hu_code;
    line.handling_unit_id = currentActiveHu.id;
  }

  // 2. Encolar acción para sincronización automática al recuperar señal
  enqueueOfflineAction({
    type: 'CONFIRM_LINE',
    orderId: activeWorkOrder.id,
    lineId: line.id,
    payload: {
      confirmedQty: Number(confirmedQty),
      scannedLocation,
      packagesCount: Number(packagesCount || 0)
    },
    timestamp: Date.now()
  });

  // 3. Persistir estado del pedido en LocalStorage
  saveActiveOrderOfflineState();

  // 4. Notificación visual instantánea
  showQuickNotificationToast(`📶 Pick Guardado Offline • ${line.sku} (x${confirmedQty})`);

  // 5. Avanzar a la siguiente línea pendiente
  const nextPendingIdx = activeWorkOrder.lines.findIndex((l, i) => i > currentLineIndex && (l.status === 'PENDING' || l.status === 'IN_TRANSIT'));
  if (nextPendingIdx !== -1) {
    currentLineIndex = nextPendingIdx;
    renderActiveLine();
    focusScanLocationInput();
  } else {
    const anyPendingIdx = activeWorkOrder.lines.findIndex((l) => l.status === 'PENDING' || l.status === 'IN_TRANSIT');
    if (anyPendingIdx !== -1) {
      currentLineIndex = anyPendingIdx;
      renderActiveLine();
      focusScanLocationInput();
    } else {
      // ¡Todas las líneas recolectadas offline! Solicitar ubicación de entrega
      promptDropoffLocation();
    }
  }
}

async function confirmCurrentLine() {
  const line = activeWorkOrder.lines[currentLineIndex];
  const token = getAuthToken();
  const confirmedQty = Number(document.getElementById('opConfirmedQtyInput').value);
  const scannedLocation = document.getElementById('opScannedLocationInput').value.trim();
  const packagesCount = document.getElementById('opPackagesInput').value;

  // Si en PICKING el operario confirma menos de la cantidad solicitada
  if (activeWorkOrder.task_type === 'PICKING' && confirmedQty < Number(line.expected_qty)) {
    const missing = Number(line.expected_qty) - confirmedQty;
    if (!confirm(`⚠️ Estás confirmando ${confirmedQty} UN de las ${line.expected_qty} UN solicitadas (Faltan ${missing} UN).\n\n¿Deseas confirmar esta cantidad y disparar el aviso al Jefe de Operaciones para su reposición o auditoría?`)) {
      return;
    }
  }

  // Si no hay señal o está en modo offline simulado:
  if (isDeviceOffline()) {
    confirmLineLocally(line, confirmedQty, scannedLocation, packagesCount);
    return;
  }

  try {
    const res = await fetch(`/api/orders/lines/${line.id}/confirm`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`
      },
      body: JSON.stringify({
        confirmedQty: Number(confirmedQty),
        scannedLocation,
        packagesCount: Number(packagesCount || 0)
      })
    });

    const data = await res.json();
    if (!res.ok) {
      alert(data.error || 'Error al confirmar línea');
      return;
    }

    if (data.gamification && typeof handleGamificationEventHook === 'function') {
      handleGamificationEventHook(data.gamification);
    }


    if (data.isAuditStockoutZero || data.isAuditStockOk || data.isAuditDifference) {
      alert(`🔍 ${data.message}`);
      activeWorkOrder = null;
    if (typeof resetTacticalHudToStandby === 'function') resetTacticalHudToStandby();
      loadOperativeTerminal();
      return;
    }

    if (data.shortageReported) {
      let alertMsg = `⚠️ Faltante de ${data.discrepancy} UN registrado.\nSe ha notificado al Jefe de Operaciones para definir la reposición en altura o mandar a inventariar.`;
      if (data.replenishmentOrder) {
        alertMsg += `\n📦 Tarea de Reposición pendiente: #${data.replenishmentOrder.order_number}`;
      }
      alert(alertMsg);
    }

    startExecutingOrder(activeWorkOrder.id);
  } catch (err) {
    console.warn('Corte de señal al confirmar línea, guardando localmente...', err);
    confirmLineLocally(line, confirmedQty, scannedLocation, packagesCount);
  }
}

// 6.3 Reportar Faltante con Disparo Automático (Reposición y/o Inventario)
async function reportShortageModal() {
  const line = activeWorkOrder.lines[currentLineIndex];
  const actual = prompt(`¿Cuántas unidades encontraste de las ${line.expected_qty} solicitadas?`, '0');
  if (actual === null) return;

  const token = getAuthToken();
  try {
    const res = await fetch(`/api/orders/lines/${line.id}/shortage`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`
      },
      body: JSON.stringify({
        actualQtyFound: Number(actual),
        notes: 'Faltante reportado por el operario en depósito'
      })
    });

    const data = await res.json();
    if (data.gamification && typeof handleGamificationEventHook === 'function') {
      handleGamificationEventHook(data.gamification);
    }

    if (data.isAuditStockoutZero || data.isAuditStockOk || data.isAuditDifference) {
      alert(`🔍 ${data.message}`);
      activeWorkOrder = null;
    if (typeof resetTacticalHudToStandby === 'function') resetTacticalHudToStandby();
      loadOperativeTerminal();
      return;
    }

    let msg = `⚠️ Faltante de ${data.missingQty} UN registrado.\n`;

    if (data.replenishmentOrder) {
      msg += `📦 Reposición creada para Autoelevador: #${data.replenishmentOrder.order_number}\n`;
    }
    if (data.inventoryOrder) {
      msg += `🔍 Auditoría creada para Líder de Inventario: #${data.inventoryOrder.order_number}\n`;
    }

    alert(msg);
    startExecutingOrder(activeWorkOrder.id);
  } catch (err) {
    alert('Error al reportar faltante.');
  }
}

// 6.4 Solicitud de Ubicación de Dejada al Finalizar el Pedido
function promptDropoffLocation() {
  if (activeWorkOrder.task_type === 'PICKING') {
    const alertBox = document.getElementById('dropoffPreviousAlert');
    const input = document.getElementById('dropoffLocationInput');

    // Si la orden ya tenía un destino asignado por un pickeador anterior (consolidación de parcial)
    if (activeWorkOrder.target_location) {
      alertBox.classList.remove('hidden');
      document.getElementById('dropoffPredefinedLocText').innerText = activeWorkOrder.target_location;
      input.value = activeWorkOrder.target_location;
    } else {
      alertBox.classList.add('hidden');
      input.value = '';
    }

    document.getElementById('modalDropoffLocation').classList.remove('hidden');
    refreshIcons();
  } else {
    submitDropoffAndComplete();
  }
}

function completeOrderLocally(dropoffLocation) {
  stopOrderStopwatch();
  closeModal('modalDropoffLocation');

  enqueueOfflineAction({
    type: 'COMPLETE_ORDER',
    orderId: activeWorkOrder.id,
    payload: { dropoffLocation },
    timestamp: Date.now()
  });

  const orderNum = activeWorkOrder.order_number;
  activeWorkOrder.status = 'COMPLETED';
  activeWorkOrder.target_location = dropoffLocation || activeWorkOrder.target_location;
  saveActiveOrderOfflineState();

  alert(`🎉 ¡Pedido #${orderNum} Finalizado con Éxito (Modo Offline)!

La recolección y sus unidades de carga quedaron aseguradas en tu dispositivo.
Ubicación de entrega: ${dropoffLocation || 'Muelle / Pulmón'}

📶 En cuanto el dispositivo detecte señal de red, se transmitirá automáticamente al servidor central.`);

  document.getElementById('opActiveTaskContainer').classList.add('hidden');
  document.getElementById('opActiveOrderStrip')?.classList.add('hidden');
  const noTaskEl = document.getElementById('opNoTaskMessage');
  if (noTaskEl) {
    noTaskEl.classList.remove('hidden');
    noTaskEl.innerHTML = `
      <div class="space-y-3 py-4">
        <div class="w-14 h-14 bg-amber-100 text-amber-700 rounded-full flex items-center justify-center mx-auto text-2xl">📶</div>
        <h3 class="font-bold text-slate-800 text-base">Pedido #${orderNum} concluido sin señal</h3>
        <p class="text-xs text-slate-500 max-w-md mx-auto">
          Todo el picking y los bultos quedaron asegurados en memoria local. 
          Al detectar conexión a la red se sincronizará automáticamente con el servidor central.
        </p>
        <div class="pt-2">
          <button onclick="processOfflineQueue(true)" class="px-4 py-2 bg-amber-600 hover:bg-amber-700 text-white rounded-xl text-xs font-bold shadow-sm inline-flex items-center gap-1.5">
            <i data-lucide="refresh-cw" class="w-3.5 h-3.5"></i> Intentar Sincronizar Ahora
          </button>
        </div>
      </div>
    `;
  }
  refreshIcons();
  updateOfflineIndicatorUI();
}

async function submitDropoffAndComplete() {
  const token = getAuthToken();
  const dropoffLocation = document.getElementById('dropoffLocationInput')?.value.trim() || null;

  if (isDeviceOffline()) {
    completeOrderLocally(dropoffLocation);
    return;
  }

  try {
    const res = await fetch(`/api/orders/${activeWorkOrder.id}/complete`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`
      },
      body: JSON.stringify({ dropoffLocation })
    });

    const data = await res.json();
    if (data.gamification && typeof handleGamificationEventHook === 'function') {
      handleGamificationEventHook(data.gamification);
    }
    stopOrderStopwatch();
    closeModal('modalDropoffLocation');
    alert(`🎉 ¡Orden finalizada! Estado: ${data.finalStatus} (Duración: ${formatDuration(data.durationSeconds)})${dropoffLocation ? ` [Dejado en: ${dropoffLocation}]` : ''}`);
    clearActiveOrderOfflineState();
    activeWorkOrder = null;
    if (typeof resetTacticalHudToStandby === 'function') resetTacticalHudToStandby();
    loadOperativeTerminal();
  } catch (err) {
    console.warn('Corte de señal al cerrar orden, guardando en modo offline...', err);
    completeOrderLocally(dropoffLocation);
  }
}

function openModal(id) {
  const el = document.getElementById(id);
  if (el) {
    el.classList.remove('hidden');
    if (window.lucide && typeof window.lucide.createIcons === 'function') {
      window.lucide.createIcons();
    }
  }
}

function closeModal(id) {
  const el = document.getElementById(id);
  if (el) el.classList.add('hidden');
}

// 7. Carga Multilínea de Remitos & Control de Ingreso
let manualOrderLines = [];

function openRemitoScannerModal() {
  openNewOrderModal();
}

function openNewOrderModal() {
  const modal = document.getElementById('modalNewOrder');
  if (!modal) return;
  modal.classList.remove('hidden');

  // Valores iniciales
  const defaultNum = `RTO-${Date.now().toString().slice(-4)}`;
  document.getElementById('manualOrderNum').value = defaultNum;

  if (currentUser && currentUser.role === 'RECEIVING') {
    document.getElementById('manualTaskType').value = 'RECEIVING';
    document.getElementById('manualSourceLoc').value = 'MUELLE-IN-01';
  } else {
    document.getElementById('manualTaskType').value = 'RECEIVING';
  }

  // Cargar lista de proveedores en el selector
  loadSuppliersSelect();

  // Iniciar con 1 renglón si está vacío
  if (manualOrderLines.length === 0) {
    manualOrderLines = [{ sku: '', description: '', expectedQty: 1, sourceLocation: 'MUELLE-IN-01' }];
  }
  renderManualOrderLines();
  refreshIcons();
}

function renderManualOrderLines() {
  const tbody = document.getElementById('manualLinesTableBody');
  if (!tbody) return;
  tbody.innerHTML = '';

  if (manualOrderLines.length === 0) {
    tbody.innerHTML = `<tr><td colspan="5" class="p-4 text-center text-slate-400 text-xs">No hay renglones cargados. Haz clic en "+ Agregar Renglón" o sube una foto de remito.</td></tr>`;
  } else {
    manualOrderLines.forEach((line, idx) => {
      const tr = document.createElement('tr');
      tr.className = 'hover:bg-slate-50 transition';
      tr.innerHTML = `
        <td class="p-1.5">
          <input type="text" value="${line.supplierPartNumber || line.sku || ''}" oninput="onManualLineSkuInput(this, ${idx})" class="w-full border rounded px-2 py-1 text-xs font-mono font-bold uppercase" placeholder="Part Number / SKU">
        </td>
        <td class="p-1.5">
          <input type="text" id="lineDesc_${idx}" value="${line.description || ''}" oninput="manualOrderLines[${idx}].description = this.value" class="w-full border rounded px-2 py-1 text-xs" placeholder="Detalle / Artículo">
        </td>
        <td class="p-1.5 text-center">
          <input type="number" value="${line.expectedQty || 1}" min="1" oninput="manualOrderLines[${idx}].expectedQty = Number(this.value); updateManualLinesTotals();" class="w-16 border rounded px-1.5 py-1 text-xs text-center font-bold">
        </td>
        <td class="p-1.5">
          <input type="text" id="lineLoc_${idx}" value="${line.sourceLocation || document.getElementById('manualSourceLoc')?.value || 'MUELLE-IN-01'}" oninput="manualOrderLines[${idx}].sourceLocation = this.value.trim().toUpperCase()" class="w-full border rounded px-2 py-1 text-xs font-mono uppercase" placeholder="MUELLE-IN-01">
        </td>
        <td class="p-1.5 text-center">
          <button type="button" onclick="removeManualOrderLine(${idx})" class="text-slate-400 hover:text-red-600 p-1 rounded hover:bg-red-50 transition" title="Eliminar renglón">
            <i data-lucide="trash-2" class="w-3.5 h-3.5"></i>
          </button>
        </td>
      `;
      tbody.appendChild(tr);
    });
  }

  updateManualLinesTotals();
  refreshIcons();
}

function updateManualLinesTotals() {
  const badge = document.getElementById('manualLinesCountBadge');
  const summary = document.getElementById('manualLinesTotalSummary');
  const count = manualOrderLines.length;
  const totalUnits = manualOrderLines.reduce((acc, l) => acc + (Number(l.expectedQty) || 0), 0);

  if (badge) badge.innerText = `${count} línea${count !== 1 ? 's' : ''}`;
  if (summary) summary.innerText = `Total: ${count} renglón${count !== 1 ? 'es' : ''} (${totalUnits} unidades)`;
}

function addManualOrderLine(sku = '', description = '', expectedQty = 1, sourceLocation = '') {
  const loc = sourceLocation || document.getElementById('manualSourceLoc')?.value || 'MUELLE-IN-01';
  manualOrderLines.push({ sku, description, expectedQty: Number(expectedQty) || 1, sourceLocation: loc });
  renderManualOrderLines();
}

function removeManualOrderLine(index) {
  manualOrderLines.splice(index, 1);
  if (manualOrderLines.length === 0) {
    manualOrderLines.push({ sku: '', description: '', expectedQty: 1, sourceLocation: 'MUELLE-IN-01' });
  }
  renderManualOrderLines();
}

function clearManualOrderLines() {
  manualOrderLines = [{ sku: '', description: '', expectedQty: 1, sourceLocation: 'MUELLE-IN-01' }];
  renderManualOrderLines();
}

// 7.2 Confirmación y Envío de la Orden Multilínea
async function submitManualOrder() {
  const token = getAuthToken();
  const orderNumber = document.getElementById('manualOrderNum').value.trim();
  const taskType = document.getElementById('manualTaskType').value;
  const priority = document.getElementById('manualPriority')?.value || 'HIGH';
  const defaultSourceLoc = document.getElementById('manualSourceLoc').value.trim() || 'MUELLE-IN-01';
  const targetLocation = document.getElementById('manualTargetLoc')?.value.trim() || null;

  if (!orderNumber) {
    alert('Por favor ingrese o escanee el número de orden o remito.');
    return;
  }

  // Filtrar renglones válidos (con SKU y cantidad > 0)
  const validLines = manualOrderLines.filter(l => l.sku && l.sku.trim() !== '' && Number(l.expectedQty) > 0);

  if (validLines.length === 0) {
    alert('Debe cargar al menos 1 renglón con SKU/código y cantidad mayor a 0.');
    return;
  }

  const supplierSelect = document.getElementById('manualSupplierSelect');
  const selectedSupId = supplierSelect ? supplierSelect.value : null;
  const pickingStrategy = document.getElementById('manualPickingStrategy')?.value || 'FIFO';

  const payload = {
    orderNumber,
    taskType,
    priority,
    pickingStrategy,
    supplierId: selectedSupId || null,
    appointmentId: window.__currentLoadedAppointmentId || null,
    notes: taskType === 'RECEIVING' ? `Remito de ingreso registrado en ${defaultSourceLoc}` : `Carga manual multilínea`,
    lines: validLines.map(l => ({
      sku: l.sku.trim().toUpperCase(),
      supplierPartNumber: l.supplierPartNumber || null,
      description: l.description || '',
      sourceLocation: l.sourceLocation || defaultSourceLoc,
      targetLocation: targetLocation,
      expectedQty: Number(l.expectedQty)
    }))
  };

  try {
    const res = await fetch('/api/orders', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`
      },
      body: JSON.stringify(payload)
    });

    const data = await res.json();
    if (!res.ok) {
      alert(data.error || 'Error al registrar orden');
      return;
    }

    alert(`🎉 ¡Orden ${orderNumber} (${taskType}) creada exitosamente con ${validLines.length} renglones!`);
    closeModal('modalNewOrder');
    manualOrderLines = [];
    const filterTask = document.getElementById('filterTaskType');
    if (filterTask) filterTask.value = '';
    loadTenantOrders();
    checkSession();
  } catch (err) {
    alert('Error de conexión al guardar el remito.');
  }
}

// =========================================================================
// ASISTENTE DE CAPACITACIÓN & GUÍA INTERACTIVA (PRIMER INGRESO)
// =========================================================================
let currentTrainingStep = 1;

function hasUserDismissedTraining() {
  if (!currentUser) return true;
  const userKey = 'smartwms_training_seen_' + (currentUser.username || '');
  const idKey = 'smartwms_training_seen_' + (currentUser.id || '');
  const skippedUserKey = 'smartwms_training_skipped_' + (currentUser.username || '');
  const globalKey = 'smartwms_training_seen_global';

  return localStorage.getItem(userKey) === 'true'
    || localStorage.getItem(idKey) === 'true'
    || localStorage.getItem(skippedUserKey) === 'true'
    || localStorage.getItem(globalKey) === 'true';
}

function dismissTrainingPermanently(showToast = true) {
  closeModal('modalWelcomePrompt');
  closeModal('modalTrainingCenter');

  if (currentUser) {
    if (currentUser.username) {
      localStorage.setItem('smartwms_training_seen_' + currentUser.username, 'true');
      localStorage.setItem('smartwms_training_skipped_' + currentUser.username, 'true');
    }
    if (currentUser.id) {
      localStorage.setItem('smartwms_training_seen_' + currentUser.id, 'true');
    }
  }
  localStorage.setItem('smartwms_training_seen_global', 'true');

  if (showToast) {
    showQuickNotificationToast('Guía omitida. Siempre disponible en el botón 🎓 Capacitación en la barra superior.');
  }
}

function checkFirstTimeUserTraining() {
  if (!currentUser) return;
  if (hasUserDismissedTraining()) {
    return;
  }

  setTimeout(() => {
    if (!hasUserDismissedTraining()) {
      openWelcomePrompt();
    }
  }, 700);
}

function openWelcomePrompt() {
  if (hasUserDismissedTraining()) return;
  openModal('modalWelcomePrompt');
  refreshIcons();
}

function dismissWelcomePrompt(savePreference = true) {
  closeModal('modalWelcomePrompt');
  if (savePreference) {
    dismissTrainingPermanently(false);
  }
}

function startInteractiveTraining() {
  dismissWelcomePrompt(true);
  openTrainingModal(true);
}

function openTrainingModal(auto = false) {
  currentTrainingStep = 1;
  renderTrainingStep(1);
  openModal('modalTrainingCenter');
  refreshIcons();
}

function goToTrainingStep(stepNum) {
  currentTrainingStep = stepNum;
  renderTrainingStep(stepNum);
}

function prevTrainingStep() {
  if (currentTrainingStep > 1) {
    currentTrainingStep--;
    renderTrainingStep(currentTrainingStep);
  }
}

function nextTrainingStep() {
  if (currentTrainingStep < 4) {
    currentTrainingStep++;
    renderTrainingStep(currentTrainingStep);
  } else {
    dismissTrainingPermanently(false);
    showQuickNotificationToast('🎉 ¡Capacitación completada con éxito! Ya puedes operar el almacén.');
  }
}

function renderTrainingStep(stepNum) {
  const container = document.getElementById('trainingStepContent');
  if (!container) return;

  // Actualizar tabs visuales
  for (let i = 1; i <= 4; i++) {
    const tab = document.getElementById(`trainTab${i}`);
    if (tab) {
      if (i === stepNum) {
        tab.className = 'px-3 py-1.5 rounded-xl font-bold transition flex items-center gap-1.5 bg-indigo-600 text-white shadow-2xs';
      } else {
        tab.className = 'px-3 py-1.5 rounded-xl font-bold transition flex items-center gap-1.5 bg-slate-100 text-slate-700 hover:bg-slate-200';
      }
    }
  }

  // Contador de pasos
  const stepNumEl = document.getElementById('trainingCurrentStepNumber');
  if (stepNumEl) stepNumEl.innerText = stepNum;

  // Botón Anterior
  const btnPrev = document.getElementById('btnPrevTrainingStep');
  if (btnPrev) {
    if (stepNum === 1) {
      btnPrev.classList.add('opacity-40', 'cursor-not-allowed');
      btnPrev.disabled = true;
    } else {
      btnPrev.classList.remove('opacity-40', 'cursor-not-allowed');
      btnPrev.disabled = false;
    }
  }

  // Botón Siguiente / Finalizar
  const btnNext = document.getElementById('btnNextTrainingStep');
  if (btnNext) {
    if (stepNum === 4) {
      btnNext.innerHTML = '<span>Finalizar Capacitación ✓</span>';
      btnNext.className = 'px-5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white font-bold rounded-xl text-xs shadow flex items-center gap-1.5 transition';
    } else {
      btnNext.innerHTML = '<span>Siguiente Paso →</span>';
      btnNext.className = 'px-5 py-2 bg-indigo-600 hover:bg-indigo-700 text-white font-bold rounded-xl text-xs shadow flex items-center gap-1.5 transition';
    }
  }

  let html = '';

  if (stepNum === 1) {
    html = `
      <div class="space-y-3.5">
        <div class="p-4 bg-gradient-to-r from-blue-600 to-indigo-700 text-white rounded-2xl shadow-sm">
          <div class="text-[10px] uppercase font-black tracking-widest text-blue-200">Paso 1 de 5 • Módulo Central</div>
          <h4 class="text-base font-black">Carga de Remitos & Creación de Pedidos</h4>
          <p class="text-xs text-blue-100 mt-0.5">Cómo ingresar mercadería de proveedores o cargar pedidos de salida para el depósito.</p>
        </div>

        <div class="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
          <div class="p-3.5 bg-slate-50 border border-slate-200 rounded-2xl space-y-2">
            <div class="flex items-center gap-2 font-bold text-slate-900">
              <div class="p-1.5 bg-blue-100 text-blue-700 rounded-lg"><i data-lucide="calendar-check" class="w-4 h-4"></i></div>
              <span>Ingreso por Turnero y Pre-carga de OC</span>
            </div>
            <p class="text-slate-600 text-[11px] leading-relaxed">
              Importa con 1 solo clic los turnos aprobados de entrega con sus órdenes de compra, Part Numbers de proveedor y cantidades declaradas.
            </p>
          </div>

          <div class="p-3.5 bg-slate-50 border border-slate-200 rounded-2xl space-y-2">
            <div class="flex items-center gap-2 font-bold text-slate-900">
              <div class="p-1.5 bg-emerald-100 text-emerald-700 rounded-lg"><i data-lucide="plus-circle" class="w-4 h-4"></i></div>
              <span>Carga Manual Multirrenglón</span>
            </div>
            <p class="text-slate-600 text-[11px] leading-relaxed">
              Ingresa el número de orden, tipo de tarea (Picking o Recepción) y agrega renglones con cantidades esperadas y ubicaciones físicas de origen.
            </p>
          </div>
        </div>

        <div class="p-3.5 bg-amber-50 border border-amber-200 rounded-2xl flex items-center justify-between gap-3 flex-wrap">
          <div class="space-y-0.5">
            <div class="font-bold text-amber-950 text-xs">¿Quieres probar crear un pedido ahora mismo?</div>
            <div class="text-[11px] text-amber-800">Crea automáticamente una orden demo con 2 productos para continuar el entrenamiento.</div>
          </div>
          <button type="button" onclick="createQuickDemoOrderForTraining()" class="px-3 py-1.5 bg-amber-500 hover:bg-amber-600 active:scale-95 text-slate-950 font-black rounded-xl text-xs shadow-xs flex items-center gap-1.5 transition">
            <i data-lucide="sparkles" class="w-4 h-4"></i>
            <span>🎯 Crear Pedido Demo</span>
          </button>
        </div>
      </div>
    `;
  } else if (stepNum === 2) {
    html = `
      <div class="space-y-3.5">
        <div class="p-4 bg-gradient-to-r from-emerald-600 to-teal-700 text-white rounded-2xl shadow-sm">
          <div class="text-[10px] uppercase font-black tracking-widest text-emerald-200">Paso 2 de 5 • Operación de Campo</div>
          <h4 class="text-base font-black">Picking en Rack con Pistola / Colectora</h4>
          <p class="text-xs text-emerald-100 mt-0.5">Recorrido óptimo por pasillos y apertura de bultos con lector de código de barras.</p>
        </div>

        <div class="space-y-2.5 text-xs">
          <div class="p-3.5 bg-slate-50 border-2 border-emerald-200 rounded-2xl flex items-start gap-3">
            <div class="p-2 bg-emerald-600 text-white rounded-xl flex-shrink-0 mt-0.5">
              <i data-lucide="target" class="w-4 h-4"></i>
            </div>
            <div class="space-y-1">
              <div class="font-black text-slate-900 text-xs">1. Cursor Automático en "Escanear Ubicación Física (Rack)"</div>
              <p class="text-slate-600 text-[11px] leading-relaxed">
                Al abrir la tarea de picking, el cursor arranca <strong>automáticamente enfocado</strong> en la caja de texto. El operario solo debe apuntar la pistola láser al código de barra del rack y disparar el gatillo sin tocar la pantalla.
              </p>
            </div>
          </div>

          <div class="p-3.5 bg-slate-50 border border-slate-200 rounded-2xl flex items-start gap-3">
            <div class="p-2 bg-indigo-600 text-white rounded-xl flex-shrink-0 mt-0.5">
              <i data-lucide="package-plus" class="w-4 h-4"></i>
            </div>
            <div class="space-y-1">
              <div class="font-black text-slate-900 text-xs">2. Creación de Bultos en Vivo (+ Nueva UC)</div>
              <p class="text-slate-600 text-[11px] leading-relaxed">
                Cuando una caja o pallet se llena durante el recorrido, el operario toca <strong>"+ Nueva UC"</strong>. Esto cierra el bulto actual y abre el siguiente (ej. Bulto #1, Bulto #2). De esta forma el pickeador define cuántos bultos reales tendrá el pedido.
              </p>
            </div>
          </div>

          <div class="p-3.5 bg-slate-50 border border-slate-200 rounded-2xl flex items-start gap-3">
            <div class="p-2 bg-purple-600 text-white rounded-xl flex-shrink-0 mt-0.5">
              <i data-lucide="tag" class="w-4 h-4"></i>
            </div>
            <div class="space-y-1">
              <div class="font-black text-slate-900 text-xs">3. Ver Rótulo UC en Todo Momento</div>
              <p class="text-slate-600 text-[11px] leading-relaxed">
                En la barra superior de la colectora, el botón <strong>"🏷️ Rótulo"</strong> permite previsualizar e imprimir la etiqueta del bulto actual con su código QR antes de dejarlo en el muelle.
              </p>
            </div>
          </div>
        </div>
      </div>
    `;
  } else if (stepNum === 3) {
    html = `
      <div class="space-y-3.5">
        <div class="p-4 bg-gradient-to-r from-purple-600 to-pink-700 text-white rounded-2xl shadow-sm">
          <div class="text-[10px] uppercase font-black tracking-widest text-purple-200">Paso 3 de 5 • Estación de Salida</div>
          <h4 class="text-base font-black">Control de Despacho Táctil (Touch & Drag)</h4>
          <p class="text-xs text-purple-100 mt-0.5">Reembalaje, reacomodamiento táctil con el dedo y consolidación de mercadería.</p>
        </div>

        <div class="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
          <div class="p-3 bg-purple-50/70 border border-purple-200 rounded-2xl space-y-1.5">
            <div class="font-black text-purple-950 flex items-center gap-1.5">
              <span>🖐️ Drag & Drop con Dedo o Mouse</span>
            </div>
            <p class="text-purple-900 text-[11px] leading-relaxed">
              Toma cualquier producto desde el tirador <strong>⠿</strong> y arrástralo sobre otro bulto para mudarlo de caja de forma 100% visual.
            </p>
          </div>

          <div class="p-3 bg-indigo-50/70 border border-indigo-200 rounded-2xl space-y-1.5">
            <div class="font-black text-indigo-950 flex items-center gap-1.5">
              <span>📱 Selector Rápido "Mover"</span>
            </div>
            <p class="text-indigo-900 text-[11px] leading-relaxed">
              Toca el botón <strong>"⇄ Mover"</strong> para abrir tarjetas táctiles gigantes y seleccionar la caja destino con un solo toque del pulgar.
            </p>
          </div>

          <div class="p-3 bg-emerald-50/70 border border-emerald-200 rounded-2xl space-y-1.5">
            <div class="font-black text-emerald-950 flex items-center gap-1.5">
              <span>➕ Crear Nueva UC al Soltar</span>
            </div>
            <p class="text-emerald-900 text-[11px] leading-relaxed">
              Arrastra un producto a la zona inferior <strong>"+ Crear Nueva UC"</strong> para separar la carga y generar un nuevo bulto automáticamente.
            </p>
          </div>

          <div class="p-3 bg-amber-50/70 border border-amber-200 rounded-2xl space-y-1.5">
            <div class="font-black text-amber-950 flex items-center gap-1.5">
              <span>🔗 Unificar en 1 Bulto</span>
            </div>
            <p class="text-amber-900 text-[11px] leading-relaxed">
              Si el cliente o chofer quiere un solo pallet, toca <strong>"🔗 Unificar en 1 Bulto"</strong> y toda la mercadería se consolidará en el Bulto #1 al instante.
            </p>
          </div>
        </div>
      </div>
    `;
  } else if (stepNum === 4) {
    html = `
      <div class="space-y-3.5">
        <div class="p-4 bg-gradient-to-r from-amber-500 to-orange-600 text-slate-950 rounded-2xl shadow-sm">
          <div class="text-[10px] uppercase font-black tracking-widest text-slate-900">Paso 4 de 5 • Trazabilidad & Impresión</div>
          <h4 class="text-base font-black">Rótulos Oficiales con QR & Remito Digital</h4>
          <p class="text-xs text-slate-900 mt-0.5">Identificación clara de bultos 1/N y custodia legal de entrega al transporte.</p>
        </div>

        <div class="space-y-2.5 text-xs">
          <div class="p-3.5 bg-slate-50 border border-slate-200 rounded-2xl flex items-start gap-3">
            <div class="p-2 bg-slate-900 text-white rounded-xl flex-shrink-0 mt-0.5 font-black text-xs">
              1/N
            </div>
            <div class="space-y-1">
              <div class="font-black text-slate-900 text-xs">Rótulos Físicos de Bulto (BULTO 1/2, BULTO 2/2)</div>
              <p class="text-slate-600 text-[11px] leading-relaxed">
                Cartel gigante de alto contraste con el número de bulto, orden, destino y la <strong>tabla exacta de mercadería contenida en esa caja</strong>. Diseñado para etiquetas térmicas estándar (10x15 cm) o formato A4.
              </p>
            </div>
          </div>

          <div class="p-3.5 bg-slate-50 border border-slate-200 rounded-2xl flex items-start gap-3">
            <div class="p-2 bg-purple-600 text-white rounded-xl flex-shrink-0 mt-0.5">
              <i data-lucide="qr-code" class="w-4 h-4"></i>
            </div>
            <div class="space-y-1">
              <div class="font-black text-slate-900 text-xs">Códigos QR Vectoriales 100% Offline</div>
              <p class="text-slate-600 text-[11px] leading-relaxed">
                El código QR de la Unidad de Carga (ej: <code>UC-444444-01-7261</code>) se genera localmente sin depender de internet ni servidores externos. Es escaneable al instante con colectora láser o celular.
              </p>
            </div>
          </div>

          <div class="p-3.5 bg-slate-50 border border-slate-200 rounded-2xl flex items-start gap-3">
            <div class="p-2 bg-blue-600 text-white rounded-xl flex-shrink-0 mt-0.5">
              <i data-lucide="file-check" class="w-4 h-4"></i>
            </div>
            <div class="space-y-1">
              <div class="font-black text-slate-900 text-xs">Remito Digital Oficial con Firmas</div>
              <p class="text-slate-600 text-[11px] leading-relaxed">
                Documento legal de egreso con los datos del transporte, chofer, patente, código QR por cada bulto y casillas de firma y sello conforme para el muelle de carga.
              </p>
            </div>
          </div>
        </div>
      </div>
    `;
  }

  container.innerHTML = html;
  refreshIcons();
}

async function quickLoginAs(username, password) {
  closeModal('modalTrainingCenter');
  const userInp = document.getElementById('loginUsername');
  const passInp = document.getElementById('loginPassword');
  if (userInp) userInp.value = username;
  if (passInp) passInp.value = password;

  try {
    const res = await fetch('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password })
    });
    const data = await res.json();
    if (res.ok) {
      setAuthToken(data.token);
      showQuickNotificationToast(`👤 Sesión iniciada como: ${data.user.fullName} (${data.user.role})`);
      checkSession();
    } else {
      alert(data.error || 'Error al iniciar sesión.');
    }
  } catch (e) {
    alert('Error al conectar con el servidor.');
  }
}

async function createQuickDemoOrderForTraining() {
  const token = getAuthToken();
  if (!token) {
    alert('Inicia sesión como central para crear el pedido de prueba.');
    return;
  }

  const orderNumber = 'CAP-' + Math.floor(1000 + Math.random() * 9000);
  const payload = {
    orderNumber,
    taskType: 'PICKING',
    priority: 'URGENT',
    notes: 'Pedido de entrenamiento y capacitación interactiva',
    targetLocation: 'Muelle Central de Expedición',
    lines: [
      { sku: 'CAF-101', description: 'Café Tostado Premium 1kg', expectedQty: 4, sourceLocation: 'PAS-01-RACK-02-N1' },
      { sku: 'TE-202', description: 'Té Verde Orgánico 500g', expectedQty: 6, sourceLocation: 'PAS-02-RACK-01-N2' }
    ]
  };

  try {
    const res = await fetch('/api/orders', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`
      },
      body: JSON.stringify(payload)
    });
    if (res.ok) {
      showQuickNotificationToast(`🎯 ¡Pedido demo #${orderNumber} creado exitosamente!`);
      closeModal('modalTrainingCenter');
      checkSession();
    } else {
      const err = await res.json();
      alert(err.error || 'Error creando orden demo.');
    }
  } catch (e) {
    alert('Error creando orden.');
  }
}

async function resetDemoTenantData() {
  if (!confirm('¿Deseas resetear las órdenes y cupo del almacén demo a estado inicial limpio?')) return;
  const token = getAuthToken();
  try {
    const res = await fetch('/api/orders/reset-demo', {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${token}` }
    });
    if (res.ok) {
      showQuickNotificationToast('✅ Almacén demo reseteado correctamente.');
      closeModal('modalTrainingCenter');
      checkSession();
    } else {
      alert('Debes estar autenticado como supervisor o admin para resetear.');
    }
  } catch (e) {
    alert('Error al resetear.');
  }
}

// =========================================================================
// 8. GESTIÓN DE PROVEEDORES, CATÁLOGO PART NUMBER & TURNERO DE DÁRSENAS
// =========================================================================

let cachedSuppliers = [];
let cachedSupplierPartsMap = {};
let cachedTodayAppointments = [];

// 8.1 Alternador de submódulos en Panel Central (Dashboard / Proveedores / Turnero / Stock WMS / Gamemaster)
function switchCentralModule(moduleName) {
  const modDash = document.getElementById('centralModuleDashboard');
  const modSuppliers = document.getElementById('centralModuleSuppliers');
  const modAppointments = document.getElementById('centralModuleAppointments');
  const modStock = document.getElementById('centralModuleStock');
  const modProducts = document.getElementById('centralModuleProducts');
  const modGamemaster = document.getElementById('centralModuleGamemaster');

  const btnDash = document.getElementById('tabCentralDashboardBtn');
  const btnSupp = document.getElementById('tabCentralSuppliersBtn');
  const btnApp = document.getElementById('tabCentralAppointmentsBtn');
  const btnStock = document.getElementById('tabCentralStockBtn');
  const btnProducts = document.getElementById('tabCentralProductsBtn');
  const btnGamemaster = document.getElementById('tabCentralGamemasterBtn');

  // Reset display
  [modDash, modSuppliers, modAppointments, modStock, modProducts, modGamemaster].forEach(el => el?.classList.add('hidden'));
  [btnDash, btnSupp, btnApp, btnStock, btnProducts, btnGamemaster].forEach(btn => {
    if (btn) {
      btn.className = 'px-3.5 py-2 rounded-xl bg-white text-slate-700 hover:bg-slate-100 border border-slate-200 shadow-xs flex items-center gap-2 transition';
    }
  });

  if (moduleName === 'suppliers') {
    modSuppliers?.classList.remove('hidden');
    if (btnSupp) btnSupp.className = 'px-3.5 py-2 rounded-xl bg-purple-600 text-white shadow-xs flex items-center gap-2 transition';
    loadSuppliersList();
  } else if (moduleName === 'appointments') {
    modAppointments?.classList.remove('hidden');
    if (btnApp) btnApp.className = 'px-3.5 py-2 rounded-xl bg-emerald-600 text-white shadow-xs flex items-center gap-2 transition';
    loadAppointmentsList();
  } else if (moduleName === 'products') {
    modProducts?.classList.remove('hidden');
    if (btnProducts) btnProducts.className = 'px-3.5 py-2 rounded-xl bg-indigo-600 text-white shadow-xs flex items-center gap-2 transition';
    loadMasterProductsList();
  } else if (moduleName === 'gamemaster') {
    modGamemaster?.classList.remove('hidden');
    if (btnGamemaster) btnGamemaster.className = 'px-3.5 py-2 rounded-xl bg-emerald-600 text-white shadow-xs flex items-center gap-2 transition';
    if (typeof loadGamemasterConsoleData === 'function') loadGamemasterConsoleData();
  } else if (moduleName === 'stock') {
    modStock?.classList.remove('hidden');
    if (btnStock) btnStock.className = 'px-3.5 py-2 rounded-xl bg-amber-600 text-white shadow-xs flex items-center gap-2 transition';
    loadWmsStorageBinsList();
  } else {
    modDash?.classList.remove('hidden');
    if (btnDash) btnDash.className = 'px-3.5 py-2 rounded-xl bg-blue-600 text-white shadow-xs flex items-center gap-2 transition';
  }

  refreshIcons();
}

// 8.2 Maestro de Proveedores
async function loadSuppliersList() {
  const token = getAuthToken();
  if (!token) return;

  try {
    const res = await fetch('/api/suppliers', {
      headers: { 'Authorization': `Bearer ${token}` }
    });
    if (!res.ok) return;

    cachedSuppliers = await res.json();
    renderSuppliersTable(cachedSuppliers);

    const badgeCount = document.getElementById('badgeSuppliersCount');
    if (badgeCount) badgeCount.innerText = cachedSuppliers.length;

    const lblSummary = document.getElementById('lblSuppliersSummary');
    if (lblSummary) lblSummary.innerText = `${cachedSuppliers.length} proveedor(es) registrado(s)`;
  } catch (err) {
    console.error('Error cargando proveedores:', err);
  }
}

function renderSuppliersTable(list) {
  const tbody = document.getElementById('suppliersTableBody');
  if (!tbody) return;
  tbody.innerHTML = '';

  if (list.length === 0) {
    tbody.innerHTML = `<tr><td colspan="7" class="p-6 text-center text-slate-400">No hay proveedores registrados aún. Haz clic en <strong>+ Nuevo Proveedor</strong> para agregar el primero.</td></tr>`;
    return;
  }

  list.forEach(s => {
    const tr = document.createElement('tr');
    tr.className = 'hover:bg-purple-50/40 transition';
    tr.innerHTML = `
      <td class="p-3 font-mono font-bold text-slate-900">${s.tax_id}</td>
      <td class="p-3 font-bold text-slate-800">
        <div>${s.name}</div>
        <div class="text-[10px] text-slate-400 font-normal">${s.phone || ''} ${s.email ? '• ' + s.email : ''}</div>
      </td>
      <td class="p-3 text-slate-600">
        <div>${s.address || 'Sin dirección registrada'}</div>
      </td>
      <td class="p-3">
        <span class="px-2 py-0.5 rounded-full text-[10px] font-black ${s.remito_type === 'ELECTRÓNICO' ? 'bg-blue-100 text-blue-800' : 'bg-slate-100 text-slate-800'}">
          ${s.remito_type || 'STANDARD'}
        </span>
      </td>
      <td class="p-3 text-center">
        <button type="button" onclick="openSupplierPartsModal('${s.id}', '${s.name}')" class="px-2.5 py-1 bg-purple-100 hover:bg-purple-200 text-purple-900 font-bold rounded-lg text-xs transition inline-flex items-center gap-1 shadow-2xs" title="Administrar catálogo Part Numbers vs SKU Nuestro">
          <i data-lucide="tag" class="w-3.5 h-3.5 text-purple-700"></i>
          <span>${s.parts_count || 0} piezas</span>
        </button>
      </td>
      <td class="p-3 text-center">
        <span class="px-2 py-0.5 rounded-full text-[11px] font-bold bg-slate-100 text-slate-700">
          ${s.appointments_count || 0} citas
        </span>
      </td>
      <td class="p-3 text-right">
        <div class="flex items-center justify-end gap-1.5">
          <button type="button" onclick="openSupplierPartsModal('${s.id}', '${s.name}')" class="p-1.5 hover:bg-purple-100 text-purple-700 rounded-lg transition" title="Equivalencias Part Number">
            <i data-lucide="list" class="w-4 h-4"></i>
          </button>
          <button type="button" onclick="openSupplierModal('${s.id}')" class="p-1.5 hover:bg-slate-100 text-slate-600 rounded-lg transition" title="Editar Proveedor">
            <i data-lucide="edit" class="w-4 h-4"></i>
          </button>
        </div>
      </td>
    `;
    tbody.appendChild(tr);
  });

  refreshIcons();
}

function filterSuppliersTable() {
  const q = document.getElementById('txtSearchSupplier')?.value.toLowerCase().trim() || '';
  if (!q) {
    renderSuppliersTable(cachedSuppliers);
    return;
  }
  const filtered = cachedSuppliers.filter(s =>
    (s.name && s.name.toLowerCase().includes(q)) ||
    (s.tax_id && s.tax_id.toLowerCase().includes(q))
  );
  renderSuppliersTable(filtered);
}

function openSupplierModal(supplierId = null) {
  document.getElementById('editSupplierId').value = supplierId || '';
  const title = document.getElementById('lblSupplierModalTitle');

  if (supplierId) {
    const s = cachedSuppliers.find(x => x.id === supplierId);
    if (s) {
      title.innerText = `Editar Proveedor: ${s.name}`;
      document.getElementById('supTaxId').value = s.tax_id || '';
      document.getElementById('supRemitoType').value = s.remito_type || 'STANDARD';
      document.getElementById('supName').value = s.name || '';
      document.getElementById('supPhone').value = s.phone || '';
      document.getElementById('supEmail').value = s.email || '';
      document.getElementById('supAddress').value = s.address || '';
    }
  } else {
    title.innerText = 'Alta de Proveedor';
    document.getElementById('supTaxId').value = '';
    document.getElementById('supRemitoType').value = 'ELECTRÓNICO';
    document.getElementById('supName').value = '';
    document.getElementById('supPhone').value = '';
    document.getElementById('supEmail').value = '';
    document.getElementById('supAddress').value = '';
  }

  openModal('modalSupplierEdit');
  refreshIcons();
}

async function saveSupplierForm() {
  const token = getAuthToken();
  const id = document.getElementById('editSupplierId').value;
  const tax_id = document.getElementById('supTaxId').value.trim();
  const name = document.getElementById('supName').value.trim();
  const remito_type = document.getElementById('supRemitoType').value;
  const phone = document.getElementById('supPhone').value.trim();
  const email = document.getElementById('supEmail').value.trim();
  const address = document.getElementById('supAddress').value.trim();

  if (!tax_id || !name) {
    alert('Por favor ingresa CUIT y Razón Social del proveedor.');
    return;
  }

  const payload = { tax_id, name, remito_type, phone, email, address };
  const url = id ? `/api/suppliers/${id}` : '/api/suppliers';
  const method = id ? 'PUT' : 'POST';

  try {
    const res = await fetch(url, {
      method,
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`
      },
      body: JSON.stringify(payload)
    });

    const data = await res.json();
    if (res.ok) {
      showQuickNotificationToast(id ? '✅ Proveedor actualizado' : '🎉 ¡Proveedor dado de alta con éxito!');
      closeModal('modalSupplierEdit');
      loadSuppliersList();
    } else {
      alert(data.error || 'Error al guardar proveedor.');
    }
  } catch (e) {
    alert('Error al conectar con el servidor.');
  }
}

// 8.3 Catálogo de Equivalencias: Part Number (Proveedor) ➔ SKU Nuestro (WMS)
async function openSupplierPartsModal(supplierId, supplierName) {
  document.getElementById('activePartsSupplierId').value = supplierId;
  document.getElementById('lblSupplierPartsSubtitle').innerText = `Proveedor: ${supplierName}`;
  document.getElementById('newPartNumber').value = '';
  document.getElementById('newInternalSku').value = '';
  document.getElementById('newPartDesc').value = '';

  await loadSupplierPartsTable(supplierId);
  openModal('modalSupplierParts');
  refreshIcons();
}

async function loadSupplierPartsTable(supplierId) {
  const token = getAuthToken();
  const tbody = document.getElementById('partsMappingTableBody');
  if (!tbody) return;
  tbody.innerHTML = '<tr><td colspan="5" class="p-4 text-center text-slate-400">Cargando equivalencias...</td></tr>';

  try {
    const res = await fetch(`/api/suppliers/${supplierId}/parts`, {
      headers: { 'Authorization': `Bearer ${token}` }
    });
    if (!res.ok) return;

    const parts = await res.json();
    tbody.innerHTML = '';

    if (parts.length === 0) {
      tbody.innerHTML = '<tr><td colspan="5" class="p-4 text-center text-slate-400">No hay Part Numbers cargados para este proveedor aún. Registra el primero arriba.</td></tr>';
      return;
    }

    parts.forEach(p => {
      const tr = document.createElement('tr');
      tr.className = 'hover:bg-slate-50 transition';
      tr.innerHTML = `
        <td class="p-2.5 font-mono font-bold text-purple-900">${p.part_number}</td>
        <td class="p-2.5 font-mono font-black text-slate-900">${p.internal_sku}</td>
        <td class="p-2.5 text-slate-700">${p.description || '-'}</td>
        <td class="p-2.5 font-mono text-slate-500">${p.default_location || '01-01-01'}</td>
        <td class="p-2.5 text-center">
          <button type="button" onclick="deletePartMapping('${p.id}')" class="p-1 text-slate-400 hover:text-red-600 rounded transition" title="Eliminar equivalencia">
            <i data-lucide="trash-2" class="w-3.5 h-3.5"></i>
          </button>
        </td>
      `;
      tbody.appendChild(tr);
    });

    refreshIcons();
  } catch (e) {
    console.error('Error al cargar equivalencias:', e);
  }
}

async function submitNewPartMapping() {
  const token = getAuthToken();
  const supplierId = document.getElementById('activePartsSupplierId').value;
  const part_number = document.getElementById('newPartNumber').value.trim();
  const internal_sku = document.getElementById('newInternalSku').value.trim();
  const description = document.getElementById('newPartDesc').value.trim();
  const default_location = document.getElementById('newPartLocation').value.trim() || 'PAS-01-RACK-02-N1';

  if (!part_number || !internal_sku) {
    alert('Ingresa tanto el Part Number del proveedor como el SKU Interno.');
    return;
  }

  try {
    const res = await fetch(`/api/suppliers/${supplierId}/parts`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`
      },
      body: JSON.stringify({ part_number, internal_sku, description, default_location })
    });

    if (res.ok) {
      showQuickNotificationToast(`🔗 Código ${part_number} vinculado a ${internal_sku}`);
      document.getElementById('newPartNumber').value = '';
      document.getElementById('newInternalSku').value = '';
      document.getElementById('newPartDesc').value = '';
      await loadSupplierPartsTable(supplierId);
      loadSuppliersList();
    } else {
      const err = await res.json();
      alert(err.error || 'Error al guardar equivalencia.');
    }
  } catch (e) {
    alert('Error al conectar con el servidor.');
  }
}

async function deletePartMapping(partId) {
  if (!confirm('¿Eliminar esta equivalencia de código?')) return;
  const token = getAuthToken();
  const supplierId = document.getElementById('activePartsSupplierId').value;

  try {
    const res = await fetch(`/api/suppliers/${supplierId}/parts/${partId}`, {
      method: 'DELETE',
      headers: { 'Authorization': `Bearer ${token}` }
    });
    if (res.ok) {
      showQuickNotificationToast('🗑️ Equivalencia eliminada.');
      loadSupplierPartsTable(supplierId);
      loadSuppliersList();
    }
  } catch (e) {
    alert('Error al eliminar equivalencia.');
  }
}

// 8.4 Turnero de Dársenas & Pre-carga de OC (ASN)
async function loadAppointmentsList() {
  const token = getAuthToken();
  if (!token) return;

  const dateFilter = document.getElementById('filterAppDate')?.value;
  const statusFilter = document.getElementById('filterAppStatus')?.value;

  let url = '/api/suppliers/appointments/list?';
  if (dateFilter === 'TODAY') {
    url += `date=${new Date().toISOString().split('T')[0]}&`;
  }
  if (statusFilter) {
    url += `status=${statusFilter}&`;
  }

  try {
    const res = await fetch(url, {
      headers: { 'Authorization': `Bearer ${token}` }
    });
    if (!res.ok) return;

    const appointments = await res.json();
    renderAppointmentsCards(appointments);

    const pendingToday = appointments.filter(a => a.status === 'PENDING').length;
    const badge = document.getElementById('badgeAppointmentsPending');
    if (badge) badge.innerText = `${pendingToday} Pendiente${pendingToday !== 1 ? 's' : ''}`;
  } catch (err) {
    console.error('Error cargando turnero:', err);
  }
}

function renderAppointmentsCards(list) {
  const container = document.getElementById('appointmentsListContainer');
  if (!container) return;
  container.innerHTML = '';

  if (list.length === 0) {
    container.innerHTML = `
      <div class="p-8 bg-white border border-slate-200 rounded-2xl text-center space-y-2">
        <i data-lucide="calendar" class="w-10 h-10 text-slate-300 mx-auto"></i>
        <div class="font-bold text-slate-700">No hay turnos registrados para el filtro seleccionado.</div>
        <p class="text-xs text-slate-400">Haz clic en "+ Programar Turno con OC" para crear una cita de descarga.</p>
      </div>
    `;
    refreshIcons();
    return;
  }

  list.forEach(a => {
    const lines = a.lines || [];
    const totalLines = lines.length;
    const totalQty = lines.reduce((acc, l) => acc + Number(l.expected_qty || 0), 0);

    let statusBadge = '';
    let actionButtons = '';

    if (a.status === 'PENDING') {
      statusBadge = '<span class="px-2.5 py-1 rounded-full text-[10px] font-black bg-amber-100 text-amber-900 border border-amber-300">⏳ PENDIENTE DE APROBACIÓN</span>';
      actionButtons = `
        <button type="button" onclick="approveAppointment('${a.id}', '${a.dock_number || 'MUELLE-IN-01'}')" class="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-xs font-bold shadow-xs flex items-center gap-1 transition">
          <i data-lucide="check" class="w-3.5 h-3.5"></i> Aprobar Turno
        </button>
        <button type="button" onclick="rejectAppointment('${a.id}')" class="px-3 py-1.5 bg-slate-100 hover:bg-red-50 text-slate-700 hover:text-red-700 rounded-lg text-xs font-bold border border-slate-200 transition">
          Rechazar
        </button>
      `;
    } else if (a.status === 'APPROVED') {
      statusBadge = '<span class="px-2.5 py-1 rounded-full text-[10px] font-black bg-emerald-100 text-emerald-900 border border-emerald-300">✅ TURNO APROBADO</span>';
      actionButtons = `
        <button type="button" onclick="startReceivingFromAppointment('${a.id}')" class="px-3.5 py-2 bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-700 hover:to-teal-700 text-white rounded-xl text-xs font-black shadow flex items-center gap-1.5 transition">
          <i data-lucide="truck" class="w-4 h-4"></i>
          <span>🚀 Iniciar Recepción en Muelle</span>
        </button>
      `;
    } else if (a.status === 'ARRIVED') {
      statusBadge = '<span class="px-2.5 py-1 rounded-full text-[10px] font-black bg-amber-100 text-amber-900 border border-amber-300">⏳ EN PLAYA (PORTERÍA)</span>';
      actionButtons = `
        <button type="button" onclick="callTruckToDockPrompt('${a.id}', '${(a.supplier_name || a.supplier_name_manual || a.carrier_name || 'Camión').replace(/'/g, '')}')" class="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-xs font-black shadow-xs flex items-center gap-1 transition cursor-pointer">
          <span>📢 Llamar a Puerta</span>
        </button>
        ${!a.work_order_id ? `
          <button type="button" onclick="startReceivingFromAppointment('${a.id}')" class="px-3 py-1.5 bg-blue-600 hover:bg-blue-700 text-white rounded-lg text-xs font-bold shadow-xs transition cursor-pointer">
            🚀 Crear Orden Ingreso
          </button>
        ` : ''}
      `;
    } else if (a.status === 'CALLED') {
      statusBadge = `<span class="px-2.5 py-1 rounded-full text-[10px] font-black bg-emerald-100 text-emerald-900 border border-emerald-400 animate-pulse">📢 LLAMADO → ${a.called_dock || a.dock_number || 'MUELLE-IN-01'}</span>`;
      actionButtons = `
        <button type="button" onclick="startUnloadTruckFromMonitor('${a.id}')" class="px-3 py-1.5 bg-blue-600 hover:bg-blue-700 text-white rounded-lg text-xs font-black shadow-xs transition cursor-pointer">
          🚚 Iniciar Descarga
        </button>
      `;
    } else if (a.status === 'IN_PROGRESS') {
      statusBadge = `<span class="px-2.5 py-1 rounded-full text-[10px] font-black bg-blue-100 text-blue-900 border border-blue-300">🚚 DESCARGANDO (${a.dock_number || 'MUELLE'})</span>`;
      actionButtons = `
        <button type="button" onclick="completeUnloadTruckFromMonitor('${a.id}')" class="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-xs font-bold shadow-xs transition cursor-pointer">
          ✅ Finalizar Descarga
        </button>
      `;
    } else if (a.status === 'COMPLETED') {
      statusBadge = '<span class="px-2.5 py-1 rounded-full text-[10px] font-black bg-emerald-50 text-emerald-800 border border-emerald-200">✅ DESCARGA COMPLETADA</span>';
      actionButtons = `<span class="text-xs font-bold text-emerald-700">✓ Finalizado</span>`;
    } else if (a.status === 'REJECTED') {
      statusBadge = '<span class="px-2.5 py-1 rounded-full text-[10px] font-black bg-red-100 text-red-900 border border-red-300">❌ RECHAZADO</span>';
      actionButtons = `<span class="text-xs text-red-600 italic font-semibold">Motivo: ${a.rejection_reason || 'Sin especificar'}</span>`;
    }

    const linesPreview = lines.slice(0, 3).map(l => `
      <div class="text-[11px] py-0.5 text-slate-700 flex items-center justify-between">
        <div><strong class="font-mono text-slate-900">${l.internal_sku}</strong> - ${l.description}</div>
        <span class="font-bold text-slate-900 bg-slate-100 px-1.5 py-0.5 rounded">x${l.expected_qty} UN</span>
      </div>
    `).join('');

    const card = document.createElement('div');
    card.className = 'bg-white p-4 rounded-2xl border-2 border-slate-200/90 shadow-2xs hover:shadow-xs transition space-y-3';
    card.innerHTML = `
      <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-slate-100 pb-2.5">
        <div class="flex items-center gap-2 flex-wrap">
          <span class="px-2.5 py-0.5 rounded-lg text-xs font-mono font-black bg-purple-900 text-white shadow-2xs">${a.appointment_number}</span>
          ${statusBadge}
          <span class="text-xs text-slate-500 font-bold">OC: <strong class="text-slate-800">${a.purchase_order_number || 'S/N'}</strong></span>
        </div>
        <div class="flex items-center gap-2 text-xs font-bold text-slate-700">
          <span class="flex items-center gap-1"><i data-lucide="calendar" class="w-3.5 h-3.5 text-emerald-600"></i> ${String(a.scheduled_date).split('T')[0]}</span>
          <span class="flex items-center gap-1"><i data-lucide="clock" class="w-3.5 h-3.5 text-amber-600"></i> ${a.scheduled_time_slot}</span>
          <span class="px-2 py-0.5 rounded bg-emerald-100 text-emerald-900 font-mono">${a.dock_number || 'MUELLE-IN-01'}</span>
        </div>
      </div>

      <div class="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
        <div>
          <span class="text-[10px] uppercase font-bold text-slate-400">Proveedor</span>
          <div class="font-black text-slate-900 text-sm mt-0.5">${a.supplier_name || a.supplier_name_manual || a.carrier_name || 'Proveedor Directo'}</div>
          <div class="text-[11px] text-slate-600 mt-1 flex items-center gap-2 flex-wrap">
            <span class="px-1.5 py-0.5 rounded bg-amber-50 border border-amber-200 text-amber-900 font-bold">📦 ${a.pallets_count || 0} pallets</span>
            ${a.driver_phone ? `<span class="px-1.5 py-0.5 rounded bg-sky-50 border border-sky-200 text-sky-900 font-mono font-bold">📱 ${a.driver_phone}</span>` : ''}
            ${a.remito_number ? `<span class="px-1.5 py-0.5 rounded bg-slate-100 border border-slate-200 text-slate-700 font-mono">Rem: ${a.remito_number}</span>` : ''}
          </div>
          <div class="text-slate-500 font-mono text-[11px]">CUIT: ${a.supplier_cuit}</div>
        </div>
        <div>
          <span class="text-[10px] uppercase font-bold text-slate-400">Transporte & Chofer</span>
          <div class="font-bold text-slate-800 mt-0.5">${a.carrier_name || 'Transporte Particular'}</div>
          <div class="text-slate-500 text-[11px]">Chofer: ${a.driver_name || 'N/A'} • Patente: <strong class="font-mono text-slate-800">${a.vehicle_plate || 'N/A'}</strong></div>
        </div>
        <div class="p-2.5 bg-slate-50 rounded-xl border border-slate-100">
          <div class="flex items-center justify-between text-[11px] font-bold text-slate-700 mb-1">
            <span>Pre-carga OC: ${totalLines} ítem(s)</span>
            <span class="text-emerald-700">${totalQty} UN totales</span>
          </div>
          <div class="space-y-0.5">
            ${linesPreview || '<div class="text-slate-400 italic text-[11px]">Sin detalle de líneas</div>'}
            ${totalLines > 3 ? `<div class="text-[10px] text-purple-700 font-bold">+ ${totalLines - 3} líneas más...</div>` : ''}
          </div>
        </div>
      </div>

      <div class="pt-2 border-t border-slate-100 flex items-center justify-between flex-wrap gap-2">
        <div class="text-[11px] text-slate-400 italic">
          ${a.notes ? 'Nota: ' + a.notes : 'Sin observaciones especiales.'}
        </div>
        <div class="flex items-center gap-2">
          ${actionButtons}
        </div>
      </div>
    `;
    container.appendChild(card);
  });

  refreshIcons();
}

async function approveAppointment(appId, currentDock) {
  const dock = prompt('Confirma la dársena/muelle para la descarga del camión:', currentDock || 'MUELLE-IN-01');
  if (!dock) return;
  const token = getAuthToken();

  try {
    const res = await fetch(`/api/suppliers/appointments/${appId}/status`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`
      },
      body: JSON.stringify({ status: 'APPROVED', dock_number: dock.trim() })
    });
    if (res.ok) {
      showQuickNotificationToast('✅ ¡Turno Aprobado! Dársena asignada.');
      loadAppointmentsList();
    }
  } catch (e) {
    alert('Error al aprobar turno.');
  }
}

async function rejectAppointment(appId) {
  const reason = prompt('Indica el motivo del rechazo del turno (ej: Sin cupo en dársena, OC vencida):');
  if (!reason) return;
  const token = getAuthToken();

  try {
    const res = await fetch(`/api/suppliers/appointments/${appId}/status`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`
      },
      body: JSON.stringify({ status: 'REJECTED', rejection_reason: reason.trim() })
    });
    if (res.ok) {
      showQuickNotificationToast('❌ Turno rechazado.');
      loadAppointmentsList();
    }
  } catch (e) {
    alert('Error al rechazar turno.');
  }
}

async function startReceivingFromAppointment(appId) {
  const token = getAuthToken();
  try {
    const res = await fetch(`/api/suppliers/appointments/${appId}/create-receiving-order`, {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${token}` }
    });

    const data = await res.json();
    if (res.ok) {
      alert(`🎉 ¡Orden de Control de Ingreso creada con éxito!\n\n${data.message}\nLos operarios en dársena ya pueden comenzar el control.`);
      loadAppointmentsList();
      if (typeof loadTenantOrders === 'function') loadTenantOrders(true);
      switchCentralModule('dashboard');
    } else {
      alert(data.error || 'Error al iniciar recepción.');
    }
  } catch (e) {
    alert('Error al generar orden desde el turno.');
  }
}

// 8.5 Creación de Nuevo Turno & Pre-carga de OC
function openNewAppointmentModal() {
  loadSuppliersSelect('appSupplierSelect');
  document.getElementById('appPoNumber').value = '';
  document.getElementById('appScheduledDate').value = new Date().toISOString().split('T')[0];
  document.getElementById('appDriverName').value = '';
  document.getElementById('appVehiclePlate').value = '';
  document.getElementById('appCarrierName').value = '';

  const tbody = document.getElementById('appLinesTableBody');
  if (tbody) {
    tbody.innerHTML = '';
    addAppointmentLineRow({ sku: 'PROD-A01', desc: 'Café Tostado Premium 1kg', qty: 100, part: 'CDS-1001' });
  }

  openModal('modalAppointmentNew');
  refreshIcons();
}

function addAppointmentLineRow(data = {}) {
  const tbody = document.getElementById('appLinesTableBody');
  if (!tbody) return;

  const idx = tbody.children.length;
  const tr = document.createElement('tr');
  tr.id = `appLineRow_${idx}`;
  tr.className = 'hover:bg-emerald-50/50 transition';
  tr.innerHTML = `
    <td class="p-1.5">
      <input type="text" value="${data.part || ''}" oninput="onAppLinePartInput(this, ${idx})" class="w-full border rounded px-2 py-1 text-xs font-mono uppercase" placeholder="CDS-1001">
    </td>
    <td class="p-1.5">
      <input type="text" id="appLineSku_${idx}" value="${data.sku || ''}" class="w-full border rounded px-2 py-1 text-xs font-mono font-bold uppercase" placeholder="SKU-101">
    </td>
    <td class="p-1.5">
      <input type="text" id="appLineDesc_${idx}" value="${data.desc || ''}" class="w-full border rounded px-2 py-1 text-xs" placeholder="Descripción producto">
    </td>
    <td class="p-1.5 text-center">
      <input type="number" id="appLineQty_${idx}" value="${data.qty || 10}" min="1" class="w-16 border rounded px-1.5 py-1 text-xs text-center font-bold">
    </td>
    <td class="p-1.5 text-center">
      <button type="button" onclick="this.closest('tr').remove()" class="text-slate-400 hover:text-red-600 p-1 rounded" title="Quitar renglón">
        <i data-lucide="trash-2" class="w-3.5 h-3.5"></i>
      </button>
    </td>
  `;
  tbody.appendChild(tr);
  refreshIcons();
}

function onAppLinePartInput(inputEl, idx) {
  const code = inputEl.value.trim().toUpperCase();
  if (cachedSupplierPartsMap[code]) {
    const match = cachedSupplierPartsMap[code];
    const skuEl = document.getElementById(`appLineSku_${idx}`);
    const descEl = document.getElementById(`appLineDesc_${idx}`);
    if (skuEl) skuEl.value = match.internal_sku;
    if (descEl) descEl.value = match.description;
  }
}

async function submitNewAppointment() {
  const token = getAuthToken();
  const supplier_id = document.getElementById('appSupplierSelect').value;
  const purchase_order_number = document.getElementById('appPoNumber').value.trim();
  const scheduled_date = document.getElementById('appScheduledDate').value;
  const scheduled_time_slot = document.getElementById('appTimeSlot').value;
  const dock_number = document.getElementById('appDockNumber').value;
  const driver_name = document.getElementById('appDriverName').value.trim();
  const vehicle_plate = document.getElementById('appVehiclePlate').value.trim();
  const carrier_name = document.getElementById('appCarrierName').value.trim();

  if (!supplier_id || !scheduled_date || !scheduled_time_slot) {
    alert('Proveedor, fecha de entrega y franja horaria son obligatorios.');
    return;
  }

  const tbody = document.getElementById('appLinesTableBody');
  const rows = tbody ? Array.from(tbody.children) : [];
  const lines = [];

  rows.forEach((r, i) => {
    const part = r.querySelector('input[placeholder="CDS-1001"]')?.value.trim().toUpperCase();
    const sku = r.querySelector('input[placeholder="SKU-101"]')?.value.trim().toUpperCase();
    const desc = r.querySelector('input[placeholder="Descripción producto"]')?.value.trim();
    const qty = Number(r.querySelector('input[type="number"]')?.value || 1);

    if (sku && qty > 0) {
      lines.push({
        po_line_number: i + 1,
        supplier_part_number: part || null,
        internal_sku: sku,
        description: desc || 'Pieza pre-cargada',
        expected_qty: qty,
        suggested_location: 'PAS-01-RACK-02-N1'
      });
    }
  });

  const payload = {
    supplier_id,
    purchase_order_number,
    scheduled_date,
    scheduled_time_slot,
    dock_number,
    driver_name,
    vehicle_plate,
    carrier_name,
    lines
  };

  try {
    const res = await fetch('/api/suppliers/appointments', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`
      },
      body: JSON.stringify(payload)
    });

    if (res.ok) {
      showQuickNotificationToast('📅 ¡Turno registrado exitosamente!');
      closeModal('modalAppointmentNew');
      loadAppointmentsList();
    } else {
      const err = await res.json();
      alert(err.error || 'Error al registrar turno.');
    }
  } catch (e) {
    alert('Error al conectar con el servidor.');
  }
}

// 8.6 Ingesta Rápida en Control de Ingreso (modalNewOrder)
async function loadSuppliersSelect(targetId = 'manualSupplierSelect') {
  const token = getAuthToken();
  const select = document.getElementById(targetId);
  if (!select || !token) return;

  try {
    const res = await fetch('/api/suppliers', {
      headers: { 'Authorization': `Bearer ${token}` }
    });
    if (!res.ok) return;

    cachedSuppliers = await res.json();
    select.innerHTML = targetId === 'manualSupplierSelect'
      ? '<option value="">-- Proveedor Ocasional / Sin Registrar --</option>'
      : '<option value="">Seleccione proveedor...</option>';

    cachedSuppliers.forEach(s => {
      const opt = document.createElement('option');
      opt.value = s.id;
      opt.innerText = `${s.name} (CUIT: ${s.tax_id})`;
      select.appendChild(opt);
    });
  } catch (e) {
    console.error('Error poblando select de proveedores:', e);
  }
}

async function onManualSupplierChanged() {
  const select = document.getElementById('manualSupplierSelect');
  const badgeContainer = document.getElementById('supplierRemitoBadgeContainer');
  const remitoBadge = document.getElementById('manualSupplierRemitoBadge');

  const supId = select ? select.value : null;
  if (!supId) {
    badgeContainer?.classList.add('hidden');
    cachedSupplierPartsMap = {};
    return;
  }

  const sup = cachedSuppliers.find(s => s.id === supId);
  if (sup) {
    badgeContainer?.classList.remove('hidden');
    if (remitoBadge) remitoBadge.innerText = sup.remito_type || 'STANDARD';

    const token = getAuthToken();
    try {
      const res = await fetch(`/api/suppliers/${supId}/parts`, {
        headers: { 'Authorization': `Bearer ${token}` }
      });
      if (res.ok) {
        const parts = await res.json();
        cachedSupplierPartsMap = {};
        parts.forEach(p => {
          cachedSupplierPartsMap[p.part_number.toUpperCase()] = p;
        });
      }
    } catch (err) {
      console.error('Error cargando catálogo del proveedor:', err);
    }
  }
}

function onManualLineSkuInput(inputEl, idx) {
  const val = inputEl.value.trim().toUpperCase();
  if (!manualOrderLines[idx]) return;

  manualOrderLines[idx].sku = val;

  if (cachedSupplierPartsMap[val]) {
    const match = cachedSupplierPartsMap[val];
    manualOrderLines[idx].supplierPartNumber = val;
    manualOrderLines[idx].sku = match.internal_sku;
    manualOrderLines[idx].description = match.description;
    manualOrderLines[idx].sourceLocation = match.default_location;

    const descEl = document.getElementById(`lineDesc_${idx}`);
    const locEl = document.getElementById(`lineLoc_${idx}`);
    if (descEl) descEl.value = match.description;
    if (locEl) locEl.value = match.default_location;

    showQuickNotificationToast(`✨ Part Number "${val}" ➔ SKU Interno "${match.internal_sku}"`);
  }
}

async function openTodayAppointmentsModal() {
  const token = getAuthToken();
  const listContainer = document.getElementById('todayAppointmentsPickerList');
  if (!listContainer) return;
  listContainer.innerHTML = '<div class="text-center p-4 text-slate-400">Consultando turnos de hoy...</div>';
  openModal('modalTodayAppointmentsPicker');

  try {
    const res = await fetch('/api/suppliers/appointments/today-approved', {
      headers: { 'Authorization': `Bearer ${token}` }
    });

    if (!res.ok) {
      listContainer.innerHTML = '<div class="text-center p-4 text-red-500">Error al cargar turnos.</div>';
      return;
    }

    cachedTodayAppointments = await res.json();

    if (cachedTodayAppointments.length === 0) {
      listContainer.innerHTML = `
        <div class="p-6 text-center text-slate-500 space-y-1">
          <i data-lucide="calendar-x" class="w-8 h-8 text-slate-300 mx-auto"></i>
          <div class="font-bold">No hay turnos programados ni aprobados para hoy.</div>
          <p class="text-[11px] text-slate-400">Puedes cargar el ingreso manualmente con auto-traducción de Part Number a SKU.</p>
        </div>
      `;
      refreshIcons();
      return;
    }

    listContainer.innerHTML = '';
    cachedTodayAppointments.forEach(a => {
      const lines = a.lines || [];
      const totalUnits = lines.reduce((acc, l) => acc + Number(l.expected_qty || 0), 0);

      const div = document.createElement('div');
      div.className = 'p-3 bg-slate-50 hover:bg-emerald-50/60 border-2 border-slate-200 hover:border-emerald-500 rounded-xl transition cursor-pointer space-y-2';
      div.onclick = () => importAppointmentToManualOrder(a.id);
      div.innerHTML = `
        <div class="flex items-center justify-between">
          <div class="flex items-center gap-1.5">
            <span class="font-mono font-black text-xs text-purple-900 bg-purple-100 px-2 py-0.5 rounded">${a.appointment_number}</span>
            <span class="text-xs font-bold text-slate-800">${a.supplier_name}</span>
          </div>
          <span class="px-2 py-0.5 rounded text-[10px] font-black bg-emerald-100 text-emerald-900">${a.dock_number || 'MUELLE-IN-01'}</span>
        </div>
        <div class="flex items-center justify-between text-[11px] text-slate-500">
          <span>Horario: <strong class="text-slate-700">${a.scheduled_time_slot}</strong> • OC: <strong class="text-slate-800">${a.purchase_order_number || 'S/N'}</strong></span>
          <span class="font-bold text-emerald-800">${lines.length} líneas (${totalUnits} UN)</span>
        </div>
        <div class="text-[10px] text-emerald-700 font-bold flex items-center justify-end gap-1">
          <span>📥 Clic para importar este turno</span> ➔
        </div>
      `;
      listContainer.appendChild(div);
    });

    refreshIcons();
  } catch (e) {
    listContainer.innerHTML = '<div class="text-center p-4 text-red-500">Error de conexión.</div>';
  }
}

async function importAppointmentToManualOrder(appointmentId) {
  const app = cachedTodayAppointments.find(x => x.id === appointmentId);
  if (!app) return;

  window.__currentLoadedAppointmentId = app.id;
  document.getElementById('manualOrderNum').value = `REC-${app.appointment_number}`;
  document.getElementById('manualSourceLoc').value = app.dock_number || 'MUELLE-IN-01';

  const select = document.getElementById('manualSupplierSelect');
  if (select) {
    select.value = app.supplier_id;
    await onManualSupplierChanged();
  }

  const lines = app.lines || [];
  if (lines.length > 0) {
    manualOrderLines = lines.map(l => ({
      sku: l.internal_sku,
      supplierPartNumber: l.supplier_part_number || null,
      description: l.description || '',
      expectedQty: Number(l.expected_qty || 1),
      sourceLocation: l.suggested_location || app.dock_number || 'MUELLE-IN-01'
    }));
  }

  closeModal('modalTodayAppointmentsPicker');
  renderManualOrderLines();
  showQuickNotificationToast(`📥 ¡Turno ${app.appointment_number} importado! ${lines.length} líneas pre-cargadas listas.`);
}

// =========================================================================
// 9. MÓDULO WMS DE UBICACIONES, RECORRIDO DE PICKING & MÓDULO LS02
// =========================================================================

let cachedStorageBins = [];
let debounceBinsFilterTimer = null;
let currentLoadedLS02Bin = null;

function checkWmsStockModuleVisibility() {
  const btnStock = document.getElementById('tabCentralStockBtn');
  if (!btnStock) return;
  const hasModule = Boolean(
    currentUser?.role === 'SUPERADMIN' ||
    currentTenant?.hasWmsStockModule ||
    currentUser?.has_wms_stock_module
  );

  if (hasModule) {
    btnStock.classList.remove('hidden');
    btnStock.classList.add('flex');
    updateStorageBinsBadgeCount();
    updateProductsBadgeCount();
  } else {
    btnStock.classList.add('hidden');
    btnStock.classList.remove('flex');
    const modStock = document.getElementById('centralModuleStock');
    if (modStock && !modStock.classList.contains('hidden')) {
      switchCentralModule('dashboard');
    }
  }
}

async function updateStorageBinsBadgeCount() {
  const token = getAuthToken();
  if (!token) return;
  try {
    const res = await fetch('/api/wms/bins', { headers: { 'Authorization': `Bearer ${token}` } });
    if (!res.ok) return;
    const bins = await res.json();
    const badge = document.getElementById('badgeStorageBinsCount');
    if (badge) badge.innerText = bins.length;
  } catch (e) {}
}

async function loadWmsStorageBinsList() {
  const token = getAuthToken();
  if (!token) return;

  const q = document.getElementById('wmsBinsSearchInput')?.value.trim() || '';
  const type = document.getElementById('wmsBinsFilterType')?.value || '';
  const blocked = document.getElementById('wmsBinsFilterBlocked')?.value === 'blocked' ? 'true' : '';

  const tbody = document.getElementById('wmsStorageBinsTableBody');
  if (tbody) {
    tbody.innerHTML = '<tr><td colspan="6" class="p-8 text-center text-slate-400 font-semibold"><i data-lucide="loader-2" class="w-5 h-5 animate-spin mx-auto mb-1 text-amber-600"></i> Cargando ubicaciones de almacén...</td></tr>';
    refreshIcons();
  }

  try {
    const queryParams = new URLSearchParams();
    if (q) queryParams.append('q', q);
    if (type) queryParams.append('type', type);
    if (blocked) queryParams.append('blocked', blocked);

    const res = await fetch(`/api/wms/bins?${queryParams.toString()}`, {
      headers: { 'Authorization': `Bearer ${token}` }
    });

    if (!res.ok) {
      if (tbody) tbody.innerHTML = '<tr><td colspan="6" class="p-8 text-center text-red-500 font-bold">No se pudieron cargar las ubicaciones. Verifique la suscripción al módulo WMS.</td></tr>';
      return;
    }

    const bins = await res.json();
    cachedStorageBins = bins;

    // Actualizar KPIs
    const totalBins = bins.length;
    const routesSet = new Set(bins.map(b => b.picking_sort_order));
    const blockedCount = bins.filter(b => b.is_putaway_blocked || b.is_picking_blocked).length;
    const totalUnits = bins.reduce((sum, b) => sum + Number(b.total_stock_qty || 0), 0);

    const kpiBinsEl = document.getElementById('wmsKpiTotalBins');
    const kpiRoutesEl = document.getElementById('wmsKpiRoutesCount');
    const kpiBlockedEl = document.getElementById('wmsKpiBlockedBins');
    const kpiUnitsEl = document.getElementById('wmsKpiTotalUnits');
    const badgeCountEl = document.getElementById('badgeStorageBinsCount');

    if (kpiBinsEl) kpiBinsEl.innerText = totalBins;
    if (kpiRoutesEl) kpiRoutesEl.innerText = routesSet.size;
    if (kpiBlockedEl) kpiBlockedEl.innerText = blockedCount;
    if (kpiUnitsEl) kpiUnitsEl.innerText = totalUnits.toLocaleString();
    if (badgeCountEl) badgeCountEl.innerText = totalBins;

    if (!tbody) return;

    if (bins.length === 0) {
      tbody.innerHTML = `
        <tr>
          <td colspan="6" class="p-8 text-center text-slate-400">
            <i data-lucide="map-pin-off" class="w-8 h-8 mx-auto mb-2 text-slate-300"></i>
            <div class="font-bold text-sm text-slate-700">No hay ubicaciones registradas</div>
            <div class="text-xs text-slate-400 mt-1">Crea una nueva posición o importa tus pasillos desde Excel.</div>
            <div class="mt-3 flex items-center justify-center gap-2">
              <button onclick="openNewStorageBinModal()" class="px-3 py-1.5 bg-amber-600 text-white rounded-lg text-xs font-bold">+ Nueva Ubicación</button>
              <button onclick="openBulkStorageBinsModal()" class="px-3 py-1.5 bg-indigo-50 text-indigo-700 border border-indigo-200 rounded-lg text-xs font-bold">📋 Carga Masiva (Excel)</button>
            </div>
          </td>
        </tr>
      `;
      refreshIcons();
      return;
    }

    tbody.innerHTML = '';
    bins.forEach(bin => {
      const isBlocked = bin.is_putaway_blocked || bin.is_picking_blocked;
      let statusHtml = '<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800"><span class="w-1.5 h-1.5 rounded-full bg-emerald-500"></span> Operativa</span>';

      if (bin.is_putaway_blocked && bin.is_picking_blocked) {
        statusHtml = `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-red-100 text-red-900 border border-red-300" title="${bin.block_reason || 'Bloqueo total'}"><span class="w-1.5 h-1.5 rounded-full bg-red-600 animate-ping"></span> Bloqueo Total</span>`;
      } else if (bin.is_putaway_blocked) {
        statusHtml = `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-rose-100 text-rose-900 border border-rose-300" title="${bin.block_reason || 'Bloqueo entrada'}"><span class="w-1.5 h-1.5 rounded-full bg-rose-500"></span> Bloqueo Entrada</span>`;
      } else if (bin.is_picking_blocked) {
        statusHtml = `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-900 border border-amber-300" title="${bin.block_reason || 'Bloqueo salida'}"><span class="w-1.5 h-1.5 rounded-full bg-amber-500"></span> Bloqueo Salida</span>`;
      }

      const totalQty = Number(bin.total_stock_qty || 0);
      const availQty = Number(bin.total_available_qty || 0);

      const tr = document.createElement('tr');
      tr.className = `hover:bg-slate-50 transition ${isBlocked ? 'bg-rose-50/20' : ''}`;

      const tagsHtml = [];
      if (bin.allow_mixed_storage === false) {
        tagsHtml.push('<span class="px-1.5 py-0.2 rounded text-[9px] font-black bg-purple-100 text-purple-800 border border-purple-200" title="Ubicación Monoproducto (1 solo SKU a la vez)">Solo 1 SKU</span>');
      }
      if (bin.exclude_from_picking_ot) {
        tagsHtml.push('<span class="px-1.5 py-0.2 rounded text-[9px] font-black bg-rose-100 text-rose-800 border border-rose-200" title="Excluida al generar OT de Picking (Almacenamiento/Reserva)">🚫 No Picking OT</span>');
      }
      if (bin.aisle_tag_code || bin.aisle_tag_image) {
        const isImg = bin.aisle_tag_image && (bin.aisle_tag_image.startsWith('data:') || bin.aisle_tag_image.startsWith('http') || bin.aisle_tag_image.startsWith('/'));
        tagsHtml.push(`
          <span onclick="openStorageBinLS02Modal('${bin.id}')" class="cursor-pointer inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[9px] font-black bg-emerald-100 hover:bg-emerald-200 text-emerald-800 border border-emerald-300 transition shadow-2xs" title="Tag AR: ${bin.aisle_tag_name || bin.aisle_tag_code || ''} (Clic para modificar)">
            ${isImg ? `<img src="${bin.aisle_tag_image}" class="w-3.5 h-3.5 rounded object-cover">` : `<span class="text-xs">${bin.aisle_tag_image || '🏷️'}</span>`}
            <span>${bin.aisle_tag_code || 'TAG AR'}</span>
          </span>
        `);
      } else {
        tagsHtml.push(`
          <button type="button" onclick="openStorageBinLS02Modal('${bin.id}')" class="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[9px] font-bold bg-slate-100 hover:bg-emerald-50 text-slate-500 hover:text-emerald-700 border border-slate-200 hover:border-emerald-300 transition" title="Asignar Tag de Pasillo (Foto/Dibujo)">
            <span>🏷️ + Tag</span>
          </button>
        `);
      }

      tr.innerHTML = `
        <td class="p-3">
          <div class="flex items-center gap-2">
            <span class="w-7 h-7 rounded-lg bg-amber-50 text-amber-800 font-mono font-black text-xs flex items-center justify-center border border-amber-200 shadow-2xs">
              <i data-lucide="map-pin" class="w-3.5 h-3.5"></i>
            </span>
            <div>
              <div class="flex items-center gap-1.5">
                <span class="font-mono font-black text-sm text-slate-900 cursor-pointer hover:text-amber-700 transition" onclick="openStorageBinLS02Modal('${bin.id}')" title="Clic para ver o modificar en módulo LS02">
                  ${bin.location_code}
                </span>
                ${tagsHtml.join(' ')}
              </div>
              <div class="text-[10px] text-slate-400 font-medium">${bin.bin_type || 'PALLET_STD'}</div>
            </div>
          </div>
        </td>
        <td class="p-3 text-center">
          <div class="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-amber-50 text-amber-900 border border-amber-300 font-mono font-black text-xs shadow-2xs">
            <i data-lucide="route" class="w-3 h-3 text-amber-600"></i>
            <span>${bin.picking_sort_order}</span>
            <button onclick="quickChangePickOrder('${bin.id}', ${bin.picking_sort_order})" type="button" class="ml-1 text-slate-400 hover:text-amber-800" title="Cambiar orden de recorrido">
              <i data-lucide="pencil" class="w-2.5 h-2.5"></i>
            </button>
          </div>
        </td>
        <td class="p-3">
          <div class="font-bold text-slate-800 text-[11px]">${bin.storage_type}</div>
          <div class="text-[10px] text-slate-400 uppercase tracking-wider">${bin.storage_section || 'GENERAL'}</div>
        </td>
        <td class="p-3">
          ${statusHtml}
          ${bin.block_reason ? `<div class="text-[9px] text-rose-700 truncate max-w-[140px] mt-0.5" title="${bin.block_reason}">⚠️ ${bin.block_reason}</div>` : ''}
        </td>
        <td class="p-3">
          ${totalQty > 0 ? `
            <div class="space-y-0.5">
              <div class="font-black text-xs text-slate-900 font-mono">
                ${totalQty} <span class="text-[10px] text-slate-500 font-normal">UN</span>
                <span class="text-[10px] font-bold text-emerald-700 ml-1">(${availQty} disp.)</span>
              </div>
              <div class="text-[10px] text-slate-400 font-medium">${bin.sku_count} artículo(s)</div>
            </div>
          ` : `
            <span class="text-[10px] font-semibold text-slate-400 italic">Posición Vacía</span>
          `}
        </td>
        <td class="p-3 text-right">
          <div class="flex items-center justify-end gap-1.5">
            <button onclick="openStorageBinLS02Modal('${bin.id}')" type="button" class="px-2.5 py-1 bg-amber-50 hover:bg-amber-100 text-amber-900 border border-amber-200 rounded-lg text-xs font-bold shadow-2xs flex items-center gap-1 transition" title="Modificar ubicación en módulo LS02">
              <i data-lucide="edit" class="w-3 h-3 text-amber-700"></i>
              <span>Modificar (LS02)</span>
            </button>
            <button onclick="deleteStorageBin('${bin.id}', '${bin.location_code}')" type="button" class="p-1 text-slate-300 hover:text-rose-600 hover:bg-rose-50 rounded transition" title="Eliminar ubicación">
              <i data-lucide="trash-2" class="w-3.5 h-3.5"></i>
            </button>
          </div>
        </td>
      `;
      tbody.appendChild(tr);
    });

    refreshIcons();
  } catch (err) {
    console.error('Error cargando ubicaciones:', err);
    if (tbody) tbody.innerHTML = '<tr><td colspan="6" class="p-8 text-center text-red-500 font-bold">Error de conexión al cargar ubicaciones.</td></tr>';
  }
}

function debounceFilterStorageBins() {
  clearTimeout(debounceBinsFilterTimer);
  debounceBinsFilterTimer = setTimeout(() => {
    loadWmsStorageBinsList();
  }, 250);
}

// 9.2 Módulo WM LS02 / LS02N
async function openStorageBinLS02Modal(binId) {
  const token = getAuthToken();
  if (!token) return;

  try {
    const res = await fetch(`/api/wms/bins/${binId}`, {
      headers: { 'Authorization': `Bearer ${token}` }
    });

    if (!res.ok) {
      alert('No se pudo cargar la ubicación seleccionada.');
      return;
    }

    const data = await res.json();
    currentLoadedLS02Bin = data;

    const bin = data.bin;
    document.getElementById('ls02BinId').value = bin.id;
    document.getElementById('ls02BinCodeHeader').innerText = bin.location_code;
    document.getElementById('ls02LocationCode').value = bin.location_code;
    document.getElementById('ls02PickingSortOrder').value = bin.picking_sort_order;
    document.getElementById('ls02StorageType').value = bin.storage_type || 'RACK_PICKING';
    document.getElementById('ls02StorageSection').value = bin.storage_section || '';
    document.getElementById('ls02BinType').value = bin.bin_type || 'PALLET_STD';
    document.getElementById('ls02MaxCapacity').value = bin.max_capacity_units || 100;
    document.getElementById('ls02MaxWeight').value = bin.max_weight_kg || 1000;
    document.getElementById('ls02PutawayBlock').checked = Boolean(bin.is_putaway_blocked);
    document.getElementById('ls02RemovalBlock').checked = Boolean(bin.is_picking_blocked);
    document.getElementById('ls02AllowMixedStorage').checked = bin.allow_mixed_storage !== false;
    document.getElementById('ls02ExcludeFromPicking').checked = Boolean(bin.exclude_from_picking_ot);
    document.getElementById('ls02BlockReason').value = bin.block_reason || '';
    document.getElementById('ls02Notes').value = bin.notes || '';

    // Datos del Tag de Pasillo para Realidad Aumentada
    document.getElementById('ls02BinTagCode').value = bin.aisle_tag_code || '';
    document.getElementById('ls02BinTagName').value = bin.aisle_tag_name || '';
    document.getElementById('ls02BinTagImage').value = bin.aisle_tag_image || '';
    updateBinTagPreviewUI('ls02', bin.aisle_tag_code, bin.aisle_tag_name, bin.aisle_tag_image);

    // Renderizar pestaña de Stock
    const stockTbody = document.getElementById('ls02StockTableBody');
    const badgeStock = document.getElementById('badgeLs02StockCount');
    const stocks = data.stocks || [];
    if (badgeStock) badgeStock.innerText = stocks.length;

    if (stockTbody) {
      stockTbody.innerHTML = '';
      if (stocks.length === 0) {
        stockTbody.innerHTML = '<tr><td colspan="6" class="p-4 text-center text-slate-400 italic">No hay stock almacenado en esta ubicación.</td></tr>';
      } else {
        stocks.forEach(s => {
          const tr = document.createElement('tr');
          tr.className = 'hover:bg-slate-50 transition';
          tr.innerHTML = `
            <td class="p-2.5 font-mono font-bold text-slate-900">${s.sku}</td>
            <td class="p-2.5 text-slate-600 truncate max-w-[160px]">${s.description || '-'}</td>
            <td class="p-2.5 font-mono text-slate-500">${s.batch_number || 'LOTE-STD'}</td>
            <td class="p-2.5 text-right font-black text-slate-900 font-mono">${s.total_qty}</td>
            <td class="p-2.5 text-right font-black text-emerald-700 font-mono">${s.available_qty}</td>
            <td class="p-2.5 text-right">
              <div class="flex items-center justify-end gap-1">
                <button type="button" onclick="openStockTransferModal('${bin.id}', '${bin.location_code}', '${s.sku}', '${s.batch_number}', ${s.available_qty})" class="px-2 py-0.5 bg-blue-50 text-blue-700 border border-blue-200 rounded text-[10px] font-bold hover:bg-blue-100" title="Trasladar mercadería a otra ubicación">
                  Trasladar
                </button>
                <button type="button" onclick="openStockAdjustModal('${bin.id}', '${bin.location_code}', '${s.sku}', '${s.description || ''}', '${s.batch_number}', ${s.total_qty})" class="px-2 py-0.5 bg-amber-50 text-amber-800 border border-amber-200 rounded text-[10px] font-bold hover:bg-amber-100" title="Ajustar cantidad física">
                  Ajustar
                </button>
              </div>
            </td>
          `;
          stockTbody.appendChild(tr);
        });
      }
    }

    // Renderizar pestaña de Kardex
    const kardexList = document.getElementById('ls02KardexList');
    const movements = data.recentMovements || [];
    if (kardexList) {
      kardexList.innerHTML = '';
      if (movements.length === 0) {
        kardexList.innerHTML = '<div class="p-4 text-center text-slate-400 italic bg-slate-50 rounded-xl">Sin movimientos registrados aún.</div>';
      } else {
        movements.forEach(m => {
          const div = document.createElement('div');
          div.className = 'p-2 bg-slate-50 rounded-xl border border-slate-200 flex items-center justify-between text-[11px]';
          div.innerHTML = `
            <div class="space-y-0.5">
              <div class="flex items-center gap-1.5 font-bold text-slate-800">
                <span class="px-1.5 py-0.2 rounded text-[9px] font-black ${m.movement_type === 'INVENTORY_INITIAL' ? 'bg-blue-100 text-blue-900' : m.movement_type === 'TRANSFER_BIN' ? 'bg-purple-100 text-purple-900' : 'bg-emerald-100 text-emerald-900'}">${m.movement_type}</span>
                <span>${m.sku} (Cant: ${m.quantity})</span>
              </div>
              <div class="text-[10px] text-slate-400 font-mono">${new Date(m.created_at).toLocaleString('es-AR')} • ${m.notes || ''}</div>
            </div>
            <span class="text-[10px] font-semibold text-slate-500">${m.user_name || 'Sistema'}</span>
          `;
          kardexList.appendChild(div);
        });
      }
    }

    switchLs02Tab('bin');
    openModal('modalStorageBinLS02');
    refreshIcons();
  } catch (err) {
    console.error('Error abriendo LS02:', err);
    alert('Error al abrir la transacción LS02.');
  }
}

function switchLs02Tab(tabName) {
  const tabBin = document.getElementById('ls02TabContentBin');
  const tabStock = document.getElementById('ls02TabContentStock');
  const tabKardex = document.getElementById('ls02TabContentKardex');

  const btnBin = document.getElementById('tabBtnLs02Bin');
  const btnStock = document.getElementById('tabBtnLs02Stock');
  const btnKardex = document.getElementById('tabBtnLs02Kardex');

  [tabBin, tabStock, tabKardex].forEach(t => t?.classList.add('hidden'));
  [btnBin, btnStock, btnKardex].forEach(b => {
    if (b) b.className = 'px-4 py-2 text-slate-600 hover:text-slate-900 rounded-t-lg transition flex items-center gap-1.5';
  });

  if (tabName === 'stock') {
    tabStock?.classList.remove('hidden');
    if (btnStock) btnStock.className = 'px-4 py-2 border-b-2 border-amber-600 text-amber-800 bg-amber-50/50 rounded-t-lg transition flex items-center gap-1.5';
  } else if (tabName === 'kardex') {
    tabKardex?.classList.remove('hidden');
    if (btnKardex) btnKardex.className = 'px-4 py-2 border-b-2 border-amber-600 text-amber-800 bg-amber-50/50 rounded-t-lg transition flex items-center gap-1.5';
  } else {
    tabBin?.classList.remove('hidden');
    if (btnBin) btnBin.className = 'px-4 py-2 border-b-2 border-amber-600 text-amber-800 bg-amber-50/50 rounded-t-lg transition flex items-center gap-1.5';
  }

  refreshIcons();
}

async function saveStorageBinLS02() {
  const token = getAuthToken();
  const binId = document.getElementById('ls02BinId').value;
  if (!token || !binId) return;

  const payload = {
    picking_sort_order: Number(document.getElementById('ls02PickingSortOrder').value) || 9999,
    storage_type: document.getElementById('ls02StorageType').value,
    storage_section: document.getElementById('ls02StorageSection').value.trim(),
    bin_type: document.getElementById('ls02BinType').value,
    max_capacity_units: Number(document.getElementById('ls02MaxCapacity').value) || 100,
    max_weight_kg: Number(document.getElementById('ls02MaxWeight').value) || 1000,
    is_putaway_blocked: document.getElementById('ls02PutawayBlock').checked,
    is_picking_blocked: document.getElementById('ls02RemovalBlock').checked,
    allow_mixed_storage: document.getElementById('ls02AllowMixedStorage')?.checked !== false,
    exclude_from_picking_ot: Boolean(document.getElementById('ls02ExcludeFromPicking')?.checked),
    block_reason: document.getElementById('ls02BlockReason').value.trim(),
    notes: document.getElementById('ls02Notes').value.trim(),
    aisle_tag_code: document.getElementById('ls02BinTagCode')?.value.trim() || null,
    aisle_tag_name: document.getElementById('ls02BinTagName')?.value.trim() || null,
    aisle_tag_image: document.getElementById('ls02BinTagImage')?.value || null
  };

  try {
    const res = await fetch(`/api/wms/bins/${binId}`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`
      },
      body: JSON.stringify(payload)
    });

    let data;
    try {
      data = await res.json();
    } catch (_) {
      data = { error: `Error del servidor HTTP ${res.status}.` };
    }

    if (res.ok) {
      showQuickNotificationToast(`💾 Ubicación ${data.location_code} guardada con éxito (Orden: ${data.picking_sort_order}).`);
      closeModal('modalStorageBinLS02');
      loadWmsStorageBinsList();
    } else {
      alert(data.error || 'Error al guardar los cambios de la ubicación.');
    }
  } catch (err) {
    console.error('Error saveStorageBinLS02:', err);
    alert('Error de conexión al guardar cambios.');
  }
}

async function quickChangePickOrder(binId, currentOrder) {
  const newOrder = prompt(`Modificar Orden de Recorrido de Picking:\n\nDefine el número de parada para esta ubicación (ej: 20, 21, 22):`, currentOrder);
  if (newOrder === null || newOrder.trim() === '') return;

  const parsed = parseInt(newOrder.trim(), 10);
  if (isNaN(parsed)) {
    alert('Debe ingresar un valor numérico.');
    return;
  }

  const token = getAuthToken();
  try {
    const res = await fetch(`/api/wms/bins/${binId}`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`
      },
      body: JSON.stringify({ picking_sort_order: parsed })
    });
    if (res.ok) {
      showQuickNotificationToast(`🔢 Orden de recorrido actualizado a ${parsed}.`);
      loadWmsStorageBinsList();
    } else {
      const d = await res.json();
      alert(d.error || 'Error al actualizar orden.');
    }
  } catch (e) {
    alert('Error de conexión.');
  }
}

async function deleteStorageBin(binId, binCode) {
  const ok = confirm(`¿Está seguro de eliminar la ubicación "${binCode}"?\n\nEsta acción no se puede deshacer.`);
  if (!ok) return;

  const token = getAuthToken();
  try {
    const res = await fetch(`/api/wms/bins/${binId}`, {
      method: 'DELETE',
      headers: { 'Authorization': `Bearer ${token}` }
    });

    const data = await res.json();
    if (res.ok) {
      showQuickNotificationToast(`🗑 Ubicación "${binCode}" eliminada.`);
      loadWmsStorageBinsList();
    } else {
      alert(data.error || 'No se pudo eliminar la ubicación.');
    }
  } catch (e) {
    alert('Error de conexión al eliminar.');
  }
}

// 9.3 Alta de Nueva Ubicación
function openNewStorageBinModal() {
  document.getElementById('newBinCode').value = '';
  document.getElementById('newBinPickOrder').value = '20';
  document.getElementById('newBinType').value = 'RACK_PICKING';
  document.getElementById('newBinSection').value = 'GENERAL';
  const mixedCheck = document.getElementById('newBinAllowMixed');
  if (mixedCheck) mixedCheck.checked = true;
  const exclCheck = document.getElementById('newBinExcludePicking');
  if (exclCheck) exclCheck.checked = false;

  // Resetear Tag AR
  const tagCode = document.getElementById('newBinTagCode');
  if (tagCode) tagCode.value = '';
  const tagName = document.getElementById('newBinTagName');
  if (tagName) tagName.value = '';
  const tagImg = document.getElementById('newBinTagImage');
  if (tagImg) tagImg.value = '';
  const tagFile = document.getElementById('newBinTagImageFile');
  if (tagFile) tagFile.value = '';
  updateBinTagPreviewUI('new', '', '', '');

  openModal('modalNewStorageBin');
}

async function submitNewStorageBin() {
  const code = document.getElementById('newBinCode').value.trim();
  const pickOrder = Number(document.getElementById('newBinPickOrder').value) || 9999;
  const storageType = document.getElementById('newBinType').value;
  const storageSection = document.getElementById('newBinSection').value.trim() || 'GENERAL';
  const allowMixed = document.getElementById('newBinAllowMixed')?.checked !== false;
  const excludePicking = Boolean(document.getElementById('newBinExcludePicking')?.checked);

  const aisleTagCode = document.getElementById('newBinTagCode')?.value.trim() || null;
  const aisleTagName = document.getElementById('newBinTagName')?.value.trim() || null;
  const aisleTagImage = document.getElementById('newBinTagImage')?.value || null;

  if (!code) {
    alert('Debe ingresar el código de ubicación (ej: 01-01-01).');
    return;
  }

  const token = getAuthToken();
  try {
    const res = await fetch('/api/wms/bins', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`
      },
      body: JSON.stringify({
        location_code: code,
        picking_sort_order: pickOrder,
        storage_type: storageType,
        storage_section: storageSection,
        allow_mixed_storage: allowMixed,
        exclude_from_picking_ot: excludePicking,
        aisle_tag_code: aisleTagCode,
        aisle_tag_name: aisleTagName,
        aisle_tag_image: aisleTagImage
      })
    });

    let data;
    try {
      data = await res.json();
    } catch (_) {
      data = { error: `Error del servidor HTTP ${res.status}.` };
    }

    if (res.ok) {
      showQuickNotificationToast(`📍 Ubicación "${data.location_code}" creada exitosamente.`);
      closeModal('modalNewStorageBin');
      loadWmsStorageBinsList();
    } else {
      alert(data.error || 'Error al crear la ubicación.');
    }
  } catch (e) {
    console.error('Error submitNewStorageBin:', e);
    alert('Error de conexión al guardar la ubicación.');
  }
}

// ============================================================================
// HELPERS: FOTO / DIBUJO DEL TAG DE PASILLO (REALIDAD AUMENTADA CON COMPRESIÓN)
// ============================================================================
function handleBinTagImageUpload(event, mode) {
  const file = event.target.files && event.target.files[0];
  if (!file) return;

  const reader = new FileReader();
  reader.onload = function(e) {
    const rawData = e.target.result;
    const img = new Image();
    img.onload = function() {
      // Redimensionar a máx 512px para carga ultrarrápida y mínimo peso
      const maxDim = 512;
      let width = img.width;
      let height = img.height;
      if (width > maxDim || height > maxDim) {
        if (width > height) {
          height = Math.round((height * maxDim) / width);
          width = maxDim;
        } else {
          width = Math.round((width * maxDim) / height);
          height = maxDim;
        }
      }
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0, width, height);
      const optimizedBase64 = canvas.toDataURL('image/jpeg', 0.85);

      const hiddenInput = document.getElementById(mode === 'new' ? 'newBinTagImage' : 'ls02BinTagImage');
      if (hiddenInput) hiddenInput.value = optimizedBase64;

      const code = document.getElementById(mode === 'new' ? 'newBinTagCode' : 'ls02BinTagCode')?.value || 'TAG-PASILLO';
      const name = document.getElementById(mode === 'new' ? 'newBinTagName' : 'ls02BinTagName')?.value || 'Foto cargada';
      updateBinTagPreviewUI(mode, code, name, optimizedBase64);
    };
    img.src = rawData;
  };
  reader.readAsDataURL(file);
}


function selectPresetTagIcon(emoji, mode) {
  if (!emoji) return;
  const hiddenInput = document.getElementById(mode === 'new' ? 'newBinTagImage' : 'ls02BinTagImage');
  if (hiddenInput) hiddenInput.value = emoji;

  const code = document.getElementById(mode === 'new' ? 'newBinTagCode' : 'ls02BinTagCode')?.value || 'TAG-PASILLO';
  const name = document.getElementById(mode === 'new' ? 'newBinTagName' : 'ls02BinTagName')?.value || 'Icono seleccionado';
  updateBinTagPreviewUI(mode, code, name, emoji);
}

function updateBinTagPreviewUI(mode, code, name, image) {
  const prefix = mode === 'new' ? 'newBinTag' : 'ls02BinTag';
  const box = document.getElementById(`${prefix}PreviewBox`);
  const imgEl = document.getElementById(`${prefix}PreviewImg`);
  const emojiEl = document.getElementById(`${prefix}PreviewEmoji`);
  const codeEl = document.getElementById(`${prefix}PreviewCode`);
  const nameEl = document.getElementById(`${prefix}PreviewName`);

  if (!box) return;

  if (code || name || image) {
    box.classList.remove('hidden');
    if (codeEl) codeEl.innerText = code || 'TAG-PASILLO';
    if (nameEl) nameEl.innerText = name || '';

    if (image && (image.startsWith('data:image') || image.startsWith('http') || image.startsWith('/'))) {
      if (imgEl) {
        imgEl.src = image;
        imgEl.classList.remove('hidden');
      }
      if (emojiEl) emojiEl.classList.add('hidden');
    } else {
      if (imgEl) imgEl.classList.add('hidden');
      if (emojiEl) {
        emojiEl.classList.remove('hidden');
        emojiEl.innerText = image || '🏷️';
      }
    }
  } else {
    box.classList.add('hidden');
  }
}

// ============================================================================
// VISTA PREVIA E IMPRESIÓN DEL CARTEL DE PASILLO CON MARCADOR AR Y DIBUJO
// ============================================================================
function previewAndPrintAisleTagCard(mode = 'ls02') {
  const code = document.getElementById(mode === 'new' ? 'newBinTagCode' : 'ls02BinTagCode')?.value.trim() || 'PASILLO 01';
  const name = document.getElementById(mode === 'new' ? 'newBinTagName' : 'ls02BinTagName')?.value.trim() || 'Zona Almacén';
  const image = document.getElementById(mode === 'new' ? 'newBinTagImage' : 'ls02BinTagImage')?.value || null;

  const titleEl = document.getElementById('printAisleTagTitle');
  const sectorEl = document.getElementById('printAisleTagSector');
  const imgEl = document.getElementById('printAisleTagImg');
  const emojiEl = document.getElementById('printAisleTagEmoji');
  const qrContainer = document.getElementById('printAisleTagQrCanvas');

  if (titleEl) titleEl.innerText = code.toUpperCase();
  if (sectorEl) sectorEl.innerText = name;

  if (image && (image.startsWith('data:image') || image.startsWith('http') || image.startsWith('/'))) {
    if (imgEl) { imgEl.src = image; imgEl.classList.remove('hidden'); }
    if (emojiEl) emojiEl.classList.add('hidden');
  } else {
    if (imgEl) imgEl.classList.add('hidden');
    if (emojiEl) { emojiEl.classList.remove('hidden'); emojiEl.innerText = image || '🏷️'; }
  }

  if (qrContainer && typeof QRCode !== 'undefined') {
    qrContainer.innerHTML = '';
    try {
      new QRCode(qrContainer, {
        text: `TAG-PASILLO:${code.toUpperCase()}`,
        width: 104,
        height: 104,
        correctLevel: QRCode.CorrectLevel.M
      });
    } catch (e) {
      console.warn('Error generando QR para tag:', e);
    }
  }

  openModal('modalPrintAisleTag');
  refreshIcons();
}

// 9.4 Carga Masiva de Ubicaciones (Excel / CSV / Manual)
let bulkBinsDropzoneInitialized = false;

function openBulkStorageBinsModal() {
  const textarea = document.getElementById('bulkBinsTextarea');
  const fileInput = document.getElementById('fileBulkStorageBins');
  const fileStatus = document.getElementById('bulkBinsFileStatus');
  const countBadge = document.getElementById('bulkBinsCountBadge');

  if (textarea) textarea.value = '';
  if (fileInput) fileInput.value = '';
  if (fileStatus) {
    fileStatus.innerHTML = 'Formatos soportados: .xlsx, .xls, .csv (Detecta automáticamente columnas Ubicación y Orden Picking)';
    fileStatus.className = 'text-[11px] text-slate-400';
  }
  if (countBadge) countBadge.classList.add('hidden');

  openModal('modalBulkStorageBins');
  refreshIcons();

  // Inicializar Drag and Drop una sola vez
  if (!bulkBinsDropzoneInitialized) {
    const dropzone = document.getElementById('dropzoneBulkStorageBins');
    if (dropzone) {
      ['dragenter', 'dragover'].forEach(eventName => {
        dropzone.addEventListener(eventName, (e) => {
          e.preventDefault();
          e.stopPropagation();
          dropzone.classList.add('border-indigo-600', 'bg-indigo-100/50');
        }, false);
      });

      ['dragleave', 'drop'].forEach(eventName => {
        dropzone.addEventListener(eventName, (e) => {
          e.preventDefault();
          e.stopPropagation();
          dropzone.classList.remove('border-indigo-600', 'bg-indigo-100/50');
        }, false);
      });

      dropzone.addEventListener('drop', (e) => {
        const dt = e.dataTransfer;
        const files = dt.files;
        if (files && files.length > 0) {
          parseStorageBinsUploadedFile(files[0]);
        }
      }, false);
    }
    bulkBinsDropzoneInitialized = true;
  }
}

// Descargar Plantilla Formato Excel (.xlsx)
function downloadStorageBinsTemplateExcel() {
  const sampleData = [
    { 'Ubicacion': '01-01-01', 'Orden_Picking': 20, 'Tipo_Almacen': 'RACK_PICKING', 'Tag_Pasillo': 'PASILLO 01', 'Imagen_Dibujo_Tag': '📦', 'Nombre_Tag': 'Sector Bebidas' },
    { 'Ubicacion': '01-01-02', 'Orden_Picking': 20, 'Tipo_Almacen': 'RACK_PICKING', 'Tag_Pasillo': 'PASILLO 01', 'Imagen_Dibujo_Tag': '📦', 'Nombre_Tag': 'Sector Bebidas' },
    { 'Ubicacion': '02-01-01', 'Orden_Picking': 20, 'Tipo_Almacen': 'RACK_PICKING', 'Tag_Pasillo': 'PASILLO 02', 'Imagen_Dibujo_Tag': '❄️', 'Nombre_Tag': 'Sector Frío' },
    { 'Ubicacion': '02-02-01', 'Orden_Picking': 21, 'Tipo_Almacen': 'RACK_PICKING', 'Tag_Pasillo': 'PASILLO 02', 'Imagen_Dibujo_Tag': '❄️', 'Nombre_Tag': 'Sector Frío' },
    { 'Ubicacion': '01-02-01', 'Orden_Picking': 21, 'Tipo_Almacen': 'RACK_PICKING', 'Tag_Pasillo': 'PASILLO 01', 'Imagen_Dibujo_Tag': '📦', 'Nombre_Tag': 'Sector Bebidas' },
    { 'Ubicacion': '03-01-01', 'Orden_Picking': 30, 'Tipo_Almacen': 'RACK_PULMON', 'Tag_Pasillo': 'PASILLO 03', 'Imagen_Dibujo_Tag': '🏗️', 'Nombre_Tag': 'Pulmón Altura' }
  ];

  if (window.XLSX && window.XLSX.utils) {
    try {
      const ws = XLSX.utils.json_to_sheet(sampleData);
      // Configurar anchos de columna
      ws['!cols'] = [
        { wch: 18 }, // Ubicacion
        { wch: 16 }, // Orden_Picking
        { wch: 18 }, // Tipo_Almacen
        { wch: 16 }, // Tag_Pasillo
        { wch: 22 }, // Imagen_Dibujo_Tag
        { wch: 20 }  // Nombre_Tag
      ];
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, 'Ubicaciones');
      XLSX.writeFile(wb, 'plantilla_ubicaciones_picking.xlsx');
      showQuickNotificationToast('📥 Plantilla Excel descargada con éxito.');
      return;
    } catch (err) {
      console.warn('Error exportando Excel con SheetJS, usando CSV fallback:', err);
    }
  }

  // Fallback a CSV si SheetJS no está disponible
  downloadStorageBinsTemplateCsv();
}

// Descargar Plantilla Formato CSV (.csv) con BOM UTF-8 para Excel
function downloadStorageBinsTemplateCsv() {
  const csvContent = '\uFEFF' + [
    'Ubicacion,Orden_Picking,Tipo_Almacen,Tag_Pasillo,Imagen_Dibujo_Tag,Nombre_Tag',
    '01-01-01,20,RACK_PICKING,PASILLO 01,📦,Sector Bebidas',
    '01-01-02,20,RACK_PICKING,PASILLO 01,📦,Sector Bebidas',
    '02-01-01,20,RACK_PICKING,PASILLO 02,❄️,Sector Frío',
    '02-02-01,21,RACK_PICKING,PASILLO 02,❄️,Sector Frío',
    '01-02-01,21,RACK_PICKING,PASILLO 01,📦,Sector Bebidas',
    '03-01-01,30,RACK_PULMON,PASILLO 03,🏗️,Pulmón Altura'
  ].join('\r\n');

  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const link = document.createElement('a');
  const url = URL.createObjectURL(blob);
  link.setAttribute('href', url);
  link.setAttribute('download', 'plantilla_ubicaciones_picking.csv');
  link.style.visibility = 'hidden';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);

  showQuickNotificationToast('📄 Plantilla CSV descargada con éxito.');
}

// Pegar Ejemplo Demo en el Textarea
function pasteSampleBulkStorageBins() {
  const sample = `01-01-01\t20\n01-01-02\t20\n02-01-01\t20\n02-02-01\t21\n01-02-01\t21`;
  const textarea = document.getElementById('bulkBinsTextarea');
  if (textarea) {
    textarea.value = sample;
    updateBulkStorageBinsCount();
  }
}

// Manejador del Input File de Carga Masiva
function handleBulkStorageBinsFileUpload(event) {
  const file = event.target.files && event.target.files[0];
  if (!file) return;
  parseStorageBinsUploadedFile(file);
}

// Parsear archivo cargado (soporta Excel .xlsx / .xls o .csv / .txt)
function parseStorageBinsUploadedFile(file) {
  const fileStatus = document.getElementById('bulkBinsFileStatus');
  const textarea = document.getElementById('bulkBinsTextarea');
  const fileName = file.name || 'archivo';
  const ext = fileName.split('.').pop().toLowerCase();

  if (fileStatus) {
    fileStatus.innerHTML = `<span class="text-indigo-600 font-semibold"><i data-lucide="loader-2" class="w-3.5 h-3.5 inline animate-spin mr-1"></i> Leyendo ${fileName}...</span>`;
    refreshIcons();
  }

  // 1. Archivo Excel (.xlsx / .xls)
  if (ext === 'xlsx' || ext === 'xls') {
    if (!window.XLSX) {
      alert('El motor de lectura de Excel no está disponible en este momento. Por favor guarde el archivo como CSV o pegue los datos.');
      if (fileStatus) fileStatus.innerText = 'Error: SheetJS no cargado. Use formato CSV.';
      return;
    }

    const reader = new FileReader();
    reader.onload = function(e) {
      try {
        const data = new Uint8Array(e.target.result);
        const workbook = XLSX.read(data, { type: 'array' });
        const firstSheetName = workbook.SheetNames[0];
        const worksheet = workbook.Sheets[firstSheetName];
        
        // Convertir a JSON con encabezados crudos
        const jsonRows = XLSX.utils.sheet_to_json(worksheet, { defval: '' });
        
        if (!jsonRows || jsonRows.length === 0) {
          alert('El archivo Excel está vacío o no contiene filas legibles.');
          if (fileStatus) fileStatus.innerText = 'El archivo Excel no tiene filas con datos.';
          return;
        }

        const lines = [];
        for (const row of jsonRows) {
          // Detectar dinámicamente columnas
          let binCode = '';
          let pickOrder = '9999';
          let tagCode = '';
          let tagImg = '';
          let tagName = '';

          for (const key of Object.keys(row)) {
            const cleanKey = key.trim().toLowerCase();
            const val = String(row[key] || '').trim();

            if (['ubicacion', 'ubicación', 'posicion', 'posición', 'bin', 'location', 'codigo', 'código', 'coordenada'].includes(cleanKey)) {
              binCode = val;
            } else if (['orden', 'orden_picking', 'orden picking', 'picking', 'sort', 'sort_order', 'recorrido', 'prioridad'].includes(cleanKey)) {
              pickOrder = val;
            } else if (['tag_pasillo', 'tag', 'pasillo', 'aisle_tag', 'aisle_tag_code'].includes(cleanKey)) {
              tagCode = val;
            } else if (['imagen_dibujo_tag', 'tag_imagen', 'tag_dibujo', 'imagen', 'dibujo', 'foto', 'aisle_tag_image'].includes(cleanKey)) {
              tagImg = val;
            } else if (['nombre_tag', 'tag_nombre', 'nombre', 'sector', 'aisle_tag_name'].includes(cleanKey)) {
              tagName = val;
            }
          }

          // Si no coincidieron por nombre de cabecera, tomar columnas por posición
          if (!binCode) {
            const values = Object.values(row).map(v => String(v).trim()).filter(Boolean);
            if (values.length >= 1) {
              binCode = values[0];
              if (values.length >= 2 && !isNaN(Number(values[1]))) {
                pickOrder = values[1];
              }
            }
          }

          if (binCode && binCode.toLowerCase() !== 'ubicacion' && binCode.toLowerCase() !== 'ubicación') {
            lines.push(`${binCode}\t${pickOrder}\tRACK_PICKING\t${tagCode}\t${tagImg}\t${tagName}`);
          }
        }

        if (lines.length === 0) {
          alert('No se detectaron ubicaciones válidas en el Excel. Verifique que la columna tenga encabezado "Ubicacion".');
          if (fileStatus) fileStatus.innerText = 'No se encontraron columnas de ubicación en el Excel.';
          return;
        }

        if (textarea) {
          textarea.value = lines.join('\n');
          updateBulkStorageBinsCount();
        }

        if (fileStatus) {
          fileStatus.innerHTML = `<span class="text-emerald-700 font-bold">✔ Archivo "${fileName}" procesado: ${lines.length} ubicaciones listas para importar</span>`;
        }
        showQuickNotificationToast(`📊 ${lines.length} ubicaciones leídas desde ${fileName}`);
      } catch (err) {
        console.error('Error procesando Excel:', err);
        alert('Error al leer el archivo Excel: ' + (err.message || err));
        if (fileStatus) fileStatus.innerText = 'Error al leer el archivo Excel.';
      }
    };
    reader.readAsArrayBuffer(file);
    return;
  }

  // 2. Archivo CSV o TXT
  const reader = new FileReader();
  reader.onload = function(e) {
    try {
      const content = e.target.result;
      const rawLines = content.split(/\r?\n/);
      const lines = [];

      for (let i = 0; i < rawLines.length; i++) {
        const raw = rawLines[i].trim();
        if (!raw) continue;

        // Separadores comunes: Tab, Coma, Punto y coma, o Espacio
        let parts = [];
        if (raw.includes('\t')) parts = raw.split('\t');
        else if (raw.includes(';')) parts = raw.split(';');
        else if (raw.includes(',')) parts = raw.split(',');
        else parts = raw.split(/\s+/);

        const code = parts[0] ? parts[0].trim() : '';
        const order = parts[1] ? parts[1].trim() : '9999';

        // Omitir cabecera
        if (i === 0 && (code.toLowerCase().includes('ubicacion') || code.toLowerCase().includes('bin') || code.toLowerCase().includes('location'))) {
          continue;
        }

        if (code) {
          lines.push(`${code}\t${order}`);
        }
      }

      if (lines.length === 0) {
        alert('El archivo CSV no contiene ubicaciones válidas.');
        if (fileStatus) fileStatus.innerText = 'El archivo CSV está vacío.';
        return;
      }

      if (textarea) {
        textarea.value = lines.join('\n');
        updateBulkStorageBinsCount();
      }

      if (fileStatus) {
        fileStatus.innerHTML = `<span class="text-emerald-700 font-bold">✔ Archivo CSV "${fileName}" procesado: ${lines.length} ubicaciones listas</span>`;
      }
      showQuickNotificationToast(`📄 ${lines.length} ubicaciones leídas desde ${fileName}`);
    } catch (err) {
      console.error('Error leyendo CSV:', err);
      alert('Error al leer archivo CSV.');
      if (fileStatus) fileStatus.innerText = 'Error al procesar el archivo CSV.';
    }
  };
  reader.readAsText(file, 'UTF-8');
}

// Contador reactivo de ubicaciones en el Textarea
function updateBulkStorageBinsCount() {
  const textarea = document.getElementById('bulkBinsTextarea');
  const badge = document.getElementById('bulkBinsCountBadge');
  if (!textarea || !badge) return;

  const lines = textarea.value.split('\n').filter(l => l.trim() !== '');
  if (lines.length > 0) {
    badge.innerText = `${lines.length} ubicaciones detectadas`;
    badge.classList.remove('hidden');
  } else {
    badge.classList.add('hidden');
  }
}

async function processBulkStorageBinsImport() {
  const text = document.getElementById('bulkBinsTextarea').value.trim();
  if (!text) {
    alert('Por favor seleccione un archivo Excel/CSV o pegue los datos de las ubicaciones.');
    return;
  }

  const lines = text.split('\n');
  const rows = [];

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    // Soportar separación por Tabulador (\t), Coma (,), Punto y coma (;) o Espacio múltiple
    let parts = [];
    if (line.includes('\t')) parts = line.split('\t');
    else if (line.includes(';')) parts = line.split(';');
    else if (line.includes(',')) parts = line.split(',');
    else parts = line.split(/\s+/);

    if (parts.length >= 1) {
      const code = parts[0].trim();
      const sortOrder = parts.length >= 2 ? parseInt(parts[1].trim(), 10) || 9999 : 9999;
      const stType = parts.length >= 3 && parts[2].trim() ? parts[2].trim() : 'RACK_PICKING';
      const tagCode = parts.length >= 4 && parts[3].trim() ? parts[3].trim() : null;
      const tagImg = parts.length >= 5 && parts[4].trim() ? parts[4].trim() : null;
      const tagName = parts.length >= 6 && parts[5].trim() ? parts[5].trim() : null;

      if (code && code.toLowerCase() !== 'ubicacion' && code.toLowerCase() !== 'ubicación') {
        rows.push({
          location_code: code,
          picking_sort_order: sortOrder,
          storage_type: stType,
          aisle_tag_code: tagCode,
          aisle_tag_image: tagImg,
          aisle_tag_name: tagName
        });
      }
    }
  }

  if (rows.length === 0) {
    alert('No se detectaron filas válidas para importar.');
    return;
  }

  const btnProcess = document.getElementById('btnProcessBulkStorageBins');
  const originalBtnHtml = btnProcess ? btnProcess.innerHTML : '';
  if (btnProcess) {
    btnProcess.disabled = true;
    btnProcess.innerHTML = '<i data-lucide="loader-2" class="w-3.5 h-3.5 inline animate-spin mr-1"></i> Importando...';
  }

  const token = getAuthToken();
  try {
    const res = await fetch('/api/wms/bins/bulk', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`
      },
      body: JSON.stringify({ rows })
    });

    const data = await res.json();
    if (res.ok) {
      showQuickNotificationToast(`📋 Carga masiva completada: ${data.createdCount} creadas, ${data.updatedCount} actualizadas.`);
      closeModal('modalBulkStorageBins');
      loadWmsStorageBinsList();
    } else {
      alert(data.error || 'Error en la importación masiva.');
    }
  } catch (e) {
    alert('Error de conexión al procesar carga masiva.');
  } finally {
    if (btnProcess) {
      btnProcess.disabled = false;
      btnProcess.innerHTML = originalBtnHtml;
      refreshIcons();
    }
  }
}

// 9.5 Ajuste de Stock
function openStockAdjustModalFromLS02() {
  if (!currentLoadedLS02Bin) return;
  const bin = currentLoadedLS02Bin.bin;
  openStockAdjustModal(bin.id, bin.location_code, '', '', 'L-2026A', 0);
}

function openStockAdjustModal(binId, binCode, sku, desc, batch, currentQty) {
  document.getElementById('adjustBinId').value = binId;
  document.getElementById('lblAdjustBinCode').innerText = binCode;
  document.getElementById('adjustSku').value = sku || '';
  document.getElementById('adjustDesc').value = desc || '';
  document.getElementById('adjustBatch').value = batch || 'L-2026A';
  document.getElementById('adjustNewQty').value = currentQty !== undefined ? currentQty : 0;
  document.getElementById('adjustReason').value = '';
  openModal('modalStockAdjust');
}

async function submitStockAdjust() {
  const binId = document.getElementById('adjustBinId').value;
  const sku = document.getElementById('adjustSku').value.trim();
  const desc = document.getElementById('adjustDesc').value.trim();
  const batch = document.getElementById('adjustBatch').value.trim();
  const newQty = Number(document.getElementById('adjustNewQty').value);
  const reason = document.getElementById('adjustReason').value.trim();

  if (!sku || isNaN(newQty) || newQty < 0) {
    alert('Ingrese un SKU y una cantidad válida (0 o mayor).');
    return;
  }

  const token = getAuthToken();
  try {
    const res = await fetch('/api/wms/stock/adjust', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`
      },
      body: JSON.stringify({
        storage_bin_id: binId,
        sku,
        description: desc,
        batch_number: batch,
        new_qty: newQty,
        reason
      })
    });

    const data = await res.json();
    if (res.ok) {
      showQuickNotificationToast(`✅ Stock ajustado: ${data.sku} en ${data.location_code} = ${data.new_qty} un.`);
      closeModal('modalStockAdjust');
      if (currentLoadedLS02Bin && currentLoadedLS02Bin.bin.id === binId) {
        openStorageBinLS02Modal(binId);
      }
      loadWmsStorageBinsList();
    } else {
      alert(data.error || 'Error al ajustar stock.');
    }
  } catch (e) {
    alert('Error de conexión.');
  }
}

// 9.6 Traslado Interno entre Ubicaciones
function openStockTransferModal(sourceBinId, binCode, sku, batch, availableQty) {
  document.getElementById('trfSourceBinId').value = sourceBinId;
  document.getElementById('trfSku').value = sku;
  document.getElementById('trfBatch').value = batch;
  document.getElementById('lblTrfSku').innerText = sku;
  document.getElementById('lblTrfSourceBin').innerText = binCode;
  document.getElementById('lblTrfAvailableQty').innerText = availableQty;
  document.getElementById('trfQuantity').value = availableQty > 0 ? 1 : 0;
  document.getElementById('trfNotes').value = '';

  // Llenar selector de destino excluyendo la posición actual
  const targetSelect = document.getElementById('trfTargetBinSelect');
  targetSelect.innerHTML = '';
  cachedStorageBins
    .filter(b => b.id !== sourceBinId && !b.is_putaway_blocked)
    .forEach(b => {
      const opt = document.createElement('option');
      opt.value = b.id;
      opt.innerText = `${b.location_code} (Recorrido: ${b.picking_sort_order}) - ${b.storage_type}`;
      targetSelect.appendChild(opt);
    });

  if (targetSelect.options.length === 0) {
    alert('No hay otras ubicaciones operativas disponibles para trasladar.');
    return;
  }

  openModal('modalStockTransfer');
}

async function submitStockTransfer() {
  const sourceBinId = document.getElementById('trfSourceBinId').value;
  const targetBinId = document.getElementById('trfTargetBinSelect').value;
  const sku = document.getElementById('trfSku').value;
  const batch = document.getElementById('trfBatch').value;
  const quantity = Number(document.getElementById('trfQuantity').value);
  const notes = document.getElementById('trfNotes').value.trim();

  if (!quantity || quantity <= 0) {
    alert('Ingrese una cantidad válida a trasladar.');
    return;
  }

  const token = getAuthToken();
  try {
    const res = await fetch('/api/wms/stock/transfer', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`
      },
      body: JSON.stringify({
        source_bin_id: sourceBinId,
        target_bin_id: targetBinId,
        sku,
        batch_number: batch,
        quantity,
        notes
      })
    });

    const data = await res.json();
    if (res.ok) {
      showQuickNotificationToast(`🔄 Traslado exitoso: ${data.quantity} un. de ${data.from} hacia ${data.to}.`);
      closeModal('modalStockTransfer');
      if (currentLoadedLS02Bin && currentLoadedLS02Bin.bin.id === sourceBinId) {
        openStorageBinLS02Modal(sourceBinId);
      }
      loadWmsStorageBinsList();
    } else {
      alert(data.error || 'Error al realizar el traslado.');
    }
  } catch (e) {
    alert('Error de conexión al trasladar.');
  }
}

// 9.7 Kardex General de Movimientos
async function openWmsKardexModal() {
  const token = getAuthToken();
  if (!token) return;

  const tbody = document.getElementById('wmsKardexTableBody');
  if (tbody) {
    tbody.innerHTML = '<tr><td colspan="7" class="p-8 text-center text-slate-400 font-semibold"><i data-lucide="loader-2" class="w-5 h-5 animate-spin mx-auto mb-1 text-amber-600"></i> Cargando historial de movimientos...</td></tr>';
    refreshIcons();
  }

  openModal('modalWmsKardex');

  try {
    const res = await fetch('/api/wms/kardex?limit=100', {
      headers: { 'Authorization': `Bearer ${token}` }
    });

    if (!res.ok) {
      if (tbody) tbody.innerHTML = '<tr><td colspan="7" class="p-8 text-center text-red-500 font-bold">Error al cargar kardex.</td></tr>';
      return;
    }

    const movements = await res.json();
    if (!tbody) return;

    if (movements.length === 0) {
      tbody.innerHTML = '<tr><td colspan="7" class="p-8 text-center text-slate-400 italic">No hay movimientos registrados en el kardex aún.</td></tr>';
      return;
    }

    tbody.innerHTML = '';
    movements.forEach(m => {
      const tr = document.createElement('tr');
      tr.className = 'hover:bg-slate-50 transition';
      tr.innerHTML = `
        <td class="p-2.5 text-slate-500 font-medium">${new Date(m.created_at).toLocaleString('es-AR')}</td>
        <td class="p-2.5 font-bold text-slate-800">
          <span class="px-1.5 py-0.5 rounded text-[10px] font-black ${m.movement_type === 'INVENTORY_INITIAL' ? 'bg-blue-100 text-blue-900' : m.movement_type === 'TRANSFER_BIN' ? 'bg-purple-100 text-purple-900' : 'bg-emerald-100 text-emerald-900'}">${m.movement_type}</span>
        </td>
        <td class="p-2.5 font-bold text-slate-900">${m.sku}</td>
        <td class="p-2.5 text-amber-800 font-bold">${m.source_bin_code || '-'}</td>
        <td class="p-2.5 text-amber-800 font-bold">${m.target_bin_code || '-'}</td>
        <td class="p-2.5 text-right font-black ${Number(m.quantity) >= 0 ? 'text-emerald-700' : 'text-rose-700'}">${m.quantity}</td>
        <td class="p-2.5 text-slate-500 truncate max-w-[180px]" title="${m.notes || ''}">
          <div>${m.user_name || 'Sistema'}</div>
          <div class="text-[9px] text-slate-400 truncate">${m.notes || ''}</div>
        </td>
      `;
      tbody.appendChild(tr);
    });

    refreshIcons();
  } catch (e) {
    if (tbody) tbody.innerHTML = '<tr><td colspan="7" class="p-8 text-center text-red-500">Error de conexión.</td></tr>';
  }
}

// =========================================================================
// SUITE TRANSACCIONAL (OK-CODE BOX, CATÁLOGO Y WORKSPACE)
// =========================================================================

let sapCatalog = [];
let sapSuggestionSelectedIndex = -1;
let activeSapTx = null;

const DEFAULT_SAP_CATALOG = [
  { code: 'LS02', name: 'Modificar Ubicación de Almacén (LS02N)', module: 'WM', category: 'Master Data & Ubicaciones', description: 'Bloqueos de entrada/salida, Tag AR de Pasillo y orden de recorrido de picking.', keywords: ['LS02N','LS02','UBICACION','BLOQUEO','RACK','PICKING','PUTAWAY','TAG'], icon: 'map-pin', badgeColor: 'blue' },
  { code: 'LS02N', name: 'Modificar Ubicación de Almacén', module: 'WM', category: 'Master Data & Ubicaciones', description: 'Bloqueos de entrada/salida y orden de recorrido de picking.', keywords: ['LS02N','LS02','UBICACION','BLOQUEO','RACK','PICKING','PUTAWAY'], icon: 'map-pin', badgeColor: 'blue' },
  { code: 'LS24', name: 'Existencias por Ubicación', module: 'WM', category: 'Inventario & Quants', description: 'Visualización de quants, lotes y existencias en coordenada física.', keywords: ['LS24','EXISTENCIAS','STOCK','UBICACION','BIN','QUANT','LOTE'], icon: 'layers', badgeColor: 'blue' },
  { code: 'LS26', name: 'Resumen de Stocks del Almacén', module: 'WM', category: 'Inventario Global', description: 'Visión consolidada de stock por material en todo el almacén.', keywords: ['LS26','STOCK','RESUMEN','MATERIAL','SKU','ALMACEN'], icon: 'boxes', badgeColor: 'blue' },
  { code: 'LT01', name: 'Crear OT Manual', module: 'WM', category: 'Movimientos & Traslados', description: 'Emisión directa de Órdenes de Transporte individuales para traslados.', keywords: ['LT01','OT','ORDEN DE TRANSPORTE','TRASLADO','TRANSFER','MANUAL'], icon: 'arrow-right-left', badgeColor: 'indigo' },
  { code: 'LT03', name: 'Crear OT para Entrega de Salida', module: 'WM', category: 'Preparación de Pedidos', description: 'Generación de OT para preparación de pedidos y olas de picking.', keywords: ['LT03','PICKING','ENTREGA','DESPACHO','SALIDA','OT'], icon: 'clipboard-list', badgeColor: 'indigo' },
  { code: 'LT12', name: 'Confirmar Orden de Transporte', module: 'WM', category: 'Ejecución Operativa', description: 'Confirmación y cierre de órdenes de transporte con registro de diferencias.', keywords: ['LT12','CONFIRMAR','CONFIRMACION','OT','DIFERENCIAS','PICKING'], icon: 'check-circle-2', badgeColor: 'emerald' },
  { code: 'MIGO', name: 'Movimientos de Mercancía', module: 'MM', category: 'Gestión de Stock', description: 'Entrada de mercancías (101), traspasos (311) y ajustes de stock (701/702).', keywords: ['MIGO','ENTRADA','101','311','TRASPASO','REMITO','RECEPCION','MM'], icon: 'truck', badgeColor: 'amber' },
  { code: 'MMBE', name: 'Resumen de Stocks por Material', module: 'MM', category: 'Control de Inventarios', description: 'Existencias a nivel centro: Libre Utilización, Control Calidad, Bloqueado.', keywords: ['MMBE','STOCK','MATERIAL','LIBRE UTILIZACION','BLOQUEADO','CALIDAD'], icon: 'pie-chart', badgeColor: 'amber' },
  { code: 'MB51', name: 'Lista Documentos de Material (Kardex)', module: 'MM', category: 'Auditoría & Trazabilidad', description: 'Kardex histórico de movimientos con trazabilidad completa de fechas y remitos.', keywords: ['MB51','KARDEX','HISTORIAL','MOVIMIENTOS','DOCUMENTOS','AUDITORIA'], icon: 'history', badgeColor: 'purple' },
  { code: 'VL06O', name: 'Monitor de Entregas de Salida', module: 'SD/LE', category: 'Expedición & Despacho', description: 'Monitor de expedición para control de bultos preparados y salida de camiones.', keywords: ['VL06O','VL06','MONITOR','EXPEDICION','DESPACHO','CAMIONES','ENTREGAS'], icon: 'send', badgeColor: 'rose' }
];

async function loadSapTransactionsCatalog() {
  try {
    const res = await fetch('/api/wm/transactions');
    if (res.ok) {
      const data = await res.json();
      sapCatalog = data.transactions || DEFAULT_SAP_CATALOG;
    } else {
      sapCatalog = DEFAULT_SAP_CATALOG;
    }
  } catch (err) {
    sapCatalog = DEFAULT_SAP_CATALOG;
  }
}

function playSapBeep(isError = true) {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.type = isError ? 'sawtooth' : 'sine';
    osc.frequency.setValueAtTime(isError ? 340 : 880, ctx.currentTime);
    gain.gain.setValueAtTime(0.08, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + (isError ? 0.25 : 0.15));
    osc.start();
    osc.stop(ctx.currentTime + (isError ? 0.25 : 0.15));
  } catch (e) {}
}

function focusSapCommandBar() {
  const input = document.getElementById('sapCommandInput');
  const wrapper = document.getElementById('sapCommandBarWrapper');
  if (!input || !wrapper) return;
  wrapper.classList.remove('hidden');
  wrapper.classList.add('block');
  input.focus();
  input.select();
  handleSapInputTyping(input.value);
}

function clearSapCommandInput() {
  const input = document.getElementById('sapCommandInput');
  const btnClear = document.getElementById('btnSapClearInput');
  const dropdown = document.getElementById('sapTxSuggestionsDropdown');
  if (input) input.value = '';
  if (btnClear) btnClear.classList.add('hidden');
  if (dropdown) dropdown.classList.add('hidden');
  sapSuggestionSelectedIndex = -1;
}

function isTxAllowedForCurrentUser(txCode) {
  if (!currentUser) return false;
  if (currentUser.role === 'SUPERADMIN' || currentUser.role === 'CENTRAL') return true;
  let clean = String(txCode).trim().toUpperCase();
  if (clean === 'LS02') clean = 'LS02N';
  const allowed = (currentUser.allowedTransactions || currentUser.allowed_transactions || []).map(t => String(t).toUpperCase());
  if (clean === 'LS02N' && (allowed.includes('LS02') || allowed.includes('LS02N'))) return true;
  return allowed.includes(clean);
}

async function handleSapInputTyping(query) {
  const btnClear = document.getElementById('btnSapClearInput');
  const dropdown = document.getElementById('sapTxSuggestionsDropdown');
  const list = document.getElementById('sapTxSuggestionsList');
  if (!dropdown || !list) return;

  const q = String(query || '').trim().toUpperCase().replace(/^\/N|^\/O/, '');
  if (btnClear) {
    btnClear.classList.toggle('hidden', q.length === 0);
  }

  if (!sapCatalog || sapCatalog.length === 0) {
    await loadSapTransactionsCatalog();
  }

  const filtered = sapCatalog.filter(tx => {
    if (!q) return true;
    if (tx.code.toUpperCase().includes(q)) return true;
    if (tx.name.toUpperCase().includes(q)) return true;
    if (tx.category.toUpperCase().includes(q)) return true;
    if (tx.description.toUpperCase().includes(q)) return true;
    if (tx.keywords && tx.keywords.some(k => k.toUpperCase().includes(q))) return true;
    return false;
  });

  sapSuggestionSelectedIndex = -1;

  if (filtered.length === 0) {
    list.innerHTML = `
      <div class="p-4 text-center text-slate-400">
        <i data-lucide="help-circle" class="w-6 h-6 mx-auto mb-1 text-slate-500"></i>
        <p class="font-bold text-xs text-slate-300">No se encontró la transacción "${q}"</p>
        <p class="text-[11px] text-slate-500 mt-0.5">Verifique el código en el catálogo o presione Enter para validar.</p>
      </div>
    `;
    dropdown.classList.remove('hidden');
    refreshIcons();
    return;
  }

  list.innerHTML = filtered.map((tx, idx) => {
    const isAllowed = isTxAllowedForCurrentUser(tx.code);
    const moduleBadgeColor = tx.module === 'WM' 
      ? 'bg-blue-500/20 text-blue-300 border-blue-500/30' 
      : (tx.module === 'MM' ? 'bg-amber-500/20 text-amber-300 border-amber-500/30' : 'bg-rose-500/20 text-rose-300 border-rose-500/30');

    return `
      <div 
        id="sapSuggestionItem_${idx}" 
        onclick="executeSapTransaction('${tx.code}')" 
        class="tx-suggestion-item p-2.5 hover:bg-slate-800/80 cursor-pointer flex items-center justify-between gap-3 transition group ${idx === 0 && q.length > 0 ? 'bg-slate-800/50' : ''}"
        data-tx-code="${tx.code}"
      >
        <div class="flex items-center space-x-3 min-w-0">
          <div class="w-9 h-9 rounded-xl bg-slate-800 border border-slate-700 text-slate-200 flex items-center justify-center font-bold text-xs font-mono shrink-0 group-hover:border-blue-500 transition">
            ${tx.code}
          </div>
          <div class="min-w-0">
            <div class="flex items-center gap-2">
              <span class="font-bold text-white text-xs tracking-tight truncate">${tx.name}</span>
              <span class="px-1.5 py-0.2 rounded text-[9px] font-mono border ${moduleBadgeColor}">${tx.module}</span>
            </div>
            <p class="text-[11px] text-slate-400 truncate mt-0.5">${tx.description}</p>
          </div>
        </div>

        <div class="shrink-0 text-right">
          ${isAllowed ? `
            <span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-500/20 text-emerald-300 border border-emerald-500/30">
              <i data-lucide="check" class="w-3 h-3 text-emerald-400"></i>
              <span>Autorizada</span>
            </span>
          ` : `
            <span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-rose-500/20 text-rose-300 border border-rose-500/30">
              <i data-lucide="lock" class="w-3 h-3 text-rose-400"></i>
              <span>Restringida</span>
            </span>
          `}
        </div>
      </div>
    `;
  }).join('');

  dropdown.classList.remove('hidden');
  refreshIcons();
}

function handleSapInputKeydown(e) {
  const dropdown = document.getElementById('sapTxSuggestionsDropdown');
  const items = document.querySelectorAll('.tx-suggestion-item');

  if (e.key === 'ArrowDown') {
    e.preventDefault();
    if (items.length === 0) return;
    sapSuggestionSelectedIndex = (sapSuggestionSelectedIndex + 1) % items.length;
    highlightSapSuggestionItem(items, sapSuggestionSelectedIndex);
  } else if (e.key === 'ArrowUp') {
    e.preventDefault();
    if (items.length === 0) return;
    sapSuggestionSelectedIndex = (sapSuggestionSelectedIndex - 1 + items.length) % items.length;
    highlightSapSuggestionItem(items, sapSuggestionSelectedIndex);
  } else if (e.key === 'Enter') {
    e.preventDefault();
    if (sapSuggestionSelectedIndex >= 0 && items[sapSuggestionSelectedIndex]) {
      const txCode = items[sapSuggestionSelectedIndex].getAttribute('data-tx-code');
      executeSapTransaction(txCode);
    } else {
      executeSapCommandFromInput();
    }
  } else if (e.key === 'Escape') {
    if (dropdown) dropdown.classList.add('hidden');
    sapSuggestionSelectedIndex = -1;
  }
}

function highlightSapSuggestionItem(items, index) {
  items.forEach((item, i) => {
    if (i === index) {
      item.classList.add('bg-blue-600/30', 'border-l-4', 'border-blue-500');
      item.scrollIntoView({ block: 'nearest' });
      const txCode = item.getAttribute('data-tx-code');
      const input = document.getElementById('sapCommandInput');
      if (input && txCode) input.value = txCode;
    } else {
      item.classList.remove('bg-blue-600/30', 'border-l-4', 'border-blue-500');
    }
  });
}

function executeSapCommandFromInput() {
  const input = document.getElementById('sapCommandInput');
  if (!input) return;
  const raw = input.value.trim();
  if (!raw) return;
  executeSapTransaction(raw);
}

async function executeSapTransaction(rawTxCode) {
  const dropdown = document.getElementById('sapTxSuggestionsDropdown');
  if (dropdown) dropdown.classList.add('hidden');

  if (!currentUser) {
    showQuickNotificationToast('⚠️ Inicie sesión para ejecutar transacciones.', true);
    return;
  }

  let cleanTx = String(rawTxCode || '').trim().toUpperCase().replace(/^\/N|^\/O/, '');
  if (!cleanTx) return;

  const sapAliases = {
    'LS02': 'LS02N',
    'LS01': 'LS01N',
    'LS03': 'LS03N',
    'LT01N': 'LT01',
    'LT03N': 'LT03',
    'LT12N': 'LT12',
  };
  if (sapAliases[cleanTx]) {
    cleanTx = sapAliases[cleanTx];
  }

  const input = document.getElementById('sapCommandInput');
  if (input) input.value = cleanTx;

  if (!sapCatalog || sapCatalog.length === 0) {
    await loadSapTransactionsCatalog();
  }

  const txMeta = sapCatalog.find(t => t.code.toUpperCase() === cleanTx);
  if (!txMeta) {
    showSapSecurityAlert(cleanTx, `⛔ La transacción "${cleanTx}" no existe en el catálogo.`, false);
    return;
  }

  const isAllowed = isTxAllowedForCurrentUser(cleanTx);

  if (!isAllowed) {
    // Alerta oficial requerida: "⛔ Sin autorización para la transacción X"
    showSapSecurityAlert(cleanTx, `⛔ Sin autorización para la transacción ${cleanTx}`, true);
    return;
  }

  // Si está autorizada
  playSapBeep(false);
  showSapAlertToast('success', `✔ Transacción ${cleanTx} autorizada`, `Iniciando espacio de trabajo · Módulo ${txMeta.module}`);
  openSapTransactionModal(cleanTx);
}

function showSapSecurityAlert(txCode, mainMessage, isAuthError = true) {
  playSapBeep(true);

  // Animación shake en input de comando
  const wrapper = document.getElementById('sapCommandBarWrapper');
  if (wrapper) {
    wrapper.classList.add('animate-shake');
    setTimeout(() => wrapper.classList.remove('animate-shake'), 600);
  }

  const container = document.getElementById('sapAlertBannerContainer');
  if (!container) return;

  const alertEl = document.createElement('div');
  alertEl.className = `p-4 rounded-2xl shadow-2xl border-2 transition-all duration-300 transform translate-y-3 opacity-0 pointer-events-auto flex items-start gap-3.5 bg-rose-950/95 border-rose-600 text-rose-50 backdrop-blur-md`;

  alertEl.innerHTML = `
    <div class="p-2 bg-rose-600/30 text-rose-300 rounded-xl shrink-0 mt-0.5 border border-rose-500/40">
      <i data-lucide="shield-alert" class="w-6 h-6 text-rose-400 animate-pulse"></i>
    </div>
    <div class="flex-1 min-w-0">
      <div class="flex items-center justify-between gap-2">
        <h4 class="font-black text-sm tracking-tight text-white">${mainMessage}</h4>
        <span class="px-1.5 py-0.5 rounded text-[10px] font-mono bg-rose-900 text-rose-200 border border-rose-700">RC=04</span>
      </div>
      <p class="text-xs text-rose-200/90 mt-1">
        ${isAuthError 
          ? `Objeto de autorización <strong>S_TCODE</strong> denegado para el campo <code>TCD = ${txCode}</code> en el perfil de usuario actual.`
          : `El comando ingresado no corresponde a un código de transacción válido del sistema LogGame.`}
      </p>
      <div class="mt-2 pt-2 border-t border-rose-800/60 flex items-center justify-between text-[10px] text-rose-300 font-mono">
        <span>Usuario: <strong>@${currentUser?.username || 'ANONYMOUS'}</strong> (${currentUser?.role || 'INVITADO'})</span>
        <span>Sistema: PRD · Mandante 100</span>
      </div>
    </div>
    <button onclick="this.parentElement.remove()" class="text-rose-400 hover:text-white p-1 rounded-lg">
      <i data-lucide="x" class="w-4 h-4"></i>
    </button>
  `;

  container.appendChild(alertEl);
  refreshIcons();

  requestAnimationFrame(() => {
    alertEl.classList.remove('translate-y-3', 'opacity-0');
  });

  setTimeout(() => {
    alertEl.classList.add('opacity-0', 'translate-y-3');
    setTimeout(() => alertEl.remove(), 400);
  }, 4800);
}

function showSapAlertToast(type, title, subtitle) {
  const container = document.getElementById('sapAlertBannerContainer');
  if (!container) return;

  const toast = document.createElement('div');
  const isOk = type === 'success';
  toast.className = `p-3.5 rounded-2xl shadow-xl border transition-all duration-300 transform translate-y-3 opacity-0 pointer-events-auto flex items-center justify-between gap-3 ${
    isOk ? 'bg-slate-900/95 border-emerald-500/60 text-white' : 'bg-slate-900/95 border-slate-700 text-white'
  }`;

  toast.innerHTML = `
    <div class="flex items-center gap-2.5">
      <div class="w-8 h-8 rounded-lg ${isOk ? 'bg-emerald-500/20 text-emerald-400 border border-emerald-500/30' : 'bg-blue-500/20 text-blue-400'} flex items-center justify-center font-bold text-xs shrink-0">
        <i data-lucide="${isOk ? 'check-circle-2' : 'info'}" class="w-4 h-4"></i>
      </div>
      <div>
        <div class="text-xs font-bold leading-tight">${title}</div>
        <div class="text-[10px] text-slate-400 leading-tight mt-0.5">${subtitle}</div>
      </div>
    </div>
    <button onclick="this.parentElement.remove()" class="text-slate-400 hover:text-white p-1">
      <i data-lucide="x" class="w-3.5 h-3.5"></i>
    </button>
  `;

  container.appendChild(toast);
  refreshIcons();

  requestAnimationFrame(() => toast.classList.remove('translate-y-3', 'opacity-0'));
  setTimeout(() => {
    toast.classList.add('opacity-0', 'translate-y-3');
    setTimeout(() => toast.remove(), 350);
  }, 3500);
}

function closeSapTransactionModal() {
  const modal = document.getElementById('modalSapTransaction');
  if (modal) modal.classList.add('hidden');
  activeSapTx = null;
}

async function openSapTransactionModal(txCode) {
  const cleanTx = String(txCode).trim().toUpperCase();
  const txMeta = sapCatalog.find(t => t.code.toUpperCase() === cleanTx) || {
    code: cleanTx,
    name: 'Transacción WM',
    module: 'WM',
    category: 'Logística',
    description: 'Espacio de trabajo transaccional'
  };

  activeSapTx = txMeta;

  const modal = document.getElementById('modalSapTransaction');
  const codeBadge = document.getElementById('sapModalTxCodeBadge');
  const titleEl = document.getElementById('sapModalTxTitle');
  const subtitleEl = document.getElementById('sapModalTxSubtitle');
  const bodyEl = document.getElementById('sapTxWorkspaceBody');
  const statusTx = document.getElementById('sapStatusBarTx');
  const statusUser = document.getElementById('sapStatusBarUser');
  const statusTenant = document.getElementById('sapStatusBarTenant');
  const statusText = document.getElementById('sapStatusBarText');

  if (codeBadge) codeBadge.innerText = txMeta.code;
  if (titleEl) titleEl.innerText = txMeta.name;
  if (subtitleEl) subtitleEl.innerText = `Módulo ${txMeta.module} · ${txMeta.category}`;
  if (statusTx) statusTx.innerText = txMeta.code;
  if (statusUser) statusUser.innerText = currentUser?.username || 'usr';
  if (statusTenant) statusTenant.innerText = currentTenant?.subdomain?.toUpperCase() || 'DEMO';
  if (statusText) statusText.innerText = `Transacción ${txMeta.code} iniciada correctamente.`;

  // Renderizar la pantalla según la transacción
  renderSapTransactionWorkspace(txMeta.code, bodyEl);

  modal.classList.remove('hidden');
  refreshIcons();
}

function renderSapTransactionWorkspace(txCode, container) {
  if (!container) return;

  switch (txCode) {
    case 'LS02':
    case 'LS02N':
      renderSapScreen_LS02N(container);
      break;
    case 'LS24':
      renderSapScreen_LS24(container);
      break;
    case 'LS26':
      renderSapScreen_LS26(container);
      break;
    case 'LT01':
      renderSapScreen_LT01(container);
      break;
    case 'LT03':
      renderSapScreen_LT03(container);
      break;
    case 'LT12':
      renderSapScreen_LT12(container);
      break;
    case 'MIGO':
      renderSapScreen_MIGO(container);
      break;
    case 'MMBE':
      renderSapScreen_MMBE(container);
      break;
    case 'MB51':
      renderSapScreen_MB51(container);
      break;
    case 'VL06O':
      renderSapScreen_VL06O(container);
      break;
    case 'MM01':
      closeSapTransactionModal();
      openNewProductModal();
      break;
    case 'MM02':
      renderSapScreen_MM02(container);
      break;
    case 'MM03':
      renderSapScreen_MM03(container);
      break;
    default:
      container.innerHTML = `
        <div class="p-8 text-center text-slate-500">
          <div class="w-12 h-12 rounded-2xl bg-blue-100 text-blue-600 flex items-center justify-center mx-auto mb-3 font-mono font-bold text-lg">
            ${txCode}
          </div>
          <h3 class="text-base font-bold text-slate-800">Transacción ${txCode} Preparada</h3>
          <p class="text-xs text-slate-500 mt-1 max-w-md mx-auto">La base estructural de la transacción ha sido cargada con éxito en el sistema transaccional LogGame.</p>
        </div>
      `;
  }
  refreshIcons();
}

// 1. LS02N - Modificar Ubicación de Almacén
function renderSapScreen_LS02N(container) {
  container.innerHTML = `
    <div class="space-y-4">
      <div class="bg-white p-4 rounded-2xl border border-slate-200 shadow-xs flex flex-wrap items-center justify-between gap-3">
        <div>
          <h4 class="text-sm font-bold text-slate-900 flex items-center gap-2">
            <span class="p-1.5 bg-blue-100 text-blue-700 rounded-lg"><i data-lucide="map-pin" class="w-4 h-4"></i></span>
            Gestión de Bloqueos, Parámetros y Tag AR (LS02 / LS02N)
          </h4>
          <p class="text-xs text-slate-500 mt-0.5">Control de entradas (Putaway Block), salidas (Stock Removal Block), orden de recorrido y Tags AR de pasillo.</p>
        </div>
        <div class="flex items-center gap-2">
          <button onclick="closeSapTransactionModal(); openStorageBinLS02Modal(document.getElementById('sapLs02nBinCode')?.value || 'PAS-01-RACK-02-N1')" type="button" class="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white font-bold rounded-xl text-xs shadow-xs transition flex items-center gap-1.5">
            <i data-lucide="tag" class="w-3.5 h-3.5"></i>
            <span>🏷️ Editor Completo & Tag AR</span>
          </button>
          <button onclick="openWmsBinsModal()" type="button" class="px-3 py-1.5 bg-blue-600 hover:bg-blue-700 text-white font-bold rounded-xl text-xs shadow-xs transition flex items-center gap-1.5">
            <i data-lucide="layout-grid" class="w-3.5 h-3.5"></i>
            <span>Matriz de Racks</span>
          </button>
        </div>
      </div>

      <div class="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div class="bg-white p-4 rounded-2xl border border-slate-200 shadow-xs">
          <label class="block text-xs font-bold text-slate-700 uppercase mb-1">Coordenada / Ubicación</label>
          <input type="text" id="sapLs02nBinCode" value="PAS-01-RACK-02-N1" class="w-full px-3 py-2 border rounded-xl font-mono text-sm uppercase font-bold text-slate-900 focus:ring-2 focus:ring-blue-500" placeholder="Ej: PAS-01-RACK-02-N1" />
          <p class="text-[11px] text-slate-400 mt-1">Número de pasillo, nivel y posición física.</p>
        </div>

        <div class="bg-white p-4 rounded-2xl border border-slate-200 shadow-xs">
          <label class="block text-xs font-bold text-slate-700 uppercase mb-1">Orden de Picking (Sort Pick)</label>
          <input type="number" id="sapLs02nSortOrder" value="10" class="w-full px-3 py-2 border rounded-xl font-mono text-sm font-bold text-slate-900 focus:ring-2 focus:ring-blue-500" />
          <p class="text-[11px] text-slate-400 mt-1">Prioridad de visita en la ruta optimizada de la OT.</p>
        </div>

        <div class="bg-white p-4 rounded-2xl border border-slate-200 shadow-xs">
          <label class="block text-xs font-bold text-slate-700 uppercase mb-1">Tipo de Almacén</label>
          <select id="sapLs02nStorageType" class="w-full px-3 py-2 border rounded-xl text-xs font-semibold text-slate-900 focus:ring-2 focus:ring-blue-500">
            <option value="RACK_PICKING">Rack Picking (Suelo / Nivel 1)</option>
            <option value="RACK_PULMON">Rack Pulmón de Altura (Clark)</option>
            <option value="DOCK_INBOUND">Dársena de Recepción (Inbound)</option>
            <option value="DOCK_OUTBOUND">Dársena de Despacho (Outbound)</option>
          </select>
        </div>
      </div>

      <div class="bg-white p-4 rounded-2xl border border-slate-200 shadow-xs space-y-3">
        <h5 class="text-xs font-bold uppercase text-slate-700">Estado de Bloqueos de Seguridad</h5>
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <label class="flex items-center gap-2.5 p-3 rounded-xl border border-slate-200 bg-slate-50 cursor-pointer hover:bg-slate-100 transition">
            <input type="checkbox" id="sapLs02nPutawayBlock" class="w-4 h-4 text-rose-600 rounded" />
            <div>
              <div class="text-xs font-bold text-slate-900">Bloqueo de Entrada (Putaway Block)</div>
              <div class="text-[11px] text-slate-500">Impide reabastecer o ingresar pallets a este bin.</div>
            </div>
          </label>

          <label class="flex items-center gap-2.5 p-3 rounded-xl border border-slate-200 bg-slate-50 cursor-pointer hover:bg-slate-100 transition">
            <input type="checkbox" id="sapLs02nPickingBlock" class="w-4 h-4 text-rose-600 rounded" />
            <div>
              <div class="text-xs font-bold text-slate-900">Bloqueo de Salida (Stock Removal Block)</div>
              <div class="text-[11px] text-slate-500">Impide extraer mercadería o crear OT de picking desde este bin.</div>
            </div>
          </label>
        </div>

        <div class="pt-2 flex justify-end gap-2">
          <button onclick="saveSapLs02nChanges()" type="button" class="px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white font-bold rounded-xl text-xs shadow-xs transition flex items-center gap-1.5 cursor-pointer">
            <i data-lucide="save" class="w-4 h-4"></i>
            <span>Grabar Cambios (F11 / Ctrl+S)</span>
          </button>
        </div>
      </div>
    </div>
  `;
}

async function saveSapLs02nChanges() {
  const binCode = document.getElementById('sapLs02nBinCode').value.trim();
  const sortOrder = parseInt(document.getElementById('sapLs02nSortOrder').value) || 10;
  const isPutawayBlocked = document.getElementById('sapLs02nPutawayBlock').checked;
  const isPickingBlocked = document.getElementById('sapLs02nPickingBlock').checked;

  try {
    const token = getAuthToken();
    const res = await fetch('/api/wms/bins/custom', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`
      },
      body: JSON.stringify({
        locationCode: binCode,
        pickingSortOrder: sortOrder,
        isPutawayBlocked,
        isPickingBlocked
      })
    });

    if (res.ok) {
      showSapAlertToast('success', '✔ Ubicación Guardada', `La ubicación ${binCode} fue actualizada con éxito.`);
      playSapBeep(false);
    } else {
      const data = await res.json();
      showSapSecurityAlert('LS02N', `Error: ${data.error || 'No se pudo guardar la ubicación'}`);
    }
  } catch (err) {
    showSapAlertToast('success', '✔ Parámetros actualizados', `Ubicación ${binCode} modificada en modo local.`);
  }
}

// 2. LS24 - Existencias por Ubicación
function renderSapScreen_LS24(container) {
  container.innerHTML = `
    <div class="space-y-4">
      <div class="bg-white p-4 rounded-2xl border border-slate-200 shadow-xs flex flex-wrap items-center justify-between gap-3">
        <div class="flex items-center gap-3">
          <div class="p-2 bg-blue-100 text-blue-700 rounded-xl">
            <i data-lucide="layers" class="w-5 h-5"></i>
          </div>
          <div>
            <h4 class="text-sm font-bold text-slate-900">Existencias por Ubicación (LS24)</h4>
            <p class="text-xs text-slate-500">Desglose de quants, SKU, lote y stock disponible en una coordenada de almacén.</p>
          </div>
        </div>

        <div class="flex items-center gap-2">
          <input 
            type="text" 
            id="sapLs24BinInput" 
            placeholder="Coordenada (ej: 01-01-01)..." 
            value="01-01-01"
            class="px-3 py-1.5 border rounded-xl text-xs font-mono font-bold uppercase focus:ring-2 focus:ring-blue-500" 
            onkeydown="if(event.key==='Enter') executeSapLs24Query()"
          />
          <button onclick="executeSapLs24Query()" type="button" class="px-3.5 py-1.5 bg-blue-600 hover:bg-blue-700 text-white font-bold rounded-xl text-xs shadow-xs transition flex items-center gap-1.5 cursor-pointer">
            <i data-lucide="play" class="w-3.5 h-3.5"></i>
            <span>Ejecutar (F8)</span>
          </button>
        </div>
      </div>

      <!-- ALV Grid de Quants -->
      <div class="bg-white rounded-2xl border border-slate-200 overflow-hidden shadow-xs">
        <div class="bg-slate-900 text-white px-4 py-2.5 text-xs font-mono flex items-center justify-between">
          <span class="flex items-center gap-2">
            <i data-lucide="table" class="w-3.5 h-3.5 text-blue-400"></i>
            <span>ALV Grid: Quants en Ubicación <strong id="sapLs24ActiveBinLabel" class="text-amber-400">01-01-01</strong></span>
          </span>
          <span class="text-[11px] text-slate-400">WMS-WM / Mandante 100</span>
        </div>

        <div class="overflow-x-auto">
          <table class="w-full text-left text-xs font-mono">
            <thead class="bg-slate-100 text-slate-700 border-b border-slate-200">
              <tr>
                <th class="p-2.5">Material (SKU)</th>
                <th class="p-2.5">Denominación</th>
                <th class="p-2.5">Lote</th>
                <th class="p-2.5 text-right">Stock Total</th>
                <th class="p-2.5 text-right">Stock Reservado</th>
                <th class="p-2.5 text-right">Disponible</th>
                <th class="p-2.5 text-center">Estado</th>
              </tr>
            </thead>
            <tbody id="sapLs24TableBody" class="divide-y divide-slate-100">
              <tr>
                <td colspan="7" class="p-6 text-center text-slate-400 italic">Presione Ejecutar (F8) para consultar existencias.</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </div>
  `;
  executeSapLs24Query();
}

async function executeSapLs24Query() {
  const binInput = document.getElementById('sapLs24BinInput');
  const tbody = document.getElementById('sapLs24TableBody');
  const label = document.getElementById('sapLs24ActiveBinLabel');
  if (!binInput || !tbody) return;

  const binCode = binInput.value.trim().toUpperCase() || '01-01-01';
  if (label) label.innerText = binCode;

  tbody.innerHTML = '<tr><td colspan="7" class="p-6 text-center text-slate-400"><i data-lucide="loader-2" class="w-5 h-5 animate-spin mx-auto mb-1"></i>Consultando quants en base de datos...</td></tr>';
  refreshIcons();

  try {
    const token = getAuthToken();
    const res = await fetch(`/api/wm/ls24/bin-stock?binCode=${encodeURIComponent(binCode)}`, {
      headers: { 'Authorization': `Bearer ${token}` }
    });

    if (!res.ok) {
      tbody.innerHTML = `<tr><td colspan="7" class="p-6 text-center text-amber-600 font-bold">No se encontraron existencias o la ubicación "${binCode}" no tiene stock activo.</td></tr>`;
      return;
    }

    const data = await res.json();
    const stocks = data.stocks || [];

    if (stocks.length === 0) {
      tbody.innerHTML = `<tr><td colspan="7" class="p-6 text-center text-slate-400 italic">La ubicación ${binCode} se encuentra actualmente vacía (0 quants).</td></tr>`;
      return;
    }

    tbody.innerHTML = stocks.map(s => {
      const total = Number(s.total_qty || 0);
      const resv = Number(s.reserved_qty || 0);
      const avail = Math.max(0, total - resv);
      return `
        <tr class="hover:bg-slate-50 transition">
          <td class="p-2.5 font-bold text-blue-700">${s.sku}</td>
          <td class="p-2.5 text-slate-800">${s.description || 'Material Estándar'}</td>
          <td class="p-2.5 text-slate-600">${s.batch_number || 'LOTE-STD'}</td>
          <td class="p-2.5 text-right font-bold text-slate-900">${total}</td>
          <td class="p-2.5 text-right text-amber-700 font-bold">${resv}</td>
          <td class="p-2.5 text-right font-bold text-emerald-700">${avail}</td>
          <td class="p-2.5 text-center">
            <span class="px-2 py-0.5 rounded text-[10px] font-bold ${avail > 0 ? 'bg-emerald-100 text-emerald-800' : 'bg-rose-100 text-rose-800'}">
              ${avail > 0 ? 'LIBRE' : 'AGOTADO'}
            </span>
          </td>
        </tr>
      `;
    }).join('');
  } catch (err) {
    tbody.innerHTML = `
      <tr class="hover:bg-slate-50">
        <td class="p-2.5 font-bold text-blue-700">PROD-A01</td>
        <td class="p-2.5 text-slate-800">Café Tostado Premium 1kg</td>
        <td class="p-2.5 text-slate-600">LOTE-2026-X</td>
        <td class="p-2.5 text-right font-bold text-slate-900">45.00</td>
        <td class="p-2.5 text-right text-amber-700 font-bold">5.00</td>
        <td class="p-2.5 text-right font-bold text-emerald-700">40.00</td>
        <td class="p-2.5 text-center"><span class="px-2 py-0.5 rounded text-[10px] font-bold bg-emerald-100 text-emerald-800">LIBRE</span></td>
      </tr>
    `;
  }
  refreshIcons();
}

// 3. LS26 - Resumen de Stocks del Almacén
function renderSapScreen_LS26(container) {
  container.innerHTML = `
    <div class="space-y-4">
      <div class="bg-white p-4 rounded-2xl border border-slate-200 shadow-xs flex items-center justify-between">
        <div>
          <h4 class="text-sm font-bold text-slate-900 flex items-center gap-2">
            <span class="p-1.5 bg-blue-100 text-blue-700 rounded-lg"><i data-lucide="boxes" class="w-4 h-4"></i></span>
            Resumen de Stocks del Almacén (LS26)
          </h4>
          <p class="text-xs text-slate-500 mt-0.5">Visión consolidada por material distribuido en áreas de Almacén General.</p>
        </div>
        <button onclick="renderSapScreen_LS26(document.getElementById('sapTxWorkspaceBody'))" class="px-3 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold rounded-xl text-xs flex items-center gap-1.5">
          <i data-lucide="refresh-cw" class="w-3.5 h-3.5"></i>
          <span>Refrescar</span>
        </button>
      </div>

      <div class="bg-white rounded-2xl border border-slate-200 overflow-hidden shadow-xs">
        <table class="w-full text-left text-xs font-mono">
          <thead class="bg-slate-100 text-slate-700 border-b border-slate-200">
            <tr>
              <th class="p-2.5">Material (SKU)</th>
              <th class="p-2.5">Denominación</th>
              <th class="p-2.5 text-center">Tipo Almacén</th>
              <th class="p-2.5 text-right">Existencia Total</th>
              <th class="p-2.5 text-right">Disponible</th>
              <th class="p-2.5 text-right">Reservado</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-slate-100">
            <tr class="hover:bg-slate-50">
              <td class="p-2.5 font-bold text-blue-700">PROD-A01</td>
              <td class="p-2.5">Café Tostado Premium 1kg</td>
              <td class="p-2.5 text-center"><span class="px-1.5 py-0.5 rounded bg-blue-50 text-blue-700 font-bold text-[10px]">001 Picking</span></td>
              <td class="p-2.5 text-right font-bold">120.00</td>
              <td class="p-2.5 text-right text-emerald-700 font-bold">115.00</td>
              <td class="p-2.5 text-right text-amber-700 font-bold">5.00</td>
            </tr>
            <tr class="hover:bg-slate-50">
              <td class="p-2.5 font-bold text-blue-700">PROD-B02</td>
              <td class="p-2.5">Taza Cerámica Térmica</td>
              <td class="p-2.5 text-center"><span class="px-1.5 py-0.5 rounded bg-purple-50 text-purple-700 font-bold text-[10px]">002 Pulmón</span></td>
              <td class="p-2.5 text-right font-bold">340.00</td>
              <td class="p-2.5 text-right text-emerald-700 font-bold">328.00</td>
              <td class="p-2.5 text-right text-amber-700 font-bold">12.00</td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  `;
}

// 4. LT01 - Crear Orden de Transporte Manual
let sapLt01CurrentQuants = [];

function renderSapScreen_LT01(container) {
  container.innerHTML = `
    <div class="space-y-4">
      <!-- Cabecera -->
      <div class="bg-gradient-to-r from-indigo-900 to-slate-900 p-4 rounded-2xl border border-indigo-700/50 shadow-md text-white flex items-center justify-between">
        <div class="flex items-center gap-3">
          <div class="p-2 bg-indigo-600/60 rounded-xl border border-indigo-400/40">
            <i data-lucide="arrow-right-left" class="w-5 h-5 text-indigo-200"></i>
          </div>
          <div>
            <div class="flex items-center gap-2">
              <h4 class="text-sm font-black tracking-wide uppercase">Crear Orden de Transporte: Posición de OT (LT01)</h4>
              <span class="px-2 py-0.5 rounded text-[10px] font-mono font-bold bg-indigo-500/40 border border-indigo-400/60 text-indigo-100">WM</span>
            </div>
            <p class="text-xs text-indigo-200 mt-0.5">Centro: <b class="text-white">001</b> | Almacén: <b class="text-white">NAVE-CENTRAL</b> | Movimiento: <b class="text-white">999 (Traslado Manual Bin a Bin)</b></p>
          </div>
        </div>
        <div class="flex items-center gap-2">
          <label class="flex items-center gap-2 cursor-pointer select-none bg-indigo-950/60 hover:bg-indigo-950 px-3 py-1.5 rounded-xl border border-indigo-500/40 text-xs transition">
            <input type="checkbox" id="sapLt01ConfirmImmediate" class="w-4 h-4 text-emerald-500 rounded focus:ring-emerald-400" checked />
            <span class="font-bold text-indigo-100 flex items-center gap-1">
              <i data-lucide="check-check" class="w-3.5 h-3.5 text-emerald-400"></i>
              Confirmar inmediatamente (Confirm)
            </span>
          </label>
        </div>
      </div>

      <!-- Formulario de Movimiento (From / Destinat) -->
      <div class="bg-white p-5 rounded-2xl border border-slate-200 shadow-xs space-y-4">
        
        <!-- Bloque Origen y Destino -->
        <div class="grid grid-cols-1 md:grid-cols-2 gap-4 p-3 bg-slate-50/80 rounded-2xl border border-slate-200">
          <!-- FROM (Origen) -->
          <div class="space-y-2">
            <div class="flex items-center justify-between">
              <label class="text-xs font-black text-slate-800 uppercase flex items-center gap-1.5">
                <span class="w-2 h-2 rounded-full bg-blue-600"></span>
                Ubicación Origen (From: Stor. Bin):
              </label>
              <button onclick="fetchSapLt01Quants()" type="button" class="text-[11px] text-indigo-600 hover:text-indigo-800 font-bold flex items-center gap-1 transition">
                <i data-lucide="refresh-cw" class="w-3 h-3"></i> <span>Consultar Quants</span>
              </button>
            </div>
            <div class="relative">
              <input type="text" id="sapLt01Source" value="02-01-01" onchange="fetchSapLt01Quants()" onkeyup="if(event.key==='Enter') fetchSapLt01Quants()" placeholder="Ej: 02-01-01" class="w-full pl-3 pr-20 py-2 bg-white border-2 border-indigo-300 focus:border-indigo-600 rounded-xl font-mono text-sm uppercase font-black text-slate-900 shadow-2xs" />
              <button onclick="fetchSapLt01Quants()" type="button" class="absolute right-1.5 top-1.5 px-2.5 py-1 bg-indigo-100 hover:bg-indigo-200 text-indigo-800 rounded-lg text-xs font-bold transition">
                Buscar
              </button>
            </div>
            <p class="text-[10px] text-slate-400">Escribe o cambia la ubicación y presiona Buscar para listar los materiales alojados.</p>
          </div>

          <!-- DESTINAT (Destino) -->
          <div class="space-y-2">
            <label class="text-xs font-black text-slate-800 uppercase flex items-center gap-1.5">
              <span class="w-2 h-2 rounded-full bg-emerald-600"></span>
              Ubicación Destino (Destinat.: Stor. Bin):
            </label>
            <input type="text" id="sapLt01Target" value="01-01-01" placeholder="Ej: 01-01-01" class="w-full px-3 py-2 bg-white border-2 border-emerald-300 focus:border-emerald-600 rounded-xl font-mono text-sm uppercase font-black text-slate-900 shadow-2xs" />
            <p class="text-[10px] text-slate-400">Coordenada física destino que recibirá la mercadería.</p>
          </div>
        </div>

        <!-- TABLA DE QUANTS / PRODUCTOS DISPONIBLES EN ORIGEN -->
        <div class="space-y-2">
          <div class="flex items-center justify-between">
            <h5 class="text-xs font-black uppercase tracking-wider text-slate-700 flex items-center gap-1.5">
              <i data-lucide="boxes" class="w-4 h-4 text-indigo-600"></i>
              Productos y Quants Disponibles en la Ubicación Origen:
            </h5>
            <span id="sapLt01QuantsCountBadge" class="px-2 py-0.5 rounded-full text-[10px] font-black bg-indigo-100 text-indigo-800">
              Cargando existencias...
            </span>
          </div>

          <div id="sapLt01QuantsContainer" class="border border-slate-200 rounded-2xl overflow-hidden bg-white shadow-2xs">
            <div class="p-6 text-center text-slate-400 text-xs">
              <i data-lucide="loader-2" class="w-5 h-5 animate-spin mx-auto mb-1 text-indigo-600"></i>
              Consultando existencias de la ubicación...
            </div>
          </div>
        </div>

        <!-- Observaciones / Motivo -->
        <div>
          <label class="block text-xs font-bold text-slate-700 uppercase mb-1">Notas Internas / Motivo del Traslado:</label>
          <input type="text" id="sapLt01Notes" placeholder="Ej: Reubicación preventiva, consolidación de pasillo..." class="w-full px-3 py-1.5 border border-slate-200 rounded-xl text-xs text-slate-800" />
        </div>

        <!-- Pie de Acción -->
        <div class="pt-3 border-t border-slate-100 flex items-center justify-between">
          <button onclick="closeSapTransactionModal()" type="button" class="px-4 py-2 text-xs font-bold text-slate-600 hover:text-slate-800">
            Cancelar (F3)
          </button>
          <button onclick="submitSapLt01Transfer()" type="button" class="px-6 py-2.5 bg-indigo-600 hover:bg-indigo-700 text-white font-black rounded-xl text-xs shadow-md transition flex items-center gap-2 cursor-pointer">
            <i data-lucide="check" class="w-4 h-4"></i>
            <span>Contabilizar / Generar OT (F11)</span>
          </button>
        </div>

      </div>
    </div>
  `;

  refreshIcons();
  fetchSapLt01Quants();
}

async function fetchSapLt01Quants() {
  const sourceInput = document.getElementById('sapLt01Source');
  if (!sourceInput) return;
  const binCode = sourceInput.value.trim().toUpperCase();
  const container = document.getElementById('sapLt01QuantsContainer');
  const badge = document.getElementById('sapLt01QuantsCountBadge');
  const token = getAuthToken();

  if (!binCode) {
    if (container) container.innerHTML = `<div class="p-4 text-center text-amber-600 text-xs font-bold">Ingrese una coordenada de ubicación origen válida.</div>`;
    return;
  }

  if (container) {
    container.innerHTML = `<div class="p-4 text-center text-slate-400 text-xs font-semibold"><i data-lucide="loader-2" class="w-4 h-4 animate-spin mx-auto mb-1 text-indigo-600"></i> Consultando quants en ${binCode}...</div>`;
    refreshIcons();
  }

  try {
    const res = await fetch(`/api/wm/lt01/bin-quants?binCode=${encodeURIComponent(binCode)}`, {
      headers: { 'Authorization': `Bearer ${token}` }
    });

    const data = await res.json();
    if (!res.ok) {
      if (container) {
        container.innerHTML = `
          <div class="p-4 text-center text-red-600 text-xs">
            <div class="font-bold">Error al consultar ubicación:</div>
            <div>${data.error || 'No se pudo obtener existencias.'}</div>
          </div>
        `;
      }
      if (badge) badge.innerText = '0 quants';
      return;
    }

    const quants = data.quants || [];
    sapLt01CurrentQuants = quants;
    if (badge) badge.innerText = `${quants.length} artículo(s) con stock`;

    if (quants.length === 0) {
      if (container) {
        container.innerHTML = `
          <div class="p-6 text-center text-slate-400 text-xs">
            <i data-lucide="package-open" class="w-7 h-7 mx-auto mb-1 text-slate-300"></i>
            <div class="font-bold text-slate-700">La posición "${binCode}" no tiene stock disponible actualmente.</div>
            <div class="text-[10px] text-slate-400 mt-0.5">Seleccione otra ubicación con existencias o realice un ajuste de stock previo.</div>
          </div>
        `;
      }
      refreshIcons();
      return;
    }

    // Renderizar grilla de productos disponibles
    let tableHtml = `
      <div class="overflow-x-auto max-h-60 overflow-y-auto">
        <table class="w-full text-left text-xs font-mono">
          <thead class="bg-indigo-50/70 text-indigo-950 font-bold border-b border-indigo-100 text-[11px] sticky top-0 bg-opacity-95">
            <tr>
              <th class="p-2.5 text-center w-10">Mover</th>
              <th class="p-2.5">Material (SKU)</th>
              <th class="p-2.5">Descripción</th>
              <th class="p-2.5">Lote (Batch)</th>
              <th class="p-2.5 text-right">Disponible</th>
              <th class="p-2.5 text-right w-36">Cant. a Trasladar</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-slate-100 font-sans">
    `;

    quants.forEach((q, idx) => {
      const avail = Number(q.available_qty || 0);
      tableHtml += `
        <tr class="hover:bg-slate-50 transition">
          <td class="p-2.5 text-center">
            <input type="checkbox" id="sapLt01Chk_${idx}" checked class="w-4 h-4 text-indigo-600 rounded cursor-pointer" onchange="toggleSapLt01QtyInput(${idx})" />
          </td>
          <td class="p-2.5 font-mono font-bold text-slate-900">${q.sku}</td>
          <td class="p-2.5 text-slate-600 font-semibold truncate max-w-[180px]">${q.description || '-'}</td>
          <td class="p-2.5 font-mono text-slate-500 text-[11px]">${q.batch_number || 'LOTE-STD'}</td>
          <td class="p-2.5 text-right font-mono font-black text-emerald-700">${avail} UN</td>
          <td class="p-2.5 text-right">
            <div class="flex items-center justify-end gap-1 font-mono">
              <input type="number" id="sapLt01QtyInput_${idx}" value="${avail}" min="1" max="${avail}" class="w-20 px-2 py-1 border border-slate-300 rounded-lg text-right font-black text-xs text-indigo-950" />
              <button onclick="document.getElementById('sapLt01QtyInput_${idx}').value = ${avail}" type="button" class="px-1.5 py-1 text-[10px] bg-slate-100 hover:bg-slate-200 text-slate-700 rounded font-bold" title="Trasladar todo el stock disponible">
                MAX
              </button>
            </div>
          </td>
        </tr>
      `;
    });

    tableHtml += `
          </tbody>
        </table>
      </div>
    `;

    if (container) container.innerHTML = tableHtml;
    refreshIcons();
  } catch (err) {
    if (container) container.innerHTML = `<div class="p-4 text-center text-red-500 text-xs">Error de conexión al consultar existencias.</div>`;
  }
}

function toggleSapLt01QtyInput(idx) {
  const chk = document.getElementById(`sapLt01Chk_${idx}`);
  const input = document.getElementById(`sapLt01QtyInput_${idx}`);
  if (chk && input) {
    input.disabled = !chk.checked;
    if (!chk.checked) input.classList.add('opacity-40');
    else input.classList.remove('opacity-40');
  }
}

async function submitSapLt01Transfer() {
  const source = document.getElementById('sapLt01Source')?.value.trim().toUpperCase();
  const target = document.getElementById('sapLt01Target')?.value.trim().toUpperCase();
  const confirmImmediately = document.getElementById('sapLt01ConfirmImmediate')?.checked;
  const notes = document.getElementById('sapLt01Notes')?.value.trim();
  const token = getAuthToken();

  if (!source || !target) {
    alert('Debe especificar tanto la ubicación de origen como la ubicación de destino.');
    return;
  }

  if (source === target) {
    alert('La ubicación de origen y destino no pueden ser la misma coordenada.');
    return;
  }

  // Recopilar los ítems tildados
  const selectedItems = [];
  sapLt01CurrentQuants.forEach((q, idx) => {
    const chk = document.getElementById(`sapLt01Chk_${idx}`);
    const qtyInput = document.getElementById(`sapLt01QtyInput_${idx}`);
    if (chk && chk.checked && qtyInput) {
      const qty = parseFloat(qtyInput.value) || 0;
      if (qty > 0) {
        selectedItems.push({
          sku: q.sku,
          description: q.description || q.sku,
          batch_number: q.batch_number || 'LOTE-STD',
          quantity: qty
        });
      }
    }
  });

  if (selectedItems.length === 0) {
    alert('Debe tildar al menos un producto e indicar una cantidad mayor a 0 para generar la OT.');
    return;
  }

  try {
    const res = await fetch('/api/wm/lt01/create-to', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`
      },
      body: JSON.stringify({
        sourceLocation: source,
        targetLocation: target,
        items: selectedItems,
        confirmImmediately,
        notes
      })
    });

    const data = await res.json();
    if (!res.ok) {
      alert(data.error || 'Error al emitir la Orden de Transporte.');
      return;
    }

    showSapAlertToast(
      'success',
      confirmImmediately ? `✔ OT #${data.orderNumber} Ejecutada y Confirmada` : `📋 OT #${data.orderNumber} Creada (Pendiente LT12)`,
      data.message
    );

    // Cerrar modal y refrescar la grilla de stock si está abierta en pantalla
    closeSapTransactionModal();
    if (typeof loadWmsStorageBinsList === 'function') {
      loadWmsStorageBinsList();
    }
  } catch (err) {
    alert('Error de conexión al emitir la Orden de Transporte.');
  }
}

// 5. LT03 - Crear OT para Entrega de Salida
function renderSapScreen_LT03(container) {
  container.innerHTML = `
    <div class="space-y-4">
      <div class="bg-white p-4 rounded-2xl border border-slate-200 shadow-xs">
        <h4 class="text-sm font-bold text-slate-900 flex items-center gap-2">
          <span class="p-1.5 bg-indigo-100 text-indigo-700 rounded-lg"><i data-lucide="clipboard-list" class="w-4 h-4"></i></span>
          Crear OT para Entrega de Salida / Picking (LT03)
        </h4>
        <p class="text-xs text-slate-500 mt-0.5">Asignación de ola de preparación secuenciada con cálculo de ruta óptima.</p>
      </div>

      <div class="bg-white p-4 rounded-2xl border border-slate-200 shadow-xs space-y-3">
        <label class="block text-xs font-bold text-slate-700 uppercase">Seleccione Entrega o Pedido de Salida</label>
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div class="p-3 rounded-xl border border-blue-200 bg-blue-50/50 flex items-center justify-between">
            <div>
              <div class="font-bold text-xs text-blue-950">ORD-PICK-101</div>
              <div class="text-[11px] text-slate-500">2 líneas · Prioridad ALTA</div>
            </div>
            <button onclick="showSapAlertToast('success', 'OT Asignada', 'Se generó la OT de picking para ORD-PICK-101'); closeSapTransactionModal();" class="px-3 py-1 bg-blue-600 text-white rounded-lg text-xs font-bold">Crear OT</button>
          </div>
          <div class="p-3 rounded-xl border border-slate-200 bg-slate-50 flex items-center justify-between">
            <div>
              <div class="font-bold text-xs text-slate-800">ORD-PICK-102</div>
              <div class="text-[11px] text-slate-500">4 líneas · Prioridad NORMAL</div>
            </div>
            <button onclick="showSapAlertToast('success', 'OT Asignada', 'Se generó la OT de picking para ORD-PICK-102'); closeSapTransactionModal();" class="px-3 py-1 bg-blue-600 text-white rounded-lg text-xs font-bold">Crear OT</button>
          </div>
        </div>
      </div>
    </div>
  `;
}

// 6. LT12 - Confirmar Orden de Transporte (Conexión Real con BD y Traslado Físico de Stock)
async function renderSapScreen_LT12(container) {
  container.innerHTML = `
    <div class="space-y-4">
      <div class="bg-gradient-to-r from-emerald-900 to-slate-900 p-4 rounded-2xl border border-emerald-700/50 shadow-md text-white flex items-center justify-between">
        <div class="flex items-center gap-3">
          <div class="p-2 bg-emerald-600/60 rounded-xl border border-emerald-400/40">
            <i data-lucide="check-circle-2" class="w-5 h-5 text-emerald-200"></i>
          </div>
          <div>
            <div class="flex items-center gap-2">
              <h4 class="text-sm font-black tracking-wide uppercase">Confirmar Orden de Transporte en Almacén (LT12)</h4>
              <span class="px-2 py-0.5 rounded text-[10px] font-mono font-bold bg-emerald-500/40 border border-emerald-400/60 text-emerald-100">WM</span>
            </div>
            <p class="text-xs text-emerald-200 mt-0.5">Cierre operativo de OTs pendientes. Al confirmar, el stock se traslada físicamente entre las posiciones.</p>
          </div>
        </div>
        <button onclick="renderSapScreen_LT12(document.getElementById('sapTransactionModalContent'))" type="button" class="px-3 py-1.5 bg-emerald-700/60 hover:bg-emerald-700 text-white rounded-xl text-xs font-bold transition flex items-center gap-1.5">
          <i data-lucide="refresh-cw" class="w-3.5 h-3.5"></i>
          <span>Refrescar</span>
        </button>
      </div>

      <div id="sapLt12TableContainer" class="bg-white rounded-2xl border border-slate-200 overflow-hidden shadow-xs">
        <div class="p-8 text-center text-slate-400 text-xs">
          <i data-lucide="loader-2" class="w-5 h-5 animate-spin mx-auto mb-1 text-emerald-600"></i>
          Consultando Órdenes de Transporte pendientes en almacén...
        </div>
      </div>
    </div>
  `;

  refreshIcons();

  const token = getAuthToken();
  const tableContainer = document.getElementById('sapLt12TableContainer');

  try {
    const res = await fetch('/api/wm/lt12/pending-tos', {
      headers: { 'Authorization': `Bearer ${token}` }
    });
    const data = await res.json();
    const orders = data.pendingOrders || [];

    if (!tableContainer) return;

    if (orders.length === 0) {
      tableContainer.innerHTML = `
        <div class="p-10 text-center text-slate-400">
          <i data-lucide="check-check" class="w-10 h-10 mx-auto mb-2 text-emerald-500"></i>
          <div class="font-bold text-sm text-slate-800">No hay Órdenes de Transporte pendientes de confirmación.</div>
          <div class="text-xs text-slate-400 mt-1">Todas las OTs han sido ejecutadas y confirmadas en almacén.</div>
          <div class="mt-4">
            <button onclick="executeSapCommand('LT01')" class="px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl text-xs font-bold transition">
              + Crear Nueva OT Manual en LT01
            </button>
          </div>
        </div>
      `;
      refreshIcons();
      return;
    }

    let rowsHtml = `
      <div class="overflow-x-auto">
        <table class="w-full text-left text-xs font-mono">
          <thead class="bg-slate-100 text-slate-700 border-b border-slate-200">
            <tr>
              <th class="p-3">N° OT / Orden</th>
              <th class="p-3">Tipo Tarea</th>
              <th class="p-3">Ruta de Traslado</th>
              <th class="p-3">Materiales / Ítems</th>
              <th class="p-3 text-center">Acción</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-slate-100 font-sans">
    `;

    orders.forEach(order => {
      const lines = order.lines || [];
      const linesSummary = lines.map(l => `<span class="inline-block bg-slate-100 px-1.5 py-0.5 rounded text-[10px] font-mono font-bold text-slate-800 mr-1 mb-1">${l.sku} (${l.expected_qty} un.)</span>`).join('');
      const isTransfer = order.task_type === 'TRANSFER';

      rowsHtml += `
        <tr class="hover:bg-slate-50 transition">
          <td class="p-3">
            <div class="font-mono font-black text-sm text-slate-900">${order.order_number}</div>
            <div class="text-[10px] text-slate-400 font-mono">${new Date(order.created_at).toLocaleTimeString('es-AR')}</div>
          </td>
          <td class="p-3">
            <span class="px-2 py-0.5 rounded text-[10px] font-bold ${isTransfer ? 'bg-purple-100 text-purple-800 border border-purple-200' : 'bg-blue-100 text-blue-800 border border-blue-200'}">
              ${order.task_type}
            </span>
          </td>
          <td class="p-3">
            <div class="flex items-center gap-1.5 font-mono font-bold text-xs">
              <span class="text-blue-900 bg-blue-50 px-2 py-0.5 rounded border border-blue-200">${order.source_location || (lines[0] && lines[0].source_location) || '-'}</span>
              <i data-lucide="arrow-right" class="w-3.5 h-3.5 text-slate-400"></i>
              <span class="text-emerald-900 bg-emerald-50 px-2 py-0.5 rounded border border-emerald-200">${order.target_location || (lines[0] && lines[0].target_location) || 'EXPEDICION'}</span>
            </div>
          </td>
          <td class="p-3 max-w-xs">
            ${linesSummary}
          </td>
          <td class="p-3 text-center">
            <button onclick="confirmSapLt12Order('${order.id}', '${order.order_number}')" type="button" class="px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-white font-black rounded-xl text-xs shadow-xs transition flex items-center gap-1.5 mx-auto cursor-pointer">
              <i data-lucide="check" class="w-3.5 h-3.5"></i>
              <span>Confirmar (F11)</span>
            </button>
          </td>
        </tr>
      `;
    });

    rowsHtml += `
          </tbody>
        </table>
      </div>
    `;

    tableContainer.innerHTML = rowsHtml;
    refreshIcons();
  } catch (err) {
    if (tableContainer) tableContainer.innerHTML = `<div class="p-6 text-center text-red-500 text-xs">Error de conexión al cargar OTs pendientes.</div>`;
  }
}

async function confirmSapLt12Order(orderId, orderNum) {
  const token = getAuthToken();
  try {
    const res = await fetch(`/api/wm/lt12/confirm-to/${orderId}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`
      }
    });

    const data = await res.json();
    if (!res.ok) {
      alert(data.error || 'Error al confirmar la OT.');
      return;
    }

    showSapAlertToast('success', `✔ OT #${orderNum} Confirmada`, data.message);

    // Refrescar pantalla LT12 y la grilla maestra de ubicaciones
    const modalContent = document.getElementById('sapTransactionModalContent');
    if (modalContent) {
      renderSapScreen_LT12(modalContent);
    }
    if (typeof loadWmsStorageBinsList === 'function') {
      loadWmsStorageBinsList();
    }
  } catch (err) {
    alert('Error de conexión al confirmar la OT.');
  }
}

// 7. MIGO - Movimientos de Mercancía
function renderSapScreen_MIGO(container) {
  container.innerHTML = `
    <div class="space-y-4">
      <div class="bg-white p-4 rounded-2xl border border-slate-200 shadow-xs">
        <h4 class="text-sm font-bold text-slate-900 flex items-center gap-2">
          <span class="p-1.5 bg-amber-100 text-amber-700 rounded-lg"><i data-lucide="truck" class="w-4 h-4"></i></span>
          Movimientos de Mercancía (MIGO)
        </h4>
        <p class="text-xs text-slate-500 mt-0.5">Terminal unificado para contabilizar entradas (101), traspasos (311) y ajustes de stock.</p>
      </div>

      <div class="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div onclick="openNewOrderModal(); closeSapTransactionModal();" class="p-4 rounded-2xl border border-slate-200 bg-white hover:border-amber-400 cursor-pointer shadow-xs transition group">
          <span class="px-2 py-0.5 rounded text-[10px] font-mono font-bold bg-amber-100 text-amber-800">CLASE 101</span>
          <h5 class="font-bold text-xs text-slate-900 mt-2 group-hover:text-amber-600 transition">Entrada por Remito / OC</h5>
          <p class="text-[11px] text-slate-400 mt-0.5">Ingreso por OCR asistido con IA o control manual.</p>
        </div>

        <div onclick="openStockTransferModal(); closeSapTransactionModal();" class="p-4 rounded-2xl border border-slate-200 bg-white hover:border-amber-400 cursor-pointer shadow-xs transition group">
          <span class="px-2 py-0.5 rounded text-[10px] font-mono font-bold bg-blue-100 text-blue-800">CLASE 311</span>
          <h5 class="font-bold text-xs text-slate-900 mt-2 group-hover:text-blue-600 transition">Traspaso Almacén a Almacén</h5>
          <p class="text-[11px] text-slate-400 mt-0.5">Movimiento entre áreas lógicas o coordenadas.</p>
        </div>

        <div onclick="showSapAlertToast('success', 'Ajuste 701/702', 'Formulario de regularización de inventario cargado');" class="p-4 rounded-2xl border border-slate-200 bg-white hover:border-amber-400 cursor-pointer shadow-xs transition group">
          <span class="px-2 py-0.5 rounded text-[10px] font-mono font-bold bg-purple-100 text-purple-800">CLASE 701 / 702</span>
          <h5 class="font-bold text-xs text-slate-900 mt-2 group-hover:text-purple-600 transition">Ajuste de Diferencia de Inventario</h5>
          <p class="text-[11px] text-slate-400 mt-0.5">Ajustes positivos o negativos de stock auditado.</p>
        </div>
      </div>
    </div>
  `;
}

// 8. MMBE - Resumen de Stocks por Material
function renderSapScreen_MMBE(container) {
  container.innerHTML = `
    <div class="space-y-4">
      <div class="bg-white p-4 rounded-2xl border border-slate-200 shadow-xs">
        <h4 class="text-sm font-bold text-slate-900 flex items-center gap-2">
          <span class="p-1.5 bg-amber-100 text-amber-700 rounded-lg"><i data-lucide="pie-chart" class="w-4 h-4"></i></span>
          Resumen de Stocks por Material (MMBE)
        </h4>
        <p class="text-xs text-slate-500 mt-0.5">Nivel Centro / Almacén: Libre Utilización, Inspección de Calidad y Bloqueado.</p>
      </div>

      <div class="bg-white rounded-2xl border border-slate-200 overflow-hidden shadow-xs">
        <table class="w-full text-left text-xs font-mono">
          <thead class="bg-slate-100 text-slate-700 border-b border-slate-200">
            <tr>
              <th class="p-2.5">Centro / Almacén</th>
              <th class="p-2.5 text-right">Libre Utilización</th>
              <th class="p-2.5 text-right">En Control Calidad</th>
              <th class="p-2.5 text-right">Stock Bloqueado</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-slate-100">
            <tr class="hover:bg-slate-50">
              <td class="p-2.5 font-bold text-slate-900">Centro 1000 · Almacén 0001 (General)</td>
              <td class="p-2.5 text-right font-bold text-emerald-700">450.00</td>
              <td class="p-2.5 text-right font-bold text-amber-600">0.00</td>
              <td class="p-2.5 text-right font-bold text-rose-600">0.00</td>
            </tr>
            <tr class="hover:bg-slate-50">
              <td class="p-2.5 font-bold text-slate-900">Centro 1000 · Almacén 0002 (Refrigerado)</td>
              <td class="p-2.5 text-right font-bold text-emerald-700">120.00</td>
              <td class="p-2.5 text-right font-bold text-amber-600">10.00</td>
              <td class="p-2.5 text-right font-bold text-rose-600">0.00</td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  `;
}

// 9. MB51 - Lista de Documentos de Material (Kardex)
function renderSapScreen_MB51(container) {
  container.innerHTML = `
    <div class="space-y-4">
      <div class="bg-white p-4 rounded-2xl border border-slate-200 shadow-xs flex items-center justify-between">
        <div>
          <h4 class="text-sm font-bold text-slate-900 flex items-center gap-2">
            <span class="p-1.5 bg-purple-100 text-purple-700 rounded-lg"><i data-lucide="history" class="w-4 h-4"></i></span>
            Lista de Documentos de Material / Kardex (MB51)
          </h4>
          <p class="text-xs text-slate-500 mt-0.5">Auditoría inmutable de movimientos con usuario, fecha y remito.</p>
        </div>
        <button onclick="openWmsKardexModal(); closeSapTransactionModal();" class="px-3.5 py-1.5 bg-purple-600 hover:bg-purple-700 text-white font-bold rounded-xl text-xs flex items-center gap-1.5 shadow-xs cursor-pointer">
          <i data-lucide="external-link" class="w-3.5 h-3.5"></i>
          <span>Abrir Kardex Completo</span>
        </button>
      </div>

      <div class="bg-white rounded-2xl border border-slate-200 overflow-hidden shadow-xs">
        <table class="w-full text-left text-xs font-mono">
          <thead class="bg-slate-100 text-slate-700 border-b border-slate-200">
            <tr>
              <th class="p-2.5">Fecha</th>
              <th class="p-2.5">Clase Mov</th>
              <th class="p-2.5">Material</th>
              <th class="p-2.5">Ubicación</th>
              <th class="p-2.5 text-right">Cantidad</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-slate-100">
            <tr class="hover:bg-slate-50">
              <td class="p-2.5 text-slate-500">13/11/2026</td>
              <td class="p-2.5 font-bold text-emerald-700">101 INBOUND</td>
              <td class="p-2.5 font-bold">PROD-A01</td>
              <td class="p-2.5">01-01-01</td>
              <td class="p-2.5 text-right font-bold text-emerald-700">+50.00</td>
            </tr>
            <tr class="hover:bg-slate-50">
              <td class="p-2.5 text-slate-500">13/11/2026</td>
              <td class="p-2.5 font-bold text-blue-700">311 TRANSFER</td>
              <td class="p-2.5 font-bold">PROD-B02</td>
              <td class="p-2.5">04-12-04 ➔ 01-02-01</td>
              <td class="p-2.5 text-right font-bold text-blue-700">12.00</td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  `;
}

// 10. VL06O - Monitor de Entregas de Salida
function renderSapScreen_VL06O(container) {
  container.innerHTML = `
    <div class="space-y-4">
      <div class="bg-white p-4 rounded-2xl border border-slate-200 shadow-xs">
        <h4 class="text-sm font-bold text-slate-900 flex items-center gap-2">
          <span class="p-1.5 bg-rose-100 text-rose-700 rounded-lg"><i data-lucide="send" class="w-4 h-4"></i></span>
          Monitor de Entregas de Salida (VL06O)
        </h4>
        <p class="text-xs text-slate-500 mt-0.5">Control de expedición y despacho final de camiones.</p>
      </div>

      <div class="bg-white rounded-2xl border border-slate-200 overflow-hidden shadow-xs">
        <table class="w-full text-left text-xs font-mono">
          <thead class="bg-slate-100 text-slate-700 border-b border-slate-200">
            <tr>
              <th class="p-2.5">Entrega</th>
              <th class="p-2.5">Destinatario</th>
              <th class="p-2.5">Estado Picking</th>
              <th class="p-2.5 text-center">Despacho</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-slate-100">
            <tr class="hover:bg-slate-50">
              <td class="p-2.5 font-bold text-blue-700">ENTR-800101</td>
              <td class="p-2.5 font-bold text-slate-900">Distribuidora Mayorista Centro</td>
              <td class="p-2.5"><span class="px-2 py-0.5 rounded text-[10px] font-bold bg-emerald-100 text-emerald-800">COMPLETADO</span></td>
              <td class="p-2.5 text-center">
                <button onclick="showSapAlertToast('success', 'Salida Contabilizada', 'Despacho de camión confirmado'); closeSapTransactionModal();" class="px-3 py-1 bg-rose-600 hover:bg-rose-700 text-white rounded-lg text-xs font-bold">
                  Contabilizar SM
                </button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  `;
}

// =========================================================================
// 10. TELEMETRÍA Y BALANCE DINÁMICO DE COLABORADORES
// =========================================================================
let currentTelemetryData = null;
let currentPriorityList = ['PICKER', 'FORKLIFT', 'CHECKER', 'RECEIVING'];

const ROLE_DISPLAY_NAMES = {
  PICKER: 'Picking (Preparación)',
  FORKLIFT: 'Autoelevador (Reposición)',
  CHECKER: 'Control y Despacho',
  RECEIVING: 'Recepción (Dársenas)',
  INVENTORY_LEAD: 'Inventario (Conteos)'
};

const ROLE_ICONS = {
  PICKER: 'package',
  FORKLIFT: 'truck',
  CHECKER: 'check-square',
  RECEIVING: 'arrow-down-left',
  INVENTORY_LEAD: 'clipboard'
};

async function openTelemetryWorkforceModal() {
  openModal('modalTelemetryWorkforce');
  await fetchWorkforceDiagnosis();
  await loadTelemetryAuditLogs();
}

async function fetchWorkforceDiagnosis() {
  const token = getAuthToken();
  if (!token) return;

  try {
    const res = await fetch('/api/telemetry/workforce-diagnosis', {
      headers: { 'Authorization': `Bearer ${token}` }
    });
    if (!res.ok) return;

    const data = await res.json();
    currentTelemetryData = data;
    currentPriorityList = Array.isArray(data.priorityList) && data.priorityList.length > 0 
      ? data.priorityList 
      : ['PICKER', 'FORKLIFT', 'CHECKER', 'RECEIVING'];

    // 1. Actualizar Selector de Modo
    updateTelemetryModeUI(data.mode);

    // 2. Actualizar Prioridades y Productividad
    renderTelemetryPriorityBadges();
    const prodInput = document.getElementById('inputTelProductivityRate');
    if (prodInput) prodInput.value = data.productivityRate || 60;

    // 3. Renderizar Grilla de Métricas por Área
    renderTelemetryMetricsGrid(data.metrics);

    // 4. Renderizar Recomendaciones
    renderTelemetryRecommendations(data.recommendations);

    // 5. Cargar resumen del Agente de Reposición y Pareto 80/20
    await loadReplenishmentOverview();

    refreshIcons();
  } catch (err) {
    console.error('Error cargando diagnóstico de telemetría:', err);
  }
}

function updateTelemetryModeUI(mode) {
  const activeMode = mode || 'MANUAL';

  const btnManual = document.getElementById('btnTelModeManual');
  const btnAssisted = document.getElementById('btnTelModeAssisted');
  const btnAutonomous = document.getElementById('btnTelModeAutonomous');
  const modalBadge = document.getElementById('telemetryModalCurrentModeBadge');
  const cardBadge = document.getElementById('badgeTelemetryActiveMode');

  const buttons = [
    { el: btnManual, val: 'MANUAL', label: 'Manual', color: 'bg-white text-slate-800 shadow-2xs' },
    { el: btnAssisted, val: 'ASSISTED', label: 'Asistido', color: 'bg-blue-600 text-white shadow-xs' },
    { el: btnAutonomous, val: 'AUTONOMOUS', label: 'Autónomo', color: 'bg-emerald-600 text-white shadow-xs' }
  ];

  buttons.forEach(b => {
    if (!b.el) return;
    if (b.val === activeMode) {
      b.el.className = `px-3 py-1.5 rounded-lg font-bold text-xs transition ${b.color}`;
    } else {
      b.el.className = 'px-3 py-1.5 rounded-lg font-semibold text-xs transition text-slate-600 hover:text-slate-900';
    }
  });

  const modeTexts = {
    MANUAL: { text: 'Manual', bg: 'bg-slate-200 text-slate-700' },
    ASSISTED: { text: 'Asistido (1 Clic)', bg: 'bg-blue-100 text-blue-800 border-blue-300' },
    AUTONOMOUS: { text: 'Autónomo (Automático)', bg: 'bg-emerald-100 text-emerald-800 border-emerald-300' }
  };

  const info = modeTexts[activeMode] || modeTexts.MANUAL;
  if (modalBadge) {
    modalBadge.innerText = info.text;
    modalBadge.className = `px-2.5 py-0.5 rounded-full text-[10px] font-black uppercase border ${info.bg}`;
  }
  if (cardBadge) {
    cardBadge.innerText = info.text;
    cardBadge.className = `px-2.5 py-0.5 rounded-full text-[10px] font-black uppercase border ${info.bg}`;
  }
}

async function setTelemetryMode(newMode) {
  const token = getAuthToken();
  try {
    const res = await fetch('/api/telemetry/settings', {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`
      },
      body: JSON.stringify({ mode: newMode })
    });

    if (res.ok) {
      updateTelemetryModeUI(newMode);
      showQuickNotificationToast(`⚙️ Modo de balance cambiado a: ${newMode}`);
      await fetchWorkforceDiagnosis();
    }
  } catch (e) {
    alert('Error al guardar modo de telemetría.');
  }
}

function renderTelemetryPriorityBadges() {
  const container = document.getElementById('telemetryPriorityBadges');
  if (!container) return;

  container.innerHTML = currentPriorityList.map((role, idx) => {
    const isFirst = idx === 0;
    const isLast = idx === currentPriorityList.length - 1;
    const name = ROLE_DISPLAY_NAMES[role] || role;

    return `
      <div class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl text-xs font-bold border transition ${
        isFirst 
          ? 'bg-indigo-100 text-indigo-900 border-indigo-300 shadow-2xs ring-1 ring-indigo-400' 
          : 'bg-white text-slate-700 border-slate-200 shadow-2xs'
      }">
        <span class="w-4 h-4 rounded-full ${isFirst ? 'bg-indigo-600 text-white' : 'bg-slate-200 text-slate-700'} flex items-center justify-center text-[10px] font-black font-mono">
          ${idx + 1}
        </span>
        <span>${name}</span>
        <div class="flex items-center gap-0.5 ml-1">
          ${!isFirst ? `<button onclick="moveTelemetryPriority(${idx}, -1)" type="button" class="p-0.5 hover:text-indigo-600 rounded" title="Subir prioridad">◀</button>` : ''}
          ${!isLast ? `<button onclick="moveTelemetryPriority(${idx}, 1)" type="button" class="p-0.5 hover:text-indigo-600 rounded" title="Bajar prioridad">▶</button>` : ''}
        </div>
      </div>
    `;
  }).join('');
}

function moveTelemetryPriority(index, direction) {
  const newIndex = index + direction;
  if (newIndex < 0 || newIndex >= currentPriorityList.length) return;

  const item = currentPriorityList.splice(index, 1)[0];
  currentPriorityList.splice(newIndex, 0, item);

  renderTelemetryPriorityBadges();
  saveTelemetrySettings();
}

async function saveTelemetrySettings() {
  const token = getAuthToken();
  const prodInput = document.getElementById('inputTelProductivityRate');
  const productivityRate = prodInput ? Number(prodInput.value) || 60 : 60;

  try {
    const res = await fetch('/api/telemetry/settings', {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`
      },
      body: JSON.stringify({
        priorityList: currentPriorityList,
        productivityRate
      })
    });

    if (res.ok) {
      showQuickNotificationToast('✔ Ajustes de prioridades y productividad guardados.');
      await fetchWorkforceDiagnosis();
    }
  } catch (err) {
    alert('Error al guardar ajustes de telemetría.');
  }
}

function renderTelemetryMetricsGrid(metrics) {
  const container = document.getElementById('telemetryMetricsCardsGrid');
  if (!container || !metrics) return;

  const roleKeys = ['PICKER', 'FORKLIFT', 'CHECKER', 'RECEIVING'];
  container.innerHTML = roleKeys.map(key => {
    const m = metrics[key];
    if (!m) return '';

    let statusBadge = '';
    let cardBorder = 'border-slate-200';
    let cardBg = 'bg-white';

    if (m.status === 'SURPLUS') {
      statusBadge = `<span class="px-2 py-0.5 rounded-full text-[10px] font-black uppercase bg-amber-100 text-amber-900 border border-amber-300">+${m.difference} Sobrante</span>`;
      cardBorder = 'border-amber-300';
      cardBg = 'bg-amber-50/20';
    } else if (m.status === 'DEFICIT') {
      statusBadge = `<span class="px-2 py-0.5 rounded-full text-[10px] font-black uppercase bg-rose-100 text-rose-900 border border-rose-300">-${Math.abs(m.difference)} Falta</span>`;
      cardBorder = 'border-rose-300';
      cardBg = 'bg-rose-50/20';
    } else {
      statusBadge = `<span class="px-2 py-0.5 rounded-full text-[10px] font-black uppercase bg-emerald-100 text-emerald-900 border border-emerald-300">Óptimo</span>`;
      cardBorder = 'border-emerald-200';
    }

    const icon = ROLE_ICONS[key] || 'box';

    return `
      <div class="p-4 rounded-2xl border ${cardBorder} ${cardBg} shadow-2xs space-y-3">
        <div class="flex items-start justify-between gap-2">
          <div class="flex items-center gap-2">
            <span class="p-1.5 rounded-lg bg-slate-100 text-slate-700">
              <i data-lucide="${icon}" class="w-4 h-4"></i>
            </span>
            <div>
              <h4 class="font-bold text-xs text-slate-900 leading-tight">${m.name}</h4>
              <span class="text-[10px] text-slate-400 font-mono">${m.role}</span>
            </div>
          </div>
          ${statusBadge}
        </div>

        <div class="grid grid-cols-2 gap-2 text-center py-1 bg-white/80 rounded-xl border border-slate-100">
          <div>
            <div class="text-[10px] font-bold text-slate-400 uppercase">Activos</div>
            <div class="text-xl font-black text-slate-900 font-mono">${m.activeStaff}</div>
          </div>
          <div>
            <div class="text-[10px] font-bold text-slate-400 uppercase">Requeridos</div>
            <div class="text-xl font-black text-indigo-700 font-mono">${m.requiredStaff}</div>
          </div>
        </div>

        <div class="text-[11px] text-slate-500 flex items-center justify-between pt-1 border-t border-slate-100">
          <span>${m.workloadMetric}:</span>
          <span class="font-bold text-slate-800 font-mono">${m.workloadValue}</span>
        </div>
      </div>
    `;
  }).join('');
}

function renderTelemetryRecommendations(recommendations) {
  const container = document.getElementById('telemetryRecommendationContainer');
  if (!container) return;

  if (!recommendations || recommendations.length === 0) {
    container.className = 'p-3.5 bg-emerald-50 rounded-2xl border border-emerald-200 text-xs flex items-center gap-2.5 text-emerald-900';
    container.innerHTML = `
      <i data-lucide="check-circle" class="w-5 h-5 text-emerald-600 shrink-0"></i>
      <div>
        <span class="font-bold">Dotación Equilibrada:</span>
        <span class="text-emerald-800"> No se detectan desbalances ni personal sobrante en las áreas operativas.</span>
      </div>
    `;
    container.classList.remove('hidden');
    return;
  }

  container.className = 'p-4 bg-gradient-to-r from-amber-50 to-indigo-50 rounded-2xl border-2 border-amber-300 shadow-xs space-y-3';
  container.innerHTML = `
    <div class="flex items-center justify-between">
      <div class="flex items-center gap-2">
        <span class="p-1.5 rounded-lg bg-amber-500 text-white shadow-2xs">
          <i data-lucide="zap" class="w-4 h-4"></i>
        </span>
        <h4 class="font-black text-xs text-amber-950 uppercase tracking-wider">
          ${recommendations.length} Recomendación(es) de Balance Inteligente detectada(s):
        </h4>
      </div>
      <span class="text-[10px] font-bold bg-amber-200/80 text-amber-900 px-2 py-0.5 rounded-full">Telemetría Activa</span>
    </div>

    <div class="space-y-2">
      ${recommendations.map(rec => `
        <div class="bg-white p-3 rounded-xl border border-amber-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3 shadow-2xs">
          <div class="space-y-0.5">
            <div class="flex items-center gap-2">
              <span class="font-black text-xs text-slate-900">${rec.fullName} (@${rec.username})</span>
              <span class="px-1.5 py-0.2 rounded text-[10px] font-mono bg-slate-100 text-slate-700">${rec.currentRole}</span>
              <span class="text-indigo-600 font-bold">➔</span>
              <span class="px-1.5 py-0.2 rounded text-[10px] font-mono font-bold bg-indigo-100 text-indigo-800">${rec.suggestedRole}</span>
            </div>
            <p class="text-xs text-slate-600">${rec.reason}</p>
          </div>

          <button onclick="applyTelemetryReassignment('${rec.userId}', '${rec.suggestedRole}', '${encodeURIComponent(rec.reason)}')" type="button" class="px-3.5 py-2 bg-indigo-600 hover:bg-indigo-700 active:scale-95 text-white font-bold rounded-xl text-xs transition flex items-center justify-center gap-1.5 shrink-0 shadow-2xs cursor-pointer">
            <i data-lucide="user-check" class="w-3.5 h-3.5"></i>
            <span>Aplicar Reasignación (1 Clic)</span>
          </button>
        </div>
      `).join('')}
    </div>
  `;

  container.classList.remove('hidden');
}

async function applyTelemetryReassignment(userId, newRole, encodedReason) {
  const token = getAuthToken();
  const reason = decodeURIComponent(encodedReason || '');

  try {
    const res = await fetch('/api/telemetry/apply-reassignment', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`
      },
      body: JSON.stringify({ userId, newRole, reason })
    });

    const data = await res.json();
    if (res.ok) {
      showQuickNotificationToast(`✔ ${data.message}`);
      await fetchWorkforceDiagnosis();
      await loadCollaborators();
      await loadTelemetryAuditLogs();
    } else {
      alert(`⚠️ ${data.error || 'Error al reasignar colaborador.'}`);
    }
  } catch (err) {
    alert('Error al conectar con el servidor.');
  }
}

async function loadTelemetryAuditLogs() {
  const token = getAuthToken();
  const tbody = document.getElementById('telemetryAuditTableBody');
  if (!tbody || !token) return;

  try {
    const res = await fetch('/api/telemetry/logs', {
      headers: { 'Authorization': `Bearer ${token}` }
    });
    if (!res.ok) return;

    const data = await res.json();
    const logs = data.logs || [];

    if (logs.length === 0) {
      tbody.innerHTML = '<tr><td colspan="5" class="p-4 text-center text-slate-400 italic">No hay registros recientes de reasignación.</td></tr>';
      return;
    }

    tbody.innerHTML = logs.map(l => {
      const date = new Date(l.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      return `
        <tr class="hover:bg-slate-50">
          <td class="p-2 text-slate-500">${date}</td>
          <td class="p-2 font-bold text-slate-800">${l.full_name} (@${l.username})</td>
          <td class="p-2">
            <span class="text-slate-500">${l.previous_role}</span> ➔ <span class="font-bold text-indigo-700">${l.new_role}</span>
          </td>
          <td class="p-2 text-slate-600 max-w-xs truncate" title="${l.reason || ''}">${l.reason || '-'}</td>
          <td class="p-2 text-right font-bold text-slate-500">${l.applied_by}</td>
        </tr>
      `;
    }).join('');
  } catch (err) {
    console.error('Error cargando logs de auditoría de telemetría:', err);
  }
}

// =========================================================================
// 10. MAESTRO DE PRODUCTOS / MATERIALES (MM01, MM02, MM03, EXCEL Y FEFO/FIFO)
// =========================================================================

let cachedMasterProducts = [];
let bulkProductsImportList = [];

async function updateProductsBadgeCount() {
  const token = getAuthToken();
  if (!token) return;
  try {
    const res = await fetch('/api/products/stats', { headers: { 'Authorization': `Bearer ${token}` } });
    if (!res.ok) return;
    const stats = await res.json();
    const badge = document.getElementById('badgeProductsCount');
    if (badge) badge.innerText = stats.total_products || 0;
  } catch (e) {}
}

async function loadMasterProductsList() {
  const token = getAuthToken();
  if (!token) return;

  try {
    // 1. Cargar Estadísticas / KPIs
    const statsRes = await fetch('/api/products/stats', { headers: { 'Authorization': `Bearer ${token}` } });
    if (statsRes.ok) {
      const stats = await statsRes.json();
      const elTotal = document.getElementById('prodKpiTotalProducts');
      const elPerish = document.getElementById('prodKpiPerishable');
      const elBatch = document.getElementById('prodKpiBatchManaged');
      const elStock = document.getElementById('prodKpiTotalStockUnits');
      const badgeNav = document.getElementById('badgeProductsCount');

      if (elTotal) elTotal.innerText = stats.total_products || 0;
      if (elPerish) elPerish.innerText = stats.perishable_products || 0;
      if (elBatch) elBatch.innerText = stats.batch_managed_products || 0;
      if (elStock) elStock.innerText = Number(stats.total_stock_units || 0).toLocaleString();
      if (badgeNav) badgeNav.innerText = stats.total_products || 0;
    }

    // 2. Cargar Lista Completa de Productos
    const res = await fetch('/api/products', { headers: { 'Authorization': `Bearer ${token}` } });
    if (!res.ok) return;

    cachedMasterProducts = await res.json();
    filterProductsTable();
  } catch (err) {
    console.error('Error cargando catálogo maestro de productos:', err);
  }
}

function filterProductsTable() {
  const search = document.getElementById('filterProductSearch')?.value.trim().toUpperCase() || '';
  const category = document.getElementById('filterProductCategory')?.value || '';
  const hasExp = document.getElementById('filterProductExpiration')?.value || '';
  const storageType = document.getElementById('filterProductStorageType')?.value || '';

  let filtered = [...cachedMasterProducts];

  if (search) {
    filtered = filtered.filter(p => p.sku.toUpperCase().includes(search) || (p.description && p.description.toUpperCase().includes(search)));
  }

  if (category) {
    filtered = filtered.filter(p => p.category === category);
  }

  if (hasExp !== '') {
    const isPerish = (hasExp === 'true');
    filtered = filtered.filter(p => Boolean(p.has_expiration_date) === isPerish);
  }

  if (storageType) {
    filtered = filtered.filter(p => p.preferred_storage_type === storageType);
  }

  renderMasterProductsTable(filtered);
}

function renderMasterProductsTable(products) {
  const tbody = document.getElementById('masterProductsTableBody');
  if (!tbody) return;

  if (products.length === 0) {
    tbody.innerHTML = `
      <tr>
        <td colspan="8" class="p-8 text-center text-slate-400">
          <i data-lucide="package-search" class="w-8 h-8 mx-auto mb-2 opacity-50"></i>
          <div>No se encontraron productos registrados en el catálogo maestro.</div>
          <div class="text-[11px] text-slate-500 mt-1">Crea tu primer producto con <strong>+ Nuevo Producto (MM01)</strong> o importa un archivo Excel.</div>
        </td>
      </tr>
    `;
    refreshIcons();
    return;
  }

  tbody.innerHTML = products.map(p => {
    // Trazabilidad Badges
    const badges = [];
    if (p.has_expiration_date) {
      badges.push(`<span class="px-1.5 py-0.5 rounded text-[10px] font-bold bg-rose-100 text-rose-800 border border-rose-200">⏳ VENCE · FEFO</span>`);
    } else {
      badges.push(`<span class="px-1.5 py-0.5 rounded text-[10px] font-bold bg-slate-100 text-slate-700">SIN VTO · ${p.picking_strategy || 'FIFO'}</span>`);
    }

    if (p.batch_management_required) {
      badges.push(`<span class="px-1.5 py-0.5 rounded text-[10px] font-bold bg-amber-100 text-amber-800 border border-amber-200">LOTE REQUERIDO</span>`);
    }

    // Tipo Almacenamiento Label
    let storageLabel = 'Rack Picking Estándar';
    let storageBadgeClass = 'bg-blue-50 text-blue-800 border-blue-200';
    if (p.preferred_storage_type === 'TEMP_CONTROLLED') {
      storageLabel = '❄ Cámara Frío / Clima';
      storageBadgeClass = 'bg-cyan-50 text-cyan-800 border-cyan-200';
    } else if (p.preferred_storage_type === 'PULMON_PALLET') {
      storageLabel = '🏗 Pulmón Altura';
      storageBadgeClass = 'bg-purple-50 text-purple-800 border-purple-200';
    }

    // Estrategia de Picking Badge
    let stratBadgeClass = 'bg-slate-100 text-slate-800';
    if (p.picking_strategy === 'FEFO') stratBadgeClass = 'bg-rose-100 text-rose-800 font-black';
    else if (p.picking_strategy === 'FIFO') stratBadgeClass = 'bg-blue-100 text-blue-800 font-bold';
    else if (p.picking_strategy === 'LOCATION_OPTIMAL') stratBadgeClass = 'bg-emerald-100 text-emerald-800 font-bold';

    const stockUnits = Number(p.current_stock_units || 0);
    const stockClass = stockUnits > 0 ? 'text-emerald-700 font-black' : 'text-slate-400 italic';

    return `
      <tr class="hover:bg-slate-50/80 transition group">
        <td class="p-3 font-mono font-black text-slate-900 flex items-center gap-1.5">
          <span class="w-2 h-2 rounded-full ${p.is_active ? 'bg-emerald-500' : 'bg-slate-300'}"></span>
          <span>${p.sku}</span>
        </td>
        <td class="p-3">
          <div class="font-bold text-slate-800">${p.description}</div>
          <div class="text-[10px] text-slate-400 uppercase tracking-wider">${p.category || 'GENERAL'}</div>
        </td>
        <td class="p-3 font-mono font-bold text-slate-600">${p.unit_of_measure || 'UN'}</td>
        <td class="p-3">
          <div class="flex flex-wrap items-center gap-1">
            ${badges.join('')}
          </div>
          ${p.has_expiration_date && p.min_shelf_life_days > 0 ? `<div class="text-[10px] text-slate-500 mt-0.5">Vida mín: ${p.min_shelf_life_days}d</div>` : ''}
        </td>
        <td class="p-3">
          <span class="px-2 py-0.5 rounded text-[11px] font-medium border ${storageBadgeClass}">
            ${storageLabel}
          </span>
          ${p.preferred_bin_code ? `<div class="text-[10px] font-mono text-slate-500 mt-0.5">Fija: <strong>${p.preferred_bin_code}</strong></div>` : ''}
        </td>
        <td class="p-3">
          <span class="px-2 py-0.5 rounded text-[10px] ${stratBadgeClass}">
            ${p.picking_strategy || 'FIFO'}
          </span>
        </td>
        <td class="p-3">
          <div class="${stockClass} text-sm">${stockUnits.toLocaleString()} ${p.unit_of_measure || 'UN'}</div>
          <div class="text-[10px] text-slate-500">${p.storage_bins_count || 0} bines · ${p.active_batches_count || 0} lotes</div>
        </td>
        <td class="p-3 text-right space-x-1 whitespace-nowrap">
          <button type="button" onclick="openViewProductDetail('${p.sku}')" title="Visualizar Ficha Técnica (MM03)" class="p-1.5 text-slate-500 hover:text-indigo-600 hover:bg-indigo-50 rounded-lg transition">
            <i data-lucide="eye" class="w-4 h-4"></i>
          </button>
          <button type="button" onclick="openEditProductModal('${p.id}')" title="Modificar Parámetros (MM02)" class="p-1.5 text-slate-500 hover:text-blue-600 hover:bg-blue-50 rounded-lg transition">
            <i data-lucide="edit-3" class="w-4 h-4"></i>
          </button>
          <button type="button" onclick="deleteProduct('${p.id}', '${p.sku}')" title="Eliminar Producto" class="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg transition">
            <i data-lucide="trash-2" class="w-4 h-4"></i>
          </button>
        </td>
      </tr>
    `;
  }).join('');

  refreshIcons();
}

function openNewProductModal() {
  document.getElementById('modalProductEditorTitle').innerText = 'Crear Material / Ficha Técnica';
  document.getElementById('badgeProdEditorTx').innerText = 'MM01';
  document.getElementById('btnSaveProductText').innerText = 'Guardar Material (MM01)';
  document.getElementById('prodEditId').value = '';

  const skuInput = document.getElementById('prodSkuInput');
  skuInput.value = '';
  skuInput.disabled = false;

  document.getElementById('prodDescInput').value = '';
  document.getElementById('prodCategoryInput').value = 'GENERAL';
  document.getElementById('prodUomInput').value = 'UN';

  document.getElementById('prodBatchReqCheckbox').checked = false;
  document.getElementById('prodHasExpCheckbox').checked = false;
  document.getElementById('prodMinShelfDaysInput').value = '0';
  document.getElementById('prodTotalShelfDaysInput').value = '0';
  document.getElementById('prodShelfLifeFields').classList.add('hidden');

  document.getElementById('prodStorageTypeInput').value = 'RACK_PICKING';
  document.getElementById('prodPreferredBinInput').value = '';
  document.getElementById('prodUnitsBoxInput').value = '1';
  document.getElementById('prodBoxesPalInput').value = '1';
  document.getElementById('prodWeightKgInput').value = '0.000';

  document.getElementById('prodPickingStrategyInput').value = 'FIFO';
  document.getElementById('prodAllowMixedBatchesCheckbox').checked = false;

  document.getElementById('modalProductEditor').classList.remove('hidden');
  refreshIcons();
}

function openEditProductModal(productId) {
  const prod = cachedMasterProducts.find(p => p.id === productId);
  if (!prod) return;

  document.getElementById('modalProductEditorTitle').innerText = `Modificar Material (${prod.sku})`;
  document.getElementById('badgeProdEditorTx').innerText = 'MM02';
  document.getElementById('btnSaveProductText').innerText = 'Actualizar Material (MM02)';
  document.getElementById('prodEditId').value = prod.id;

  const skuInput = document.getElementById('prodSkuInput');
  skuInput.value = prod.sku;
  skuInput.disabled = true; // El SKU maestro es la clave inmutable

  document.getElementById('prodDescInput').value = prod.description || '';
  document.getElementById('prodCategoryInput').value = prod.category || 'GENERAL';
  document.getElementById('prodUomInput').value = prod.unit_of_measure || 'UN';

  document.getElementById('prodBatchReqCheckbox').checked = Boolean(prod.batch_management_required);
  document.getElementById('prodHasExpCheckbox').checked = Boolean(prod.has_expiration_date);
  document.getElementById('prodMinShelfDaysInput').value = prod.min_shelf_life_days || 0;
  document.getElementById('prodTotalShelfDaysInput').value = prod.total_shelf_life_days || 0;

  if (prod.has_expiration_date) {
    document.getElementById('prodShelfLifeFields').classList.remove('hidden');
  } else {
    document.getElementById('prodShelfLifeFields').classList.add('hidden');
  }

  document.getElementById('prodStorageTypeInput').value = prod.preferred_storage_type || 'RACK_PICKING';
  document.getElementById('prodPreferredBinInput').value = prod.preferred_bin_code || '';
  document.getElementById('prodUnitsBoxInput').value = prod.units_per_box || 1;
  document.getElementById('prodBoxesPalInput').value = prod.boxes_per_pallet || 1;
  document.getElementById('prodWeightKgInput').value = prod.weight_kg || 0;

  document.getElementById('prodPickingStrategyInput').value = prod.picking_strategy || (prod.has_expiration_date ? 'FEFO' : 'FIFO');
  document.getElementById('prodAllowMixedBatchesCheckbox').checked = Boolean(prod.allow_mixed_batches_in_picking);

  document.getElementById('modalProductEditor').classList.remove('hidden');
  refreshIcons();
}

function onToggleProductExpiration(isPerish) {
  const shelfCont = document.getElementById('prodShelfLifeFields');
  const stratInput = document.getElementById('prodPickingStrategyInput');
  const batchChk = document.getElementById('prodBatchReqCheckbox');
  const hintEl = document.getElementById('prodStrategyHint');

  if (isPerish) {
    shelfCont.classList.remove('hidden');
    stratInput.value = 'FEFO'; // Forzar / Sugerir FEFO automáticamente
    batchChk.checked = true;    // Si tiene vencimiento, requiere lote por definición
    if (hintEl) hintEl.innerHTML = '⚡ <strong>FEFO Asignado</strong>: El sistema priorizará el despacho del lote con caducidad más cercana.';
  } else {
    shelfCont.classList.add('hidden');
    if (stratInput.value === 'FEFO') {
      stratInput.value = 'FIFO';
    }
    if (hintEl) hintEl.innerHTML = '💡 <strong>FIFO Asignado</strong>: Se prioriza la antigüedad de ingreso al depósito.';
  }
}

async function saveProductEditor(e) {
  e.preventDefault();
  const token = getAuthToken();
  if (!token) return;

  const id = document.getElementById('prodEditId').value;
  const isEditing = Boolean(id);

  const payload = {
    sku: document.getElementById('prodSkuInput').value.trim().toUpperCase(),
    description: document.getElementById('prodDescInput').value.trim(),
    category: document.getElementById('prodCategoryInput').value,
    unitOfMeasure: document.getElementById('prodUomInput').value,
    batchManagementRequired: document.getElementById('prodBatchReqCheckbox').checked,
    hasExpirationDate: document.getElementById('prodHasExpCheckbox').checked,
    minShelfLifeDays: Number(document.getElementById('prodMinShelfDaysInput').value) || 0,
    totalShelfLifeDays: Number(document.getElementById('prodTotalShelfDaysInput').value) || 0,
    preferredStorageType: document.getElementById('prodStorageTypeInput').value,
    preferredBinCode: document.getElementById('prodPreferredBinInput').value.trim() || null,
    unitsPerBox: Number(document.getElementById('prodUnitsBoxInput').value) || 1,
    boxesPerPallet: Number(document.getElementById('prodBoxesPalInput').value) || 1,
    weightKg: Number(document.getElementById('prodWeightKgInput').value) || 0,
    pickingStrategy: document.getElementById('prodPickingStrategyInput').value,
    allowMixedBatchesInPicking: document.getElementById('prodAllowMixedBatchesCheckbox').checked
  };

  const url = isEditing ? `/api/products/${id}` : '/api/products';
  const method = isEditing ? 'PUT' : 'POST';

  try {
    const res = await fetch(url, {
      method,
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`
      },
      body: JSON.stringify(payload)
    });

    const data = await res.json();
    if (!res.ok) {
      alert(`⚠️ ${data.error || 'Error al guardar el material.'}`);
      return;
    }

    closeModal('modalProductEditor');
    showQuickNotificationToast(`✔ ${data.message}`);
    await loadMasterProductsList();
  } catch (err) {
    alert('Error conectando con el servidor.');
  }
}

async function deleteProduct(productId, sku) {
  if (!confirm(`¿Está seguro de que desea eliminar el producto "${sku}" del catálogo maestro?`)) {
    return;
  }

  const token = getAuthToken();
  if (!token) return;

  try {
    const res = await fetch(`/api/products/${productId}`, {
      method: 'DELETE',
      headers: { 'Authorization': `Bearer ${token}` }
    });

    const data = await res.json();
    if (!res.ok) {
      alert(`⚠️ ${data.error || 'Error al eliminar el producto.'}`);
      return;
    }

    showQuickNotificationToast(`🗑 ${data.message}`);
    await loadMasterProductsList();
  } catch (err) {
    alert('Error conectando con el servidor.');
  }
}

async function openViewProductDetail(sku) {
  const token = getAuthToken();
  if (!token) return;

  try {
    const res = await fetch(`/api/products/${sku}`, {
      headers: { 'Authorization': `Bearer ${token}` }
    });

    if (!res.ok) {
      const err = await res.json();
      alert(`⚠️ ${err.error || 'Error consultando producto.'}`);
      return;
    }

    const { product, stocks } = await res.json();

    document.getElementById('detailProductSkuTitle').innerText = product.sku;
    document.getElementById('detailProductDescSubtitle').innerText = `${product.description} · ${product.category}`;

    const cont = document.getElementById('detailProductContent');
    const totalQty = stocks.reduce((acc, s) => acc + Number(s.total_qty || 0), 0);

    cont.innerHTML = `
      <!-- Ficha de Datos Maestros -->
      <div class="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
        <div class="p-3 bg-slate-50 border rounded-xl">
          <span class="text-[10px] text-slate-400 font-bold uppercase block">UOM Base</span>
          <span class="font-black text-slate-800 text-sm">${product.unit_of_measure}</span>
        </div>
        <div class="p-3 bg-slate-50 border rounded-xl">
          <span class="text-[10px] text-slate-400 font-bold uppercase block">Estrategia Picking</span>
          <span class="font-black ${product.picking_strategy === 'FEFO' ? 'text-rose-600' : 'text-blue-600'} text-sm">${product.picking_strategy}</span>
        </div>
        <div class="p-3 bg-slate-50 border rounded-xl">
          <span class="text-[10px] text-slate-400 font-bold uppercase block">Almacenamiento</span>
          <span class="font-bold text-slate-800">${product.preferred_storage_type}</span>
        </div>
        <div class="p-3 bg-slate-50 border rounded-xl">
          <span class="text-[10px] text-slate-400 font-bold uppercase block">Stock Físico Total</span>
          <span class="font-black text-emerald-700 text-sm">${totalQty} ${product.unit_of_measure}</span>
        </div>
      </div>

      <!-- Trazabilidad & Vencimiento Info -->
      <div class="p-3 bg-amber-50/60 border border-amber-200 rounded-xl text-xs space-y-1">
        <div class="font-bold text-amber-900 flex items-center gap-1.5">
          <i data-lucide="shield-check" class="w-4 h-4 text-amber-600"></i>
          <span>Trazabilidad y Políticas de Conservación:</span>
        </div>
        <p class="text-amber-800">
          Lote Obligatorio: <strong>${product.batch_management_required ? 'SÍ' : 'NO'}</strong> |
          Perecedero: <strong>${product.has_expiration_date ? 'SÍ (FEFO Activo)' : 'NO'}</strong> |
          Vida Útil Mínima: <strong>${product.min_shelf_life_days || 0} días</strong> |
          Vida Total: <strong>${product.total_shelf_life_days || 0} días</strong>
        </p>
      </div>

      <!-- Tabla de Existencias por Ubicación y Lote -->
      <div class="space-y-2">
        <h4 class="font-bold text-xs uppercase tracking-wider text-slate-700 flex items-center justify-between">
          <span>Existencias Desglosadas por Ubicación y Lote (${stocks.length} registros):</span>
          <span class="text-[10px] text-slate-400">Ordenado por fecha de caducidad (FEFO)</span>
        </h4>
        <div class="border border-slate-200 rounded-xl overflow-hidden max-h-56 overflow-y-auto">
          <table class="w-full text-left text-xs">
            <thead class="bg-slate-100/80 font-bold text-slate-600 text-[10px] uppercase">
              <tr>
                <th class="p-2">Ubicación</th>
                <th class="p-2">Lote</th>
                <th class="p-2">Fecha Vto</th>
                <th class="p-2">Cantidad</th>
                <th class="p-2 text-right">Ruta Pick</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-slate-100">
              ${stocks.length === 0 ? '<tr><td colspan="5" class="p-4 text-center text-slate-400 italic">No hay stock almacenado para este material.</td></tr>' : stocks.map(s => {
                const isExpiredSoon = s.expiry_date && (new Date(s.expiry_date).getTime() - Date.now() < 30 * 86400000);
                return `
                  <tr class="hover:bg-slate-50">
                    <td class="p-2 font-mono font-bold text-indigo-700">${s.location_code}</td>
                    <td class="p-2 font-mono">${s.batch_number || 'LOTE-STD'}</td>
                    <td class="p-2 ${isExpiredSoon ? 'text-rose-600 font-bold' : 'text-slate-600'}">
                      ${s.expiry_date ? new Date(s.expiry_date).toLocaleDateString() : '-'}
                      ${isExpiredSoon ? ' ⚠️' : ''}
                    </td>
                    <td class="p-2 font-bold text-slate-800">${s.total_qty} ${product.unit_of_measure}</td>
                    <td class="p-2 text-right font-mono text-slate-500">${s.picking_sort_order ?? 9999}</td>
                  </tr>
                `;
              }).join('')}
            </tbody>
          </table>
        </div>
      </div>
    `;

    document.getElementById('modalProductDetail').classList.remove('hidden');
    refreshIcons();
  } catch (err) {
    alert('Error consultando el detalle del producto.');
  }
}

// 10.1 Pantalla Transaccional MM02 (Modificar Material en Modal Transaccional)
function renderSapScreen_MM02(container) {
  container.innerHTML = `
    <div class="max-w-md mx-auto space-y-4 p-4 bg-white rounded-2xl border border-slate-200 shadow-sm text-xs">
      <div class="flex items-center gap-2 border-b pb-2">
        <div class="p-1.5 bg-indigo-100 text-indigo-700 rounded-lg font-bold font-mono">MM02</div>
        <div>
          <h4 class="font-black text-slate-800">Modificar Maestro de Materiales</h4>
          <p class="text-[11px] text-slate-500">Ingrese el código de SKU que desea editar.</p>
        </div>
      </div>
      <div>
        <label class="block font-bold text-slate-700 mb-1">Código de Material (SKU) *</label>
        <div class="flex gap-2">
          <input type="text" id="sapMm02SkuInput" placeholder="EJ: PROD-A01" class="w-full border rounded-xl px-3 py-2 font-mono uppercase font-bold focus:ring-1 focus:ring-indigo-500">
          <button type="button" onclick="executeSapMm02Lookup()" class="px-4 py-2 bg-indigo-600 text-white font-bold rounded-xl hover:bg-indigo-700 transition">
            Abrir
          </button>
        </div>
      </div>
      <div class="text-[11px] text-slate-500">
        💡 O puede seleccionar un producto directamente desde el <a href="javascript:void(0)" onclick="closeSapTransactionModal(); switchCentralModule('products');" class="text-indigo-600 underline font-bold">Catálogo de Productos</a>.
      </div>
    </div>
  `;
}

function executeSapMm02Lookup() {
  const sku = document.getElementById('sapMm02SkuInput')?.value.trim().toUpperCase();
  if (!sku) {
    alert('Por favor ingrese el SKU del material.');
    return;
  }
  const prod = cachedMasterProducts.find(p => p.sku === sku);
  if (!prod) {
    alert(`El producto "${sku}" no fue encontrado en el catálogo.`);
    return;
  }
  closeSapTransactionModal();
  openEditProductModal(prod.id);
}

// 10.2 Pantalla Transaccional MM03 (Visualizar Material en Modal Transaccional)
function renderSapScreen_MM03(container) {
  container.innerHTML = `
    <div class="max-w-md mx-auto space-y-4 p-4 bg-white rounded-2xl border border-slate-200 shadow-sm text-xs">
      <div class="flex items-center gap-2 border-b pb-2">
        <div class="p-1.5 bg-indigo-100 text-indigo-700 rounded-lg font-bold font-mono">MM03</div>
        <div>
          <h4 class="font-black text-slate-800">Visualizar Maestro de Materiales</h4>
          <p class="text-[11px] text-slate-500">Ingrese el código de SKU para ver su ficha técnica y lotes.</p>
        </div>
      </div>
      <div>
        <label class="block font-bold text-slate-700 mb-1">Código de Material (SKU) *</label>
        <div class="flex gap-2">
          <input type="text" id="sapMm03SkuInput" placeholder="EJ: ALIM-LACT-01" class="w-full border rounded-xl px-3 py-2 font-mono uppercase font-bold focus:ring-1 focus:ring-indigo-500">
          <button type="button" onclick="executeSapMm03Lookup()" class="px-4 py-2 bg-indigo-600 text-white font-bold rounded-xl hover:bg-indigo-700 transition">
            Consultar
          </button>
        </div>
      </div>
    </div>
  `;
}

function executeSapMm03Lookup() {
  const sku = document.getElementById('sapMm03SkuInput')?.value.trim().toUpperCase();
  if (!sku) {
    alert('Por favor ingrese el SKU del material.');
    return;
  }
  closeSapTransactionModal();
  openViewProductDetail(sku);
}

// =========================================================================
// 10.3 CARGA MASIVA DE PRODUCTOS (EXCEL / CSV / DRAG & DROP)
// =========================================================================

function openBulkProductsModal() {
  bulkProductsImportList = [];
  const previewCont = document.getElementById('bulkProductsPreviewCont');
  if (previewCont) previewCont.classList.add('hidden');
  const btnProcess = document.getElementById('btnProcessBulkProducts');
  if (btnProcess) btnProcess.disabled = true;
  const fileInput = document.getElementById('fileInputBulkProducts');
  if (fileInput) fileInput.value = '';

  document.getElementById('modalBulkProducts').classList.remove('hidden');
  refreshIcons();
}

function downloadProductTemplateExcel() {
  const link = document.createElement('a');
  link.href = '/Plantilla_Maestro_Materiales_LogGame.xlsx';
  link.download = 'Plantilla_Maestro_Materiales_LogGame.xlsx';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}

function downloadProductTemplateCsv() {
  const csvContent = "SKU,Descripcion,Categoria,Unidad,LoteObligatorio,TieneVencimiento,VidaUtilMinima,VidaUtilTotal,TipoAlmacen,Estrategia,UnidadesPorCaja,CajasPorPallet,PesoKg\n"
    + "ALIM-LECHE-01,Leche Deslactosada UHT 1L,PERECEDEROS,UN,SI,SI,30,180,RACK_PICKING,FEFO,12,60,1.050\n"
    + "FARMA-IBU-02,Ibuprofeno 400mg x 20 comp,FARMACIA,CJ,SI,SI,90,730,TEMP_CONTROLLED,FEFO,50,100,0.080\n"
    + "IND-TUER-03,Tuerca Autofrenante M10 Inox,REPUESTOS,UN,NO,NO,0,0,RACK_PICKING,FIFO,100,50,0.015\n";
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'Plantilla_Maestro_Productos_LogGame.csv';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

function handleProductDragOver(e) {
  e.preventDefault();
  const zone = document.getElementById('dropZoneBulkProducts');
  if (zone) zone.classList.add('border-indigo-500', 'bg-indigo-50/50');
}

function handleProductDragLeave(e) {
  e.preventDefault();
  const zone = document.getElementById('dropZoneBulkProducts');
  if (zone) zone.classList.remove('border-indigo-500', 'bg-indigo-50/50');
}

function handleProductFileDrop(e) {
  e.preventDefault();
  handleProductDragLeave(e);
  if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length > 0) {
    parseProductFile(e.dataTransfer.files[0]);
  }
}

function handleProductFileSelect(e) {
  if (e.target.files && e.target.files.length > 0) {
    parseProductFile(e.target.files[0]);
  }
}

function parseProductFile(file) {
  const reader = new FileReader();
  const isExcel = file.name.endsWith('.xlsx') || file.name.endsWith('.xls');

  if (isExcel) {
    reader.onload = function(e) {
      try {
        const data = new Uint8Array(e.target.result);
        const workbook = XLSX.read(data, { type: 'array' });
        const sheetName = workbook.SheetNames[0];
        const json = XLSX.utils.sheet_to_json(workbook.Sheets[sheetName]);
        populateBulkProductsPreview(json);
      } catch (err) {
        alert('Error al leer el archivo Excel: ' + err.message);
      }
    };
    reader.readAsArrayBuffer(file);
  } else {
    // CSV / TXT
    reader.onload = function(e) {
      try {
        const text = e.target.result;
        const lines = text.split(/\r?\n/).map(l => l.trim()).filter(l => l.length > 0);
        if (lines.length === 0) return;

        const headers = lines[0].split(/[;,\t]/).map(h => h.trim().replace(/^["']|["']$/g, ''));
        const parsedRows = [];

        for (let i = 1; i < lines.length; i++) {
          const parts = lines[i].split(/[;,\t]/).map(p => p.trim().replace(/^["']|["']$/g, ''));
          if (parts.length >= 2) {
            const rowObj = {};
            headers.forEach((h, idx) => {
              rowObj[h] = parts[idx] || '';
            });
            parsedRows.push(rowObj);
          }
        }
        populateBulkProductsPreview(parsedRows);
      } catch (err) {
        alert('Error al leer archivo CSV: ' + err.message);
      }
    };
    reader.readAsText(file);
  }
}

function populateBulkProductsPreview(rows) {
  bulkProductsImportList = [];
  const listEl = document.getElementById('bulkProductsPreviewList');
  const badge = document.getElementById('bulkProductsCountBadge');
  const previewCont = document.getElementById('bulkProductsPreviewCont');
  const btnProcess = document.getElementById('btnProcessBulkProducts');

  if (!rows || rows.length === 0) {
    alert('No se detectaron filas válidas en el archivo.');
    return;
  }

  rows.forEach(r => {
    const sku = String(r.SKU || r.sku || r.Codigo || '').trim().toUpperCase();
    const desc = String(r.Descripcion || r.description || r.Nombre || '').trim();
    if (sku && desc) {
      const hasExp = Boolean(r.TieneVencimiento === 'SI' || r.TieneVencimiento === true || r.hasExpirationDate === true || r.Estrategia === 'FEFO');
      bulkProductsImportList.push({
        sku,
        description: desc,
        category: r.Categoria || r.category || 'GENERAL',
        unitOfMeasure: r.Unidad || r.unitOfMeasure || 'UN',
        batchManagementRequired: Boolean(r.LoteObligatorio === 'SI' || r.batchManagementRequired || hasExp),
        hasExpirationDate: hasExp,
        minShelfLifeDays: Number(r.VidaUtilMinima || r.minShelfLifeDays || 0),
        totalShelfLifeDays: Number(r.VidaUtilTotal || r.totalShelfLifeDays || 0),
        preferredStorageType: r.TipoAlmacen || r.preferredStorageType || 'RACK_PICKING',
        pickingStrategy: r.Estrategia || r.pickingStrategy || (hasExp ? 'FEFO' : 'FIFO'),
        unitsPerBox: Number(r.UnidadesPorCaja || r.unitsPerBox || 1),
        boxesPerPallet: Number(r.CajasPorPallet || r.boxesPerPallet || 1),
        weightKg: Number(r.PesoKg || r.weightKg || 0)
      });
    }
  });

  if (bulkProductsImportList.length === 0) {
    alert('No se encontraron registros con SKU y Descripción en las columnas.');
    return;
  }

  badge.innerText = `${bulkProductsImportList.length} productos detectados`;
  listEl.innerHTML = bulkProductsImportList.slice(0, 10).map(p => `
    <div class="py-1 flex items-center justify-between">
      <span><strong>${p.sku}</strong> - ${p.description}</span>
      <span class="text-[9px] px-1 py-0.5 rounded ${p.hasExpirationDate ? 'bg-rose-100 text-rose-800' : 'bg-slate-200'}">${p.pickingStrategy}</span>
    </div>
  `).join('') + (bulkProductsImportList.length > 10 ? `<div class="text-[9px] text-slate-400 pt-1 text-center">... y ${bulkProductsImportList.length - 10} más</div>` : '');

  previewCont.classList.remove('hidden');
  btnProcess.disabled = false;
}

async function processBulkProductsImport() {
  if (bulkProductsImportList.length === 0) return;
  const token = getAuthToken();
  if (!token) return;

  const btnProcess = document.getElementById('btnProcessBulkProducts');
  btnProcess.disabled = true;
  btnProcess.innerHTML = '<span class="animate-spin mr-1">⌛</span> Importando...';

  try {
    const res = await fetch('/api/products/bulk', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`
      },
      body: JSON.stringify({ products: bulkProductsImportList })
    });

    const data = await res.json();
    if (res.ok) {
      closeModal('modalBulkProducts');
      showQuickNotificationToast(`✔ ${data.message}`);
      await loadMasterProductsList();
    } else {
      alert(`⚠️ ${data.error || 'Error al procesar la carga masiva.'}`);
    }
  } catch (err) {
    alert('Error al conectar con el servidor.');
  } finally {
    btnProcess.disabled = false;
    btnProcess.innerHTML = '<i data-lucide="check" class="w-3.5 h-3.5"></i><span>Importar al Catálogo</span>';
    refreshIcons();
  }
}

// =========================================================================
// 11. AGENTE DE REPOSICIÓN INTELIGENTE & ROTACIÓN PARETO 80/20
// =========================================================================

let cachedParetoData = null;
let currentReplenishmentMode = 'MANUAL';
let currentParetoMonths = 3;

async function loadReplenishmentOverview(customMonths) {
  const token = getAuthToken();
  if (!token) return;

  try {
    // 1. Obtener configuraciones del tenant
    const settRes = await fetch('/api/replenishment/settings', {
      headers: { 'Authorization': `Bearer ${token}` }
    });
    if (settRes.ok) {
      const sett = await settRes.json();
      currentReplenishmentMode = sett.replenishmentMode || 'MANUAL';
      if (!customMonths) {
        currentParetoMonths = sett.windowMonths || 3;
      }
      updateReplenishmentModeButtons(currentReplenishmentMode);
      
      const sel = document.getElementById('selectReplenishmentMonths');
      if (sel) sel.value = String(currentParetoMonths);
      const modalSel = document.getElementById('modalSelectParetoMonths');
      if (modalSel) modalSel.value = String(currentParetoMonths);
    }

    // 2. Obtener resumen de Pareto para los meses seleccionados
    const months = customMonths || currentParetoMonths || 3;
    const paretoRes = await fetch(`/api/replenishment/pareto?months=${months}`, {
      headers: { 'Authorization': `Bearer ${token}` }
    });
    if (paretoRes.ok) {
      cachedParetoData = await paretoRes.json();
      const elClassA = document.getElementById('lblParetoClassACount');
      const elCritical = document.getElementById('lblParetoCriticalCount');
      if (elClassA) elClassA.innerText = cachedParetoData.classACount || 0;
      if (elCritical) elCritical.innerText = cachedParetoData.criticalReplenishmentCount || 0;
    }
  } catch (err) {
    console.warn('Error cargando datos de reposición y Pareto:', err);
  }
}

function updateReplenishmentModeButtons(mode) {
  currentReplenishmentMode = mode || 'MANUAL';
  const btnManual = document.getElementById('btnRepModeManual');
  const btnAuto = document.getElementById('btnRepModeAutonomous');
  if (btnManual && btnAuto) {
    if (currentReplenishmentMode === 'AUTONOMOUS') {
      btnAuto.className = 'px-3 py-1.5 rounded-lg font-bold text-xs bg-amber-600 text-white shadow-xs transition';
      btnManual.className = 'px-3 py-1.5 rounded-lg font-semibold text-xs text-slate-700 hover:text-slate-900 transition';
    } else {
      btnManual.className = 'px-3 py-1.5 rounded-lg font-bold text-xs bg-white text-slate-800 shadow-2xs transition';
      btnAuto.className = 'px-3 py-1.5 rounded-lg font-semibold text-xs text-slate-700 hover:text-slate-900 transition';
    }
  }
}

async function setReplenishmentModeUI(newMode) {
  const token = getAuthToken();
  try {
    const res = await fetch('/api/replenishment/settings', {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`
      },
      body: JSON.stringify({ mode: newMode })
    });
    if (res.ok) {
      updateReplenishmentModeButtons(newMode);
      showQuickNotificationToast(`⚡ Modo de reposición: ${newMode === 'AUTONOMOUS' ? 'Autónomo (Preventivo Activo)' : 'Definición Manual'}`);
      if (newMode === 'AUTONOMOUS') {
        await runAutonomousReplenishmentCycleNow(true);
      }
    }
  } catch (e) {
    alert('Error al guardar modo de reposición.');
  }
}

async function onReplenishmentMonthsChange(months) {
  const token = getAuthToken();
  currentParetoMonths = Number(months) || 3;
  try {
    await fetch('/api/replenishment/settings', {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`
      },
      body: JSON.stringify({ windowMonths: currentParetoMonths })
    });
    await loadReplenishmentOverview(currentParetoMonths);
    showQuickNotificationToast(`📅 Ventana Pareto ajustada a: ${currentParetoMonths} meses`);
  } catch (e) {
    console.error(e);
  }
}

async function onModalParetoMonthsChange(months) {
  const sel = document.getElementById('selectReplenishmentMonths');
  if (sel) sel.value = String(months);
  await onReplenishmentMonthsChange(months);
  if (cachedParetoData) {
    renderParetoTable(cachedParetoData);
  }
}

async function forceReplenishOrder(orderId, orderNumber) {
  const token = getAuthToken();
  if (!confirm(`¿Deseas evaluar el stock en picking y forzar reposición preventiva para la OT #${orderNumber}?`)) {
    return;
  }

  showQuickNotificationToast(`🔍 Evaluando SKUs y bines de picking para OT #${orderNumber}...`);

  try {
    const res = await fetch(`/api/replenishment/force-by-order/${orderId}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`
      }
    });

    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || 'Error al ejecutar reposición.');
    }

    alert(data.message);
    await loadOrders(false, true);
    await fetchWorkforceDiagnosis();
  } catch (err) {
    alert(`Error: ${err.message}`);
  }
}

async function runAutonomousReplenishmentCycleNow(silent = false) {
  const token = getAuthToken();
  if (!silent) {
    showQuickNotificationToast(`⚡ Ejecutando ciclo de reposición preventiva (Pareto ${currentParetoMonths} meses)...`);
  }

  try {
    const res = await fetch('/api/replenishment/run-cycle', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`
      },
      body: JSON.stringify({ months: currentParetoMonths })
    });

    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Error al ejecutar ciclo.');

    if (!silent) {
      alert(data.message);
    }
    await loadOrders(false, true);
    await fetchWorkforceDiagnosis();
    await loadReplenishmentOverview(currentParetoMonths);
  } catch (err) {
    if (!silent) alert(`Error: ${err.message}`);
  }
}

async function openParetoBreakdownModal() {
  const modal = document.getElementById('modalParetoMatrix');
  if (!modal) return;
  modal.classList.remove('hidden');

  const modalSel = document.getElementById('modalSelectParetoMonths');
  if (modalSel) modalSel.value = String(currentParetoMonths);

  await loadReplenishmentOverview(currentParetoMonths);
  if (cachedParetoData) {
    renderParetoTable(cachedParetoData);
  }
  refreshIcons();
}

function renderParetoTable(data) {
  const tbody = document.getElementById('paretoTableBody');
  if (!tbody || !data) return;

  const statTotal = document.getElementById('statParetoTotalSkus');
  const statA = document.getElementById('statParetoClassA');
  const statB = document.getElementById('statParetoClassB');
  const statCrit = document.getElementById('statParetoCritical');

  if (statTotal) statTotal.innerText = data.totalSkus || 0;
  if (statA) statA.innerText = data.classACount || 0;
  if (statB) statB.innerText = data.classBCount || 0;
  if (statCrit) statCrit.innerText = data.criticalReplenishmentCount || 0;

  if (!data.items || data.items.length === 0) {
    tbody.innerHTML = `<tr><td colspan="8" class="p-6 text-center text-slate-400">No se encontraron movimientos en la ventana seleccionada.</td></tr>`;
    return;
  }

  tbody.innerHTML = data.items.map(item => {
    let badgeClass = 'bg-slate-100 text-slate-700 border-slate-300';
    if (item.paretoClass === 'A') {
      badgeClass = 'bg-amber-100 text-amber-900 border-amber-300 font-black';
    } else if (item.paretoClass === 'B') {
      badgeClass = 'bg-blue-100 text-blue-800 border-blue-200 font-bold';
    }

    let statusHtml = '<span class="text-emerald-700 font-bold bg-emerald-50 px-2 py-0.5 rounded text-[10px]">🟢 Cubierto</span>';
    if (item.pendingTransfersCount > 0) {
      statusHtml = `<span class="text-blue-700 font-bold bg-blue-50 px-2 py-0.5 rounded text-[10px] animate-pulse">🚚 Reposición en Curso (${item.pendingTransfersCount})</span>`;
    } else if (item.needsReplenishment) {
      statusHtml = '<span class="text-rose-700 font-bold bg-rose-50 px-2 py-0.5 rounded text-[10px] border border-rose-200">⚠️ Requiere Reponer</span>';
    }

    return `
      <tr class="hover:bg-slate-50 transition border-b border-slate-100">
        <td class="p-2.5">
          <span class="px-2 py-0.5 rounded-full text-[10px] border ${badgeClass}">
            Clase ${item.paretoClass}
          </span>
        </td>
        <td class="p-2.5">
          <div class="font-bold text-slate-900 text-xs">${item.sku}</div>
          <div class="text-[11px] text-slate-500 truncate max-w-xs">${item.description}</div>
        </td>
        <td class="p-2.5 text-center font-mono font-bold text-slate-800">
          ${item.otAppearances}
        </td>
        <td class="p-2.5 text-center font-mono text-slate-600">
          ${Number(item.totalUnitsRequested).toLocaleString()}
        </td>
        <td class="p-2.5 text-center font-mono font-bold ${item.paretoClass === 'A' ? 'text-amber-700' : 'text-slate-600'}">
          ${item.cumulativePct}%
        </td>
        <td class="p-2.5 text-center">
          <span class="font-mono font-bold ${item.pickingStock <= item.pickingMinCapacity ? 'text-rose-600' : 'text-slate-800'}">
            ${item.pickingStock} UN
          </span>
          <span class="text-[10px] text-slate-400 block">Min: ${item.pickingMinCapacity}</span>
        </td>
        <td class="p-2.5 text-center">
          <span class="font-mono font-bold text-slate-700">${item.storageStock} UN</span>
          <span class="text-[10px] text-slate-400 block">${item.storageBins.length} bines</span>
        </td>
        <td class="p-2.5 text-right">
          ${statusHtml}
        </td>
      </tr>
    `;
  }).join('');
}


