// ============================================================================
// LOGGAME WMS — TERMINAL DE GUARDIA DE PORTERÍA (CHECK-IN DE CAMIONES Y FILA)
// ============================================================================

let guardPollTimer = null;
let cachedGateTrucks = [];
let selectedGuardAppointmentId = null;

function openGuardTerminal() {
  showView('viewGuard');
  const nameEl = document.getElementById('guardUserName');
  if (nameEl && currentUser) {
    nameEl.innerText = currentUser.full_name || currentUser.fullName || currentUser.username || 'Guardia Portería';
  }
  loadGuardTrucks();
  if (guardPollTimer) clearInterval(guardPollTimer);
  guardPollTimer = setInterval(() => {
    const view = document.getElementById('viewGuard');
    if (view && !view.classList.contains('hidden')) {
      loadGuardTrucks();
    }
  }, 10000);
  if (typeof refreshIcons === 'function') refreshIcons();
}

async function loadGuardTrucks() {
  const token = getAuthToken();
  if (!token) return;
  try {
    const res = await fetch('/api/gate/trucks', {
      headers: { 'Authorization': `Bearer ${token}` }
    });
    if (!res.ok) return;
    cachedGateTrucks = await res.json();
    renderGuardDashboard();
  } catch (e) {
    console.warn('Error cargando camiones portería:', e);
  }
}

function renderGuardDashboard() {
  const list = cachedGateTrucks || [];
  const waiting = list.filter(t => t.status === 'ARRIVED');
  const called = list.filter(t => t.status === 'CALLED');
  const unloading = list.filter(t => t.status === 'IN_PROGRESS');
  const expected = list.filter(t => t.status === 'APPROVED' || t.status === 'PENDING');

  const setTxt = (id, v) => { const el = document.getElementById(id); if (el) el.innerText = v; };
  setTxt('guardStatWaiting', waiting.length);
  setTxt('guardStatCalled', called.length);
  setTxt('guardStatUnloading', unloading.length);
  setTxt('guardStatExpected', expected.length);

  // 1. Lista de turnos programados hoy que todavía no llegaron (para Check-in en 1 clic)
  const expCont = document.getElementById('guardExpectedList');
  if (expCont) {
    if (expected.length === 0) {
      expCont.innerHTML = `<div class="text-xs text-slate-400 text-center py-4 bg-slate-50 rounded-xl border border-slate-200">No hay turnos previos pendientes de llegada hoy. Puedes registrar ingresos directos en el formulario.</div>`;
    } else {
      expCont.innerHTML = expected.map(a => `
        <div class="p-3 bg-amber-50/70 border border-amber-200 rounded-xl flex items-center justify-between gap-2 text-xs">
          <div class="min-w-0">
            <div class="font-bold text-slate-900 flex items-center gap-1.5 flex-wrap">
              <span class="font-mono text-[10px] px-1.5 py-0.5 rounded bg-purple-900 text-white">${a.appointment_number}</span>
              <span class="truncate">${a.supplier_display}</span>
            </div>
            <div class="text-[11px] text-slate-600 mt-0.5">
              Turno: <strong>${a.scheduled_time_slot}</strong> • Patente: <strong class="font-mono">${a.vehicle_plate || 'S/D'}</strong> • Chofer: ${a.driver_name || 'S/D'}
            </div>
          </div>
          <button type="button" onclick="prefillGuardFromAppointment('${a.id}')" class="px-3 py-1.5 bg-blue-600 hover:bg-blue-700 text-white font-bold rounded-lg text-xs shadow-xs shrink-0 cursor-pointer">
            Registrar Llegada ➔
          </button>
        </div>
      `).join('');
    }
  }

  // 2. Lista de camiones actualmente en playa / llamados / en descarga
  const activeCont = document.getElementById('guardActiveYardList');
  if (activeCont) {
    const active = [...called, ...waiting, ...unloading];
    if (active.length === 0) {
      activeCont.innerHTML = `<div class="text-xs text-slate-400 text-center py-6 bg-slate-50 rounded-xl border border-slate-200">Playa de estacionamiento vacía en este momento.</div>`;
    } else {
      activeCont.innerHTML = active.map(t => {
        const cleanTel = String(t.driver_phone || '').replace(/\D/g, '');
        const driverUrl = `${window.location.origin}/chofer.html?tel=${encodeURIComponent(cleanTel)}`;
        const badge = t.status === 'CALLED'
          ? `<span class="px-2 py-0.5 rounded-full text-[10px] font-black bg-emerald-100 text-emerald-900 border border-emerald-400 animate-pulse">📢 LLAMADO → ${t.called_dock || t.dock_number}</span>`
          : t.status === 'IN_PROGRESS'
            ? `<span class="px-2 py-0.5 rounded-full text-[10px] font-black bg-blue-100 text-blue-900 border border-blue-300">🚚 EN DESCARGA (${t.dock_number})</span>`
            : `<span class="px-2 py-0.5 rounded-full text-[10px] font-black bg-amber-100 text-amber-900 border border-amber-300">⏳ FILA #${t.queue_position || 1} EN PLAYA</span>`;

        return `
          <div class="p-3 bg-white border ${t.status === 'CALLED' ? 'border-emerald-400 ring-1 ring-emerald-300' : 'border-slate-200'} rounded-xl space-y-2 text-xs shadow-2xs">
            <div class="flex items-center justify-between gap-2 flex-wrap">
              <div class="font-bold text-slate-900 flex items-center gap-1.5">
                <span class="font-mono text-[10px] px-1.5 py-0.5 rounded bg-slate-900 text-white">${t.appointment_number}</span>
                <span>${t.supplier_display}</span>
                <span class="font-mono text-[11px] text-slate-500">(${t.vehicle_plate || 'S/D'})</span>
              </div>
              ${badge}
            </div>
            <div class="grid grid-cols-2 sm:grid-cols-4 gap-1.5 text-[11px] text-slate-600">
              <div>Chofer: <strong class="text-slate-900">${t.driver_name || 'S/D'}</strong></div>
              <div>Tel: <strong class="font-mono text-blue-700">${t.driver_phone || 'Sin tel.'}</strong></div>
              <div>Pallets: <strong class="text-amber-700">${t.pallets_count || 0} pal.</strong></div>
              <div>Remito: <strong class="font-mono">${t.remito_number || '—'}</strong></div>
            </div>
            ${cleanTel ? `
              <div class="flex items-center gap-2 pt-1.5 border-t border-slate-100 flex-wrap">
                <button type="button" onclick="copyGuardDriverLink('${driverUrl}', '${t.queue_position || ''}')" class="px-2.5 py-1 bg-slate-100 hover:bg-slate-200 text-slate-800 rounded-lg text-[11px] font-bold cursor-pointer">
                  📋 Copiar Link Chofer
                </button>
                <a href="https://wa.me/${cleanTel}?text=${encodeURIComponent(`Hola ${t.driver_name || ''}, quedaste registrado en Portería (Fila #${t.queue_position || 1}). Seguí tu turno y puerta de descarga aquí: ${driverUrl}`)}" target="_blank" class="px-2.5 py-1 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-[11px] font-bold">
                  💬 Enviar WhatsApp al Chofer
                </a>
                ${t.driver_ack_at ? '<span class="text-[10px] font-bold text-emerald-700">✅ Chofer confirmó ingreso</span>' : ''}
              </div>
            ` : ''}
          </div>
        `;
      }).join('');
    }
  }
}

function prefillGuardFromAppointment(apptId) {
  const a = cachedGateTrucks.find(x => x.id === apptId);
  if (!a) return;
  selectedGuardAppointmentId = a.id;
  const setVal = (id, v) => { const el = document.getElementById(id); if (el) el.value = v || ''; };
  setVal('guardSupplierName', a.supplier_display);
  setVal('guardCarrierName', a.carrier_name);
  setVal('guardDriverName', a.driver_name);
  setVal('guardDriverPhone', a.driver_phone);
  setVal('guardDriverDni', a.driver_dni);
  setVal('guardVehiclePlate', a.vehicle_plate);
  setVal('guardRemitoNumber', a.remito_number);
  setVal('guardPoNumber', a.purchase_order_number);
  setVal('guardPalletsCount', a.pallets_count || '');

  const banner = document.getElementById('guardLinkedApptBanner');
  if (banner) {
    banner.innerHTML = `<span>📌 Vinculado al turno <strong>${a.appointment_number}</strong> (${a.supplier_display})</span> <button type="button" onclick="clearGuardLinkedAppt()" class="underline font-bold ml-2 cursor-pointer">Desvincular</button>`;
    banner.classList.remove('hidden');
  }
  document.getElementById('guardDriverPhone')?.focus();
}

function clearGuardLinkedAppt() {
  selectedGuardAppointmentId = null;
  document.getElementById('guardLinkedApptBanner')?.classList.add('hidden');
}

async function submitGuardTruckCheckin() {
  const token = getAuthToken();
  const supplierName = document.getElementById('guardSupplierName')?.value.trim();
  const carrierName = document.getElementById('guardCarrierName')?.value.trim();
  const driverName = document.getElementById('guardDriverName')?.value.trim();
  const driverPhone = document.getElementById('guardDriverPhone')?.value.trim();
  const driverDni = document.getElementById('guardDriverDni')?.value.trim();
  const vehiclePlate = document.getElementById('guardVehiclePlate')?.value.trim();
  const remitoNumber = document.getElementById('guardRemitoNumber')?.value.trim();
  const purchaseOrderNumber = document.getElementById('guardPoNumber')?.value.trim();
  const palletsCount = Number(document.getElementById('guardPalletsCount')?.value || 0);
  const docsVerified = Boolean(document.getElementById('guardDocsVerified')?.checked);

  if (!driverName || !driverPhone || !vehiclePlate) {
    alert('Por favor completa los campos obligatorios: Nombre del Chofer, Teléfono del Chofer y Patente.');
    return;
  }

  try {
    const res = await fetch('/api/gate/checkin', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`
      },
      body: JSON.stringify({
        appointmentId: selectedGuardAppointmentId,
        supplierName,
        carrierName,
        driverName,
        driverPhone,
        driverDni,
        vehiclePlate,
        remitoNumber,
        purchaseOrderNumber,
        palletsCount,
        docsVerified
      })
    });
    const data = await res.json();
    if (!res.ok) {
      alert(data.error || 'Error registrando ingreso del camión.');
      return;
    }

    const fullDriverUrl = `${window.location.origin}${data.driverLink}`;
    const cleanTel = driverPhone.replace(/\D/g, '');
    const resultBox = document.getElementById('guardCheckinSuccessBox');
    if (resultBox) {
      resultBox.innerHTML = `
        <div class="flex items-start justify-between gap-2">
          <div>
            <div class="font-black text-emerald-900 text-sm">✅ ¡Camión Registrado! Posición en Fila: #${data.queuePosition}</div>
            <p class="text-xs text-emerald-800 mt-0.5">Comparte este enlace con el chofer para que vea su número de fila y reciba el llamado a puerta:</p>
            <div class="font-mono text-[11px] bg-white border border-emerald-300 rounded-lg px-2.5 py-1.5 mt-1.5 text-slate-900 break-all">${fullDriverUrl}</div>
          </div>
          <button type="button" onclick="this.closest('#guardCheckinSuccessBox').classList.add('hidden')" class="text-emerald-700 font-bold text-xs cursor-pointer">✕</button>
        </div>
        <div class="flex items-center gap-2 mt-2.5 flex-wrap">
          <button type="button" onclick="copyGuardDriverLink('${fullDriverUrl}', '${data.queuePosition}')" class="px-3 py-1.5 bg-slate-900 hover:bg-slate-800 text-white rounded-lg text-xs font-bold cursor-pointer">
            📋 Copiar Enlace
          </button>
          <a href="https://wa.me/${cleanTel}?text=${encodeURIComponent(`Hola ${driverName}, quedaste registrado en Portería. Tu lugar en la fila es #${data.queuePosition}. Ingresá acá para ver cuando te llamen a puerta: ${fullDriverUrl}`)}" target="_blank" class="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-xs font-bold">
            💬 Enviar por WhatsApp
          </a>
          <a href="${fullDriverUrl}" target="_blank" class="px-3 py-1.5 bg-white border border-emerald-400 text-emerald-900 rounded-lg text-xs font-bold">
            👁️ Abrir Vista Chofer
          </a>
        </div>
      `;
      resultBox.classList.remove('hidden');
    }

    // Limpiar formulario
    ['guardSupplierName', 'guardCarrierName', 'guardDriverName', 'guardDriverPhone', 'guardDriverDni', 'guardVehiclePlate', 'guardRemitoNumber', 'guardPoNumber', 'guardPalletsCount'].forEach(id => {
      const el = document.getElementById(id);
      if (el) el.value = '';
    });
    clearGuardLinkedAppt();
    loadGuardTrucks();
  } catch (e) {
    alert('Error de conexión con el servidor.');
  }
}

function copyGuardDriverLink(url, pos) {
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(url).then(() => {
      if (typeof showQuickNotificationToast === 'function') {
        showQuickNotificationToast(`📋 Link del chofer (Fila #${pos || '?'}) copiado al portapapeles`);
      } else {
        alert('Enlace copiado:\n' + url);
      }
    }).catch(() => prompt('Copia el link para el chofer:', url));
  } else {
    prompt('Copia el link para el chofer:', url);
  }
}

window.openGuardTerminal = openGuardTerminal;
window.loadGuardTrucks = loadGuardTrucks;
window.prefillGuardFromAppointment = prefillGuardFromAppointment;
window.clearGuardLinkedAppt = clearGuardLinkedAppt;
window.submitGuardTruckCheckin = submitGuardTruckCheckin;
window.copyGuardDriverLink = copyGuardDriverLink;
