// CONFIGURATION & STATE
// NOTA DE SEGURIDAD: NINGUNA clave vive en el código.
// Se validan en el servidor Supabase vía RPCs:
//   - verify_admin_pin(p_pin text)  → PIN de acceso/visualización (equipo)
//   - verify_master_pin(p_pin text) → CLAVE MAESTRA para cambios/eliminación/reset
// Así ninguna clave queda expuesta en GitHub ni en el navegador (F12).

// Helper genérico: valida un PIN contra una RPC de Supabase, retorna boolean.
async function verifyPinOnServer(rpcName, pin) {
  if (!supabaseClient) return null; // null = sin conexión (para diferenciar de false = incorrecta)
  try {
    const { data, error } = await supabaseClient.rpc(rpcName, { p_pin: pin });
    if (error) {
      console.error(`Error verificando PIN (${rpcName}):`, error);
      return null;
    }
    return data === true;
  } catch (err) {
    console.error(`Error verificando PIN (${rpcName}):`, err);
    return null;
  }
}

// SESIÓN DE CLAVE MAESTRA CON TIMEOUT POR INACTIVIDAD
// Una vez validada correctamente, no se vuelve a pedir mientras el usuario
// esté activo. Si transcurren MASTER_SESSION_IDLE_MS sin actividad (clic,
// tecla, toque), la sesión expira y se pide de nuevo.
const MASTER_SESSION_IDLE_MS = 9 * 60 * 1000; // 9 minutos
let masterSessionAuthorized = false;
let masterSessionLastActivity = 0;

// Registra actividad del usuario para renovar la ventana de inactividad
['click', 'keydown', 'touchstart'].forEach((ev) => {
  document.addEventListener(ev, () => {
    if (masterSessionAuthorized) masterSessionLastActivity = Date.now();
  }, { passive: true });
});

function isMasterSessionValid() {
  if (!masterSessionAuthorized) return false;
  const idle = Date.now() - masterSessionLastActivity;
  if (idle >= MASTER_SESSION_IDLE_MS) {
    masterSessionAuthorized = false;
    return false;
  }
  return true;
}

function invalidateMasterSession() {
  masterSessionAuthorized = false;
  masterSessionLastActivity = 0;
}

// Solicita la clave maestra al servidor para acciones destructivas o de modificación.
// Si la sesión de clave maestra sigue vigente (<9 min sin inactividad desde su última
// validación), NO vuelve a preguntar y devuelve true directamente. Si expiró o no ha
// sido validada, muestra el prompt como antes.
async function requireMasterPin(actionLabel) {
  if (isMasterSessionValid()) {
    masterSessionLastActivity = Date.now();
    return true;
  }

  const label = actionLabel || "esta acción";
  const pin = prompt(`🔒 Doble seguridad requerida\n\nPara ${label} debe ingresar la CLAVE MAESTRA:\n\n(Válida por 9 minutos de actividad continua.)`);
  if (pin === null) return false;

  const result = await verifyPinOnServer('verify_master_pin', pin);
  if (result === null) {
    alert("Sin conexión al servidor. La verificación de la clave requiere conexión activa.");
    return false;
  }
  if (result !== true) {
    alert("Clave maestra incorrecta. La acción fue cancelada.");
    return false;
  }

  // Sesión maestra iniciada
  masterSessionAuthorized = true;
  masterSessionLastActivity = Date.now();
  return true;
}

// Editar datos de un guardia (nombre, apellidos, RUT, etc.) acepta el PIN de
// ADMINISTRADOR (colegas) o la CLAVE MAESTRA (desarrollador). Usa la misma
// ventana de 9 minutos de actividad continua.
let editSessionAuthorized = false;
let editSessionLastActivity = 0;
['click', 'keydown', 'touchstart'].forEach((ev) => {
  document.addEventListener(ev, () => {
    if (editSessionAuthorized) editSessionLastActivity = Date.now();
  }, { passive: true });
});

async function requireEditPin(actionLabel) {
  if (isMasterSessionValid()) {
    masterSessionLastActivity = Date.now();
    return true;
  }
  if (editSessionAuthorized && Date.now() - editSessionLastActivity < MASTER_SESSION_IDLE_MS) {
    editSessionLastActivity = Date.now();
    return true;
  }
  editSessionAuthorized = false;

  const label = actionLabel || "esta acción";
  const pin = prompt(`🔒 Seguridad requerida\n\nPara ${label} ingrese el PIN de ADMINISTRADOR:\n\n(Válido por 9 minutos de actividad continua.)`);
  if (pin === null) return false;

  const okAdmin = await verifyPinOnServer('verify_admin_pin', pin);
  const ok = okAdmin === true ? true : await verifyPinOnServer('verify_master_pin', pin);
  if (ok === null && okAdmin === null) {
    alert("Sin conexión al servidor. La verificación de la clave requiere conexión activa.");
    return false;
  }
  if (ok !== true) {
    alert("PIN incorrecto. Los cambios no fueron guardados.");
    return false;
  }

  editSessionAuthorized = true;
  editSessionLastActivity = Date.now();
  return true;
}

let state = {
  guards: [], // Array of objects: { id, orderNum, nombres, apellidos, rut, empresa, time, status, pcAssigned }
  computers: {
    1: { status: "Disponible", guardId: null },
    2: { status: "Disponible", guardId: null },
    3: { status: "Disponible", guardId: null },
    4: { status: "Disponible", guardId: null }
  },
  allGuards: [], // Master historical record of all registered guards
  isAdminAuthenticated: false
};

// ==========================================
// CONFIGURACIÓN DE SUPABASE
// Reemplaza estos valores con las credenciales de tu proyecto de Supabase
// ==========================================
const SUPABASE_URL = "https://ixsylxfjuljzjnqkomyw.supabase.co";
const SUPABASE_ANON_KEY = "sb_publishable_cdpre--X_RNNmk-7f-6J4w_ueSpJp2c";

let supabaseClient = null;
if (typeof supabase !== 'undefined' && SUPABASE_URL !== "YOUR_SUPABASE_URL") {
  supabaseClient = supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
}

// HELPER: normalize name/text fields to UPPERCASE (Chilean names, keeps accents)
function toUpperText(str) {
  if (str === null || str === undefined) return "";
  return String(str).trim().toLocaleUpperCase("es-CL");
}

//// HELPER FOR LOCAL DATE STRING YYYY-MM-DD
function getLocalDateString() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// FORMAT DATE TO SUPABASE INT ID (YYYYMMDD)
function getSupabaseId(dateStr) {
  return parseInt(dateStr.replace(/-/g, ''), 10);
}

// GET DATE OF REGISTRATION FOR A GUARD (EXTRACT FROM ID IF NOT SPECIFIED)
function getGuardDate(guard) {
  if (guard.date) return guard.date;
  
  if (guard.id && guard.id.startsWith('g_')) {
    const ts = parseInt(guard.id.replace('g_', ''), 10);
    if (!isNaN(ts)) {
      const d = new Date(ts);
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    }
  }
  return selectedDate;
}

// CHILEAN GRADE SCALING (1.0 to 7.0, 60% requirement)
function calculateChileanGrade(percent) {
  if (isNaN(percent) || percent === null) return "N/A";
  const roundedP = Math.round(percent);
  let grade;
  if (roundedP < 60) {
    grade = 1.0 + (roundedP / 60) * 3.0;
  } else {
    grade = 4.0 + ((roundedP - 60) / 40) * 3.0;
  }
  // Ensure the grade is at least 1.0 and at most 7.0
  grade = Math.max(1.0, Math.min(7.0, grade));
  return grade.toFixed(1).replace('.', ',');
}

// UPSERT GUARD TO CONSOLIDATED LIST
function upsertToAllGuards(guard) {
  if (!state.allGuards) state.allGuards = [];
  const index = state.allGuards.findIndex(g => g.id === guard.id);
  
  // Clone to avoid mutation side effects
  const guardCopy = JSON.parse(JSON.stringify(guard));
  
  if (index !== -1) {
    state.allGuards[index] = { ...state.allGuards[index], ...guardCopy };
  } else {
    state.allGuards.push(guardCopy);
  }
}

let selectedDate = getLocalDateString();

// LOAD FROM LOCAL STORAGE & SUPABASE ON START
async function loadState() {
  const today = getLocalDateString();
  const lastStoredDate = localStorage.getItem("os10_last_date");
  
  // Automatical reset/initialization for new day
  if (lastStoredDate && lastStoredDate !== today) {
    localStorage.setItem(`os10_guards_${today}`, JSON.stringify([]));
    localStorage.setItem(`os10_computers_${today}`, JSON.stringify({
      1: { status: "Disponible", guardId: null },
      2: { status: "Disponible", guardId: null },
      3: { status: "Disponible", guardId: null },
      4: { status: "Disponible", guardId: null }
    }));
    localStorage.setItem("os10_last_date", today);
    selectedDate = today;
  } else if (!lastStoredDate) {
    localStorage.setItem("os10_last_date", today);
  }

  // Set the admin date picker value if it exists
  const datePicker = document.getElementById("admin-date-picker");
  if (datePicker && !datePicker.value) {
    datePicker.value = selectedDate;
  }

  let savedGuards = localStorage.getItem(`os10_guards_${selectedDate}`);
  let savedPcs = localStorage.getItem(`os10_computers_${selectedDate}`);
  const savedAuth = sessionStorage.getItem("os10_admin_auth");
  const savedAllGuards = localStorage.getItem("os10_all_guards");

  // Load consolidated list
  if (savedAllGuards) {
    state.allGuards = JSON.parse(savedAllGuards);
  } else {
    state.allGuards = [];
  }

  // Fallback to legacy LocalStorage keys (without suffix) for backward compatibility
  if (!savedGuards && selectedDate === today) {
    savedGuards = localStorage.getItem("os10_guards");
    if (savedGuards) {
      localStorage.setItem(`os10_guards_${selectedDate}`, savedGuards);
    }
  }
  if (!savedPcs && selectedDate === today) {
    savedPcs = localStorage.getItem("os10_computers");
    if (savedPcs) {
      localStorage.setItem(`os10_computers_${selectedDate}`, savedPcs);
    }
  }

  if (savedGuards) {
    state.guards = JSON.parse(savedGuards);
  } else {
    state.guards = [];
  }

  // computers SIEMPRE derivado de los guardias (ignoramos savedPcs para que
  // no arrastre PCs "Ocupado" fantasma de una sesión anterior).
  state.computers = deriveComputers(state.guards);

  if (savedAuth === "true") {
    state.isAdminAuthenticated = true;
  } else {
    state.isAdminAuthenticated = false;
  }

  // Hide reset button if looking at a past day
  const btnResetQueue = document.getElementById("btn-reset-queue");
  if (btnResetQueue) {
    if (selectedDate !== today) {
      btnResetQueue.style.display = "none";
    } else {
      btnResetQueue.style.display = "inline-flex";
    }
  }

  // Cargar datos desde Supabase si el cliente está configurado
  if (supabaseClient) {
    try {
      // Cargar lista consolidada histórica (id = 99999999)
      const { data: allData, error: allErr } = await supabaseClient
        .from('os10_sync')
        .select('state')
        .eq('id', 99999999)
        .single();
      if (!allErr && allData && allData.state && allData.state.allGuards) {
        state.allGuards = allData.state.allGuards;
        localStorage.setItem("os10_all_guards", JSON.stringify(state.allGuards));
      }

      let { data, error } = await supabaseClient
        .from('os10_sync')
        .select('state')
        .eq('id', getSupabaseId(selectedDate))
        .single();

      // NOTA: se eliminó el fallback a la fila legacy id=1.
      // Antes, cuando no había datos para hoy, se copiaba la fila id=1 como
      // estado del día actual — eso arrastraba guardias antiguos y hacía que
      // la RPC next_ticket_number viera orderNums fantasma. Ya no se necesita:
      // si no hay datos para hoy, simplemente arrancamos con estado vacío.

      if (!error && data && data.state) {
        const remoteGuards  = data.state.guards  || [];
        const remoteDeleted = data.state.deleted || [];
        if (remoteDeleted.length) addLocalTombstones(remoteDeleted);

        // Filtrar borrados + ordenar; computers SIEMPRE derivado de guards.
        const merged = mergeGuardLists([], remoteGuards, remoteDeleted);
        state.guards = merged.guards;
        state.computers = deriveComputers(merged.guards);

        localStorage.setItem(`os10_guards_${selectedDate}`, JSON.stringify(state.guards));
        localStorage.setItem(`os10_computers_${selectedDate}`, JSON.stringify(state.computers));

        renderAll();
      }
    } catch (err) {
      console.log("Error de conexión inicial con Supabase:", err);
    }
  }
}

// SAVE TO LOCAL STORAGE & SUPABASE
// Marca un guardia como eliminado en este dispositivo para que el merge
// contra el estado remoto NO lo reviva. Debe llamarse antes de saveState().
function markGuardDeleted(guardId) {
  if (!guardId) return;
  try {
    const key = `os10_deleted_${selectedDate}`;
    const prev = JSON.parse(localStorage.getItem(key) || '[]');
    if (!prev.includes(guardId)) prev.push(guardId);
    localStorage.setItem(key, JSON.stringify(prev));
  } catch (_) {}
}

// Devuelve los IDs borrados registrados en este dispositivo (tombstones).
function getLocalTombstones() {
  try { return JSON.parse(localStorage.getItem(`os10_deleted_${selectedDate}`) || '[]'); }
  catch (_) { return []; }
}

// Añade IDs a los tombstones locales (idempotente).
function addLocalTombstones(ids) {
  if (!ids || !ids.length) return;
  const set = new Set(getLocalTombstones());
  ids.forEach(id => set.add(id));
  localStorage.setItem(`os10_deleted_${selectedDate}`, JSON.stringify([...set]));
}

// ============================================================================
// FUENTE ÚNICA DE VERDAD DE LOS COMPUTADORES
// Un PC está "Ocupado" SÓLO si existe un guardia con status "En Examen" y
// pcAssigned == ese PC. El estado de los 4 PCs se DERIVA siempre de los
// guardias; nunca se guarda como dato independiente que pueda quedar
// desincronizado entre celulares (esa era la causa de los PCs fantasma).
// ============================================================================
function deriveComputers(guards) {
  const comps = {
    1: { status: "Disponible", guardId: null },
    2: { status: "Disponible", guardId: null },
    3: { status: "Disponible", guardId: null },
    4: { status: "Disponible", guardId: null }
  };
  for (const g of (guards || [])) {
    if (g && g.status === "En Examen" && g.pcAssigned) {
      const pc = String(g.pcAssigned);
      if (comps[pc]) comps[pc] = { status: "Ocupado", guardId: g.id };
    }
  }
  return comps;
}

// Marca de tiempo para un cambio sobre un guardia: SIEMPRE mayor que la que
// ya tenía. Si el registro se creó en un celular con el reloj adelantado, su
// updatedAt queda "en el futuro" y un cambio hecho con Date.now() perdería la
// fusión (pickNewerGuard) contra la copia vieja del servidor: p. ej. al asignar
// PC el guardia volvía a "En Espera" y el computador seguía "Disponible".
function nextUpdatedAt(guard) {
  return Math.max(Date.now(), (Number(guard && guard.updatedAt) || 0) + 1);
}

// Rango del estado en el ciclo del examen (mayor = más avanzado).
function guardStatusRank(s) {
  if (s === "Finalizado") return 3;
  if (s === "En Examen") return 2;
  return 1; // En Espera u otros
}

// Entre dos copias del MISMO guardia decide cuál prevalece:
//   1) la de updatedAt mayor;
//   2) si empatan o faltan, la de estado más avanzado.
// Así un examen ya FINALIZADO nunca es revivido por una copia vieja que aún
// lo tenía "En Examen" (el bug del guardia fantasma en el PC).
function pickNewerGuard(a, b) {
  const ta = Number(a.updatedAt) || 0;
  const tb = Number(b.updatedAt) || 0;
  if (ta !== tb) return ta > tb ? a : b;
  return guardStatusRank(a.status) >= guardStatusRank(b.status) ? a : b;
}

// Fusiona dos listas de guardias por id (gana pickNewerGuard) y descarta los
// que estén en la lista combinada de borrados (tombstones locales + remotos).
// Devuelve { guards, deleted }.
function mergeGuardLists(listA, listB, extraDeleted) {
  const byId = new Map();
  for (const g of (listA || [])) if (g && g.id) byId.set(g.id, g);
  for (const g of (listB || [])) {
    if (!g || !g.id) continue;
    const prev = byId.get(g.id);
    byId.set(g.id, prev ? pickNewerGuard(prev, g) : g);
  }
  const deletedSet = new Set([...getLocalTombstones(), ...(extraDeleted || [])]);
  for (const id of deletedSet) byId.delete(id);
  return {
    guards: dedupeByRut(Array.from(byId.values())),
    deleted: [...deletedSet]
  };
}

// Entre dos registros del MISMO RUT (duplicado) decide cuál conservar, de forma
// DETERMINISTA para que todos los dispositivos colapsen al mismo:
//   1) el de estado más avanzado (Finalizado > En Examen > En Espera);
//   2) si empatan, el del número de ticket MENOR (el primero que sacó);
//   3) desempate final por id (estable).
function dedupePick(a, b) {
  const ra = guardStatusRank(a.status), rb = guardStatusRank(b.status);
  if (ra !== rb) return ra > rb ? a : b;
  const na = parseInt(a.orderNum, 10); const nb = parseInt(b.orderNum, 10);
  const oa = isNaN(na) ? Infinity : na;
  const ob = isNaN(nb) ? Infinity : nb;
  if (oa !== ob) return oa < ob ? a : b;
  return String(a.id) <= String(b.id) ? a : b;
}

// Colapsa duplicados del MISMO RUT en la MISMA fecha a UN solo registro.
// La clave incluye la fecha para que una persona que rinde en días distintos
// NO se colapse (importante para la base consolidada histórica).
// Red de seguridad contra el doble-registro por reintento con mala señal.
function dedupeByRut(guards) {
  const byKey = new Map();
  const sinRut = [];
  for (const g of (guards || [])) {
    if (!g) continue;
    const rut = cleanRut(g.rut || "");
    if (!rut) { sinRut.push(g); continue; }
    const key = `${rut}|${getGuardDate(g) || ''}`;
    const prev = byKey.get(key);
    byKey.set(key, prev ? dedupePick(prev, g) : g);
  }
  return [...byKey.values(), ...sinRut].sort((a, b) =>
    String(a.orderNum || 'zzz').localeCompare(String(b.orderNum || 'zzz')));
}

async function saveState() {
  // computers SIEMPRE derivado de guards (nunca dato independiente)
  state.computers = deriveComputers(state.guards);
  localStorage.setItem(`os10_guards_${selectedDate}`, JSON.stringify(state.guards));
  localStorage.setItem(`os10_computers_${selectedDate}`, JSON.stringify(state.computers));
  localStorage.setItem("os10_all_guards", JSON.stringify(state.allGuards || []));

  // Sin Supabase: guardó local pero NO en el servidor → escritura NO confirmada.
  if (!supabaseClient) return false;

  try {
    const sid = getSupabaseId(selectedDate);

    // 1) Leer el estado MÁS RECIENTE del servidor para FUSIONAR (no pisar).
    const { data: remote } = await supabaseClient
      .from('os10_sync')
      .select('state')
      .eq('id', sid)
      .maybeSingle();

    const remoteGuards  = (remote && remote.state && remote.state.guards)  || [];
    const remoteDeleted = (remote && remote.state && remote.state.deleted) || [];

    // 2) Fusión por guardia: gana updatedAt mayor / estado más avanzado.
    //    Los borrados (locales + remotos) se descartan.
    const merged = mergeGuardLists(remoteGuards, state.guards, remoteDeleted);

    // 3) Reflejar el resultado en memoria/local. computers derivado.
    state.guards = merged.guards;
    state.computers = deriveComputers(merged.guards);
    localStorage.setItem(`os10_guards_${selectedDate}`, JSON.stringify(merged.guards));
    localStorage.setItem(`os10_computers_${selectedDate}`, JSON.stringify(state.computers));

    // 4) Subir estado fusionado. Se guarda la lista de borrados para que la
    //    eliminación se propague a todos los dispositivos.
    const { error } = await supabaseClient
      .from('os10_sync')
      .upsert({ id: sid, state: {
        guards: merged.guards,
        computers: state.computers,
        deleted: merged.deleted
      }});
    // Si el upsert principal falla, la escritura NO quedó confirmada en el
    // servidor. Lanzamos para que el llamador lo sepa (no entregar ticket).
    if (error) {
      console.log("Error al guardar en Supabase:", error);
      throw error;
    }

    // 5) Lista consolidada histórica (id = 99999999) — merge por id.
    const { data: remoteAll } = await supabaseClient
      .from('os10_sync')
      .select('state')
      .eq('id', 99999999)
      .maybeSingle();
    const remoteAllArr = (remoteAll && remoteAll.state && remoteAll.state.allGuards) || [];
    const allMerged = mergeGuardLists(remoteAllArr, state.allGuards || [], []);
    state.allGuards = allMerged.guards;
    localStorage.setItem("os10_all_guards", JSON.stringify(state.allGuards));

    const { error: errorAll } = await supabaseClient
      .from('os10_sync')
      .upsert({ id: 99999999, state: { allGuards: state.allGuards } });
    // La lista consolidada es secundaria: si falla NO invalida el ticket,
    // porque el guardia del día ya se confirmó en el upsert principal (paso 4).
    if (errorAll) console.log("Error al guardar lista consolidada en Supabase:", errorAll);

    // Escritura principal confirmada por el servidor.
    return true;
  } catch (err) {
    console.log("Error al guardar en Supabase:", err);
    // Escritura NO confirmada → el llamador no debe entregar ticket.
    return false;
  }
}

// SINCRONIZACIÓN EN TIEMPO REAL DESDE SUPABASE
// Margen para cambios locales aún NO confirmados por el servidor. Un guardia
// que solo existe localmente y es más antiguo que esto se considera BORRADO
// en el servidor y se descarta (así una eliminación hecha en otro dispositivo
// siempre se propaga, aunque la lista de borrados se hubiera perdido).
const RESYNC_GRACE_MS = 15000;

function applyRemoteState(newState) {
  if (!newState) return;

  const incomingGuards  = newState.guards  || [];
  const incomingDeleted = newState.deleted || [];
  if (incomingDeleted.length) addLocalTombstones(incomingDeleted);

  const incomingById = new Map();
  for (const g of incomingGuards) if (g && g.id) incomingById.set(g.id, g);

  const tombstones = new Set([...getLocalTombstones(), ...incomingDeleted]);
  const now = Date.now();
  const result = [];
  const seen = new Set();

  // 1) Recorrer los guardias LOCALES.
  for (const local of state.guards) {
    if (!local || !local.id) continue;
    if (tombstones.has(local.id)) continue;           // borrado explícito → fuera
    seen.add(local.id);
    const remote = incomingById.get(local.id);
    if (remote) {
      result.push(pickNewerGuard(local, remote));     // en ambos → gana el más nuevo
    } else {
      // Solo local: se conserva únicamente si es un cambio MUY reciente que el
      // servidor quizá aún no refleja. Si es antiguo → fue borrado en el
      // servidor y se descarta (confiar en el servidor).
      const age = now - (Number(local.updatedAt) || 0);
      if (age < RESYNC_GRACE_MS) result.push(local);
    }
  }

  // 2) Guardias que están en el servidor y no en local → agregarlos.
  for (const remote of incomingGuards) {
    if (!remote || !remote.id || seen.has(remote.id)) continue;
    if (tombstones.has(remote.id)) continue;
    result.push(remote);
  }

  // 3) Colapsar duplicados por RUT (red de seguridad contra doble-registro).
  const deduped = dedupeByRut(result);

  const mergedComputers = deriveComputers(deduped);
  const newGuardsJson = JSON.stringify(deduped);
  const newComputersJson = JSON.stringify(mergedComputers);
  if (newGuardsJson === JSON.stringify(state.guards) &&
      newComputersJson === JSON.stringify(state.computers)) {
    return;
  }

  state.guards = deduped;
  state.computers = mergedComputers;
  localStorage.setItem(`os10_guards_${selectedDate}`, newGuardsJson);
  localStorage.setItem(`os10_computers_${selectedDate}`, newComputersJson);
  renderAll();
}

async function pollRemoteState() {
  if (!supabaseClient) return;
  try {
    const { data, error } = await supabaseClient
      .from('os10_sync')
      .select('state')
      .eq('id', getSupabaseId(selectedDate))
      .single();
    if (!error && data && data.state) {
      applyRemoteState(data.state);
    }
  } catch (err) {
    console.log("Error en polling:", err);
  }
}

function initSupabaseSync() {
  if (!supabaseClient) return;

  supabaseClient
    .channel('os10-realtime-changes')
    .on('postgres_changes', { event: '*', schema: 'public', table: 'os10_sync' }, payload => {
      if (payload.new && payload.new.id === getSupabaseId(selectedDate) && payload.new.state) {
        applyRemoteState(payload.new.state);
      }
    })
    .subscribe((status) => {
      console.log('Supabase realtime status:', status);
    });

  // Respaldo por polling: garantiza sincronización aunque el WebSocket falle
  // (redes móviles, wifi restrictiva, proxies, etc.)
  setInterval(pollRemoteState, 5000);

  // RE-SINCRONIZACIÓN INSTANTÁNEA al volver a la app.
  // Los navegadores de celular CONGELAN los temporizadores y cortan el
  // WebSocket cuando la app pasa a segundo plano o se bloquea la pantalla.
  // Por eso, al reabrir, hay que jalar el estado más reciente de inmediato
  // (si no, se ven datos viejos —"fantasmas"— hasta que refrescas a mano).
  const resyncNow = () => {
    if (document.visibilityState === "hidden") return;
    pollRemoteState();
  };
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") resyncNow();
  });
  window.addEventListener("focus", resyncNow);
  window.addEventListener("online", resyncNow);
  window.addEventListener("pageshow", resyncNow); // volver con el botón atrás / bfcache
}

// DOM ELEMENTS (Check if they exist before using them)
const tabButtons = document.querySelectorAll(".tab-btn");
const tabContents = document.querySelectorAll(".tab-content");
const registroForm = document.getElementById("registro-form");
const rutInput = document.getElementById("rut");
const nombresInput = document.getElementById("nombres");
const apellidosInput = document.getElementById("apellidos");
const empresaSelect = document.getElementById("empresa-select");
const empresaOtroGroup = document.getElementById("empresa-otro-group");
const empresaOtroInput = document.getElementById("empresa-otro");
const telefonoInput = document.getElementById("telefono");

const successOverlay = document.getElementById("success-overlay");
const closeSuccessBtn = document.getElementById("close-success-btn");
const ticketNumber = document.getElementById("ticket-number");
const ticketName = document.getElementById("ticket-name");
const ticketTime = document.getElementById("ticket-time");

const publicQueueTbody = document.getElementById("public-queue-tbody");
const adminQueueTbody = document.getElementById("admin-queue-tbody");
const listCounter = document.getElementById("list-counter");

// Stats elements
const statEsperando = document.getElementById("stat-esperando");
const statRindio = document.getElementById("stat-rindió");
const statTotal = document.getElementById("stat-total");

// Admin elements
const adminAuth = document.getElementById("admin-auth");
const adminDashboard = document.getElementById("admin-dashboard");
const adminLoginForm = document.getElementById("admin-login-form");
const adminPinInput = document.getElementById("admin-pin");
const pinError = document.getElementById("pin-error");
const btnLogout = document.getElementById("btn-logout");
const btnExportCsv = document.getElementById("btn-export-csv");
const btnModificarDia = document.getElementById("btn-modificar-dia");
const btnExportConsolidated = document.getElementById("btn-export-consolidated");
const btnResetQueue = document.getElementById("btn-reset-queue");

// Assignment modal elements
const assignModal = document.getElementById("assign-modal");
const assignGuardName = document.getElementById("assign-guard-name");
const btnCancelAssign = document.getElementById("btn-cancel-assign");
const assignmentButtons = document.querySelectorAll(".btn-assignment");

let activeGuardForAssignment = null;

// INITIALIZE APP
document.addEventListener("DOMContentLoaded", () => {
  loadState(); // Carga en segundo plano sin bloquear la página
  initTabs();
  initRutFormatter();
  initFormValidation();
  initAdminAuth(); // Registra el formulario de PIN inmediatamente
  initSupabaseSync(); // Iniciar sincronización de datos en la nube
  
  // Real-time synchronization fallback (local tabs)
  window.addEventListener("storage", (e) => {
    if (e.key === `os10_guards_${selectedDate}` || e.key === `os10_computers_${selectedDate}`) {
      loadState();
    }
  });

  // Admin date picker event listener
  const datePicker = document.getElementById("admin-date-picker");
  if (datePicker) {
    datePicker.value = selectedDate;
    datePicker.addEventListener("change", (e) => {
      selectedDate = e.target.value;
      loadState();
      renderAll();
    });
  }

  renderAll();
});

// TAB SYSTEM (for index.html tabs)
function initTabs() {
  if (tabButtons.length === 0) return;
  tabButtons.forEach(btn => {
    btn.addEventListener("click", () => {
      const tabId = btn.getAttribute("data-tab");
      
      tabButtons.forEach(b => b.classList.remove("active"));
      btn.classList.add("active");
      
      tabContents.forEach(c => c.classList.remove("active"));
      const targetContent = document.getElementById(`tab-${tabId}`);
      if (targetContent) {
        targetContent.classList.add("active");
      }
    });
  });
}

// CHILEAN RUT FORMATTER & VALIDATOR
function cleanRut(rut) {
  return typeof rut === 'string' 
    ? rut.replace(/[^0-9kK]/g, '').toUpperCase() 
    : '';
}

function validateChileanRut(rut) {
  const clean = cleanRut(rut);
  if (clean.length < 2) return false;
  
  const body = clean.slice(0, -1);
  const dv = clean.slice(-1);
  
  let sum = 0;
  let multiplier = 2;
  
  for (let i = body.length - 1; i >= 0; i--) {
    sum += parseInt(body[i]) * multiplier;
    multiplier = multiplier === 7 ? 2 : multiplier + 1;
  }
  
  const expectedDvVal = 11 - (sum % 11);
  let expectedDv = '';
  if (expectedDvVal === 11) expectedDv = '0';
  else if (expectedDvVal === 10) expectedDv = 'K';
  else expectedDv = expectedDvVal.toString();
  
  return dv === expectedDv;
}

// Formatea el RUT SIN puntos, solo con guion antes del dígito verificador.
// Ej: "12345678K" → "12345678-K"
function formatRut(rut) {
  const clean = cleanRut(rut);
  if (clean.length === 0) return '';
  if (clean.length === 1) return clean;

  const body = clean.slice(0, -1);
  const dv = clean.slice(-1);
  return body + '-' + dv;
}

function initRutFormatter() {
  if (!rutInput) return;
  rutInput.addEventListener("input", (e) => {
    const rawVal = e.target.value;
    const formatted = formatRut(rawVal);
    e.target.value = formatted;
    
    const errorMsg = document.getElementById("rut-error");
    const successMsg = document.getElementById("rut-success");
    
    if (rawVal.trim() === "") {
      rutInput.classList.remove("invalid", "valid");
      if (errorMsg) errorMsg.style.display = "none";
      if (successMsg) successMsg.style.display = "none";
    } else if (validateChileanRut(formatted)) {
      rutInput.classList.remove("invalid");
      rutInput.classList.add("valid");
      if (errorMsg) errorMsg.style.display = "none";
      if (successMsg) successMsg.style.display = "block";
    } else {
      rutInput.classList.remove("valid");
      rutInput.classList.add("invalid");
      if (errorMsg) errorMsg.style.display = "block";
      if (successMsg) successMsg.style.display = "none";
    }
  });
}

// Cuenta las palabras de un campo de nombre/apellido
function countWords(text) {
  return (text || "").trim().split(/\s+/).filter(Boolean).length;
}

// Muestra/oculta el aviso de "solo un nombre/apellido"
function updateTwoWordsWarning(input) {
  const warn = document.getElementById(`${input.id}-warn`);
  const single = countWords(input.value) === 1;
  input.classList.toggle("warn", single);
  if (warn) warn.style.display = single ? "block" : "none";
  return single;
}

// Ventana emergente para confirmar nombre con una sola palabra.
// Devuelve una promesa: true = continuar, false = corregir.
function askNameCheck(unNombre, unApellido, fullName) {
  const overlay = document.getElementById("name-check-overlay");
  if (!overlay) return Promise.resolve(true);
  const msg = document.getElementById("name-check-msg");
  const preview = document.getElementById("name-check-preview");
  const okBtn = document.getElementById("name-check-ok");
  const fixBtn = document.getElementById("name-check-fix");
  let texto;
  if (unNombre && unApellido) texto = "Usted ingresó un solo nombre y un solo apellido.";
  else if (unNombre) texto = "Usted ingresó un solo nombre.";
  else texto = "Usted ingresó un solo apellido.";
  if (msg) msg.innerText = texto;
  if (preview) preview.innerText = fullName;
  overlay.classList.remove("hidden");
  return new Promise(resolve => {
    const close = (val) => {
      overlay.classList.add("hidden");
      okBtn.removeEventListener("click", onOk);
      fixBtn.removeEventListener("click", onFix);
      resolve(val);
    };
    const onOk = () => close(true);
    const onFix = () => close(false);
    okBtn.addEventListener("click", onOk);
    fixBtn.addEventListener("click", onFix);
  });
}

function initFormValidation() {
  if (nombresInput && apellidosInput) {
    [nombresInput, apellidosInput].forEach(input => {
      input.addEventListener("input", () => {
        if (input.value.trim() !== "") {
          input.classList.remove("invalid");
          input.classList.add("valid");
        } else {
          input.classList.remove("valid");
        }
        // Mientras escribe, si ya tenía el aviso, actualizarlo
        if (input.classList.contains("warn")) updateTwoWordsWarning(input);
      });
      // Al salir del campo, avisar si puso una sola palabra
      input.addEventListener("blur", () => updateTwoWordsWarning(input));
    });
  }

  // Event listener for training company select
  if (empresaSelect && empresaOtroGroup && empresaOtroInput) {
    empresaSelect.addEventListener("change", (e) => {
      if (e.target.value === "") {
        empresaSelect.classList.remove("valid");
        empresaSelect.classList.add("invalid");
      } else {
        empresaSelect.classList.remove("invalid");
        empresaSelect.classList.add("valid");
      }

      if (e.target.value === "Otro") {
        empresaOtroGroup.classList.remove("hidden");
        empresaOtroInput.setAttribute("required", "true");
        empresaOtroInput.focus();
      } else {
        empresaOtroGroup.classList.add("hidden");
        empresaOtroInput.removeAttribute("required");
        empresaOtroInput.value = "";
        empresaOtroInput.classList.remove("invalid", "valid");
      }
    });

    empresaOtroInput.addEventListener("input", () => {
      if (empresaOtroInput.value.trim() !== "") {
        empresaOtroInput.classList.remove("invalid");
        empresaOtroInput.classList.add("valid");
      } else {
        empresaOtroInput.classList.remove("valid");
      }
    });
  }

  // Event listener and validation for phone numbers
  if (telefonoInput) {
    telefonoInput.addEventListener("input", () => {
      // Force digit-only input
      const cleaned = telefonoInput.value.replace(/[^0-9]/g, '');
      telefonoInput.value = cleaned;
      
      const errorMsg = document.getElementById("telefono-error");
      if (cleaned.length === 9) {
        telefonoInput.classList.remove("invalid");
        telefonoInput.classList.add("valid");
        if (errorMsg) errorMsg.style.display = "none";
      } else {
        telefonoInput.classList.remove("valid");
        if (cleaned.length > 0) {
          telefonoInput.classList.add("invalid");
          if (errorMsg) errorMsg.style.display = "block";
        } else {
          telefonoInput.classList.remove("invalid");
          if (errorMsg) errorMsg.style.display = "none";
        }
      }
    });
  }
}

// ==========================================
// ASIGNACIÓN ATÓMICA DE TICKET (SERVER-SIDE)
// La RPC `next_ticket_number(p_date date DEFAULT NULL)` de PostgreSQL
// calcula MEX (menor número faltante) del blob del día + reservas vivas,
// bajo advisory lock. El row-lock serializa a los clientes concurrentes:
// es imposible que dos registros del mismo día reciban el mismo número,
// y cada día empieza en 1 automáticamente.
// ==========================================
async function requestNextTicketNumber() {
  if (!supabaseClient) {
    // Sin Supabase (offline / SDK no cargado): fallback local determinista.
    return (state.guards.length || 0) + 1;
  }
  const { data, error } = await supabaseClient.rpc('next_ticket_number');
  if (error) {
    console.error('Error en next_ticket_number RPC:', error);
    throw error;
  }
  return typeof data === 'number' ? data : parseInt(data, 10);
}

// OVERLAY: tres estados → CARGANDO (spinner), ÉXITO (ticket), ERROR (rojo).
// El ticket SOLO se ve en ÉXITO; mientras se confirma el número, spinner.
function setOverlayLoading() {
  const title    = document.getElementById("overlay-title");
  const subtitle = document.getElementById("overlay-subtitle");
  const ticket   = document.getElementById("overlay-ticket");
  const loader   = document.getElementById("overlay-loader");
  const hint     = document.getElementById("overlay-hint");
  const iconWrap = document.getElementById("overlay-icon-wrap");
  const card     = document.querySelector("#success-overlay .card");

  if (card)     { card.classList.remove("card-error", "card-warning"); card.classList.add("card-success"); }
  if (iconWrap) { iconWrap.style.display = "none"; iconWrap.classList.remove("icon-warn"); }  // sin check verde todavía
  if (title)    { title.innerText = "Registrando…"; title.style.color = ""; title.style.fontWeight = ""; title.style.textTransform = ""; }
  if (subtitle) subtitle.innerText = "Estamos confirmando su ingreso.";
  if (ticket)   ticket.style.display = "none";     // ticket oculto mientras carga
  if (loader)   loader.style.display = "flex";     // mostrar spinner
  if (hint)     hint.style.display = "none";
}

// Marca SVG del check verde (para restaurarla tras un estado de advertencia).
const OVERLAY_CHECK_SVG = '<svg class="success-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3"><polyline points="20 6 9 17 4 12"></polyline></svg>';

function setOverlaySuccess() {
  const title    = document.getElementById("overlay-title");
  const subtitle = document.getElementById("overlay-subtitle");
  const ticket   = document.getElementById("overlay-ticket");
  const loader   = document.getElementById("overlay-loader");
  const hint     = document.getElementById("overlay-hint");
  const iconWrap = document.getElementById("overlay-icon-wrap");
  const card     = document.querySelector("#success-overlay .card");

  if (card)     { card.classList.remove("card-error", "card-warning"); card.classList.add("card-success"); }
  if (loader)   loader.style.display = "none";      // ocultar spinner
  if (iconWrap) { iconWrap.style.display = ""; iconWrap.classList.remove("icon-warn"); iconWrap.innerHTML = OVERLAY_CHECK_SVG; }
  if (title)    { title.innerText = "¡Ingreso Exitoso!"; title.style.color = ""; title.style.fontWeight = ""; title.style.textTransform = ""; }
  if (subtitle) subtitle.innerText = "Ha sido registrado en la base de datos de llegada.";
  if (ticket)   ticket.style.display = "";
  if (hint)     hint.style.display = "";
}

// ADVERTENCIA: el RUT ya estaba registrado hoy. Ícono ⚠️, título en mayúsculas
// y negrita, PERO igual muestra el ticket con el número que ya tiene.
function setOverlayAlreadyRegistered() {
  const title    = document.getElementById("overlay-title");
  const subtitle = document.getElementById("overlay-subtitle");
  const ticket   = document.getElementById("overlay-ticket");
  const loader   = document.getElementById("overlay-loader");
  const hint     = document.getElementById("overlay-hint");
  const iconWrap = document.getElementById("overlay-icon-wrap");
  const card     = document.querySelector("#success-overlay .card");

  if (card)     { card.classList.remove("card-success", "card-error"); card.classList.add("card-warning"); }
  if (loader)   loader.style.display = "none";
  if (iconWrap) {
    iconWrap.style.display = "";
    iconWrap.classList.add("icon-warn");
    iconWrap.innerHTML = '<span style="font-size:2.6rem;line-height:1;">⚠️</span>';
  }
  if (title) {
    title.innerText = "USTED YA ESTABA REGISTRADO — NO PUEDE VOLVER A INGRESAR";
    title.style.color = "#B45309";
    title.style.fontWeight = "800";
    title.style.textTransform = "uppercase";
  }
  if (subtitle) subtitle.innerText = "Este es el número de fila que ya tiene asignado:";
  if (ticket)   ticket.style.display = "";   // muestra su ticket y número
  if (hint)     hint.style.display = "none";
}

function setOverlayError(message) {
  const title    = document.getElementById("overlay-title");
  const subtitle = document.getElementById("overlay-subtitle");
  const ticket   = document.getElementById("overlay-ticket");
  const loader   = document.getElementById("overlay-loader");
  const hint     = document.getElementById("overlay-hint");
  const iconWrap = document.getElementById("overlay-icon-wrap");
  const card     = document.querySelector("#success-overlay .card");

  if (card)     { card.classList.remove("card-success"); card.classList.add("card-error"); }
  if (loader)   loader.style.display = "none";      // ocultar spinner
  if (iconWrap) iconWrap.style.display = "none";    // ocultar el check verde
  if (title)    { title.innerText = "Registro NO completado"; title.style.color = "#b91c1c"; }
  if (subtitle) subtitle.innerText = message || "No se pudo guardar su registro. Verifique su señal e intente nuevamente.";
  if (ticket)   ticket.style.display = "none";      // NO mostrar el ticket
  if (hint)     hint.style.display = "none";
}

// FORM SUBMISSION (index.html)
if (registroForm) {
  registroForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    
    const rutVal = rutInput.value.trim();
    const nombresVal = nombresInput.value.trim();
    const apellidosVal = apellidosInput.value.trim();
    const telefonoVal = telefonoInput ? telefonoInput.value.trim() : "";
    
    // Obtener valor de la empresa seleccionada
    let empresaVal = "";
    if (empresaSelect) {
      if (empresaSelect.value === "Otro" && empresaOtroInput) {
        empresaVal = empresaOtroInput.value.trim();
      } else if (empresaSelect.value !== "") {
        empresaVal = empresaSelect.value;
      }
    }
    
    let hasErrors = false;
    
    if (!validateChileanRut(rutVal)) {
      rutInput.classList.add("invalid");
      const err = document.getElementById("rut-error");
      if (err) err.style.display = "block";
      hasErrors = true;
    }
    
    if (nombresVal === "") {
      nombresInput.classList.add("invalid");
      hasErrors = true;
    }
    
    if (apellidosVal === "") {
      apellidosInput.classList.add("invalid");
      hasErrors = true;
    }

    // Validar teléfono de contacto (9 dígitos)
    if (telefonoInput && (telefonoVal === "" || !/^[0-9]{9}$/.test(telefonoVal))) {
      telefonoInput.classList.add("invalid");
      const err = document.getElementById("telefono-error");
      if (err) err.style.display = "block";
      hasErrors = true;
    }

    // Validar si no seleccionó ninguna empresa
    if (empresaSelect && empresaSelect.value === "") {
      empresaSelect.classList.add("invalid");
      hasErrors = true;
    }

    // Validar si seleccionó 'Otro' pero lo dejó vacío
    if (empresaSelect && empresaSelect.value === "Otro" && empresaOtroInput && empresaOtroInput.value.trim() === "") {
      empresaOtroInput.classList.add("invalid");
      hasErrors = true;
    }
    
    if (hasErrors) return;

    // AVISO EMERGENTE (amable, no de error): si escribió un solo nombre o un
    // solo apellido, se le pide verificar. Puede continuar si su carnet
    // realmente tiene uno solo.
    const unNombre = countWords(nombresVal) < 2;
    const unApellido = countWords(apellidosVal) < 2;
    if (unNombre || unApellido) {
      const continuar = await askNameCheck(unNombre, unApellido,
        `${toUpperText(nombresVal)} ${toUpperText(apellidosVal)}`);
      if (!continuar) {
        (unNombre ? nombresInput : apellidosInput).focus();
        return;
      }
    }

    const today = new Date();
    const timeStr = today.toTimeString().split(' ')[0];
    const submitBtn = registroForm.querySelector('button[type="submit"]');
    const closeBtn = document.getElementById("close-success-btn");

    // Mostrar overlay con SPINNER mientras el servidor confirma el número
    if (successOverlay) {
      setOverlayLoading();  // spinner girando, ticket oculto
      if (ticketNumber) ticketNumber.innerText = "…";
      if (ticketName) ticketName.innerText = `${toUpperText(nombresVal)} ${toUpperText(apellidosVal)}`;
      if (ticketTime) ticketTime.innerText = "Guardando registro… no cierre esta ventana.";
      if (closeBtn) {
        closeBtn.disabled = true;
        closeBtn.style.opacity = "0.5";
        closeBtn.style.cursor = "not-allowed";
      }
      successOverlay.classList.remove("hidden");
    }
    if (submitBtn) submitBtn.disabled = true;

    // ==============================================
    // ANTI-DUPLICADO: si este RUT YA está registrado HOY, NO pedir otro número.
    // Se muestra el ticket que ya tiene. Cubre el caso de reintento tras un
    // error de señal donde la escritura anterior sí llegó al servidor tarde.
    // Se busca en memoria local Y en el servidor (estado más reciente).
    // ==============================================
    const rutKeyNew = cleanRut(rutVal);
    let existente = (state.guards || []).find(
      g => cleanRut(g.rut) === rutKeyNew && getGuardDate(g) === selectedDate
    );
    if (!existente && supabaseClient) {
      try {
        const { data: dupData } = await supabaseClient
          .from('os10_sync').select('state')
          .eq('id', getSupabaseId(selectedDate)).maybeSingle();
        if (dupData && dupData.state) {
          const remoteGuards = dupData.state.guards || [];
          const tomb = new Set([...getLocalTombstones(), ...((dupData.state.deleted) || [])]);
          existente = remoteGuards.find(g => cleanRut(g.rut) === rutKeyNew && !tomb.has(g.id));
          if (existente) applyRemoteState(dupData.state); // sincronizar lo último
        }
      } catch (_) { /* si falla la verificación, se sigue el flujo normal */ }
    }

    if (existente) {
      // Ya está en el sistema → ADVERTENCIA, sin pedir número nuevo.
      if (ticketNumber) ticketNumber.innerText = `#${existente.orderNum || '—'}`;
      if (ticketName)   ticketName.innerText = `${existente.nombres} ${existente.apellidos}`;
      if (ticketTime)   ticketTime.innerText = existente.time ? `Ingreso: ${existente.time}` : '';
      setOverlayAlreadyRegistered();
      localStorage.setItem("my_registered_guard_id", existente.id);
      if (submitBtn) submitBtn.disabled = false;
      if (closeBtn) { closeBtn.disabled = false; closeBtn.style.opacity = ""; closeBtn.style.cursor = ""; }
      renderAll();
      return;
    }

    // ==============================================
    // NÚMERO ATÓMICO desde PostgreSQL (imposible duplicar)
    // ==============================================
    let ticketNum;
    try {
      ticketNum = await requestNextTicketNumber();
    } catch (err) {
      // La RPC falló → NO se crea el guardia ni se entrega ticket
      setOverlayError("No se pudo obtener el número de ticket. Verifique su señal e intente nuevamente.");
      if (submitBtn) submitBtn.disabled = false;
      if (closeBtn) {
        closeBtn.disabled = false;
        closeBtn.style.opacity = "";
        closeBtn.style.cursor = "";
      }
      return;
    }

    const formattedOrder = String(ticketNum).padStart(3, '0');

    const newGuard = {
      id: 'g_' + Date.now(),
      orderNum: formattedOrder,
      nombres: toUpperText(nombresVal),
      apellidos: toUpperText(apellidosVal),
      rut: formatRut(rutVal),
      telefono: telefonoVal,
      empresa: toUpperText(empresaVal) || "PARTICULAR",
      time: timeStr,
      date: getLocalDateString(),
      status: "En Espera",
      pcAssigned: null,
      updatedAt: Date.now()
    };

    state.guards.push(newGuard);
    upsertToAllGuards(newGuard);

    // ==============================================
    // GUARDAR Y ESPERAR CONFIRMACIÓN REAL DEL SERVIDOR.
    // El ticket SOLO se muestra si Supabase confirmó la escritura.
    // Con internet malo, saveState() devuelve false → NO se entrega número.
    //
    // TIMEOUT 20s: si la escritura no confirma en 20 segundos, cortamos y la
    // tratamos como fallida. Esto es MENOR que la reserva de 60s de la RPC
    // next_ticket_number, así nunca chocamos con la expiración del número.
    // ==============================================
    const SAVE_TIMEOUT_MS = 20000;
    let savedOk;
    try {
      savedOk = await Promise.race([
        saveState(),
        new Promise((resolve) => setTimeout(() => resolve(false), SAVE_TIMEOUT_MS))
      ]);
    } catch (err) {
      console.log("Error inesperado al guardar:", err);
      savedOk = false;
    }

    if (!savedOk) {
      // Deshacer el registro local: no quedó escrito en el servidor.
      state.guards = state.guards.filter(g => g.id !== newGuard.id);
      state.computers = deriveComputers(state.guards);
      localStorage.setItem(`os10_guards_${selectedDate}`, JSON.stringify(state.guards));
      localStorage.setItem(`os10_computers_${selectedDate}`, JSON.stringify(state.computers));

      setOverlayError("Sin conexión estable. Su registro NO se guardó. Verifique su señal y presione Registrar nuevamente.");
      if (submitBtn) submitBtn.disabled = false;
      if (closeBtn) {
        closeBtn.disabled = false;
        closeBtn.style.opacity = "";
        closeBtn.style.cursor = "";
      }
      renderAll();
      return;
    }

    // Escritura confirmada por el servidor: recién ahora es "mi" ticket.
    localStorage.setItem("my_registered_guard_id", newGuard.id);

    // Reset Form
    registroForm.reset();
    rutInput.classList.remove("valid");
    nombresInput.classList.remove("valid");
    apellidosInput.classList.remove("valid");
    updateTwoWordsWarning(nombresInput);
    updateTwoWordsWarning(apellidosInput);
    if (empresaSelect) {
      empresaSelect.classList.remove("valid", "invalid");
    }
    if (empresaOtroInput) {
      empresaOtroInput.classList.remove("valid", "invalid");
    }
    if (empresaOtroGroup) {
      empresaOtroGroup.classList.add("hidden");
    }
    if (telefonoInput) {
      telefonoInput.classList.remove("valid", "invalid");
      const err = document.getElementById("telefono-error");
      if (err) err.style.display = "none";
    }
    const succ = document.getElementById("rut-success");
    if (succ) succ.style.display = "none";

    renderAll();

    setOverlaySuccess();  // escritura confirmada: overlay verde con ticket
    if (ticketNumber) ticketNumber.innerText = `#${formattedOrder}`;
    if (ticketTime) ticketTime.innerText = `Ingreso: ${timeStr}`;
    if (submitBtn) submitBtn.disabled = false;
    if (closeBtn) {
      closeBtn.disabled = false;
      closeBtn.style.opacity = "";
      closeBtn.style.cursor = "";
    }
    localStorage.setItem("os10_sync_trigger", Date.now());
  });
}

if (closeSuccessBtn) {
  closeSuccessBtn.addEventListener("click", () => {
    const ticket = document.getElementById("overlay-ticket");
    // Solo animar el vuelo si el ticket está visible (registro exitoso).
    const ticketVisible = ticket && ticket.style.display !== "none";

    if (ticketVisible) {
      ticket.classList.add("ticket-fly-up");
      // Marcar que la próxima alerta de la fila debe "aterrizar" con animación.
      window._ticketShouldLand = true;
      setTimeout(() => {
        if (successOverlay) successOverlay.classList.add("hidden");
        ticket.classList.remove("ticket-fly-up");  // limpiar para el próximo registro
        checkMyTicketStatus();                      // pintar el ticket que aterriza arriba
        // Subir la pantalla automáticamente hasta ARRIBA DEL TODO.
        window.scrollTo({ top: 0, behavior: "smooth" });
        // Asegurar el tope también en el contenedor scrolleable si existe.
        setTimeout(() => window.scrollTo({ top: 0, behavior: "smooth" }), 300);
      }, 1100);  // igual a la duración de la animación fly-up
    } else {
      if (successOverlay) successOverlay.classList.add("hidden");
    }
  });
}

// RENDERING
function renderAll() {
  renderStats();
  renderPublicQueue();
  renderPublicPcs();
  renderAdminQueue();
  renderAdminPcs();
  checkMyTicketStatus();
}

// Estado previo del ticket del usuario (para detectar transiciones a "En Examen"
// y navegar automáticamente al PC asignado sólo cuando ocurre el cambio).
let lastMyGuardStatus = null;

// Cambia a la pestaña "cola" y hace scroll al pc-card asignado.
// Silencioso: si el DOM no tiene esas pestañas/cards (p.ej. admin.html), no hace nada.
function navigateToAssignedPc(pcNum) {
  try {
    const colaBtn = document.querySelector('.tab-btn[data-tab="cola"]');
    const colaSection = document.getElementById('tab-cola');
    if (colaBtn && colaSection) {
      document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
      colaBtn.classList.add('active');
      document.querySelectorAll('.tab-content').forEach(c => c.classList.remove('active'));
      colaSection.classList.add('active');
    }
    const pcCard = document.getElementById(`pc-${pcNum}`);
    if (pcCard && typeof pcCard.scrollIntoView === 'function') {
      setTimeout(() => pcCard.scrollIntoView({ behavior: 'smooth', block: 'center' }), 120);
    }
  } catch (_) {}
}

// CHECK REGISTERED TICKET STATUS AND SHOW ALERTS
function checkMyTicketStatus() {
  const alertContainer = document.getElementById("my-ticket-alert");
  if (!alertContainer) return;

  const myGuardId = localStorage.getItem("my_registered_guard_id");
  if (!myGuardId) {
    alertContainer.classList.add("hidden");
    lastMyGuardStatus = null;
    return;
  }

  // Find the guard in active day guards
  const guard = state.guards.find(g => g.id === myGuardId);

  if (!guard) {
    // If not found in active list (perhaps a new day or deleted), clear from local storage
    localStorage.removeItem("my_registered_guard_id");
    alertContainer.classList.add("hidden");
    lastMyGuardStatus = null;
    return;
  }

  // Transición En Espera → En Examen: llevar al usuario al PC asignado.
  if (guard.status === "En Examen"
      && lastMyGuardStatus !== "En Examen"
      && guard.pcAssigned) {
    navigateToAssignedPc(guard.pcAssigned);
  }
  lastMyGuardStatus = guard.status;

  // Calculate position if waiting
  if (guard.status === "En Espera") {
    const waitingGuards = state.guards.filter(g => g.status === "En Espera");
    const myIndex = waitingGuards.findIndex(g => g.id === myGuardId);

    if (myIndex === -1) {
      alertContainer.classList.add("hidden");
      return;
    }

    alertContainer.classList.remove("hidden");

    // Mensaje central y estilo según la posición en la fila.
    let centerMsg, numberColorStyle, pulseClass = "";
    const spdNotice = `<div style="font-size:0.72rem;color:#334155;font-weight:500;margin-top:1.1rem;line-height:1.35;border-top:1px dashed #cbd5e1;padding-top:0.75rem;text-align:center;">Recuerde que después de rendir el examen le llegará un correo con su certificado de examen por parte de la Subsecretaría de Prevención del Delito (SPD).<br><a href="https://os10coquimbo.netlify.app" target="_blank" rel="noopener" style="display:inline-block;margin-top:0.6rem;background:#ffffff;color:#146314;font-weight:800;font-size:0.78rem;padding:7px 18px;border-radius:22px;border:1.5px solid #146314;text-decoration:none;box-shadow:0 2px 6px rgba(0,0,0,0.12);">O.S.10 Coquimbo</a></div>`;

    if (myIndex === 0 || myIndex === 1) {
      const posText = myIndex === 0 ? "SIGUIENTE EN LA FILA" : "SEGUNDO EN LA FILA";
      centerMsg = `
        <div style="text-align:center;margin-top:0.6rem;">
          <span style="display:inline-block;background:#ff6b5c;color:#fff;font-weight:800;font-size:0.8rem;padding:5px 14px;border-radius:20px;letter-spacing:0.04em;box-shadow:0 2px 6px rgba(0,0,0,0.2);">🔔 ${posText}</span>
          <div style="font-size:0.8rem;color:#146314;font-weight:600;margin-top:0.45rem;line-height:1.35;">Está a punto de ser llamado al examen. Por favor, prepárese.</div>
        </div>
        ${spdNotice}`;
      numberColorStyle = "color:#FFDF00 !important; text-shadow:0 0 10px rgba(255,223,0,0.6);";
      pulseClass = " receipt-pulse";
    } else {
      centerMsg = `
        <div style="text-align:center;font-size:0.82rem;color:#146314;font-weight:600;margin-top:0.5rem;line-height:1.35;">
          Hay <strong>${myIndex}</strong> persona(s) por delante. Espere en la sala hasta ser llamado.
        </div>
        ${spdNotice}`;
      numberColorStyle = "";  // dorado por defecto
    }

    const landClass = window._ticketShouldLand ? " ticket-land" : "";
    alertContainer.className = "ticket-receipt" + landClass + pulseClass;
    alertContainer.innerHTML = `
      <div class="ticket gold-ticket">
        <div class="gold-ticket-shine"></div>
        <div style="position: absolute; right: -10px; bottom: -10px; opacity: 0.08; pointer-events: none; width: 100px; height: 100px; background: url('assets/images/logo-os10.webp?v=2') no-repeat center center; background-size: contain;"></div>
        <div style="display: flex; align-items: center; justify-content: space-between; border-bottom: 1px dashed rgba(255, 255, 255, 0.2); padding-bottom: 0.4rem; margin-bottom: 0.5rem; position: relative; z-index: 2;">
          <img src="assets/images/logo-os10.webp?v=2" alt="Logo OS10" style="height: 30px; width: auto; object-fit: contain; background-color: #ffffff; border: 1.5px solid #ffffff; border-radius: 4px; padding: 2px; box-shadow: 0 2px 4px rgba(0,0,0,0.15);">
          <span style="font-size: 0.7rem; font-weight: 700; color: #ffffff; background-color: #146314; padding: 3px 8px; border-radius: 20px; text-transform: uppercase; letter-spacing: 0.08em; box-shadow: 0 2px 4px rgba(0,0,0,0.15); border: 1px solid rgba(255,255,255,0.2);">Examen O.S.10</span>
        </div>
        <div class="ticket-number" style="position: relative; z-index: 2; margin: 0.15rem 0; font-size: 2.1rem; line-height: 1; ${numberColorStyle}">#${guard.orderNum || '…'}</div>
        <div class="ticket-details" style="position: relative; z-index: 2; display: flex; justify-content: space-between; align-items: center; border-top: 1px dashed rgba(255, 255, 255, 0.2); padding-top: 0.4rem; margin-top: 0.4rem;">
          <span class="ticket-name" style="font-weight: 600; font-size: 0.9rem;">${toUpperText(guard.nombres)} ${toUpperText(guard.apellidos)}</span>
          <span class="ticket-time" style="font-size: 0.75rem; opacity: 0.85;">Ingreso: ${guard.time || ''}</span>
        </div>
      </div>
      ${centerMsg}
    `;
    // Consumir el flag para que no vuelva a animar en cada refresco.
    window._ticketShouldLand = false;
  } else if (guard.status === "En Examen") {
    // Assigned to a PC!
    alertContainer.classList.remove("hidden");
    alertContainer.className = "ticket-alert-card alert-assigned"; // Pulse green animation
    alertContainer.innerHTML = `
      <div class="ticket-alert-content">
        <div class="ticket-alert-title">
          <span style="font-size: 1.25rem;">🟢</span> ¡SU TURNO HA LLEGADO!
        </div>
        <div class="ticket-alert-desc">
          Por favor, diríjase de inmediato al <strong>Computador ${guard.pcAssigned}</strong> para rendir su examen.
        </div>
      </div>
      <div style="display: flex; flex-direction: column; align-items: flex-end; gap: 0.5rem;">
        <div class="ticket-alert-number">#${guard.orderNum}</div>
      </div>
    `;
  } else if (guard.status === "Finalizado") {
    // Exam finished
    alertContainer.classList.remove("hidden");
    alertContainer.className = "ticket-alert-card alert-assigned";
    alertContainer.innerHTML = `
      <div class="ticket-alert-content">
        <div class="ticket-alert-title">
          <span>✅</span> Examen Finalizado
        </div>
        <div class="ticket-alert-desc">
          Su registro de examen ha finalizado con éxito. ¡Muchas gracias por su asistencia!
        </div>
      </div>
      <div style="display: flex; flex-direction: column; align-items: flex-end; gap: 0.5rem;">
        <button class="btn btn-secondary btn-sm" onclick="clearMyTicketAlert()">Aceptar</button>
      </div>
    `;
  }
}

// Function to clear alert/ticket association
window.clearMyTicketAlert = function() {
  if (confirm("¿Está seguro que desea quitar este ticket de su pantalla? Esto no cancelará su lugar en la fila del servidor.")) {
    localStorage.removeItem("my_registered_guard_id");
    const alertContainer = document.getElementById("my-ticket-alert");
    if (alertContainer) alertContainer.classList.add("hidden");
  }
};

function renderStats() {
  const waitingCount = state.guards.filter(g => g.status === "En Espera" && getGuardDate(g) === selectedDate).length;
  const finishedCount = state.guards.filter(g => g.status === "Finalizado" && getGuardDate(g) === selectedDate).length;
  const totalCount = state.guards.filter(g => getGuardDate(g) === selectedDate).length;
  
  if (statEsperando) statEsperando.innerText = waitingCount;
  if (statRindio) statRindio.innerText = finishedCount;
  if (statTotal) statTotal.innerText = totalCount;
  if (listCounter) listCounter.innerText = `${waitingCount} Persona${waitingCount !== 1 ? 's' : ''}`;
}

function renderPublicQueue() {
  if (!publicQueueTbody) return;
  publicQueueTbody.innerHTML = "";
  
  const waitingOrActive = state.guards
    .filter(g =>
      (g.status === "En Espera" || g.status === "En Examen") &&
      getGuardDate(g) === selectedDate
    )
    .sort((a, b) => {
      const na = parseInt(a.orderNum, 10);
      const nb = parseInt(b.orderNum, 10);
      const va = isNaN(na) ? Number.MAX_SAFE_INTEGER : na;
      const vb = isNaN(nb) ? Number.MAX_SAFE_INTEGER : nb;
      return va - vb;
    });
  
  if (waitingOrActive.length === 0) {
    publicQueueTbody.innerHTML = `
      <tr>
        <td colspan="5" class="text-center text-muted">No hay personas esperando en este momento.</td>
      </tr>
    `;
    return;
  }
  
  waitingOrActive.forEach(guard => {
    let statusBadge = "";
    if (guard.status === "En Espera") {
      statusBadge = `<span class="badge badge-primary">En Espera</span>`;
    } else {
      statusBadge = `<span class="badge badge-warning">En PC ${guard.pcAssigned}</span>`;
    }
    
    // Mask RUT for public privacy protection
    const parts = guard.rut.split('-');
    const body = parts[0];
    const dv = parts[1];
    let maskedBody = body;
    if (body.length > 4) {
      maskedBody = body.substring(0, 2) + '.' + 'xxx.xxx';
    }
    const maskedRut = maskedBody + '-' + dv;
    
    const row = document.createElement("tr");
    row.innerHTML = `
      <td class="font-bold text-center">#${guard.orderNum || '…'}</td>
      <td class="font-medium">${guard.nombres} ${guard.apellidos}</td>
      <td class="text-muted">${maskedRut}</td>
      <td>${guard.time}</td>
      <td>${statusBadge}</td>
    `;
    publicQueueTbody.appendChild(row);
  });
}

function renderPublicPcs() {
  for (let i = 1; i <= 4; i++) {
    const pcCard = document.getElementById(`pc-${i}`);
    if (!pcCard) continue;
    
    const statusBadge = pcCard.querySelector(".pc-status");
    const userDiv = pcCard.querySelector(".pc-user");
    const config = state.computers[i];
    
    if (config.status === "Ocupado") {
      pcCard.className = "pc-card occupied";
      if (statusBadge) statusBadge.innerText = "En Examen";
      
      const assignedGuard = state.guards.find(g => g.id === config.guardId);
      if (assignedGuard && userDiv) {
        userDiv.innerText = `${assignedGuard.nombres} ${assignedGuard.apellidos.split(' ')[0]}`;
      } else if (userDiv) {
        userDiv.innerText = "Asignado";
      }
    } else {
      pcCard.className = "pc-card available";
      if (statusBadge) statusBadge.innerText = "Disponible";
      if (userDiv) userDiv.innerText = "Sin asignar";
    }
  }
}

// ADMIN AUTHENTICATION
function initAdminAuth() {
  if (!adminLoginForm) {
    // If we are on index.html and have session auth active, it's irrelevant. But check if we are on admin.html:
    if (adminDashboard && state.isAdminAuthenticated) {
      showAdminDashboard();
    }
    return;
  }
  
  if (state.isAdminAuthenticated) {
    showAdminDashboard();
  } else {
    showAdminLoginForm();
  }

  adminLoginForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const pin = adminPinInput.value;
    const submitBtn = adminLoginForm.querySelector('button[type="submit"]');

    // Feedback visual mientras el servidor verifica el PIN
    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.dataset._label = submitBtn.textContent;
      submitBtn.textContent = "Verificando…";
    }
    const ok = await verifyPinOnServer('verify_admin_pin', pin);
    if (submitBtn) {
      submitBtn.disabled = false;
      submitBtn.textContent = submitBtn.dataset._label || "Ingresar";
    }

    if (ok === null) {
      if (pinError) {
        pinError.textContent = "Sin conexión al servidor. Revise su internet e intente de nuevo.";
        pinError.style.display = "block";
      } else {
        alert("Sin conexión al servidor. Revise su internet e intente de nuevo.");
      }
      return;
    }

    if (ok === true) {
      state.isAdminAuthenticated = true;
      sessionStorage.setItem("os10_admin_auth", "true");
      adminPinInput.value = "";
      if (pinError) pinError.style.display = "none";
      showAdminDashboard();
    } else {
      if (pinError) {
        pinError.textContent = "PIN Incorrecto. Intente de nuevo.";
        pinError.style.display = "block";
      }
      adminPinInput.focus();
    }
  });

  if (btnLogout) {
    btnLogout.addEventListener("click", () => {
      state.isAdminAuthenticated = false;
      sessionStorage.removeItem("os10_admin_auth");
      invalidateMasterSession();
      showAdminLoginForm();
    });
  }
}

function showAdminDashboard() {
  if (adminAuth) adminAuth.classList.add("hidden");
  if (adminDashboard) adminDashboard.classList.remove("hidden");
  renderAdminQueue();
  renderAdminPcs();
  // Ejecutar migración a MAYÚSCULAS de toda la base de datos (solo se ejecuta una vez)
  migrateAllGuardsToUpper();
}

// MIGRACIÓN: normaliza a MAYÚSCULAS todos los registros existentes (localStorage + Supabase)
// Se ejecuta una sola vez tras el flag `os10_upper_migration_v1` en localStorage.
// Es idempotente: correr múltiples veces no daña nada, solo actualiza filas modificadas.
async function migrateAllGuardsToUpper() {
  const MIGRATION_KEY = "os10_upper_migration_v1";
  if (localStorage.getItem(MIGRATION_KEY) === "done") return;

  console.log("🔤 Migrando registros existentes a MAYÚSCULAS...");

  const upperizeGuard = (g) => {
    if (!g) return g;
    return {
      ...g,
      nombres: toUpperText(g.nombres || ""),
      apellidos: toUpperText(g.apellidos || ""),
      empresa: toUpperText(g.empresa || "") || "PARTICULAR",
    };
  };

  const guardChanged = (a, b) => (
    a.nombres !== b.nombres || a.apellidos !== b.apellidos || a.empresa !== b.empresa
  );

  // 1. Migrar todas las claves de días en localStorage
  const dayKeys = [];
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (k && k.startsWith("os10_guards_")) dayKeys.push(k);
  }
  dayKeys.forEach((k) => {
    try {
      const arr = JSON.parse(localStorage.getItem(k)) || [];
      const upped = arr.map(upperizeGuard);
      localStorage.setItem(k, JSON.stringify(upped));
    } catch (e) {}
  });

  // 2. Migrar lista consolidada local
  try {
    const all = JSON.parse(localStorage.getItem("os10_all_guards") || "[]");
    const upped = all.map(upperizeGuard);
    localStorage.setItem("os10_all_guards", JSON.stringify(upped));
    if (state.allGuards) state.allGuards = upped;
  } catch (e) {}

  // 3. Migrar los guardias del día actual en memoria y volver a renderizar
  if (state.guards) {
    state.guards = state.guards.map(upperizeGuard);
    if (typeof renderAll === "function") renderAll();
  }

  let supabaseOK = true;

  // 4. Migrar Supabase (si está configurado)
  if (supabaseClient) {
    try {
      const { data, error } = await supabaseClient.from("os10_sync").select("id, state");
      if (error) {
        console.log("Error leyendo Supabase para migración:", error);
        supabaseOK = false;
      } else if (data) {
        for (const row of data) {
          if (!row.state) continue;
          const newState = JSON.parse(JSON.stringify(row.state));
          let updated = false;

          if (Array.isArray(newState.guards)) {
            newState.guards = newState.guards.map((g) => {
              const u = upperizeGuard(g);
              if (guardChanged(g, u)) updated = true;
              return u;
            });
          }
          if (Array.isArray(newState.allGuards)) {
            newState.allGuards = newState.allGuards.map((g) => {
              const u = upperizeGuard(g);
              if (guardChanged(g, u)) updated = true;
              return u;
            });
          }

          if (updated) {
            const { error: upErr } = await supabaseClient
              .from("os10_sync")
              .upsert({ id: row.id, state: newState });
            if (upErr) {
              console.log("Error migrando fila Supabase id=" + row.id, upErr);
              supabaseOK = false;
            }
          }
        }
      }
    } catch (e) {
      console.log("Error en migración Supabase:", e);
      supabaseOK = false;
    }
  }

  // Marcar como completo solo si Supabase se migró sin errores (o no está configurado)
  if (supabaseOK) {
    localStorage.setItem(MIGRATION_KEY, "done");
    console.log("✅ Migración a MAYÚSCULAS completada.");
  } else {
    console.log("⚠️ Migración parcial: se reintentará en la próxima carga del admin.");
  }
}

function showAdminLoginForm() {
  if (adminDashboard) adminDashboard.classList.add("hidden");
  if (adminAuth) adminAuth.classList.remove("hidden");
}

function renderAdminQueue() {
  if (!adminQueueTbody) return;
  adminQueueTbody.innerHTML = "";

  // Solo mostrar guardias activos (En Espera / En Examen) — los Finalizados se ocultan de la fila
  const dailyGuards = state.guards
    .filter(g =>
      getGuardDate(g) === selectedDate &&
      (g.status === "En Espera" || g.status === "En Examen")
    )
    .sort((a, b) => {
      // Orden ascendente por número de ticket (numérico, no alfabético)
      const na = parseInt(a.orderNum, 10);
      const nb = parseInt(b.orderNum, 10);
      const va = isNaN(na) ? Number.MAX_SAFE_INTEGER : na;
      const vb = isNaN(nb) ? Number.MAX_SAFE_INTEGER : nb;
      return va - vb;
    });

  if (dailyGuards.length === 0) {
    adminQueueTbody.innerHTML = `
      <tr>
        <td colspan="8" class="text-center text-muted">No hay personas en la fila activa.</td>
      </tr>
    `;
    return;
  }
  
  const isToday = (selectedDate === getLocalDateString());

  // DETECCIÓN DE DUPLICADOS — nombre+apellido y RUT
  const nameKey = (g) => `${toUpperText(g.nombres)}|${toUpperText(g.apellidos)}`;
  const rutKey = (g) => cleanRut(g.rut || "");
  const nameCounts = {};
  const rutCounts = {};
  dailyGuards.forEach(g => {
    const nk = nameKey(g);
    const rk = rutKey(g);
    if (nk && nk !== "|") nameCounts[nk] = (nameCounts[nk] || 0) + 1;
    if (rk) rutCounts[rk] = (rutCounts[rk] || 0) + 1;
  });

  dailyGuards.forEach(guard => {
    let statusBadge = "";
    if (guard.status === "En Espera") {
      statusBadge = `<span class="badge badge-primary">En Espera</span>`;
    } else if (guard.status === "En Examen") {
      statusBadge = `<span class="badge badge-warning">En PC ${guard.pcAssigned}</span>`;
    } else if (guard.status === "Finalizado") {
      const isPass = guard.scoreVal >= 60;
      statusBadge = `<span class="badge ${isPass ? 'badge-success' : 'badge-danger'}" style="background-color: ${isPass ? 'rgba(16, 185, 129, 0.15)' : 'rgba(239, 68, 68, 0.15)'}; color: ${isPass ? 'var(--success)' : 'var(--danger)'};">Finalizado (${guard.score})</span>`;
    }

    const dupName = (nameCounts[nameKey(guard)] || 0) > 1;
    const dupRut = (rutCounts[rutKey(guard)] || 0) > 1;
    const isDuplicate = dupName || dupRut;
    const dupCellStyle = 'color: #b91c1c; font-weight: 700;';
    const dupTitle = dupName && dupRut ? 'Nombre y RUT duplicados'
                    : dupName ? 'Nombre + apellido duplicado'
                    : 'RUT duplicado';
    const dupBadge = isDuplicate
      ? ` <span title="${dupTitle}" style="display:inline-block; margin-left:6px; padding:1px 6px; font-size:0.65rem; font-weight:700; color:#fff; background:#dc2626; border-radius:10px; letter-spacing:0.03em;">DUPLICADO</span>`
      : '';

    const row = document.createElement("tr");
    row.setAttribute("data-duplicate", isDuplicate ? "true" : "false");
    if (isDuplicate) {
      row.style.backgroundColor = "rgba(239, 68, 68, 0.12)";
      row.style.boxShadow = "inset 4px 0 0 #dc2626";
      row.title = dupTitle;
    }
    row.innerHTML = `
      <td class="font-bold text-center">#${guard.orderNum || '—'}</td>
      <td class="font-medium"${dupName ? ` style="${dupCellStyle}"` : ''}>${guard.nombres} ${guard.apellidos}${dupName ? dupBadge : ''}</td>
      <td${dupRut ? ` style="${dupCellStyle}"` : ''}>${formatRut(guard.rut)}${dupRut && !dupName ? dupBadge : ''}</td>
      <td class="text-muted">${guard.empresa}</td>
      <td>${guard.telefono || 'N/A'}</td>
      <td>${guard.time}</td>
      <td>${statusBadge}</td>
      <td>
        <div style="display: flex; gap: 0.25rem;">
          ${guard.status === "En Espera" && isToday ? `
          <button class="btn btn-primary btn-sm btn-llamar-pc" data-id="${guard.id}" style="padding: 0.25rem 0.5rem; font-size: 0.75rem;">
            Asignar PC
          </button>
          ` : ''}
          <button class="btn btn-secondary btn-sm btn-editar-guardia" data-id="${guard.id}" style="padding: 0.25rem 0.5rem; font-size: 0.75rem; background-color: #f1f5f9; color: #475569; border: 1px solid #cbd5e1;">
            Editar
          </button>
          <button class="btn btn-danger btn-sm btn-eliminar-guardia" data-id="${guard.id}" style="padding: 0.25rem 0.5rem; font-size: 0.75rem; background-color: #fef2f2; color: #b91c1c; border: 1px solid #fee2e2;">
            Eliminar
          </button>
        </div>
      </td>
    `;
    
    if (guard.status === "En Espera" && isToday) {
      row.querySelector(".btn-llamar-pc").addEventListener("click", (e) => {
        const id = e.target.getAttribute("data-id");
        openAssignmentModal(id);
      });
    }

    row.querySelector(".btn-editar-guardia").addEventListener("click", (e) => {
      const id = e.target.closest("button").getAttribute("data-id");
      openEditGuardModal(id);
    });

    row.querySelector(".btn-eliminar-guardia").addEventListener("click", (e) => {
      const id = e.target.closest("button").getAttribute("data-id");
      deleteGuard(id);
    });
    
    adminQueueTbody.appendChild(row);
  });
}

function openEditGuardModal(guardId) {
  const guard = state.guards.find(g => g.id === guardId);
  if (!guard) return;

  document.getElementById("edit-guard-id").value = guard.id;
  document.getElementById("edit-nombres").value = guard.nombres;
  document.getElementById("edit-apellidos").value = guard.apellidos;
  document.getElementById("edit-rut").value = formatRut(guard.rut);
  document.getElementById("edit-telefono").value = guard.telefono || "";
  document.getElementById("edit-empresa").value = guard.empresa;
  document.getElementById("edit-status").value = guard.status;
  document.getElementById("edit-pc").value = guard.pcAssigned || "";
  document.getElementById("edit-score").value = guard.scoreVal !== undefined ? guard.scoreVal : (guard.score ? parseFloat(guard.score) : "");
  document.getElementById("edit-notes").value = guard.notes || "Ninguna";

  // Hide/Show score group based on status selection
  const statusSelect = document.getElementById("edit-status");
  const scoreGroup = document.getElementById("edit-score-group");
  const notesGroup = document.getElementById("edit-notes-group");
  const pcGroup = document.getElementById("edit-pc-group");

  const toggleGroups = () => {
    const val = statusSelect.value;
    if (val === "Finalizado") {
      scoreGroup.style.display = "block";
      notesGroup.style.display = "block";
      pcGroup.style.display = "block";
    } else if (val === "En Examen") {
      scoreGroup.style.display = "none";
      notesGroup.style.display = "none";
      pcGroup.style.display = "block";
    } else {
      scoreGroup.style.display = "none";
      notesGroup.style.display = "none";
      pcGroup.style.display = "none";
    }
  };

  statusSelect.onchange = toggleGroups;
  toggleGroups();

  const modal = document.getElementById("edit-guard-modal");
  if (modal) modal.classList.remove("hidden");
}

// Save Edit Guard Handler
const editGuardForm = document.getElementById("edit-guard-form");
const btnCancelEdit = document.getElementById("btn-cancel-edit");

if (editGuardForm) {
  editGuardForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const id = document.getElementById("edit-guard-id").value;
    const guard = state.guards.find(g => g.id === id);
    if (!guard) return;

    // Guardar cambios requiere PIN de administrador o clave maestra (validado en servidor)
    if (!(await requireEditPin("guardar cambios en el registro del guardia"))) return;

    guard.nombres = toUpperText(document.getElementById("edit-nombres").value);
    guard.apellidos = toUpperText(document.getElementById("edit-apellidos").value);
    guard.rut = formatRut(document.getElementById("edit-rut").value.trim());
    guard.telefono = document.getElementById("edit-telefono").value.trim();
    guard.empresa = toUpperText(document.getElementById("edit-empresa").value) || "PARTICULAR";
    
    const prevStatus = guard.status;
    const prevPc = guard.pcAssigned;
    
    guard.status = document.getElementById("edit-status").value;
    guard.pcAssigned = document.getElementById("edit-pc").value || null;

    if (guard.status === "Finalizado") {
      const scoreRaw = document.getElementById("edit-score").value;
      const scoreFloat = parseFloat(scoreRaw.replace(',', '.'));
      if (!isNaN(scoreFloat) && scoreFloat >= 0 && scoreFloat <= 100) {
        guard.scoreVal = scoreFloat;
        guard.score = scoreRaw.replace('.', ',') + "%";
        guard.grade = calculateChileanGrade(scoreFloat);
        guard.result = scoreFloat >= 60 ? "Aprobado" : "Reprobado";
      }
      guard.notes = document.getElementById("edit-notes").value.trim() || "Ninguna";
    } else {
      delete guard.scoreVal;
      delete guard.score;
      delete guard.grade;
      delete guard.result;
      delete guard.notes;
    }

    // Adjust PC assignments if pc changed
    if (prevStatus === "En Examen" && prevPc) {
      state.computers[prevPc] = { status: "Disponible", guardId: null };
    }
    if (guard.status === "En Examen" && guard.pcAssigned) {
      state.computers[guard.pcAssigned] = { status: "Ocupado", guardId: guard.id };
      // Iniciar (o reiniciar) el cronómetro si el guardia entra a examen o cambia de PC
      if (prevStatus !== "En Examen" || prevPc !== guard.pcAssigned) {
        guard.examStartTime = Date.now();
        guard.examStartTimeStr = new Date().toTimeString().split(' ')[0];
        guard.timeAlertShown = false;
      }
    } else {
      delete guard.examStartTime;
      delete guard.examStartTimeStr;
      delete guard.timeAlertShown;
    }

    guard.updatedAt = nextUpdatedAt(guard);

    // computers derivado de guards (no tocar state.computers manualmente)
    state.computers = deriveComputers(state.guards);

    upsertToAllGuards(guard);
    saveState();
    renderAll();

    const modal = document.getElementById("edit-guard-modal");
    if (modal) modal.classList.add("hidden");
    localStorage.setItem("os10_sync_trigger", Date.now());
  });
}

if (btnCancelEdit) {
  btnCancelEdit.addEventListener("click", () => {
    const modal = document.getElementById("edit-guard-modal");
    if (modal) modal.classList.add("hidden");
  });
}

// Delete Guard Handler
async function deleteGuard(guardId) {
  if (confirm("¿Está seguro que desea eliminar a este guardia del listado de hoy? Esto también liberará su PC si está rindiendo examen.")) {
    // Doble seguridad: eliminar guardia requiere clave maestra (validada en servidor)
    if (!(await requireMasterPin("eliminar a este guardia del listado"))) return;

    const index = state.guards.findIndex(g => g.id === guardId);
    if (index === -1) return;

    const guard = state.guards[index];
    if (guard.status === "En Examen" && guard.pcAssigned) {
      state.computers[guard.pcAssigned] = { status: "Disponible", guardId: null };
    }

    state.guards.splice(index, 1);
    markGuardDeleted(guardId);

    // Also remove from allGuards consolidated list if necessary
    const allIndex = state.allGuards.findIndex(g => g.id === guardId);
    if (allIndex !== -1) {
      state.allGuards.splice(allIndex, 1);
    }

    saveState();
    renderAll();
    localStorage.setItem("os10_sync_trigger", Date.now());
  }
}

function renderAdminPcs() {
  const isToday = (selectedDate === getLocalDateString());
  for (let i = 1; i <= 4; i++) {
    const monitorItem = document.getElementById(`admin-pc-monitor-${i}`);
    if (!monitorItem) continue;

    const indicatorEl = monitorItem.querySelector(".pc-indicator");
    const userP = monitorItem.querySelector(".admin-pc-user");
    const btnLiberar = monitorItem.querySelector(".btn-liberar");
    const timerEl = monitorItem.querySelector(".pc-timer");
    const config = state.computers[i];

    if (config.status === "Ocupado") {
      if (indicatorEl) indicatorEl.className = "pc-indicator bg-occupied";

      const assignedGuard = state.guards.find(g => g.id === config.guardId);
      if (assignedGuard && userP) {
        const startStr = assignedGuard.examStartTimeStr
          || (assignedGuard.examStartTime ? new Date(assignedGuard.examStartTime).toTimeString().split(' ')[0] : null);
        const startLine = startStr ? `<br><small>Inicio: ${startStr}</small>` : '';
        userP.innerHTML = `Rindiendo: <strong>${assignedGuard.nombres} ${assignedGuard.apellidos}</strong><br><small>Rut: ${formatRut(assignedGuard.rut)}</small>${startLine}`;
      } else if (userP) {
        userP.innerText = "Ocupado";
      }
      if (btnLiberar) {
        if (isToday) {
          btnLiberar.classList.remove("hidden");
        } else {
          btnLiberar.classList.add("hidden");
        }
      }
      if (timerEl) {
        if (isToday && assignedGuard && assignedGuard.examStartTime) {
          timerEl.classList.remove("hidden");
        } else {
          timerEl.classList.add("hidden");
        }
      }
    } else {
      if (indicatorEl) indicatorEl.className = "pc-indicator bg-available";
      if (userP) userP.innerText = "Disponible";
      if (btnLiberar) btnLiberar.classList.add("hidden");
      if (timerEl) {
        timerEl.classList.add("hidden");
        timerEl.textContent = "--:--";
        timerEl.classList.remove("timer-green", "timer-yellow", "timer-red");
      }
    }
  }
  updatePcTimers();
}

// SEMAFORO: Actualiza cronómetros de examen cada segundo (verde <27min, amarillo 27-30, rojo >=30)
const EXAM_LIMIT_MINUTES = 30;
const EXAM_WARN_MINUTES = 27;

// IDs de guardias a los que YA se les mostró el aviso de 30 min.
// Se guarda POR ID (no dentro del objeto guardia) para que NO se pierda con
// cada sincronización; así el aviso se muestra UNA sola vez y no en bucle.
let alertedTimeGuards = new Set();
function loadAlertedGuards() {
  try {
    alertedTimeGuards = new Set(JSON.parse(localStorage.getItem(`os10_alerted_${selectedDate}`) || '[]'));
  } catch (_) { alertedTimeGuards = new Set(); }
}
function markTimeAlertShown(id) {
  alertedTimeGuards.add(id);
  try {
    localStorage.setItem(`os10_alerted_${selectedDate}`, JSON.stringify([...alertedTimeGuards]));
  } catch (_) {}
}
loadAlertedGuards();

function updatePcTimers() {
  const isToday = (selectedDate === getLocalDateString());
  for (let i = 1; i <= 4; i++) {
    const monitorItem = document.getElementById(`admin-pc-monitor-${i}`);
    if (!monitorItem) continue;
    const timerEl = monitorItem.querySelector(".pc-timer");
    if (!timerEl) continue;

    const config = state.computers[i];
    if (!config || config.status !== "Ocupado") {
      timerEl.classList.add("hidden");
      continue;
    }
    const guard = state.guards.find(g => g.id === config.guardId);
    if (!isToday || !guard || !guard.examStartTime) {
      timerEl.classList.add("hidden");
      continue;
    }

    const elapsedMs = Date.now() - guard.examStartTime;
    const totalSec = Math.max(0, Math.floor(elapsedMs / 1000));
    const mm = String(Math.floor(totalSec / 60)).padStart(2, '0');
    const ss = String(totalSec % 60).padStart(2, '0');
    timerEl.textContent = `${mm}:${ss}`;
    timerEl.classList.remove("hidden");

    const elapsedMin = totalSec / 60;
    timerEl.classList.remove("timer-green", "timer-yellow", "timer-red");
    if (elapsedMin >= EXAM_LIMIT_MINUTES) {
      // Solo se pone en ROJO. Sin aviso emergente (a pedido del usuario).
      timerEl.classList.add("timer-red");
    } else if (elapsedMin >= EXAM_WARN_MINUTES) {
      timerEl.classList.add("timer-yellow");
    } else {
      timerEl.classList.add("timer-green");
    }
  }
}

// Tick global cada segundo para mantener los cronómetros vivos
setInterval(updatePcTimers, 1000);

// Liberar PC event listeners (Muestra modal de ingreso de puntaje)
let activePcForFinishing = null;
let activeGuardForFinishing = null;

// Delegación en document: sobrevive a re-renders y clicks en hijos del botón
document.addEventListener("click", (e) => {
  const btn = e.target.closest(".btn-liberar");
  if (!btn) return;
  const pcNum = btn.getAttribute("data-pc");
  if (pcNum) openFinishExamModal(pcNum);
});

function updateResultPreview(scoreVal) {
  const badge = document.getElementById("preview-badge");
  const scoreInput = document.getElementById("exam-score");
  if (!badge) return;

  const cleanVal = scoreVal.replace(',', '.');
  const score = parseFloat(cleanVal);

  if (isNaN(score) || scoreVal === "") {
    badge.textContent = "Ingrese puntaje";
    badge.className = "preview-badge";
    if (scoreInput) scoreInput.classList.remove("score-pass", "score-fail");
    return;
  }

  const roundedScore = Math.round(score);
  const grade = calculateChileanGrade(score);

  if (roundedScore >= 60) {
    badge.textContent = `APROBADO (${roundedScore}%) - Nota: ${grade}`;
    badge.className = "preview-badge pass";
    if (scoreInput) {
      scoreInput.classList.remove("score-fail");
      scoreInput.classList.add("score-pass");
    }
  } else {
    badge.textContent = `REPROBADO (${roundedScore}%) - Nota: ${grade}`;
    badge.className = "preview-badge fail";
    if (scoreInput) {
      scoreInput.classList.remove("score-pass");
      scoreInput.classList.add("score-fail");
    }
  }
}

function openFinishExamModal(pcNum) {
  const config = state.computers[pcNum];
  if (config.status !== "Ocupado") return;

  const guard = state.guards.find(g => g.id === config.guardId);
  if (!guard) return;

  activePcForFinishing = pcNum;
  activeGuardForFinishing = guard;

  const nameLabel = document.getElementById("finish-guard-name");
  if (nameLabel) nameLabel.innerText = `${guard.nombres} ${guard.apellidos}`;

  const scoreInput = document.getElementById("exam-score");
  const notesInput = document.getElementById("exam-notes");

  if (scoreInput) {
    scoreInput.value = "";
    scoreInput.oninput = () => updateResultPreview(scoreInput.value);
  }
  if (notesInput) notesInput.value = "";
  updateResultPreview("");

  const modal = document.getElementById("finish-exam-modal");
  if (modal) modal.classList.remove("hidden");
}

const finishExamForm = document.getElementById("finish-exam-form");
const btnCancelFinish = document.getElementById("btn-cancel-finish");

if (finishExamForm) {
  finishExamForm.addEventListener("submit", (e) => {
    e.preventDefault();
    
    if (!activeGuardForFinishing || !activePcForFinishing) return;
    
    const scoreRaw = document.getElementById("exam-score").value;
    const scoreVal = scoreRaw.replace(',', '.');
    const scoreFloat = parseFloat(scoreVal);

    if (isNaN(scoreFloat) || scoreFloat < 0 || scoreFloat > 100) {
      alert("Ingrese un puntaje válido entre 0 y 100.");
      return;
    }

    const roundedScore = Math.round(scoreFloat);
    const resultVal = roundedScore >= 60 ? "Aprobado" : "Reprobado";

    // Guardar datos en el objeto del guardia
    activeGuardForFinishing.status = "Finalizado";
    activeGuardForFinishing.scoreVal = scoreFloat;
    activeGuardForFinishing.score = scoreVal.replace('.', ',') + "%";
    activeGuardForFinishing.result = resultVal;
    activeGuardForFinishing.notes = notesVal => notesVal.trim() !== "" ? notesVal : "Ninguna";
    
    const notesValInput = document.getElementById("exam-notes").value;
    activeGuardForFinishing.notes = notesValInput || "Ninguna";
    
    // Guardar hora de término del examen y nota chilena equivalente
    activeGuardForFinishing.examTime = new Date().toTimeString().split(' ')[0];
    activeGuardForFinishing.examEndTimeStr = activeGuardForFinishing.examTime;
    activeGuardForFinishing.grade = calculateChileanGrade(scoreFloat);
    activeGuardForFinishing.updatedAt = nextUpdatedAt(activeGuardForFinishing);

    // El PC se libera solo: al quedar el guardia "Finalizado", deriveComputers
    // ya no lo cuenta como ocupado.
    state.computers = deriveComputers(state.guards);

    upsertToAllGuards(activeGuardForFinishing);
    saveState();
    renderAll();
    
    // Cerrar modal
    const modal = document.getElementById("finish-exam-modal");
    if (modal) modal.classList.add("hidden");
    
    activePcForFinishing = null;
    activeGuardForFinishing = null;
    
    // Sincronizar pestañas
    localStorage.setItem("os10_sync_trigger", Date.now());
  });
}

if (btnCancelFinish) {
  btnCancelFinish.addEventListener("click", () => {
    const modal = document.getElementById("finish-exam-modal");
    if (modal) modal.classList.add("hidden");
    activePcForFinishing = null;
    activeGuardForFinishing = null;
  });
}

// ASSIGNMENT MODAL FLOW
async function openAssignmentModal(guardId) {
  // Traer el estado más reciente del servidor para que la disponibilidad
  // mostrada sea real (mismo dato que usará la verificación al asignar).
  if (supabaseClient) {
    try { await pollRemoteState(); } catch (_) {}
  }

  const guard = state.guards.find(g => g.id === guardId);
  if (!guard) return;

  activeGuardForAssignment = guard;
  if (assignGuardName) assignGuardName.innerText = `${guard.nombres} ${guard.apellidos}`;

  assignmentButtons.forEach(btn => {
    const pcNum = btn.getAttribute("data-pc");
    const config = state.computers[pcNum];
    const indicatorText = btn.querySelector(".pc-assign-state");

    if (config && config.status === "Ocupado") {
      btn.classList.add("disabled");
      if (indicatorText) indicatorText.innerText = "Ocupado";
    } else {
      btn.classList.remove("disabled");
      if (indicatorText) indicatorText.innerText = "Disponible";
    }
  });

  if (assignModal) assignModal.classList.remove("hidden");
}

if (btnCancelAssign) {
  btnCancelAssign.addEventListener("click", () => {
    if (assignModal) assignModal.classList.add("hidden");
    activeGuardForAssignment = null;
  });
}

assignmentButtons.forEach(btn => {
  btn.addEventListener("click", (e) => {
    const btnElem = e.currentTarget;
    if (btnElem.classList.contains("disabled")) return;
    
    const pcNum = btnElem.getAttribute("data-pc");
    assignGuardToPc(activeGuardForAssignment.id, pcNum);
  });
});

async function assignGuardToPc(guardId, pcNum) {
  const guard = state.guards.find(g => g.id === guardId);
  if (!guard) return;
  pcNum = String(pcNum);

  // Traer y FUSIONAR el estado más reciente del servidor antes de decidir,
  // usando la MISMA lógica que ve la pantalla (fusión + tombstones + gracia).
  // Así un registro fantasma del servidor ya NO bloquea la asignación.
  if (supabaseClient) {
    try {
      const { data: remote } = await supabaseClient
        .from('os10_sync').select('state')
        .eq('id', getSupabaseId(selectedDate)).maybeSingle();
      if (remote && remote.state) applyRemoteState(remote.state);
    } catch (_) { /* si falla, seguimos con lo local */ }
  }

  // Verificar contra el estado YA FUSIONADO/derivado (idéntico al que se muestra).
  const pcConfig = state.computers[pcNum];
  if (pcConfig && pcConfig.status === "Ocupado" && pcConfig.guardId !== guardId) {
    const ocup = state.guards.find(g => g.id === pcConfig.guardId);
    const quien = ocup ? `${ocup.nombres} ${ocup.apellidos}` : "otro guardia";
    alert(`El Computador ${pcNum} está ocupado por ${quien}.\n\nElija otro computador.`);
    renderAll();
    openAssignmentModal(guardId); // re-abrir con la disponibilidad actualizada
    return;
  }

  // Actualizar guardia (el PC se deriva de esto)
  guard.status = "En Examen";
  guard.pcAssigned = pcNum;
  guard.examStartTime = Date.now();
  guard.examStartTimeStr = new Date().toTimeString().split(' ')[0];
  guard.updatedAt = nextUpdatedAt(guard);

  // Nuevo ciclo de examen → permitir que el aviso de 30 min pueda mostrarse otra vez.
  if (typeof alertedTimeGuards !== "undefined") {
    alertedTimeGuards.delete(guardId);
    try { localStorage.setItem(`os10_alerted_${selectedDate}`, JSON.stringify([...alertedTimeGuards])); } catch (_) {}
  }

  state.computers = deriveComputers(state.guards);

  upsertToAllGuards(guard);
  await saveState();
  renderAll();

  // Cerrar modal
  if (assignModal) assignModal.classList.add("hidden");
  activeGuardForAssignment = null;

  // Notificar a otras pestañas
  localStorage.setItem("os10_sync_trigger", Date.now());

  // En celular: llevar la vista al Monitoreo de Computadores y hacer "rebotar"
  // el computador recién asignado para que el controlador lo vea al instante.
  highlightAssignedPc(pcNum);
}

// Desplaza la vista al PC asignado y le aplica una animación de rebote.
// Solo en pantallas de celular (donde el monitoreo queda más abajo).
function highlightAssignedPc(pcNum) {
  try {
    const monitorItem = document.getElementById(`admin-pc-monitor-${pcNum}`);
    if (!monitorItem) return;
    if (window.innerWidth >= 768) return; // solo celular

    // Esperar un tick a que el render termine antes de desplazar.
    setTimeout(() => {
      monitorItem.scrollIntoView({ behavior: "smooth", block: "center" });
      monitorItem.classList.remove("pc-just-assigned");
      void monitorItem.offsetWidth; // reinicia la animación si se repite
      monitorItem.classList.add("pc-just-assigned");
      setTimeout(() => monitorItem.classList.remove("pc-just-assigned"), 1600);
    }, 60);
  } catch (_) {}
}

// HELPER TO GENERATE EXCEL WITH INLINE STYLED HEADERS
function generateExcelBlob(guardsList, sheetName = "Reporte OS10") {
  // Sort guards by order number (los que aún no tienen ticket van al final)
  const sorted = [...guardsList].sort((a, b) => (a.orderNum || 'zzz').localeCompare(b.orderNum || 'zzz'));
  
  let tableRows = "";
  sorted.forEach((g, index) => {
    const scoreNum = parseFloat(g.scoreVal || (g.score ? g.score.replace('%', '').replace(',', '.') : '0'));
    const isFinalized = g.status === "Finalizado";
    const cellStyle = ' style="font-family:\'Segoe UI\', Arial, sans-serif;font-size:10pt;text-align:center;border:1px solid #cccccc;padding:8px;"';
    
    // Bold score styling: Green if >= 60, Red if < 60
    let scoreStyle = cellStyle;
    if (isFinalized && !isNaN(scoreNum)) {
      if (scoreNum >= 60) {
        scoreStyle = ' style="font-family:\'Segoe UI\', Arial, sans-serif;font-size:10pt;text-align:center;border:1px solid #cccccc;padding:8px;font-weight:bold;color:#15803D;background-color:#DCFCE7;"';
      } else {
        scoreStyle = ' style="font-family:\'Segoe UI\', Arial, sans-serif;font-size:10pt;text-align:center;border:1px solid #cccccc;padding:8px;font-weight:bold;color:#B91C1C;background-color:#FEE2E2;"';
      }
    }
    
    const startStr = g.examStartTimeStr || (g.examStartTime ? new Date(g.examStartTime).toTimeString().split(' ')[0] : 'N/A');
    const endStr = g.examEndTimeStr || g.examTime || 'N/A';
    const fechaStr = getGuardDate(g) || 'N/A';

    tableRows += `
      <tr>
        <td${cellStyle}>${fechaStr}</td>
        <td${cellStyle}>${g.time}</td>
        <td${cellStyle} style="font-weight:bold;">${index + 1}</td>
        <td${cellStyle}>#${g.orderNum || 'PENDIENTE'}</td>
        <td${cellStyle}>${toUpperText(g.nombres)}</td>
        <td${cellStyle}>${toUpperText(g.apellidos)}</td>
        <td${cellStyle}>${formatRut(g.rut)}</td>
        <td${cellStyle}>${g.telefono || 'N/A'}</td>
        <td${cellStyle}>${toUpperText(g.empresa)}</td>
        <td${cellStyle}>${startStr}</td>
        <td${cellStyle}>${endStr}</td>
        <td${cellStyle}>${g.status}</td>
        <td${cellStyle}>${g.pcAssigned || 'N/A'}</td>
        <td${scoreStyle}>${g.score || 'N/A'}</td>
        <td${scoreStyle}>${g.grade || 'N/A'}</td>
        <td${scoreStyle}>${g.result || 'N/A'}</td>
        <td${cellStyle}>${g.notes || 'Ninguna'}</td>
      </tr>
    `;
  });

  // Direct inline green background and white text for header columns
  const thStyle = ' style="background-color:#146314;color:#ffffff;font-family:\'Segoe UI\', Arial, sans-serif;font-size:11pt;font-weight:bold;text-align:center;border:1px solid #999999;padding:10px;text-transform:uppercase;"';

  const excelTemplate = `
    <html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:x="urn:schemas-microsoft-com:office:excel" xmlns="http://www.w3.org/TR/REC-html40">
    <head>
      <meta charset="utf-8">
      <!--[if gte mso 9]>
      <xml>
        <x:ExcelWorkbook>
          <x:ExcelWorksheets>
            <x:ExcelWorksheet>
              <x:Name>${sheetName}</x:Name>
              <x:WorksheetOptions>
                <x:DisplayGridlines/>
              </x:WorksheetOptions>
            </x:ExcelWorksheet>
          </x:ExcelWorksheets>
        </x:ExcelWorkbook>
      </xml>
      <![endif]-->
    </head>
    <body>
      <table>
        <thead>
          <tr>
            <th${thStyle}>Fecha</th>
            <th${thStyle}>Hora Llegada</th>
            <th${thStyle}>N°</th>
            <th${thStyle}>N° Orden</th>
            <th${thStyle}>Nombres</th>
            <th${thStyle}>Apellidos</th>
            <th${thStyle}>RUT</th>
            <th${thStyle}>Teléfono</th>
            <th${thStyle}>Empresa</th>
            <th${thStyle}>Hora Inicio Examen</th>
            <th${thStyle}>Hora Término Examen</th>
            <th${thStyle}>Estado</th>
            <th${thStyle}>PC Asignado</th>
            <th${thStyle}>Puntaje</th>
            <th${thStyle}>Nota</th>
            <th${thStyle}>Resultado</th>
            <th${thStyle}>Observaciones</th>
          </tr>
        </thead>
        <tbody>
          ${tableRows}
        </tbody>
      </table>
    </body>
    </html>
  `;
  return new Blob([excelTemplate], { type: "application/vnd.ms-excel;charset=utf-8;" });
}

// ABRIR PÁGINA DE MODIFICACIÓN DEL DÍA (solo escritorio, requiere PIN validado en servidor)
if (btnModificarDia) {
  btnModificarDia.addEventListener("click", async () => {
    const pin = prompt("Ingrese el PIN de administrador para acceder a Modificar:");
    if (pin === null) return;
    const ok = await verifyPinOnServer('verify_admin_pin', pin);
    if (ok === null) {
      alert("Sin conexión al servidor. La verificación requiere conexión activa.");
      return;
    }
    if (ok !== true) {
      alert("PIN incorrecto. Acceso denegado.");
      return;
    }
    const datePicker = document.getElementById("admin-date-picker");
    const dateVal = (datePicker && datePicker.value) ? datePicker.value : selectedDate;
    window.location.href = `modificar.html?date=${encodeURIComponent(dateVal)}`;
  });
}

// EXPORTAR EXCEL DIARIO (Solo los que realizaron examen en el día seleccionado)
if (btnExportCsv) {
  btnExportCsv.addEventListener("click", () => {
    // Filtrar para que solo se descarguen los guardias que finalizaron el examen en la fecha seleccionada
    const examGuards = state.guards.filter(g => g.status === "Finalizado" && getGuardDate(g) === selectedDate);
    
    if (examGuards.length === 0) {
      alert("No hay exámenes finalizados registrados para la fecha seleccionada.");
      return;
    }
    
    const blob = generateExcelBlob(examGuards, `Exámenes_${selectedDate}`);
    const url = URL.createObjectURL(blob);
    
    const link = document.createElement("a");
    link.setAttribute("href", url);
    link.setAttribute("download", `Reporte_Examenes_OS10_${selectedDate}.xls`);
    link.style.visibility = 'hidden';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  });
}

// EXPORTAR BASE DE DATOS COMPLETA CONSOLIDADA (HISTÓRICO REAL DE TODOS LOS DIAS - DEDUPLICADO POR RUT)
if (btnExportConsolidated) {
  btnExportConsolidated.addEventListener("click", async () => {
    let mergedMap = new Map();

    const addOrMergeGuard = (g) => {
      if (!g.rut) return;
      const rutKey = cleanRut(g.rut);
      if (mergedMap.has(rutKey)) {
        const existing = mergedMap.get(rutKey);
        // Si el nuevo registro es "Finalizado" o tiene más datos, preferirlo
        const existingIsFinalized = existing.status === "Finalizado";
        const newIsFinalized = g.status === "Finalizado";
        if (!existingIsFinalized && newIsFinalized) {
          mergedMap.set(rutKey, g);
        } else if (existingIsFinalized && !newIsFinalized) {
          // Mantener existente
        } else {
          // Si ambos tienen el mismo estado, comparar marcas de tiempo en el ID para conservar el más nuevo
          const existingTs = existing.id && existing.id.startsWith('g_') ? parseInt(existing.id.replace('g_', ''), 10) : 0;
          const newTs = g.id && g.id.startsWith('g_') ? parseInt(g.id.replace('g_', ''), 10) : 0;
          if (newTs > existingTs) {
            mergedMap.set(rutKey, g);
          }
        }
      } else {
        mergedMap.set(rutKey, g);
      }
    };

    // 1. Cargar desde Supabase (si está configurado)
    if (supabaseClient) {
      try {
        const { data, error } = await supabaseClient
          .from('os10_sync')
          .select('id, state');
          
        if (!error && data) {
          data.forEach(row => {
            // Filtrar filas de días reales (id es YYYYMMDD, ej: de 8 dígitos y no 99999999)
            if (row.id && row.id !== 1 && row.id !== 99999999 && row.id.toString().length === 8) {
              if (row.state && row.state.guards) {
                row.state.guards.forEach(g => {
                  addOrMergeGuard(g);
                });
              }
            }
          });
        }
      } catch (e) {
        console.log("Error al obtener histórico de Supabase:", e);
      }
    }

    // 2. Combinar con localStorage (para asegurar datos locales offline)
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key && key.startsWith("os10_guards_")) {
        try {
          const guards = JSON.parse(localStorage.getItem(key)) || [];
          guards.forEach(g => {
            addOrMergeGuard(g);
          });
        } catch (e) {}
      }
    }

    // 3. Fallback final con state.allGuards
    if (state.allGuards) {
      state.allGuards.forEach(g => {
        addOrMergeGuard(g);
      });
    }

    const allGuardsList = Array.from(mergedMap.values());

    if (allGuardsList.length === 0) {
      alert("La base de datos consolidada no contiene registros.");
      return;
    }

    const blob = generateExcelBlob(allGuardsList, "BD Consolidada");
    const url = URL.createObjectURL(blob);
    
    const link = document.createElement("a");
    link.setAttribute("href", url);
    link.setAttribute("download", `Base_Datos_Consolidada_OS10.xls`);
    link.style.visibility = 'hidden';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  });
}

// RESET QUEUE FOR THE DAY
// Limpia solo la fila activa (En Espera / En Examen) y libera los PCs.
// Los registros Finalizados se conservan como historial del día.
// Requiere el PIN de admin para ejecutarse.
if (btnResetQueue) {
  btnResetQueue.addEventListener("click", async () => {
    const pin = prompt("Ingrese el PIN de administrador para reiniciar la fila del día.\n\nSe limpiarán los guardias En Espera / En Examen y se liberarán los PCs.\nLos registros Finalizados se conservarán como historial del día.");
    if (pin === null) return;
    const okPin = await verifyPinOnServer('verify_admin_pin', pin);
    if (okPin === null) {
      alert("Sin conexión al servidor. La verificación requiere conexión activa.");
      return;
    }
    if (okPin !== true) {
      alert("PIN incorrecto. La fila no fue reiniciada.");
      return;
    }

    const confirmReset = confirm("¿Confirma reiniciar la fila del día?\n\n• Los guardias En Espera / En Examen serán borrados.\n• Los Finalizados se mantendrán visibles como historial del día.");
    if (!confirmReset) return;

    // Doble seguridad: reiniciar el día es destructivo → requiere clave maestra (validada en servidor)
    if (!(await requireMasterPin("reiniciar la fila del día (acción destructiva)"))) return;

    // COMPORTAMIENTO SEGURO: SIEMPRE conservar los Finalizados como historial.
    // Nunca se tocan sin acción explícita del admin (edición o eliminación individual).
    for (const g of state.guards) {
      if (g.status !== "Finalizado") markGuardDeleted(g.id);
    }
    state.guards = state.guards.filter(g => g.status === "Finalizado");
    state.computers = {
      1: { status: "Disponible", guardId: null },
      2: { status: "Disponible", guardId: null },
      3: { status: "Disponible", guardId: null },
      4: { status: "Disponible", guardId: null }
    };
    await saveState();

    // Reset de numeración: SOLO se ofrece cuando el día está completamente vacío
    // (sin Finalizados). Requiere que el admin escriba la palabra RESETEAR para
    // confirmar — evita reset accidental con doble Enter.
    if (supabaseClient && selectedDate === getLocalDateString() && state.guards.length === 0) {
      const confirmWord = prompt("La fila del día está vacía.\n\n¿Reiniciar también la numeración de tickets para que el próximo registro sea #001?\n\nEscriba RESETEAR (en mayúsculas) para confirmar, o cancele para dejar la numeración como está.");
      if (confirmWord && confirmWord.trim().toUpperCase() === "RESETEAR") {
        try {
          const { error } = await supabaseClient.rpc('reset_ticket_counter', { p_date: selectedDate });
          if (error) {
            console.error('Error en reset_ticket_counter RPC:', error);
            alert("La numeración no pudo reiniciarse en el servidor. Revise la consola.");
          } else {
            alert("Numeración reiniciada. El próximo registro será #001.");
          }
        } catch (err) {
          console.error('Error al llamar reset_ticket_counter:', err);
          alert("Error al conectar con el servidor para reiniciar la numeración.");
        }
      }
    }

    renderAll();
    localStorage.setItem("os10_sync_trigger", Date.now());
  });
}
