/**
 * ============================================================================
 * LOGGAME WMS - MÓDULO DE GAMIFICACIÓN TÁCTICA Y ASISTENCIA POR IA ("EL COMANDANTE")
 * ============================================================================
 * Inspirado en videojuegos tácticos (Counter-Strike / Sci-Fi Operations).
 * Provee:
 *   1. Sintetizador de Efectos de Sonido Tácticos con Web Audio API (Cero latencia)
 *   2. Interfaz HUD Táctica para Operarios (Salud/HP, Armadura, XP, Rangos, Radar)
 *   3. Minimapa Radar de Pasillos interactivo con baliza titilante
 *   4. Asistente IA Táctico ("El Comandante") con Reconocimiento y Síntesis de Voz
 *   5. Consola del Supervisor ("Gamemaster") con Leaderboard de la Planta y KPIs
 * ============================================================================
 */

// Estado global de gamificación en el cliente
let gamificationProfile = null;
let gamificationEnabledForCurrentSession = false;
let tacticalAudioContext = null;
let isCommanderListening = false;
let speechRecognizer = null;

// ============================================================================
// 1. SINTETIZADOR DE AUDIO TÁCTICO NATIVO (WEB AUDIO API)
// ============================================================================
function getAudioContext() {
  if (!tacticalAudioContext) {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (AudioCtx) {
      tacticalAudioContext = new AudioCtx();
    }
  }
  if (tacticalAudioContext && tacticalAudioContext.state === 'suspended') {
    tacticalAudioContext.resume().catch(() => {});
  }
  return tacticalAudioContext;
}

function playTacticalSfx(type) {
  try {
    const ctx = getAudioContext();
    if (!ctx) return;

    const now = ctx.currentTime;

    switch (type) {
      case 'scan': {
        // Sonido de escaneo limpio (beep agudo satisfactorio)
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(880, now);
        osc.frequency.exponentialRampToValueAtTime(1760, now + 0.08);
        gain.gain.setValueAtTime(0.15, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.08);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now);
        osc.stop(now + 0.08);
        break;
      }

      case 'target_confirmed':
      case 'match':
      case 'headshot': {
        // Escaneo 100% perfecto / doble tono de victoria
        const osc1 = ctx.createOscillator();
        const osc2 = ctx.createOscillator();
        const gain = ctx.createGain();
        osc1.type = 'triangle';
        osc2.type = 'sine';
        osc1.frequency.setValueAtTime(987, now);
        osc2.frequency.setValueAtTime(1318, now + 0.06);
        gain.gain.setValueAtTime(0.2, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.22);
        osc1.connect(gain);
        osc2.connect(gain);
        gain.connect(ctx.destination);
        osc1.start(now);
        osc1.stop(now + 0.12);
        osc2.start(now + 0.06);
        osc2.stop(now + 0.22);
        break;
      }

      case 'damage': {
        // Sonido de daño / faltante / error
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sawtooth';
        osc.frequency.setValueAtTime(160, now);
        osc.frequency.exponentialRampToValueAtTime(70, now + 0.25);
        gain.gain.setValueAtTime(0.25, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.25);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now);
        osc.stop(now + 0.25);
        break;
      }

      case 'levelup': {
        // Fanfarria militar de ascenso (4 notas triunfales)
        const notes = [523.25, 659.25, 783.99, 1046.50];
        notes.forEach((freq, i) => {
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = 'triangle';
          osc.frequency.setValueAtTime(freq, now + i * 0.09);
          gain.gain.setValueAtTime(0.2, now + i * 0.09);
          gain.gain.exponentialRampToValueAtTime(0.001, now + i * 0.09 + 0.16);
          osc.connect(gain);
          gain.connect(ctx.destination);
          osc.start(now + i * 0.09);
          osc.stop(now + i * 0.09 + 0.18);
        });
        break;
      }

      case 'radio': {
        // Ruido de walkie-talkie (squelch click)
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'square';
        osc.frequency.setValueAtTime(2200, now);
        osc.frequency.setValueAtTime(1800, now + 0.03);
        gain.gain.setValueAtTime(0.08, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.06);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now);
        osc.stop(now + 0.06);
        break;
      }
    }
  } catch (err) {
    console.debug('Tactical audio playback muted or unsupported:', err);
  }
}

// ============================================================================
// 2. INICIALIZACIÓN Y CONSULTA DEL PERFIL DE GAMIFICACIÓN
// ============================================================================
async function initGamificationForUser(user) {
  if (!user) return;
  gamificationEnabledForCurrentSession = Boolean(user.gamificationEnabled ?? user.gamification_enabled);

  // Si tiene el modo activo, cargar su perfil táctico desde el backend
  if (gamificationEnabledForCurrentSession) {
    await fetchGamificationProfile();
  }
  updateGamificationUIVisibility();
  // Si no hay orden activa, mantener HUD en reposo limpio (sin datos ficticios)
  if (typeof activeWorkOrder !== 'undefined' && activeWorkOrder && activeWorkOrder.lines) {
    ensureTargetAisleTagLoaded();
  } else {
    resetTacticalHudToStandby();
  }
}

async function fetchGamificationProfile() {
  const token = typeof getAuthToken === 'function' ? getAuthToken() : null;
  if (!token) return null;

  try {
    const res = await fetch('/api/gamification/profile', {
      headers: { 'Authorization': `Bearer ${token}` }
    });
    if (!res.ok) return null;
    const data = await res.json();
    gamificationProfile = data.profile;
    renderTacticalHudStats();
    return data;
  } catch (err) {
    console.warn('Error cargando perfil de gamificación:', err);
    return null;
  }
}

function updateGamificationUIVisibility() {
  const hudContainer = document.getElementById('tacticalHudContainer');
  const toggleBtn = document.getElementById('btnToggleTacticalHud');

  if (gamificationEnabledForCurrentSession) {
    document.body.classList.add('loggame-active');
    hudContainer?.classList.remove('hidden');
    toggleBtn?.classList.remove('hidden');
    if (toggleBtn) {
      toggleBtn.innerHTML = `🎮 <span class="hidden sm:inline">HUD Táctico</span> [ACTIVO]`;
      toggleBtn.className = 'px-2.5 py-1 rounded-lg text-xs font-black bg-emerald-500 text-white shadow-xs flex items-center gap-1 transition';
    }
  } else {
    document.body.classList.remove('loggame-active');
    hudContainer?.classList.add('hidden');
    toggleBtn?.classList.add('hidden');
  }
}

function toggleTacticalHudManual() {
  gamificationEnabledForCurrentSession = !gamificationEnabledForCurrentSession;
  updateGamificationUIVisibility();
  if (gamificationEnabledForCurrentSession) {
    playTacticalSfx('radio');
    fetchGamificationProfile();
    showTacticalNotification('🎮 MODO TÁCTICO HUD ACTIVADO', 'Experiencia táctica y asistencia por voz de Coach LogGame en línea.');
  } else {
    showTacticalNotification('⚪ MODO ESTÁNDAR WMS', 'Has cambiado a la vista operativa clásica.');
  }
  if (typeof loadOperativeTerminal === 'function') {
    loadOperativeTerminal(true);
  }
}

// ============================================================================
// 3. RENDERIZADO DEL TACTICAL HUD (SALUD, ARMADURA, XP, RANGO Y RADAR)
// ============================================================================
function renderTacticalHudStats() {
  if (!gamificationProfile) return;

  // 1. Salud / HP (Precisión de Escaneo)
  const hp = Number(gamificationProfile.health_hp || 100);
  const hpFill = document.getElementById('hudHpFill');
  const hpText = document.getElementById('hudHpText');
  const hpPercent = document.getElementById('hudHpPercent');
  if (hpFill) {
    hpFill.style.width = `${hp}%`;
    if (hp > 50) {
      hpFill.className = 'h-full bg-gradient-to-r from-emerald-500 to-green-400 transition-all duration-300';
    } else if (hp > 25) {
      hpFill.className = 'h-full bg-gradient-to-r from-amber-500 to-yellow-400 transition-all duration-300';
    } else {
      hpFill.className = 'h-full bg-gradient-to-r from-red-600 to-rose-500 transition-all duration-300 animate-pulse';
    }
  }
  if (hpText) hpText.innerText = `${hp}`;
  if (hpPercent) hpPercent.innerText = `${hp}%`;

  // 2. Armadura / Escudo / Resistencia
  const armor = Number(gamificationProfile.shield_armor || 100);
  const armorFill = document.getElementById('hudArmorFill');
  const armorText = document.getElementById('hudArmorText');
  const armorPercent = document.getElementById('hudArmorPercent');
  if (armorFill) armorFill.style.width = `${armor}%`;
  if (armorText) armorText.innerText = `${armor}`;
  if (armorPercent) armorPercent.innerText = `${armor}%`;

  // 3. Rango y XP (Rangos de Maestría Logística - Cero Militar)
  const xp = Number(gamificationProfile.xp_points || 0);
  const level = gamificationProfile.level || 1;
  const rankTitle = gamificationProfile.rank_title || (level === 1 ? 'Novato de Depósito' : (level === 2 ? 'Operador Ágil' : (level === 3 ? 'Especialista en Picking' : (level === 4 ? 'Experto Logístico' : (level === 5 ? 'Maestro Operativo' : 'Leyenda LogGame')))));

  const rankBadgeEl = document.getElementById('hudRankBadge');
  const rankTitleEl = document.getElementById('hudRankTitle');
  const rankIconEl = document.getElementById('hudRankIcon');
  const xpTextEl = document.getElementById('hudXpText');
  const xpFillEl = document.getElementById('hudXpFill');
  const xpDigitalEl = document.getElementById('hudXpDigital');

  if (rankTitleEl) rankTitleEl.innerText = rankTitle;
  if (rankBadgeEl) rankBadgeEl.innerText = `NIVEL ${level}`;
  if (rankIconEl) {
    const icons = { 1: '🔰', 2: '⚡', 3: '📦', 4: '⭐', 5: '🏆', 6: '👑' };
    rankIconEl.innerText = icons[level] || '⭐';
  }
  if (xpDigitalEl) xpDigitalEl.innerText = `${xp}`;

  // Calcular porcentaje de XP para el siguiente rango
  const nextTargetXp = level === 1 ? 300 : (level === 2 ? 800 : (level === 3 ? 1600 : (level === 4 ? 3000 : 5000)));
  const prevTargetXp = level === 1 ? 0 : (level === 2 ? 300 : (level === 3 ? 800 : (level === 4 ? 1600 : 3000)));
  const progressPercent = Math.min(100, Math.max(5, ((xp - prevTargetXp) / (nextTargetXp - prevTargetXp)) * 100));

  if (xpTextEl) xpTextEl.innerText = `${xp} / ${nextTargetXp} XP`;
  if (xpFillEl) xpFillEl.style.width = `${progressPercent}%`;

  // 4. Racha de Escaneos
  const streak = Number(gamificationProfile.streak_error_zero || 0);
  const streakEl = document.getElementById('hudStreakText');
  if (streakEl) {
    streakEl.innerText = streak > 0 ? `🔥 Racha: ${streak} Cero Errores` : '⚪ Racha: Iniciar';
  }
}

/**
 * Dispara el destello de rayo láser rojo del escáner hacia la retícula central
 */
function triggerScannerLaserBeam() {
  const laser = document.getElementById('hudLaserBeam');
  if (!laser) return;
  laser.classList.remove('hidden');
  laser.style.opacity = '1';
  setTimeout(() => {
    laser.style.transition = 'opacity 0.2s ease-out';
    laser.style.opacity = '0';
    setTimeout(() => {
      laser.classList.add('hidden');
      laser.style.transition = '';
    }, 200);
  }, 120);
}

/**
 * Reinicia el Tactical HUD a estado Standby (vacío, sin datos ficticios cuando no hay orden en curso)
 */
function resetTacticalHudToStandby() {
  currentTargetAisleTag = null;
  isCurrentAisleTagVerified = false;

  const radarLocEl = document.getElementById('hudRadarTargetLocation');
  const radarAisleEl = document.getElementById('hudRadarAisleText');
  const radarBlipEl = document.getElementById('hudRadarBlip');
  const radarBlipSolid = document.getElementById('hudRadarBlipSolid');
  const locBadge = document.getElementById('hudTargetLocationBadge');
  const tagCard = document.getElementById('hudArAisleTagCard');
  const objBox = document.getElementById('hudObjectivesBox');
  const objEl = document.getElementById('hudObjectivesDigital');

  if (radarLocEl) radarLocEl.innerText = '--';
  if (radarAisleEl) radarAisleEl.innerText = 'STANDBY';
  if (radarBlipEl) radarBlipEl.classList.add('hidden');
  if (radarBlipSolid) radarBlipSolid.classList.add('hidden');
  if (locBadge) locBadge.classList.add('hidden');
  if (tagCard) tagCard.classList.add('hidden');
  if (objBox) objBox.classList.add('hidden');
  if (objEl) objEl.innerText = '-- SKUs';
}

/**
 * Actualiza el Radar y Minimapa Táctico según la ubicación objetivo de la línea de picking activa
 */
function updateTacticalRadarLocation(locationCode) {
  if (!locationCode) {
    resetTacticalHudToStandby();
    return;
  }
  const radarLocEl = document.getElementById('hudRadarTargetLocation');
  const radarAisleEl = document.getElementById('hudRadarAisleText');
  const radarBlipEl = document.getElementById('hudRadarBlip');
  const radarBlipSolid = document.getElementById('hudRadarBlipSolid');
  const locBadge = document.getElementById('hudTargetLocationBadge');
  const objBox = document.getElementById('hudObjectivesBox');

  if (radarLocEl) radarLocEl.innerText = locationCode;
  if (locBadge) locBadge.classList.remove('hidden');
  if (objBox) objBox.classList.remove('hidden');

  // Analizar pasillo (ej: PAS-01-RACK-03 o 01-01-01 -> Pasillo 01)
  let aisleNumber = 1;
  const match = locationCode.match(/(?:PAS-|PASILLO-)?0?(\d+)/i);
  if (match && match[1]) {
    aisleNumber = Math.min(8, Math.max(1, parseInt(match[1], 10)));
  }

  if (radarAisleEl) {
    radarAisleEl.innerText = `PASILLO ${String(aisleNumber).padStart(2, '0')}`;
  }

  // Mover el punto titilante del radar circular según el pasillo
  if (radarBlipEl) {
    const angle = ((aisleNumber - 1) / 8) * 2 * Math.PI - Math.PI / 2;
    const radius = 24; // píxeles desde el centro
    const cx = 36;
    const cy = 36;
    const blipX = Math.round(cx + radius * Math.cos(angle));
    const blipY = Math.round(cy + radius * Math.sin(angle));
    radarBlipEl.style.left = `${blipX}px`;
    radarBlipEl.style.top = `${blipY}px`;
    radarBlipEl.classList.remove('hidden');
    if (radarBlipSolid) {
      radarBlipSolid.style.left = `${blipX}px`;
      radarBlipSolid.style.top = `${blipY}px`;
      radarBlipSolid.classList.remove('hidden');
    }
  }

  // Actualizar contador de objetivos del HUD
  const objEl = document.getElementById('hudObjectivesDigital');
  if (objEl && window.activeWorkOrder && window.activeWorkOrder.lines) {
    const current = (typeof window.currentLineIndex === 'number' ? window.currentLineIndex : 0) + 1;
    const total = window.activeWorkOrder.lines.length;
    objEl.innerText = `${current}/${total} SKUs`;
  }
}

// ============================================================================
// 3.1 TAG HOLOGRÁFICO DE PASILLO CON REALIDAD AUMENTADA (AR POKA-YOKE)
// ============================================================================
let currentTargetAisleTag = null;
let isCurrentAisleTagVerified = false;

/**
 * Precarga y asegura que el Tag de Pasillo AR tenga su dibujo o fotografía cargada desde la base de datos
 */
async function ensureTargetAisleTagLoaded(optionalLoc = null) {
  let targetLoc = optionalLoc;
  if (!targetLoc && typeof activeWorkOrder !== 'undefined' && activeWorkOrder?.lines && typeof currentLineIndex === 'number') {
    targetLoc = activeWorkOrder.lines[currentLineIndex]?.source_location;
  }
  // Si no hay orden en curso ni ubicación específica, no precargar datos falsos y dejar HUD en reposo
  if (!targetLoc) {
    resetTacticalHudToStandby();
    return null;
  }

  // Si ya tenemos el tag cargado con imagen para esta ubicación, retornar
  if (currentTargetAisleTag && currentTargetAisleTag.image && currentTargetAisleTag.location === targetLoc) {
    return currentTargetAisleTag;
  }

  try {
    const token = typeof getAuthToken === 'function' ? getAuthToken() : null;
    const res = await fetch(`/api/wms/bins/${encodeURIComponent(targetLoc)}`, {
      headers: token ? { 'Authorization': `Bearer ${token}` } : {}
    });
    if (res.ok) {
      const data = await res.json();
      const bin = data.bin || data;
      if (bin) {
        let aisleNum = '01';
        const match = (bin.location_code || targetLoc).match(/(?:PAS-|PASILLO-)?0?(\d+)/i);
        if (match && match[1]) aisleNum = String(match[1]).padStart(2, '0');

        currentTargetAisleTag = {
          code: (bin.aisle_tag_code || `PASILLO ${aisleNum}`).toUpperCase(),
          name: bin.aisle_tag_name || `Sector Pasillo ${aisleNum}`,
          image: bin.aisle_tag_image || null,
          aisleNumber: aisleNum,
          location: bin.location_code || targetLoc
        };
        updateHudAisleTagDisplay(currentTargetAisleTag);
        return currentTargetAisleTag;
      }
    }
  } catch (err) {
    console.debug('No se pudo precargar tag para ubicación:', targetLoc, err);
  }

  if (!currentTargetAisleTag) {
    currentTargetAisleTag = {
      code: 'PASILLO 01',
      name: 'Sector Pasillo 01',
      image: null,
      aisleNumber: '01',
      location: targetLoc
    };
  }
  return currentTargetAisleTag;
}

function updateHudAisleTagDisplay(tag) {
  if (!tag) return;
  const nameEl = document.getElementById('hudArTagAisleName');
  const descEl = document.getElementById('hudArTagDescription');
  const imgEl = document.getElementById('hudArTagImage');
  const emojiEl = document.getElementById('hudArTagEmoji');

  if (nameEl) nameEl.innerText = tag.code;
  if (descEl) descEl.innerText = tag.name;

  if (tag.image && (tag.image.startsWith('data:') || tag.image.startsWith('http') || tag.image.startsWith('/'))) {
    if (imgEl) {
      imgEl.src = tag.image;
      imgEl.classList.remove('hidden');
    }
    if (emojiEl) emojiEl.classList.add('hidden');
  } else {
    if (imgEl) imgEl.classList.add('hidden');
    if (emojiEl) {
      emojiEl.classList.remove('hidden');
      emojiEl.innerText = tag.image || '🏷️';
    }
  }
}

function setupAisleTagForCurrentLine(line) {
  if (!line) return;
  isCurrentAisleTagVerified = false;

  // Determinar código de tag (ej: aisle_tag_code o calcular PASILLO XX)
  let aisleNum = '01';
  const match = (line.source_location || '').match(/(?:PAS-|PASILLO-)?0?(\d+)/i);
  if (match && match[1]) {
    aisleNum = String(match[1]).padStart(2, '0');
  }

  const tagCode = line.aisle_tag_code || `PASILLO ${aisleNum}`;
  const tagName = line.aisle_tag_name || `Sector Pasillo ${aisleNum}`;
  const tagImg = line.aisle_tag_image || null;

  currentTargetAisleTag = {
    code: tagCode.toUpperCase(),
    name: tagName,
    image: tagImg,
    aisleNumber: aisleNum,
    location: line.source_location || 'PAS-01-RACK-02-N1'
  };

  const tagCard = document.getElementById('hudArAisleTagCard');
  const tagGlow = document.getElementById('hudArAisleTagGlow');
  const nameEl = document.getElementById('hudArTagAisleName');
  const descEl = document.getElementById('hudArTagDescription');
  const badgeEl = document.getElementById('hudArTagStatusBadge');

  if (nameEl) nameEl.innerText = tagCode;
  if (descEl) descEl.innerText = tagName;

  if (badgeEl) {
    badgeEl.className = 'px-1 py-0.2 rounded text-[7px] sm:text-[8px] font-black bg-amber-500/20 text-amber-300 border border-amber-500/40 animate-pulse whitespace-nowrap';
    badgeEl.innerText = '📷 ESCANEAR';
  }

  if (tagGlow) {
    tagGlow.classList.remove('ar-tag-match-glow', 'ar-tag-error-glow');
    tagGlow.className = 'flex items-center gap-1.5 bg-slate-950/90 backdrop-blur-md px-2 py-1.5 rounded-xl border border-emerald-500/60 shadow-[0_0_15px_rgba(16,185,129,0.35)] group-hover:border-emerald-400 transition';
  }

  updateHudAisleTagDisplay(currentTargetAisleTag);

  // Si no vino imagen en la línea de la orden, intentar consultar la posición directamente
  if (!tagImg && line.source_location) {
    ensureTargetAisleTagLoaded(line.source_location);
  }

  if (tagCard) tagCard.classList.remove('hidden');
}

/**
 * Clic en el botón holográfico del Tag de Pasillo:
 * Activa la cámara del celular para escanear y validar el pasillo en Realidad Aumentada.
 */
async function onAisleTagCardClicked() {
  await ensureTargetAisleTagLoaded();
  startCameraScanner('aisle_tag');
}

/**
 * Confirmación táctil directa desde el visor de cámara cuando el operario apunta al tag
 */
function confirmCameraAisleTagDetected() {
  const code = currentTargetAisleTag ? currentTargetAisleTag.code : 'PASILLO 01';
  handleCameraScannedCode(code, 'aisle_tag');
}

/**
 * Valida el tag de pasillo por Realidad Aumentada (Paso 1)
 * Se ilumina en verde transparente si es el correcto, o rojo si es incorrecto.
 */
function verifyAisleTagMatch(tagCodeSelected = null, forceSuccess = false) {
  if (!currentTargetAisleTag) {
    const defaultName = document.getElementById('hudArTagAisleName')?.innerText.trim() || 'PASILLO 01';
    currentTargetAisleTag = {
      code: defaultName.toUpperCase(),
      name: defaultName,
      image: null,
      aisleNumber: '01'
    };
  }

  const targetCode = currentTargetAisleTag.code;
  const targetAisleNum = currentTargetAisleTag.aisleNumber || '01';
  const selectedNorm = (tagCodeSelected || '').trim().toUpperCase();

  const isMatch = forceSuccess || !tagCodeSelected || (selectedNorm === targetCode) || selectedNorm.includes(targetAisleNum) || selectedNorm.includes('PASILLO');

  const tagGlow = document.getElementById('hudArAisleTagGlow');
  const badgeEl = document.getElementById('hudArTagStatusBadge');

  if (isMatch) {
    // MATCH CORRECTO: EL TAG SE ILUMINA EN VERDE TRANSPARENTE HOLOGRÁFICO
    isCurrentAisleTagVerified = true;
    playTacticalSfx('headshot');
    if (navigator.vibrate) {
      try { navigator.vibrate([60, 40, 100]); } catch (e) {}
    }
    triggerScannerLaserBeam();

    if (tagGlow) {
      tagGlow.classList.remove('ar-tag-error-glow');
      tagGlow.classList.add('ar-tag-match-glow');
    }

    if (badgeEl) {
      badgeEl.className = 'px-1 py-0.2 rounded text-[7px] sm:text-[8px] font-black bg-emerald-500 text-slate-950 border border-emerald-300 shadow-[0_0_12px_#10b981] animate-bounce whitespace-nowrap';
      badgeEl.innerText = '✅ VALIDADO';
    }

    showFloatingXpNotification(`🎯 PASILLO VALIDADO • ${targetCode} (+50 XP)`, 'success');

    // Desbloquear y destacar Paso 2: Escaneo de Posición Física
    const targetBadge = document.getElementById('hudTargetLocationBadge');
    if (targetBadge) {
      targetBadge.classList.add('animate-bounce');
      setTimeout(() => targetBadge.classList.remove('animate-bounce'), 2500);
    }
    const locInput = document.getElementById('opScannedLocationInput');
    if (locInput) {
      locInput.focus();
    }
  } else {
    // PASILLO INCORRECTO: ILUMINACIÓN ROJA
    isCurrentAisleTagVerified = false;
    playTacticalSfx('damage');
    if (navigator.vibrate) {
      try { navigator.vibrate([100, 50, 100]); } catch (e) {}
    }

    if (tagGlow) {
      tagGlow.classList.remove('ar-tag-match-glow');
      tagGlow.classList.add('ar-tag-error-glow');
    }

    if (badgeEl) {
      badgeEl.className = 'px-1 py-0.2 rounded text-[7px] sm:text-[8px] font-black bg-rose-500 text-white border border-rose-300 animate-pulse whitespace-nowrap';
      badgeEl.innerText = `ERR: NO ES ${tagCodeSelected || 'ESTE PASILLO'}`;
    }

    showFloatingXpNotification(`⚠️ PASILLO INCORRECTO: Debes ir a ${targetCode}`, 'error');
  }
}

// ============================================================================
// 4. MANEJO DE RESPUESTA DE HOOKS DE GAMIFICACIÓN TRAS ACCIÓN REAL
// ============================================================================
function handleGamificationEventHook(gamificationData) {
  if (!gamificationData) return;

  // Actualizar perfil local
  if (gamificationProfile) {
    gamificationProfile.xp_points = gamificationData.totalXp;
    gamificationProfile.health_hp = gamificationData.healthHp;
    gamificationProfile.level = gamificationData.level;
    gamificationProfile.rank_title = gamificationData.rankTitle;
    gamificationProfile.streak_error_zero = gamificationData.streak;
  }

  renderTacticalHudStats();

  // Sonidos y Notificaciones flotantes
  if (gamificationData.leveledUp) {
    playTacticalSfx('levelup');
    showTacticalAscensionBanner(gamificationData.level, gamificationData.rankTitle);
  } else if (gamificationData.hpChange < 0) {
    playTacticalSfx('damage');
    triggerHudDamageAnimation();
    showFloatingXpNotification(`💥 DAÑO TÁCTICO: ${gamificationData.hpChange} HP`, 'error');
  } else if (gamificationData.xpGained > 0) {
    triggerScannerLaserBeam();
    if (gamificationData.streak >= 5) {
      playTacticalSfx('headshot');
      showFloatingXpNotification(`+${gamificationData.xpGained} XP 🔥 RACHA x${gamificationData.streak}!`, 'success');
    } else {
      playTacticalSfx('scan');
      showFloatingXpNotification(`+${gamificationData.xpGained} XP 🎯 ESCANEO LÁSER CONFIRMADO`, 'success');
    }
  }

  // Notificar logros desbloqueados
  if (Array.isArray(gamificationData.newlyUnlocked) && gamificationData.newlyUnlocked.length > 0) {
    gamificationData.newlyUnlocked.forEach(badge => {
      showAchievementUnlockedModal(badge);
    });
  }
}

function showFloatingXpNotification(text, type = 'success') {
  const container = document.getElementById('hudFloatingNotifications');
  if (!container) return;

  const item = document.createElement('div');
  item.className = `p-2 rounded-xl text-xs font-black shadow-lg flex items-center gap-1.5 transition-all duration-300 transform translate-y-2 opacity-0 ${
    type === 'error' ? 'bg-rose-900/90 text-rose-200 border border-rose-500' : 'bg-emerald-900/90 text-emerald-200 border border-emerald-500'
  }`;
  item.innerHTML = text;

  container.appendChild(item);

  setTimeout(() => {
    item.classList.remove('translate-y-2', 'opacity-0');
    item.classList.add('translate-y-0', 'opacity-100');
  }, 30);

  setTimeout(() => {
    item.classList.add('-translate-y-4', 'opacity-0');
    setTimeout(() => item.remove(), 400);
  }, 2200);
}

function triggerHudDamageAnimation() {
  const hud = document.getElementById('tacticalHudContainer');
  if (hud) {
    hud.classList.add('ring-4', 'ring-rose-500', 'animate-shake');
    setTimeout(() => {
      hud.classList.remove('ring-4', 'ring-rose-500', 'animate-shake');
    }, 500);
  }
}

function showTacticalAscensionBanner(level, title) {
  const banner = document.getElementById('hudAscensionBanner');
  const levelEl = document.getElementById('hudAscensionLevel');
  const titleEl = document.getElementById('hudAscensionTitle');

  if (levelEl) levelEl.innerText = `NIVEL ${level}`;
  if (titleEl) titleEl.innerText = title;

  if (banner) {
    banner.classList.remove('hidden');
    setTimeout(() => {
      banner.classList.add('hidden');
    }, 4500);
  }
}

function showAchievementUnlockedModal(badge) {
  if (!badge) return;
  const modal = document.getElementById('modalAchievementUnlock');
  if (!modal) return;

  document.getElementById('achieveIcon').innerText = badge.icon || '🎖️';
  document.getElementById('achieveTitle').innerText = badge.title || 'Logro Desbloqueado';
  document.getElementById('achieveDesc').innerText = badge.description || '';
  document.getElementById('achieveXp').innerText = `+${badge.rewardXp || 100} XP`;

  modal.classList.remove('hidden');
  playTacticalSfx('levelup');
}

function showTacticalNotification(title, text) {
  const toast = document.createElement('div');
  toast.className = 'fixed top-4 right-4 z-70 bg-slate-900 text-white border border-emerald-500 p-3 rounded-2xl shadow-2xl flex items-center gap-3 animate-in fade-in slide-in-from-top-4 duration-200';
  toast.innerHTML = `
    <div class="p-2 bg-emerald-500/20 text-emerald-400 rounded-xl font-bold">🎮</div>
    <div>
      <div class="font-black text-xs text-emerald-400 uppercase tracking-wider">${title}</div>
      <div class="text-[11px] text-slate-300">${text}</div>
    </div>
  `;
  document.body.appendChild(toast);
  setTimeout(() => {
    toast.remove();
  }, 3500);
}

// ============================================================================
// 5. ASISTENTE IA ("EL COMANDANTE") - CONSULTA POR VOZ Y CHAT TÁCTICO
// ============================================================================
function openCommanderWalkieTalkie() {
  playTacticalSfx('radio');
  const modal = document.getElementById('modalCommanderRadio');
  if (modal) modal.classList.remove('hidden');

  const loc = document.getElementById('opActiveSourceLocation')?.innerText || 'Rack de Almacén';
  const sku = document.getElementById('opActiveSku')?.innerText || 'Material en Curso';
  const orderNum = document.getElementById('opOrderNumBadge')?.innerText || 'Misión Actual';

  document.getElementById('cmdActiveContextText').innerText = `Ubicación: ${loc} | SKU: ${sku} | Orden: ${orderNum}`;
  document.getElementById('cmdQuestionInput').value = '';
}

function closeCommanderWalkieTalkie() {
  playTacticalSfx('radio');
  const modal = document.getElementById('modalCommanderRadio');
  if (modal) modal.classList.add('hidden');
  if (window.speechSynthesis) {
    window.speechSynthesis.cancel();
  }
}

async function askCommanderTactical(questionText) {
  const q = questionText || document.getElementById('cmdQuestionInput')?.value?.trim();
  if (!q) {
    alert('Por favor ingresa o habla tu consulta para el Coach LogGame.');
    return;
  }

  playTacticalSfx('radio');
  const chatLog = document.getElementById('cmdChatLog');
  const btnSend = document.getElementById('btnCmdSend');

  // Mensaje del operario en el log
  const userMsg = document.createElement('div');
  userMsg.className = 'bg-slate-800 text-slate-200 p-2.5 rounded-xl border border-slate-700 text-xs self-end ml-8';
  userMsg.innerHTML = `<strong class="text-cyan-400">Operario:</strong> ${q}`;
  chatLog.appendChild(userMsg);
  chatLog.scrollTop = chatLog.scrollHeight;

  if (btnSend) {
    btnSend.disabled = true;
    btnSend.innerText = '📻 Transmitiendo...';
  }

  const token = typeof getAuthToken === 'function' ? getAuthToken() : null;
  const loc = document.getElementById('opActiveSourceLocation')?.innerText || '';
  const sku = document.getElementById('opActiveSku')?.innerText || '';
  const orderNum = document.getElementById('opOrderNumBadge')?.innerText || '';

  try {
    const res = await fetch('/api/gamification/commander/ask', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`
      },
      body: JSON.stringify({
        question: q,
        activeLocation: loc,
        activeSku: sku,
        activeOrderNumber: orderNum
      })
    });

    const data = await res.json();
    if (!res.ok) {
      alert(data.error || 'Falla de transmisión con el canal de comando.');
      return;
    }

    // Respuesta del Comandante
    const cmdMsg = document.createElement('div');
    cmdMsg.className = 'bg-emerald-950/80 text-emerald-200 p-3 rounded-xl border border-emerald-500/60 text-xs mr-6 space-y-1';
    cmdMsg.innerHTML = `
      <div class="font-black text-emerald-400 flex items-center justify-between">
        <span>${data.coachTitle}</span>
        <button onclick="speakCommanderText('${encodeURIComponent(data.response)}')" class="text-[10px] text-emerald-300 hover:text-white underline">🔊 Repetir audio</button>
      </div>
      <div>${data.response}</div>
      <div class="text-[10px] text-emerald-400/80 font-mono italic">💡 ${data.tacticalTip}</div>
    `;
    chatLog.appendChild(cmdMsg);
    chatLog.scrollTop = chatLog.scrollHeight;

    // Reproducir por síntesis de voz nativa
    speakCommanderText(encodeURIComponent(data.response));

  } catch (err) {
    console.error('Error en radio con Comandante:', err);
  } finally {
    if (btnSend) {
      btnSend.disabled = false;
      btnSend.innerText = 'Transmitir';
    }
    const input = document.getElementById('cmdQuestionInput');
    if (input) input.value = '';
  }
}

/**
 * Síntesis de voz en tiempo real para El Comandante
 */
function speakCommanderText(encodedText) {
  if (!('speechSynthesis' in window)) return;
  const text = decodeURIComponent(encodedText);

  window.speechSynthesis.cancel();
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.lang = 'es-ES';
  utterance.pitch = 0.9; // Tono más grave militar
  utterance.rate = 1.05; // Ritmo ágil

  // Intentar seleccionar voz en español
  const voices = window.speechSynthesis.getVoices();
  const esVoice = voices.find(v => v.lang.startsWith('es'));
  if (esVoice) utterance.voice = esVoice;

  window.speechSynthesis.speak(utterance);
}

/**
 * Reconocimiento de Voz (Push to talk con micrófono)
 */
function toggleCommanderMic() {
  const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SpeechRec) {
    alert('Tu navegador o dispositivo no soporta reconocimiento de voz nativo. Por favor escribe tu consulta en el recuadro o selecciona una de las consultas tácticas rápidas.');
    return;
  }

  const micBtn = document.getElementById('btnCmdMic');

  if (isCommanderListening) {
    if (speechRecognizer) speechRecognizer.stop();
    isCommanderListening = false;
    if (micBtn) micBtn.className = 'p-2 bg-slate-700 hover:bg-slate-600 text-white rounded-xl transition';
    return;
  }

  try {
    speechRecognizer = new SpeechRec();
    speechRecognizer.lang = 'es-ES';
    speechRecognizer.interimResults = false;
    speechRecognizer.maxAlternatives = 1;

    speechRecognizer.onstart = () => {
      isCommanderListening = true;
      playTacticalSfx('radio');
      if (micBtn) micBtn.className = 'p-2 bg-red-600 animate-pulse text-white rounded-xl transition';
      document.getElementById('cmdQuestionInput').placeholder = '🎙️ Hablando... Te escucha El Comandante...';
    };

    speechRecognizer.onresult = (e) => {
      const transcript = e.results[0][0].transcript;
      document.getElementById('cmdQuestionInput').value = transcript;
      askCommanderTactical(transcript);
    };

    speechRecognizer.onerror = (e) => {
      console.warn('Speech recognition error:', e.error);
      isCommanderListening = false;
      if (micBtn) micBtn.className = 'p-2 bg-slate-700 hover:bg-slate-600 text-white rounded-xl transition';
      document.getElementById('cmdQuestionInput').placeholder = 'Escribe tu consulta o pulsa el micrófono...';
    };

    speechRecognizer.onend = () => {
      isCommanderListening = false;
      if (micBtn) micBtn.className = 'p-2 bg-slate-700 hover:bg-slate-600 text-white rounded-xl transition';
      document.getElementById('cmdQuestionInput').placeholder = 'Escribe tu consulta o pulsa el micrófono...';
    };

    speechRecognizer.start();
  } catch (err) {
    console.error('Error iniciando SpeechRecognition:', err);
  }
}

// ============================================================================
// 6. CONSOLA DEL SUPERVISOR ("GAMEMASTER") - LEADERBOARD Y RADAR
// ============================================================================
async function loadGamemasterConsoleData() {
  const token = typeof getAuthToken === 'function' ? getAuthToken() : null;
  if (!token) return;

  try {
    // 1. Cargar KPIs globales
    const kpiRes = await fetch('/api/gamification/gamemaster-kpis', {
      headers: { 'Authorization': `Bearer ${token}` }
    });
    if (kpiRes.ok) {
      const { overview, bottlenecks } = await kpiRes.json();

      document.getElementById('gmKpiGamifiedOps').innerText = `${overview.gamified_operators || 0} / ${overview.total_operators || 0}`;
      document.getElementById('gmKpiTotalXp').innerText = Number(overview.total_xp_generated || 0).toLocaleString();
      document.getElementById('gmKpiAvgHealth').innerText = `${overview.avg_team_health || 100}%`;
      document.getElementById('gmKpiRecordStreak').innerText = `${overview.highest_streak || 0} seguidos`;

      // Badge en la pestaña
      const badgeCount = document.getElementById('badgeGamifiedCount');
      if (badgeCount) badgeCount.innerText = overview.gamified_operators || 0;

      // Renderizar cuellos de botella
      renderGamemasterBottlenecks(bottlenecks);
    }

    // 2. Cargar Leaderboard
    const lbRes = await fetch('/api/gamification/leaderboard', {
      headers: { 'Authorization': `Bearer ${token}` }
    });
    if (lbRes.ok) {
      const leaderboard = await lbRes.json();
      renderGamemasterLeaderboard(leaderboard);
    }
  } catch (err) {
    console.error('Error cargando consola Gamemaster:', err);
  }
}

function renderGamemasterLeaderboard(leaderboard) {
  const tbody = document.getElementById('gmLeaderboardTableBody');
  if (!tbody) return;
  tbody.innerHTML = '';

  if (!leaderboard || leaderboard.length === 0) {
    tbody.innerHTML = `<tr><td colspan="7" class="p-6 text-center text-slate-400 text-xs">No hay datos de operarios registrados.</td></tr>`;
    return;
  }

  leaderboard.forEach(op => {
    const medal = op.position === 1 ? '🥇' : (op.position === 2 ? '🥈' : (op.position === 3 ? '🥉' : `#${op.position}`));
    const tr = document.createElement('tr');
    tr.className = 'hover:bg-slate-50 transition border-b border-slate-100 text-xs';

    tr.innerHTML = `
      <td class="p-3 font-black text-center text-base">${medal}</td>
      <td class="p-3">
        <div class="font-bold text-slate-900">${op.fullName}</div>
        <div class="text-[10px] font-mono text-slate-400">@${op.username}</div>
      </td>
      <td class="p-3">
        <span class="px-2 py-0.5 rounded text-[10px] font-bold ${
          op.role === 'PICKER' ? 'bg-blue-100 text-blue-800' :
          op.role === 'FORKLIFT' ? 'bg-amber-100 text-amber-800' :
          op.role === 'INVENTORY_LEAD' ? 'bg-purple-100 text-purple-800' :
          op.role === 'CHECKER' ? 'bg-emerald-100 text-emerald-800' : 'bg-slate-100 text-slate-700'
        }">${op.role}</span>
      </td>
      <td class="p-3">
        <div class="flex items-center gap-1.5 font-bold" style="color: ${op.color}">
          <span>${op.badgeIcon}</span>
          <span>${op.rankTitle}</span>
          <span class="text-[10px] font-normal text-slate-400">(Niv. ${op.level})</span>
        </div>
      </td>
      <td class="p-3 font-mono font-black text-slate-900">
        ${Number(op.xpPoints).toLocaleString()} <span class="text-[10px] text-slate-400 font-normal">XP</span>
      </td>
      <td class="p-3">
        <div class="flex items-center gap-2">
          <div class="w-16 h-2 bg-slate-200 rounded-full overflow-hidden">
            <div class="h-full ${op.healthHp > 50 ? 'bg-emerald-500' : (op.healthHp > 25 ? 'bg-amber-500' : 'bg-rose-500')}" style="width: ${op.healthHp}%"></div>
          </div>
          <span class="font-mono text-[11px] font-bold ${op.healthHp > 50 ? 'text-emerald-700' : 'text-rose-600'}">${op.healthHp}%</span>
        </div>
      </td>
      <td class="p-3 text-center">
        <span class="font-bold text-slate-700">🔥 ${op.streak}</span>
      </td>
      <td class="p-3 text-center">
        <label class="relative inline-flex items-center cursor-pointer select-none" title="Activar o desactivar interfaz de juego para este colaborador">
          <input type="checkbox" onchange="toggleOperatorGamificationMode('${op.id}', this.checked)" ${op.gamificationEnabled ? 'checked' : ''} class="sr-only peer">
          <div class="w-9 h-5 bg-slate-300 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-slate-300 after:border after:rounded-full after:h-4 after:w-4 after:transition-all peer-checked:bg-indigo-600"></div>
          <span class="ml-2 text-[10px] font-bold ${op.gamificationEnabled ? 'text-indigo-700' : 'text-slate-400'}">${op.gamificationEnabled ? 'Táctico' : 'Estándar'}</span>
        </label>
      </td>
    `;
    tbody.appendChild(tr);
  });
}

function renderGamemasterBottlenecks(bottlenecks) {
  const container = document.getElementById('gmBottlenecksContainer');
  if (!container) return;
  container.innerHTML = '';

  if (!bottlenecks || bottlenecks.length === 0) {
    container.innerHTML = `
      <div class="p-4 bg-emerald-50 text-emerald-800 rounded-xl border border-emerald-200 text-xs flex items-center gap-2">
        <i data-lucide="shield-check" class="w-4 h-4 text-emerald-600"></i>
        <span><strong>¡Sector Despejado!</strong> Todos los operarios mantienen salud óptima y buen ritmo de ciclo.</span>
      </div>
    `;
    if (window.lucide) window.lucide.createIcons();
    return;
  }

  bottlenecks.forEach(b => {
    const card = document.createElement('div');
    card.className = 'p-3 bg-rose-50 border border-rose-200 rounded-xl text-xs flex items-center justify-between gap-3';
    card.innerHTML = `
      <div class="space-y-0.5">
        <div class="font-bold text-rose-950 flex items-center gap-1.5">
          <span class="px-1.5 py-0.2 rounded bg-rose-200 text-rose-900 text-[10px] font-mono">Alerta</span>
          <span>${b.full_name} (@${b.username}) - ${b.role}</span>
        </div>
        <p class="text-[11px] text-rose-800">
          Salud reducida: <strong class="text-rose-900">${b.health_hp} HP</strong>. ${b.order_number ? `En orden #${b.order_number} (${Math.round((b.seconds_in_task || 0) / 60)} min en curso).` : 'Sin orden activa.'}
        </p>
      </div>
      <button onclick="promptSupervisorIntervention('${b.username}')" class="px-2.5 py-1.5 bg-rose-600 hover:bg-rose-700 text-white rounded-lg font-bold text-[10px] flex items-center gap-1 shadow-xs transition">
        <span>Intervenir / Asistir</span>
      </button>
    `;
    container.appendChild(card);
  });

  if (window.lucide) window.lucide.createIcons();
}

async function toggleOperatorGamificationMode(userId, enabled) {
  const token = typeof getAuthToken === 'function' ? getAuthToken() : null;
  if (!token) return;

  try {
    const res = await fetch('/api/gamification/toggle-mode', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`
      },
      body: JSON.stringify({ targetUserId: userId, enabled: Boolean(enabled) })
    });

    const data = await res.json();
    if (!res.ok) {
      alert(data.error || 'Error al actualizar modo táctico');
      return;
    }

    if (typeof showQuickNotificationToast === 'function') {
      showQuickNotificationToast(`🎮 ${data.message}`);
    }

    // Recargar datos del Gamemaster
    loadGamemasterConsoleData();
    // Y actualizar lista de colaboradores del panel si está abierta
    if (typeof loadUsers === 'function') loadUsers();
  } catch (err) {
    console.error('Error toggling gamification mode:', err);
  }
}

function promptSupervisorIntervention(username) {
  alert(`📢 Se ha enviado una señal de apoyo al operario @${username}. Se recomienda coordinar con el líder de sector o enviarle apoyo de un compañero.`);
}

// ============================================================================
// 7. ESCÁNER DE CÁMARA DE CELULAR (HTML5 BARCODE & QR) & POKA-YOKE TÁCTICO
// ============================================================================
let html5QrScannerInstance = null;
let currentScannerTargetField = 'location';
let isCameraTorchOn = false;
let visualFeatureMatcherInterval = null;
let referenceTagVisualFingerprint = null;
let visualMatchConsecutiveHits = 0;

// Singleton de canvas en memoria para evitar recolector de basura (GC) en procesadores móviles
let fastScanCanvas = null;
let fastScanCtx = null;

function getFastScanContext(size = 16) {
  if (!fastScanCanvas) {
    fastScanCanvas = document.createElement('canvas');
    fastScanCanvas.width = size;
    fastScanCanvas.height = size;
    fastScanCtx = fastScanCanvas.getContext('2d', { willReadFrequently: true });
  } else if (fastScanCanvas.width !== size) {
    fastScanCanvas.width = size;
    fastScanCanvas.height = size;
  }
  return fastScanCtx;
}

/**
 * Calcula la huella visual perceptual ultrarrápida (16x16 = 256 píxeles)
 * Optimizado para correr a 25 FPS en celulares de gama media/baja al caminar.
 */
function computeImageVisualFingerprint(source, size = 16, cropBox = null) {
  const ctx = getFastScanContext(size);
  if (cropBox) {
    ctx.drawImage(source, cropBox.sx, cropBox.sy, cropBox.sw, cropBox.sh, 0, 0, size, size);
  } else {
    ctx.drawImage(source, 0, 0, size, size);
  }

  const imgData = ctx.getImageData(0, 0, size, size);
  const data = imgData.data;

  let sum = 0;
  const gray = new Float32Array(size * size);
  for (let i = 0; i < data.length; i += 4) {
    const l = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
    gray[i / 4] = l;
    sum += l;
  }
  const mean = sum / (size * size);

  let varSum = 0;
  for (let i = 0; i < gray.length; i++) {
    const diff = gray[i] - mean;
    varSum += diff * diff;
  }
  const stdDev = Math.sqrt(varSum / (size * size));

  return { size, gray, mean, stdDev };
}

/**
 * Fast-Path ZNCC (Zero-Mean Normalized Cross-Correlation) con Pre-Filtrado Directo.
 * Cómputo en < 2 milisegundos en ARM:
 * 1. Pre-filtra alineación central directa (shift 0). Si es < 0.22 descarta al instante.
 * 2. Si hay correlación preliminar, busca sub-desplazamiento 2D (+/- 1 píxel).
 */
function compareVisualFingerprints(fpRef, fpLive, maxShift = 1) {
  if (!fpRef || !fpLive) return 0;
  // Descartar solo si la lente está totalmente tapada o no hay contraste (stdDev < 4)
  if (fpLive.stdDev < 4) return 0;

  const size = fpRef.size;
  const totalPixels = size * size;

  // 1. Pre-filtrado directo rápido (Shift 0)
  let num0 = 0, denA0 = 0, denB0 = 0;
  for (let i = 0; i < totalPixels; i++) {
    const da = fpRef.gray[i] - fpRef.mean;
    const db = fpLive.gray[i] - fpLive.mean;
    num0 += da * db;
    denA0 += da * da;
    denB0 += db * db;
  }
  const den0 = Math.sqrt(denA0 * denB0);
  const directScore = den0 > 0 ? Math.abs(num0 / den0) : 0;

  // Si ni siquiera alcanza 0.20 en alineación central, abortar shifts (ahorra 80% de CPU)
  if (directScore < 0.20 && maxShift > 0) return directScore;

  let bestScore = directScore;

  // 2. Búsqueda de ajuste fino por traslación sub-ventana (-1 a +1)
  for (let dy = -maxShift; dy <= maxShift; dy++) {
    for (let dx = -maxShift; dx <= maxShift; dx++) {
      if (dx === 0 && dy === 0) continue; // Ya calculado arriba

      let sumA = 0, sumB = 0, count = 0;
      for (let y = 0; y < size; y++) {
        const ny = y + dy;
        if (ny < 0 || ny >= size) continue;
        for (let x = 0; x < size; x++) {
          const nx = x + dx;
          if (nx < 0 || nx >= size) continue;
          sumA += fpRef.gray[y * size + x];
          sumB += fpLive.gray[ny * size + nx];
          count++;
        }
      }

      if (count < (totalPixels * 0.7)) continue;

      const meanA = sumA / count;
      const meanB = sumB / count;

      let num = 0, denA = 0, denB = 0;
      for (let y = 0; y < size; y++) {
        const ny = y + dy;
        if (ny < 0 || ny >= size) continue;
        for (let x = 0; x < size; x++) {
          const nx = x + dx;
          if (nx < 0 || nx >= size) continue;
          const da = fpRef.gray[y * size + x] - meanA;
          const db = fpLive.gray[ny * size + nx] - meanB;
          num += da * db;
          denA += da * da;
          denB += db * db;
        }
      }

      const den = Math.sqrt(denA * denB);
      if (den > 0) {
        const zncc = Math.abs(num / den);
        if (zncc > bestScore) bestScore = zncc;
      }
    }
  }

  return bestScore;
}

function startVisualImageRecognitionLoop() {
  stopVisualImageRecognitionLoop();
  visualMatchConsecutiveHits = 0;

  // Ciclo ultrarrápido a 40ms (25 FPS en tiempo real)
  visualFeatureMatcherInterval = setInterval(() => {
    const video = document.querySelector('#cameraScannerReader video');
    if (!video || video.readyState < 2 || !referenceTagVisualFingerprint) return;

    const vw = video.videoWidth || video.clientWidth;
    const vh = video.videoHeight || video.clientHeight;
    if (!vw || !vh) return;

    const minDim = Math.min(vw, vh);

    // Muestreo multi-escala rápido (3 escalas para capturar al operario caminando: cerca, media y lejana)
    const scales = [0.45, 0.62, 0.80];
    let bestScore = 0;

    for (let i = 0; i < scales.length; i++) {
      const box = minDim * scales[i];
      const sx = (vw - box) / 2;
      const sy = (vh - box) / 2;
      const fpLive = computeImageVisualFingerprint(video, 16, { sx, sy, sw: box, sh: box });
      const s = compareVisualFingerprints(referenceTagVisualFingerprint, fpLive, 1);
      if (s > bestScore) bestScore = s;
      if (bestScore >= 0.60) break; // Early exit si ya encontró match excelente
    }

    const score = bestScore;
    const pct = Math.min(100, Math.round(score * 100));

    // Barra de coincidencia visual en tiempo real
    const progressFill = document.getElementById('cameraMatchProgressFill');
    if (progressFill) {
      progressFill.style.width = `${pct}%`;
      if (score >= 0.46) {
        progressFill.className = 'h-full bg-emerald-400 transition-all duration-75 shadow-[0_0_15px_#10b981]';
      } else {
        progressFill.className = 'h-full bg-amber-400 transition-all duration-75';
      }
    }

    const hintEl = document.getElementById('cameraScannerBottomHint');
    if (hintEl) {
      if (score >= 0.22) {
        hintEl.innerHTML = `🎯 Coincidencia AR: <strong>${pct}%</strong> ${score >= 0.46 ? '✅ ¡ENGANCHADO!' : '(apunta al cartel)'}`;
      } else {
        hintEl.innerText = 'Apunta la cámara al cartel o dibujo del pasillo';
      }
    }

    // Umbral ZNCC de adquisición rápida en movimiento:
    // La flor alcanza 0.48 - 0.90. El tigre o paredes quedan <= 0.20.
    if (score >= 0.46) {
      visualMatchConsecutiveHits++;
      if (visualMatchConsecutiveHits >= 2 || score >= 0.54) {
        stopVisualImageRecognitionLoop();
        const code = currentTargetAisleTag ? currentTargetAisleTag.code : 'PASILLO 01';
        handleCameraScannedCode(code, 'aisle_tag');
      }
    } else {
      visualMatchConsecutiveHits = Math.max(0, visualMatchConsecutiveHits - 1);
    }
  }, 40);
}

// ============================================================================
// SISTEMA AR DE SEGURIDAD OPERATIVA: DETECCIÓN DE MAQUINARIA EN MOVIMIENTO
// ============================================================================
let isMachineryAlertActive = false;
let machineryAlertTimeout = null;

function triggerMachineryHazardAlert(type = 'forklift', message = 'ATENCIÓN: AUTOELEVADOR / CLÁRK EN ZONA') {
  playTacticalSfx('damage');
  if (navigator.vibrate) {
    try { navigator.vibrate([120, 80, 120, 80, 200]); } catch (e) {}
  }

  const alertBanner = document.getElementById('arMachineryHazardBanner');
  const alertText = document.getElementById('arMachineryHazardText');
  const alertBox = document.getElementById('arForkliftBoundingBox');

  if (alertText) alertText.innerText = message;
  if (alertBanner) alertBanner.classList.remove('hidden');
  if (alertBox) alertBox.classList.remove('hidden');

  isMachineryAlertActive = true;

  if (machineryAlertTimeout) clearTimeout(machineryAlertTimeout);
  machineryAlertTimeout = setTimeout(() => {
    if (alertBanner) alertBanner.classList.add('hidden');
    if (alertBox) alertBox.classList.add('hidden');
    isMachineryAlertActive = false;
  }, 4000);
}

function toggleSimulatedMachineryHazard() {
  if (isMachineryAlertActive) {
    const alertBanner = document.getElementById('arMachineryHazardBanner');
    const alertBox = document.getElementById('arForkliftBoundingBox');
    if (alertBanner) alertBanner.classList.add('hidden');
    if (alertBox) alertBox.classList.add('hidden');
    isMachineryAlertActive = false;
  } else {
    triggerMachineryHazardAlert('forklift', '⚠️ ALERTA AR: AUTOELEVADOR (CLÁRK) A 12 METROS');
  }
}

function stopVisualImageRecognitionLoop() {
  if (visualFeatureMatcherInterval) {
    clearInterval(visualFeatureMatcherInterval);
    visualFeatureMatcherInterval = null;
  }
  visualMatchConsecutiveHits = 0;
}

async function startCameraScanner(targetField = 'location') {
  currentScannerTargetField = targetField;
  const modal = document.getElementById('modalCameraScanner');
  if (!modal) return;

  // Si escaneamos Tag de Pasillo, asegurar que el tag y su dibujo estén cargados
  if (targetField === 'aisle_tag') {
    await ensureTargetAisleTagLoaded();
  }

  modal.classList.remove('hidden');
  if (window.lucide && typeof window.lucide.createIcons === 'function') {
    window.lucide.createIcons();
  }

  const hintEl = document.getElementById('cameraScannerTargetHint');
  const bottomHintEl = document.getElementById('cameraScannerBottomHint');
  const tagToolbar = document.getElementById('cameraScannerAisleTagToolbar');
  const tagRef = document.getElementById('cameraScannerArTagReference');
  const tagGhost = document.getElementById('cameraViewfinderTagGhost');
  const progressFill = document.getElementById('cameraMatchProgressFill');
  const hudAisleCard = document.getElementById('hudArAisleTagCard');

  // Ocultar tarjeta del HUD del fondo para que no interfiera visualmente
  if (hudAisleCard) hudAisleCard.classList.add('hidden');
  if (progressFill) progressFill.style.width = '0%';

  if (targetField === 'aisle_tag') {
    const expectedCode = currentTargetAisleTag?.code || 'PASILLO 01';
    if (hintEl) hintEl.innerText = `Tag de Pasillo AR: ${expectedCode}`;
    if (bottomHintEl) bottomHintEl.innerText = 'Centra el dibujo en este marco verde';
    if (tagToolbar) tagToolbar.classList.remove('hidden');
    if (tagRef) {
      tagRef.classList.remove('hidden');
      const refImg = document.getElementById('cameraRefTagImg');
      const refEmoji = document.getElementById('cameraRefTagEmoji');
      const refName = document.getElementById('cameraRefTagName');
      if (refName) refName.innerText = expectedCode;
      const img = currentTargetAisleTag?.image;
      if (img && (img.startsWith('data:') || img.startsWith('http') || img.startsWith('/'))) {
        if (refImg) { refImg.src = img; refImg.classList.remove('hidden'); }
        if (refEmoji) refEmoji.classList.add('hidden');
        if (tagGhost) { tagGhost.src = img; tagGhost.classList.remove('hidden'); }
      } else {
        if (refImg) refImg.classList.add('hidden');
        if (refEmoji) { refEmoji.classList.remove('hidden'); refEmoji.innerText = img || '🏷️'; }
        if (tagGhost) tagGhost.classList.add('hidden');
      }
    }
  } else {
    if (tagGhost) tagGhost.classList.add('hidden');
    if (tagToolbar) tagToolbar.classList.add('hidden');
    if (tagRef) tagRef.classList.add('hidden');
    if (hintEl) {
      hintEl.innerText = targetField === 'location'
        ? 'Apunta la cámara al código de barras o QR de la posición del RACK'
        : 'Apunta la cámara al código SKU o producto';
    }
    if (bottomHintEl) bottomHintEl.innerText = 'Enfoca el código de barras o QR';
  }

  playTacticalSfx('radio');

  try {
    if (typeof Html5Qrcode === 'undefined') {
      throw new Error('Librería Html5Qrcode no disponible');
    }

    if (html5QrScannerInstance) {
      await stopCameraScanner();
    }

    html5QrScannerInstance = new Html5Qrcode('cameraScannerReader');

    const config = {
      fps: 15,
      aspectRatio: 1.0
    };

    await html5QrScannerInstance.start(
      { facingMode: 'environment' },
      config,
      (decodedText, decodedResult) => {
        handleCameraScannedCode(decodedText, currentScannerTargetField);
      },
      (errorMessage) => {
        // Frame sin código detectado
      }
    );

    // Si estamos en modo de escaneo de Tag de Pasillo y hay dibujo/foto, iniciar reconocimiento visual por imagen
    if (targetField === 'aisle_tag' && currentTargetAisleTag?.image && (currentTargetAisleTag.image.startsWith('data:') || currentTargetAisleTag.image.startsWith('http') || currentTargetAisleTag.image.startsWith('/'))) {
      const refImg = new Image();
      refImg.crossOrigin = 'anonymous';
      const onRefReady = () => {
        referenceTagVisualFingerprint = computeImageVisualFingerprint(refImg, 16);
        startVisualImageRecognitionLoop();
      };
      if (refImg.complete && refImg.naturalWidth > 0) {
        onRefReady();
      } else {
        refImg.onload = onRefReady;
      }
      refImg.src = currentTargetAisleTag.image;
    }
  } catch (err) {
    console.warn('Error iniciando cámara del celular:', err);
    if (targetField === 'aisle_tag') {
      const ok = confirm('No se pudo acceder al hardware de cámara (requiere HTTPS o permiso concedido).\n\n¿Deseas validar el Tag de Pasillo manualmente ahora?');
      if (ok) {
        verifyAisleTagMatch(currentTargetAisleTag ? currentTargetAisleTag.code : 'PASILLO 01', true);
      }
    } else {
      alert('No se pudo abrir la cámara (requiere permisos de cámara HTTPS/localhost). Puedes ingresar o escanear el código directamente con el lector láser.');
    }
    stopCameraScanner();
  }
}

async function stopCameraScanner() {
  stopVisualImageRecognitionLoop();
  referenceTagVisualFingerprint = null;

  const modal = document.getElementById('modalCameraScanner');
  if (modal) modal.classList.add('hidden');

  const tagGhost = document.getElementById('cameraViewfinderTagGhost');
  if (tagGhost) tagGhost.classList.add('hidden');

  const progressFill = document.getElementById('cameraMatchProgressFill');
  if (progressFill) progressFill.style.width = '0%';

  const greenOverlay = document.getElementById('arTagGreenHighlightOverlay');
  if (greenOverlay) greenOverlay.classList.add('hidden');
  const liveCard = document.getElementById('arLiveTagDetectedCard');
  if (liveCard) liveCard.classList.add('hidden');
  const liveRack = document.getElementById('arLiveTargetRackBadge');
  if (liveRack) liveRack.classList.add('hidden');

  // Restaurar tarjeta del HUD si corresponde
  const hudAisleCard = document.getElementById('hudArAisleTagCard');
  if (hudAisleCard && currentTargetAisleTag) {
    hudAisleCard.classList.remove('hidden');
  }

  if (html5QrScannerInstance) {
    try {
      if (html5QrScannerInstance.isScanning) {
        await html5QrScannerInstance.stop();
      }
      html5QrScannerInstance.clear();
    } catch (e) {
      console.debug('Error deteniendo escáner:', e);
    }
    html5QrScannerInstance = null;
  }
  isCameraTorchOn = false;
}

/**
 * Proceder al escaneo de la posición del rack tras confirmar visualmente el pasillo en Realidad Aumentada
 */
function proceedToRackScanFromAR() {
  const greenOverlay = document.getElementById('arTagGreenHighlightOverlay');
  if (greenOverlay) greenOverlay.classList.add('hidden');
  stopCameraScanner();
  const locInput = document.getElementById('opScannedLocationInput');
  if (locInput) {
    locInput.focus();
    if (typeof locInput.select === 'function') locInput.select();
  }
}

function toggleCameraFullscreen() {
  const modal = document.getElementById('modalCameraScanner');
  if (!modal) return;
  if (!document.fullscreenElement) {
    if (modal.requestFullscreen) {
      modal.requestFullscreen().catch(() => {});
    } else if (modal.webkitRequestFullscreen) {
      modal.webkitRequestFullscreen();
    }
  } else {
    if (document.exitFullscreen) {
      document.exitFullscreen().catch(() => {});
    }
  }
}

async function toggleCameraScannerTorch() {
  if (!html5QrScannerInstance) return;
  try {
    isCameraTorchOn = !isCameraTorchOn;
    await html5QrScannerInstance.applyVideoConstraints({
      advanced: [{ torch: isCameraTorchOn }]
    });
    const btn = document.getElementById('btnCameraTorch');
    if (btn) {
      btn.className = isCameraTorchOn
        ? 'px-3.5 py-2.5 bg-amber-500 text-slate-950 rounded-xl text-xs font-black border border-amber-300 flex items-center gap-1.5 transition'
        : 'px-3.5 py-2.5 bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-xl text-xs font-bold border border-slate-700 flex items-center gap-1.5 transition';
    }
  } catch (err) {
    console.warn('Linterna no soportada en este dispositivo:', err);
  }
}

function handleCameraScannedCode(code, targetField) {
  if (!code) return;
  const cleanCode = code.trim();

  // Vibración táctil en celulares (haptic feedback)
  if (navigator.vibrate) {
    try { navigator.vibrate([50, 40, 80]); } catch (e) {}
  }

  // Animación del rayo láser del HUD y sonido de escaneo
  triggerScannerLaserBeam();
  playTacticalSfx('scan');

  if (targetField === 'aisle_tag') {
    // 1. Mostrar el overlay verde transparente holográfico en la cámara (pinta de verde y se queda)
    const greenOverlay = document.getElementById('arTagGreenHighlightOverlay');
    const tagCodeText = document.getElementById('arDetectedTagCodeText');
    const centerImg = document.getElementById('arDetectedTagCenterImg');
    const rackTargetText = document.getElementById('arDetectedRackTargetText');
    const liveCard = document.getElementById('arLiveTagDetectedCard');
    const liveImg = document.getElementById('arLiveTagImg');
    const liveEmoji = document.getElementById('arLiveTagEmoji');
    const liveName = document.getElementById('arLiveTagName');
    const liveRack = document.getElementById('arLiveTargetRackBadge');
    const liveRackText = document.getElementById('arLiveTargetLocationText');

    const expectedCode = currentTargetAisleTag ? currentTargetAisleTag.code : 'PASILLO 01';
    const tagImg = currentTargetAisleTag?.image;

    let targetExpected = 'PAS-01-RACK-02-N1';
    if (window.activeWorkOrder && window.activeWorkOrder.lines && typeof window.currentLineIndex === 'number') {
      const line = window.activeWorkOrder.lines[window.currentLineIndex];
      if (line && line.source_location) targetExpected = line.source_location;
    }

    if (tagCodeText) tagCodeText.innerText = expectedCode;
    if (centerImg && tagImg) centerImg.src = tagImg;
    if (rackTargetText) rackTargetText.innerText = targetExpected;
    if (liveRackText) liveRackText.innerText = targetExpected;
    if (liveName) liveName.innerText = expectedCode;

    if (tagImg && (tagImg.startsWith('data:') || tagImg.startsWith('http') || tagImg.startsWith('/'))) {
      if (liveImg) { liveImg.src = tagImg; liveImg.classList.remove('hidden'); }
      if (liveEmoji) liveEmoji.classList.add('hidden');
    } else {
      if (liveImg) liveImg.classList.add('hidden');
      if (liveEmoji) { liveEmoji.classList.remove('hidden'); liveEmoji.innerText = tagImg || '🏷️'; }
    }

    // Iluminación en verde transparente AR sobre el video
    if (greenOverlay) greenOverlay.classList.remove('hidden');
    if (liveCard) liveCard.classList.remove('hidden');
    if (liveRack) liveRack.classList.remove('hidden');

    playTacticalSfx('target_confirmed');
    if (navigator.vibrate) {
      try { navigator.vibrate([80, 40, 120]); } catch (e) {}
    }

    // Efecto verde transparente y validación del pasillo
    verifyAisleTagMatch(cleanCode, true);

    // IMPORTANTE: NO SE CIERRA LA CÁMARA AUTOMÁTICAMENTE PARA QUE EL OPERARIO VEA EL TAG PINTADO DE VERDE ("SE QUEDE").
    // El operario presiona "Continuar a Escaneo de Rack" o apunta directamente a la etiqueta del rack.
    return;
  }

  // Cerrar cámara de inmediato para otros campos
  stopCameraScanner();

  if (targetField === 'location') {
    const locInput = document.getElementById('opScannedLocationInput');
    if (locInput) {
      locInput.value = cleanCode;
      locInput.dispatchEvent(new Event('input', { bubbles: true }));
      locInput.dispatchEvent(new Event('change', { bubbles: true }));
    }

    validateScannedLocationCode(cleanCode);
  } else {
    const targetEl = document.getElementById(targetField);
    if (targetEl) {
      targetEl.value = cleanCode;
      targetEl.dispatchEvent(new Event('change', { bubbles: true }));
    }
  }
}

/**
 * Valida la ubicación escaneada contra la orden activa y aplica feedback Poka-Yoke visual
 */
function validateScannedLocationCode(scannedCode) {
  if (!scannedCode) return;
  const cleanCode = scannedCode.trim().toUpperCase();

  let targetExpected = '';
  if (window.activeWorkOrder && window.activeWorkOrder.lines && typeof window.currentLineIndex === 'number') {
    const line = window.activeWorkOrder.lines[window.currentLineIndex];
    if (line) {
      targetExpected = (line.source_location || '').trim().toUpperCase();
    }
  }

  if (targetExpected && cleanCode === targetExpected) {
    // MATCH CORRECTO (POKA-YOKE VERDE)
    playTacticalSfx('headshot');
    highlightLocationPokaYoke(true, cleanCode);
    showFloatingXpNotification(`🎯 RACK CORRECTO: ${cleanCode} (+50 XP)`, 'success');
  } else if (targetExpected) {
    // RACK INCORRECTO (POKA-YOKE ROJO)
    playTacticalSfx('damage');
    highlightLocationPokaYoke(false, cleanCode, targetExpected);
    showFloatingXpNotification(`⚠️ RACK INCORRECTO: ${cleanCode} (Esperado: ${targetExpected})`, 'error');
  }
}

function highlightLocationPokaYoke(isMatch, scannedCode, expectedCode = '') {
  const targetBadges = [
    document.getElementById('opTargetLocation'),
    document.getElementById('hudRadarTargetLocation'),
    document.getElementById('hudTargetLocationBadge')
  ].filter(Boolean);

  targetBadges.forEach(el => {
    el.classList.remove('poka-yoke-match', 'poka-yoke-error');
    if (isMatch) {
      el.classList.add('poka-yoke-match');
      if (el.id === 'hudRadarTargetLocation') {
        el.innerText = `${scannedCode} [OK]`;
      }
    } else {
      el.classList.add('poka-yoke-error');
      if (el.id === 'hudRadarTargetLocation') {
        el.innerText = `ERR: ${scannedCode}!`;
      }
    }

    setTimeout(() => {
      el.classList.remove('poka-yoke-match', 'poka-yoke-error');
      if (expectedCode && el.id === 'hudRadarTargetLocation') {
        el.innerText = expectedCode;
      }
    }, 3500);
  });
}

// Escuchar cambios manuales en el input de ubicación para disparar poka-yoke también con lector físico
document.addEventListener('DOMContentLoaded', () => {
  const locInput = document.getElementById('opScannedLocationInput');
  if (locInput) {
    locInput.addEventListener('change', (e) => {
      validateScannedLocationCode(e.target.value);
    });
  }
  // Al arrancar, si no hay orden activa, dejar HUD limpio en reposo (sin datos ficticios)
  setTimeout(() => {
    if (typeof activeWorkOrder !== 'undefined' && activeWorkOrder && activeWorkOrder.lines) {
      ensureTargetAisleTagLoaded();
    } else {
      resetTacticalHudToStandby();
    }
  }, 300);
});
