'use strict';

// Datos: todo se guarda en este dispositivo (localStorage), así funciona sin conexión.
const STORAGE_KEY = 'miruta-v1';
const CATEGORIES = [
  'Atracción turística', 'Compras', 'Lavandería', 'Parking', 'Restaurante',
  'Supermercado', 'Telefonía', 'Transporte', 'Visa', 'Otros',
].sort(new Intl.Collator('es').compare);
const IDEA_TYPES = { turismo: 'Turismo', restauracion: 'Restauración', transporte: 'Transporte' };
const MONTHS_SHORT = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
const eurFormat = new Intl.NumberFormat('es-ES', { style: 'currency', currency: 'EUR' });

// Gestos de las filas: deslizar a la izquierda para eliminar, asa (o pulsación prolongada) para ordenar
const LONG_PRESS_MS = 350;       // pulsación prolongada para empezar a mover
const MOVE_TOLERANCE = 10;       // px de movimiento que se interpretan como scroll
const EDGE = 60;                 // px desde el borde de la pantalla que activan el autoscroll
const SCROLL_STEP = 6;
const SWIPE_REVEAL = 84;         // px que queda abierto el botón Eliminar
const SWIPE_DELETE_RATIO = 0.55; // fracción del ancho a partir de la cual se elimina al soltar
const REMOVE_MS = 360;           // duración de la animación de borrado (ver .item.removing)
const GRIP_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true">' +
  [[9, 6], [15, 6], [9, 12], [15, 12], [9, 18], [15, 18]]
    .map(([x, y]) => `<circle cx="${x}" cy="${y}" r="1.6" fill="currentColor"/>`).join('') +
  '</svg>';

let db = loadDb();
let current = null;              // viaje abierto
let ideaFilter = 'todas';
let listSort = 'start';          // orden del listado de viajes: 'start' o 'name'
let sheet = null;                // ventana de elemento abierta: { key, isNew, draft }
let tripDialogState = null;      // ventana de viaje abierta: { editing, range }
const calendarMonth = new Map(); // clave de calendario -> mes mostrado ('YYYY-MM')

// ---------- Utilidades ----------
const $ = (selector) => document.querySelector(selector);
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const eur = (n) => eurFormat.format(n || 0);
const num = (v) => { const n = parseFloat(v); return Number.isFinite(n) ? n : 0; };
// "1 jun": día y tres primeras letras del mes en minúsculas, sin año
const fmtDayMonth = (iso) => {
  if (!iso) return '—';
  const [, m, d] = iso.split('-').map(Number);
  return `${d} ${MONTHS_SHORT[m - 1]}`;
};
const toDayNumber = (iso) => { const [y, m, d] = iso.split('-').map(Number); return Date.UTC(y, m - 1, d) / 86400000; };
const daysBetween = (a, b) => (a && b ? toDayNumber(b) - toDayNumber(a) : null);
const nightsBetween = (a, b) => { const diff = daysBetween(a, b); return diff > 0 ? diff : 0; };
const tripDays = (t) => { const diff = daysBetween(t.start, t.end); return diff === null || diff < 0 ? 0 : diff + 1; };

function loadDb() {
  try {
    const data = JSON.parse(localStorage.getItem(STORAGE_KEY));
    if (!data || !Array.isArray(data.trips)) return { trips: [] };
    // Los gastos se ordenaban solos por día; ahora el orden es manual y parte de ese
    if (!data.manualOrder) {
      data.trips.forEach((t) => (t.expenses || []).sort((a, b) => (parseFloat(a.day) || 0) - (parseFloat(b.day) || 0)));
      data.manualOrder = true;
    }
    return data;
  } catch {
    return { trips: [] };
  }
}

const save = () => localStorage.setItem(STORAGE_KEY, JSON.stringify(db));

// ---------- Calendario de rango (viajes y alojamientos) ----------
// range = { checkin, checkout }; key = clave para recordar el mes que se muestra
function shownMonth(range, key) {
  if (calendarMonth.has(key)) return calendarMonth.get(key);
  if (range.checkin) return range.checkin.slice(0, 7);
  const today = new Date();
  return `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}`;
}

function shiftMonth(ym, delta) {
  const [y, m] = ym.split('-').map(Number);
  const d = new Date(y, m - 1 + delta, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

// Primer toque = entrada, segundo toque = salida
function pickDay(range, iso) {
  if (!range.checkin || range.checkout || iso <= range.checkin) {
    range.checkin = iso;
    range.checkout = '';
  } else {
    range.checkout = iso;
  }
}

function calendarHtml(range, key) {
  const ym = shownMonth(range, key);
  const [y, m] = ym.split('-').map(Number);
  const offset = (new Date(y, m - 1, 1).getDay() + 6) % 7; // la semana empieza en lunes
  const days = new Date(y, m, 0).getDate();
  const cells = Array.from({ length: offset }, () => '<span></span>');
  for (let d = 1; d <= days; d++) {
    const iso = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    const classes = ['day'];
    if (iso === range.checkin) classes.push('start');
    if (iso === range.checkout) classes.push('end');
    if (range.checkin && range.checkout && iso > range.checkin && iso < range.checkout) classes.push('between');
    cells.push(`<button type="button" class="${classes.join(' ')}" data-day="${iso}">${d}</button>`);
  }
  const monthTitle = new Date(y, m - 1, 1).toLocaleDateString('es-ES', { month: 'long', year: 'numeric' });
  const title = monthTitle.charAt(0).toUpperCase() + monthTitle.slice(1);
  return `
    <div class="cal">
      <div class="cal-head">
        <button type="button" data-nav="-1" aria-label="Mes anterior">‹</button>
        <span>${title}</span>
        <button type="button" data-nav="1" aria-label="Mes siguiente">›</button>
      </div>
      <div class="cal-grid">
        ${['L', 'M', 'X', 'J', 'V', 'S', 'D'].map((d) => `<span class="wd">${d}</span>`).join('')}
        ${cells.join('')}
      </div>
    </div>`;
}

// ---------- Pantalla 1: listado de viajes ----------
const byStart = (a, b) => (a.start || '9999').localeCompare(b.start || '9999') || a.name.localeCompare(b.name, 'es');
const byName = (a, b) => a.name.localeCompare(b.name, 'es');

function tripCardHtml(t) {
  const days = tripDays(t);
  return `
    <div class="trip-card" data-trip="${t.id}">
      <a class="trip-main" href="#/trip/${t.id}">
        <strong>${esc(t.name)}</strong>
        <span class="muted">${fmtDayMonth(t.start)} - ${fmtDayMonth(t.end)}${days ? ` · ${days} días` : ''}</span>
      </a>
      <div class="trip-actions">
        <button type="button" data-edit>Editar</button>
        <button type="button" class="danger" data-delete>Eliminar</button>
      </div>
    </div>`;
}

function renderList() {
  const trips = [...db.trips].sort(listSort === 'name' ? byName : byStart);
  $('#tripList').innerHTML = trips.length
    ? trips.map(tripCardHtml).join('')
    : '<p class="empty">Aún no tienes viajes. Pulsa + para crear el primero.</p>';
  document.querySelectorAll('#sortBar button').forEach((b) => b.classList.toggle('on', b.dataset.sort === listSort));
}

function createTrip(name, start, end) {
  const trip = { id: uid(), name, start, end, transports: [], stays: [], todos: [], expenses: [], ideas: [], notes: '' };
  db.trips.push(trip);
  save();
  return trip;
}

// ---------- Ventana de viaje (nuevo o editar) ----------
function refreshTripDialog() {
  const { range } = tripDialogState;
  $('#tripCal').innerHTML = calendarHtml(range, 'trip');
  let text = 'Elige la fecha de inicio y la de regreso';
  if (range.checkin && range.checkout) {
    const days = daysBetween(range.checkin, range.checkout) + 1;
    text = `${fmtDayMonth(range.checkin)} - ${fmtDayMonth(range.checkout)} · ${days} días`;
  } else if (range.checkin) {
    text = `Inicio: ${fmtDayMonth(range.checkin)}. Elige la fecha de regreso`;
  }
  $('#tripRange').textContent = text;
}

function openTripDialog(trip = null) {
  tripDialogState = { editing: trip, range: { checkin: trip ? trip.start : '', checkout: trip ? trip.end : '' } };
  calendarMonth.delete('trip');
  $('#tripDialogTitle').textContent = trip ? 'Editar viaje' : 'Nuevo viaje';
  $('#tripName').value = trip ? trip.name : '';
  refreshTripDialog();
  $('#tripDialog').showModal();
}

$('#tripCal').addEventListener('click', (e) => {
  const { range } = tripDialogState;
  const day = e.target.closest('[data-day]');
  const nav = e.target.closest('[data-nav]');
  if (day) pickDay(range, day.dataset.day);
  else if (nav) calendarMonth.set('trip', shiftMonth(shownMonth(range, 'trip'), Number(nav.dataset.nav)));
  else return;
  refreshTripDialog();
});

$('#tripForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const name = $('#tripName').value.trim();
  const { editing, range } = tripDialogState;
  if (!name) { $('#tripName').focus(); return; }
  if (!range.checkin || !range.checkout) {
    $('#tripRange').textContent = 'Elige también la fecha de regreso';
    return;
  }
  if (editing) {
    Object.assign(editing, { name, start: range.checkin, end: range.checkout });
    save();
    $('#tripDialog').close();
    renderList();
  } else {
    createTrip(name, range.checkin, range.checkout);
    $('#tripDialog').close();
    renderList();
  }
});

$('#cancelTrip').addEventListener('click', () => $('#tripDialog').close());

$('#addTrip').addEventListener('click', () => openTripDialog());

$('#sortBar').addEventListener('click', (e) => {
  const btn = e.target.closest('[data-sort]');
  if (!btn) return;
  listSort = btn.dataset.sort;
  renderList();
});

$('#tripList').addEventListener('click', (e) => {
  const card = e.target.closest('[data-trip]');
  if (!card) return;
  const trip = db.trips.find((t) => t.id === card.dataset.trip);
  if (!trip) return;
  if (e.target.closest('[data-edit]')) {
    openTripDialog(trip);
  } else if (e.target.closest('[data-delete]')) {
    if (!confirm(`¿Eliminar "${trip.name}" y todos sus datos? No se puede deshacer.`)) return;
    db.trips = db.trips.filter((t) => t !== trip);
    save();
    renderList();
  }
});

// ---------- Plantillas de visualización (una línea, sin inputs) ----------
// Fila deslizable: detrás queda el botón rojo Eliminar; a la derecha, el asa para ordenar
const expanded = new Set(); // ids de filas desplegadas con un toque (solo mientras la app está abierta)
const itemHtml = (id, cls, inner) => `
  <div class="item${expanded.has(id) ? ' expanded' : ''}" data-id="${id}">
    <button type="button" class="swipe-delete" tabindex="-1"><span>Eliminar</span></button>
    <div class="row-view ${cls}">${inner}<span class="grip">${GRIP_ICON}</span></div>
  </div>`;

const dotButton = (ok) => `<button type="button" class="dot-btn" data-toggle aria-label="${ok ? 'OK' : 'Pendiente'}"><span class="dot${ok ? ' ok' : ''}"></span></button>`;

const stayCalcText = (s) => {
  const nights = nightsBetween(s.checkin, s.checkout);
  return nights
    ? `${nights} ${nights === 1 ? 'noche' : 'noches'} · ${eur(num(s.total) / nights)} la noche`
    : '— noches';
};

// ---------- Piezas de la ventana de introducción ----------
const statePicker = (ok, [yes, no] = ['✓ OK', '● Pendiente']) => `
  <span class="field-label">Estado</span>
  <div class="seg">
    <button type="button" data-state="ok" class="${ok ? 'on ok' : ''}">${yes}</button>
    <button type="button" data-state="pend" class="${ok ? '' : 'on pend'}">${no}</button>
  </div>`;

// Botones que muestran todas las opciones a la vez; el valor elegido se guarda en el campo indicado
const chipPicker = (field, options, selected, layout) => `
  <div class="chips ${layout}" data-chips="${field}">
    ${options.map(([value, label]) => `<button type="button" data-val="${esc(value)}" class="${value === selected ? 'on' : ''}">${esc(label)}</button>`).join('')}
  </div>`;

// ---------- Secciones: cómo se ven (lista) y cómo se introducen (ventana) ----------
const SECTIONS = {
  transports: {
    title: ['Nuevo desplazamiento', 'Editar desplazamiento'],
    list: '#listDesp',
    empty: 'Sin desplazamientos todavía. Pulsa + para añadir uno.',
    items: () => current.transports,
    blank: () => ({ date: '', from: '', to: '', cost: 0, ok: false }),
    required: [],
    row: (t) => itemHtml(t.id, '', `
        <span class="when">${fmtDayMonth(t.date)}</span>
        <span class="what">${esc(t.from) || '—'} - ${esc(t.to) || '—'}</span>
        <span class="cost">${t.cost ? eur(t.cost) : ''}</span>
        ${dotButton(t.ok)}`),
    form: (d) => `
      <label>Día<input type="date" data-f="date" value="${esc(d.date)}"></label>
      <div class="row2">
        <label>Origen<input type="text" data-f="from" placeholder="Barcelona" value="${esc(d.from)}"></label>
        <label>Destino<input type="text" data-f="to" placeholder="Milán" value="${esc(d.to)}"></label>
      </div>
      <label>Coste (€)<input type="number" inputmode="decimal" min="0" step="0.01" data-f="cost" value="${d.cost || ''}"></label>
      ${statePicker(d.ok)}`,
  },

  stays: {
    title: ['Nuevo alojamiento', 'Editar alojamiento'],
    list: '#listAloj',
    empty: 'Sin alojamientos todavía. Pulsa + para añadir uno.',
    items: () => current.stays,
    blank: () => ({ checkin: '', checkout: '', location: '', total: 0, ok: false }),
    required: [],
    row: (s) => itemHtml(s.id, '', `
        <span class="when">${fmtDayMonth(s.checkin)} - ${fmtDayMonth(s.checkout)}</span>
        <span class="what">${esc(s.location) || '—'}</span>
        ${dotButton(s.ok)}`),
    form: (d) => `
      <div id="calHost">${calendarHtml(d, d.id)}</div>
      <label>Ubicación<input type="text" data-f="location" placeholder="París" value="${esc(d.location)}"></label>
      <label>Total (€)<input type="number" inputmode="decimal" min="0" step="0.01" data-f="total" value="${d.total || ''}"></label>
      <p class="muted" id="sheetCalc">${stayCalcText(d)}</p>
      ${statePicker(d.ok)}`,
  },

  todos: {
    title: ['Nueva tarea', 'Editar tarea'],
    list: '#listHacer',
    empty: 'Nada por hacer. Pulsa + para añadir algo.',
    items: () => current.todos,
    blank: () => ({ text: '', ok: false }),
    required: ['text'],
    row: (x) => itemHtml(x.id, 'wrap', `
        ${dotButton(x.ok)}
        <span class="what">${esc(x.text)}</span>`),
    form: (d) => `
      <label>Qué hay que hacer<input type="text" data-f="text" placeholder="Reservar hotel en Múnich" value="${esc(d.text)}"></label>
      ${statePicker(d.ok, ['✓ Hecho', '● Pendiente'])}`,
  },

  expenses: {
    title: ['Nuevo gasto', 'Editar gasto'],
    list: '#listVida',
    empty: 'Sin gastos todavía. Pulsa + para añadir uno.',
    items: () => current.expenses,
    blank: () => ({ day: Math.max(1, ...current.expenses.map((x) => num(x.day))), amount: 0, category: '', note: '' }),
    required: [],
    row: (x) => itemHtml(x.id, 'roomy', `
        <span class="when">Día ${x.day}</span>
        <span class="what">${esc(x.category) || 'Sin categoría'}${x.note ? ` · ${esc(x.note)}` : ''}</span>
        <span class="cost">${eur(x.amount)}</span>`),
    form: (d) => `
      <div class="row2">
        <label>Día del viaje<input type="number" inputmode="numeric" min="1" step="1" data-f="day" value="${d.day}"></label>
        <label>Importe (€)<input type="number" inputmode="decimal" min="0" step="0.01" data-f="amount" value="${d.amount || ''}"></label>
      </div>
      <span class="field-label">Categoría</span>
      ${chipPicker('category', CATEGORIES.map((c) => [c, c]), d.category, 'chips-cat')}
      <label>Explicación<input type="text" data-f="note" placeholder="Bicicleta París" value="${esc(d.note)}"></label>`,
  },

  ideas: {
    title: ['Nueva idea', 'Editar idea'],
    list: '#listIdeas',
    empty: 'Sin ideas en esta categoría.',
    items: () => current.ideas.filter((i) => ideaFilter === 'todas' || i.type === ideaFilter),
    blank: () => ({ text: '', type: ideaFilter === 'todas' ? 'turismo' : ideaFilter }),
    required: ['text'],
    row: (x) => itemHtml(x.id, 'stacked', `
        <span class="stack">
          <span class="what">${esc(x.text)}</span>
          <span class="when">${IDEA_TYPES[x.type] || ''}</span>
        </span>`),
    // Tipo arriba y debajo un cuadro amplio para escribir textos largos
    tall: true,
    form: (d) => `
      ${chipPicker('type', Object.entries(IDEA_TYPES), d.type, 'chips-row')}
      <textarea class="idea-text" data-f="text" placeholder="Escribe la idea…" aria-label="Idea">${esc(d.text)}</textarea>`,
  },
};

function renderSection(key) {
  const cfg = SECTIONS[key];
  if (openRow && $(cfg.list).contains(openRow)) openRow = null;
  const items = cfg.items();
  $(cfg.list).innerHTML = items.length
    ? items.map(cfg.row).join('')
    : `<p class="muted">${cfg.empty}</p>`;
}

// ---------- Totales (se recalculan al cambiar cualquier dato) ----------
function updateTotals() {
  const sum = (list, field) => list.reduce((acc, x) => acc + num(x[field]), 0);
  const desp = sum(current.transports, 'cost');
  const aloj = sum(current.stays, 'total');
  const vida = sum(current.expenses, 'amount');
  const dayCount = tripDays(current) || Math.max(1, ...current.expenses.map((x) => num(x.day)));

  $('#sumDesp').textContent = eur(desp);
  $('#sumAloj').textContent = eur(aloj);
  $('#sumVida').textContent = eur(vida);
  $('#mediaVida').textContent = `${eur(vida / dayCount)} / día`;
  $('#resDesp').textContent = eur(desp);
  $('#resAloj').textContent = eur(aloj);
  $('#resVida').textContent = eur(vida);
  $('#resTotal').textContent = eur(desp + aloj + vida);
}

// ---------- Pestañas y cabecera del viaje ----------
// "Juntos" muestra Moverse, Dormir y Hacer a la vez; cualquier pestaña vuelve a un solo apartado
const GROUP_TABS = ['desp', 'aloj', 'hacer'];
let activeTab = 'desp';
let grouped = false;

function paintPanels() {
  document.querySelectorAll('#tabs button').forEach((b) => b.classList.toggle('on', grouped ? GROUP_TABS.includes(b.dataset.tab) : b.dataset.tab === activeTab));
  document.querySelectorAll('[data-panel]').forEach((p) => { p.hidden = grouped ? !GROUP_TABS.includes(p.dataset.panel) : p.dataset.panel !== activeTab; });
  $('#juntosBtn').classList.toggle('on', grouped);
  $('#juntosBtn').setAttribute('aria-pressed', String(grouped));
}

function showTab(tab) {
  activeTab = tab;
  grouped = false;
  paintPanels();
  window.scrollTo(0, 0);
}

$('#juntosBtn').addEventListener('click', () => {
  grouped = !grouped;
  paintPanels();
  window.scrollTo(0, 0);
});

function paintFilters() {
  document.querySelectorAll('#ideaFilters button').forEach((b) => b.classList.toggle('on', b.dataset.filter === ideaFilter));
}

function paintTripHeader() {
  $('#tripTitle').textContent = current.name || 'Sin nombre';
  const days = tripDays(current);
  $('#tripDates').textContent = `${fmtDayMonth(current.start)} - ${fmtDayMonth(current.end)}${days ? ` · ${days} días` : ''}`;
}

// ---------- Apertura de un viaje y pantallas ----------
function openTrip(trip) {
  current = trip;
  calendarMonth.clear();
  ideaFilter = 'todas';
  $('#listView').hidden = true;
  $('#tripView').hidden = false;
  paintTripHeader();
  $('#tripNotes').value = trip.notes;
  paintFilters();
  Object.keys(SECTIONS).forEach(renderSection);
  updateTotals();
  showTab('desp');
}

function showList() {
  current = null;
  $('#tripView').hidden = true;
  $('#listView').hidden = false;
  renderList();
}

function route() {
  const match = location.hash.match(/^#\/trip\/([\w-]+)$/);
  const trip = match && db.trips.find((t) => t.id === match[1]);
  if (trip) return openTrip(trip);
  if (match) { location.hash = '#/'; return; }
  showList();
}

// ---------- Ventana de elemento (alta y edición) ----------
function openSheet(key, item, isNew) {
  const cfg = SECTIONS[key];
  sheet = { key, isNew, draft: { ...item } };
  $('#sheetTitle').textContent = cfg.title[isNew ? 0 : 1];
  $('#sheetBody').innerHTML = cfg.form(sheet.draft);
  $('#sheetDelete').hidden = isNew;
  $('#sheetDialog').classList.toggle('tall', !!cfg.tall);
  $('#sheetDialog').showModal();
  const area = $('#sheetBody textarea');
  if (area) {
    fitTextarea();
    if (isNew) area.focus();
  }
}

// El cuadro de texto ocupa el alto que queda visible por encima del teclado
function fitTextarea() {
  const area = sheet && $('#sheetBody textarea');
  if (!area) return;
  const vv = window.visualViewport;
  const visibleBottom = vv ? vv.offsetTop + vv.height : window.innerHeight;
  const foot = $('#sheetForm .sheet-foot').offsetHeight + 28;
  const height = visibleBottom - area.getBoundingClientRect().top - foot;
  area.style.height = `${Math.round(Math.max(140, Math.min(height, window.innerHeight * 0.6)))}px`;
}

if (window.visualViewport) {
  window.visualViewport.addEventListener('resize', fitTextarea);
  window.visualViewport.addEventListener('scroll', fitTextarea);
}

function closeSheet() {
  $('#sheetDialog').close();
}

function refreshCalendar() {
  $('#calHost').innerHTML = calendarHtml(sheet.draft, sheet.draft.id);
  $('#sheetCalc').textContent = stayCalcText(sheet.draft);
}

// Los campos se guardan en el borrador al escribir; el guardado real es con "Guardar"
function setDraft(el) {
  const field = el.dataset.f;
  if (!field || !sheet) return;
  sheet.draft[field] = el.type === 'number' ? num(el.value) : el.value;
  if (sheet.key === 'stays') $('#sheetCalc').textContent = stayCalcText(sheet.draft);
}

$('#sheetBody').addEventListener('input', (e) => setDraft(e.target));
$('#sheetBody').addEventListener('change', (e) => setDraft(e.target));

$('#sheetBody').addEventListener('click', (e) => {
  if (!sheet) return;
  const day = e.target.closest('[data-day]');
  const nav = e.target.closest('[data-nav]');
  const state = e.target.closest('[data-state]');
  const chip = e.target.closest('[data-val]');
  if (day) {
    pickDay(sheet.draft, day.dataset.day);
    refreshCalendar();
  } else if (nav) {
    calendarMonth.set(sheet.draft.id, shiftMonth(shownMonth(sheet.draft, sheet.draft.id), Number(nav.dataset.nav)));
    refreshCalendar();
  } else if (state) {
    sheet.draft.ok = state.dataset.state === 'ok';
    state.parentElement.querySelectorAll('button').forEach((b) => {
      b.className = b === state ? (sheet.draft.ok ? 'on ok' : 'on pend') : '';
    });
  } else if (chip) {
    const group = chip.closest('[data-chips]');
    sheet.draft[group.dataset.chips] = chip.dataset.val;
    group.querySelectorAll('[data-val]').forEach((b) => b.classList.toggle('on', b === chip));
  }
});

$('#sheetForm').addEventListener('submit', (e) => {
  e.preventDefault();
  if (!sheet) return;
  const { key, isNew, draft } = sheet;
  const missing = SECTIONS[key].required.find((f) => !String(draft[f] ?? '').trim());
  if (missing) {
    $(`#sheetBody [data-f="${missing}"]`).focus();
    return;
  }
  const list = current[key];
  const index = list.findIndex((x) => x.id === draft.id);
  if (index < 0) list.push(draft);
  else list[index] = draft;
  save();
  closeSheet();
  renderSection(key);
  updateTotals();
});

$('#sheetDelete').addEventListener('click', () => {
  if (!sheet || !confirm('¿Eliminar este elemento?')) return;
  const key = sheet.key;
  current[key] = current[key].filter((x) => x.id !== sheet.draft.id);
  save();
  closeSheet();
  renderSection(key);
  updateTotals();
});

$('#sheetCancel').addEventListener('click', closeSheet);
$('#sheetDialog').addEventListener('close', () => { sheet = null; });

// ---------- Eventos de cada apartado ----------
// Un toque despliega (o pliega) el texto si no cabe; doble toque abre su ventana;
// tocar el círculo cambia el estado sin abrirla.
const DOUBLE_TAP_MS = 350;
let lastTap = null;         // { id, time, wasExpanded } del último toque en una fila

const isCut = (el) => !!el && (el.scrollHeight > el.clientHeight + 1 || el.scrollWidth > el.clientWidth + 1);

function setExpanded(row, on) {
  row.classList.toggle('expanded', on);
  if (on) expanded.add(row.dataset.id);
  else expanded.delete(row.dataset.id);
}

Object.entries(SECTIONS).forEach(([key, cfg]) => {
  $(cfg.list).addEventListener('click', (e) => {
    if (suppressClick) {
      suppressClick = false;
      return;
    }
    if (openRow) {
      if (e.target.closest('.swipe-delete') && openRow.contains(e.target)) removeItem(openRow);
      else closeSwipe();
      return;
    }
    const row = e.target.closest('[data-id]');
    if (!row) return;
    const item = current[key].find((x) => x.id === row.dataset.id);
    if (!item) return;
    if (e.target.closest('[data-toggle]')) {
      item.ok = !item.ok;
      save();
      renderSection(key);
      updateTotals();
      return;
    }
    const now = Date.now();
    if (lastTap && lastTap.id === item.id && now - lastTap.time < DOUBLE_TAP_MS) {
      setExpanded(row, lastTap.wasExpanded); // el primer toque no cuenta como desplegar
      lastTap = null;
      openSheet(key, item, false);
      return;
    }
    const isOpen = row.classList.contains('expanded');
    lastTap = { id: item.id, time: now, wasExpanded: isOpen };
    if (isOpen || isCut(row.querySelector('.what'))) setExpanded(row, !isOpen);
  });
});

// ---------- Gestos: deslizar a la izquierda para eliminar; arrastrar el asa (o mantener
// pulsada la fila) y mover arriba/abajo para ordenar ----------
let touch = null;     // estado del gesto táctil en curso
let openRow = null;   // fila con el botón Eliminar descubierto
let suppressClick = false;

const sectionOfList = (list) => Object.keys(SECTIONS).find((key) => $(SECTIONS[key].list) === list);

Object.values(SECTIONS).forEach((cfg) => {
  const list = $(cfg.list);
  list.addEventListener('touchstart', onTouchStart, { passive: true });
  list.addEventListener('touchmove', onTouchMove, { passive: false });
  list.addEventListener('touchend', endTouch);
  list.addEventListener('touchcancel', endTouch);
});

function onTouchStart(e) {
  suppressClick = false;
  if (e.touches.length !== 1) {
    endTouch();
    return;
  }
  const row = e.target.closest('.item');
  if (openRow && row !== openRow) {
    // Tocar fuera de la fila abierta solo la cierra
    closeSwipe();
    suppressClick = true;
    return;
  }
  if (!row || row.classList.contains('removing')) return;
  const t = e.touches[0];
  const grip = row !== openRow && !!e.target.closest('.grip');
  touch = {
    row,
    list: row.parentElement,
    grip,
    decided: false, // desde el asa: ya se sabe si el gesto es ordenar o eliminar
    startX: t.clientX,
    startY: t.clientY,
    lastY: t.clientY,
    dragging: false,
    grabOffset: 0,
    translate: 0,
    frame: 0,
    swiping: false,
    swipeBase: row === openRow ? -SWIPE_REVEAL : 0,
    swipeX: 0,
    timer: row === openRow || grip ? 0 : setTimeout(startDrag, LONG_PRESS_MS),
  };
  if (grip) startDrag(); // el asa mueve la fila al instante, sin pulsación prolongada
}

// Un toque fuera de la fila abierta (en cualquier parte) la cierra
document.addEventListener('touchstart', (e) => {
  if (openRow && !openRow.parentElement.contains(e.target)) closeSwipe();
}, { passive: true });

function onTouchMove(e) {
  if (!touch) return;
  const t = e.touches[0];
  touch.lastY = t.clientY;

  if (touch.swiping) {
    if (e.cancelable) e.preventDefault();
    moveSwipe(t.clientX);
    return;
  }

  const dx = t.clientX - touch.startX;
  const dy = t.clientY - touch.startY;
  const moved = Math.abs(dx) > MOVE_TOLERANCE || Math.abs(dy) > MOVE_TOLERANCE;
  const leftwards = Math.abs(dx) > Math.abs(dy) && (dx < 0 || touch.swipeBase);

  if (!touch.dragging) {
    if (!moved) return;
    clearTimeout(touch.timer);
    // Movimiento antes de la pulsación prolongada: hacia la izquierda (o sobre la fila
    // ya abierta) es deslizar para eliminar; cualquier otro es un scroll normal
    if (leftwards) {
      if (e.cancelable) e.preventDefault();
      startSwipe(t.clientX);
    } else {
      touch = null;
    }
    return;
  }

  if (e.cancelable) e.preventDefault(); // evita que la página se desplace mientras arrastras
  // Desde el asa también se puede deslizar a la izquierda para eliminar
  if (touch.grip && !touch.decided && moved) {
    touch.decided = true;
    if (leftwards) {
      cancelDrag();
      startSwipe(t.clientX);
      return;
    }
  }
  moveDrag(t.clientY);
}

function startSwipe(x) {
  touch.swiping = true;
  touch.startX = x; // la fila empieza a moverse desde aquí, sin salto
  touch.swipeX = touch.swipeBase;
  suppressClick = true;
  touch.row.classList.add('swiping');
}

function moveSwipe(x) {
  const { row } = touch;
  touch.swipeX = Math.max(-row.offsetWidth, Math.min(0, touch.swipeBase + x - touch.startX));
  setSwipeOffset(row, touch.swipeX);
}

// Un deslizamiento corto deja abierto el botón Eliminar; uno largo elimina directamente
function finishSwipe(cancelled) {
  const { row, swipeX } = touch;
  row.classList.remove('swiping');
  if (!cancelled && swipeX < -row.offsetWidth * SWIPE_DELETE_RATIO) {
    removeItem(row);
  } else if (swipeX < -SWIPE_REVEAL / 2) {
    setSwipeOffset(row, -SWIPE_REVEAL);
    openRow = row;
  } else {
    closeSwipe(row);
  }
}

function setSwipeOffset(row, x) {
  const button = row.querySelector('.swipe-delete');
  // Pasado el umbral de borrado, el texto salta al borde izquierdo para avisar
  const full = x < -row.offsetWidth * SWIPE_DELETE_RATIO;
  row.querySelector('.row-view').style.transform = x ? `translate3d(${x}px, 0, 0)` : '';
  button.style.width = `${-x}px`;
  button.firstChild.style.transform = full ? `translate3d(${x + SWIPE_REVEAL}px, 0, 0)` : '';
}

function closeSwipe(row = openRow) {
  if (!row) return;
  setSwipeOffset(row, 0);
  if (openRow === row) openRow = null;
}

function removeItem(row) {
  const key = sectionOfList(row.parentElement);
  current[key] = current[key].filter((x) => x.id !== row.dataset.id);
  save();
  updateTotals();
  if (openRow === row) openRow = null;

  // La fila sale por la izquierda y después se pliega
  row.style.height = `${row.getBoundingClientRect().height}px`;
  row.classList.add('removing');
  setSwipeOffset(row, -row.offsetWidth);
  row.getBoundingClientRect(); // fija la altura de partida antes de animarla
  row.style.height = '0';
  setTimeout(() => {
    if (current && row.isConnected) renderSection(key);
  }, REMOVE_MS);
}

function startDrag() {
  if (!touch) return;
  touch.dragging = true;
  suppressClick = true;
  touch.grabOffset = touch.lastY - touch.row.getBoundingClientRect().top;
  touch.row.classList.add('dragging');
  autoScrollLoop();
}

function cancelDrag() {
  cancelAnimationFrame(touch.frame);
  touch.dragging = false;
  touch.row.classList.remove('dragging');
  touch.row.style.transform = '';
}

function moveDrag(y) {
  const { row, list } = touch;
  const top = y - touch.grabOffset;
  const centre = top + row.offsetHeight / 2;

  let prev;
  let next;
  while ((prev = row.previousElementSibling) && centre < midY(prev)) {
    list.insertBefore(row, prev);
  }
  while ((next = row.nextElementSibling) && centre > midY(next)) {
    list.insertBefore(row, next.nextElementSibling);
  }

  // Mantiene la fila bajo el dedo aunque haya cambiado su posición en el DOM
  const natural = row.getBoundingClientRect().top - touch.translate;
  touch.translate = top - natural;
  row.style.transform = `translate3d(0, ${touch.translate}px, 0)`;
}

// Cerca del borde superior (bajo las pestañas) o inferior, la página se desplaza sola
function autoScrollLoop() {
  if (!touch || !touch.dragging) return;
  const top = $('#tripView .head').getBoundingClientRect().bottom;
  const y = touch.lastY;
  let step = 0;
  if (y < top + EDGE) step = -SCROLL_STEP;
  else if (y > window.innerHeight - EDGE) step = SCROLL_STEP;

  if (step) {
    const before = window.scrollY;
    window.scrollBy(0, step);
    if (window.scrollY !== before) moveDrag(y);
  }
  touch.frame = requestAnimationFrame(autoScrollLoop);
}

function endTouch(e) {
  if (!touch) return;
  clearTimeout(touch.timer);
  if (touch.dragging) finishDrag();
  if (touch.swiping) finishSwipe(!e || e.type !== 'touchend');
  touch = null;
}

// Las filas visibles ocupan sus mismas posiciones en la lista guardada;
// así ordenar Ideas con un filtro activo no altera las ideas ocultas.
function finishDrag() {
  cancelAnimationFrame(touch.frame);
  const key = sectionOfList(touch.list);
  const ids = [...touch.list.querySelectorAll(':scope > .item')].map((row) => row.dataset.id);
  const byId = new Map(current[key].map((x) => [x.id, x]));
  const visibleIds = new Set(SECTIONS[key].items().map((x) => x.id));
  const reordered = ids.map((id) => byId.get(id)).filter(Boolean);
  let i = 0;
  current[key] = current[key].map((x) => (visibleIds.has(x.id) ? reordered[i++] : x));
  save();
  renderSection(key);
}

function midY(node) {
  const r = node.getBoundingClientRect();
  return r.top + r.height / 2;
}

document.querySelectorAll('[data-new]').forEach((btn) => btn.addEventListener('click', () => {
  const key = btn.dataset.new;
  openSheet(key, { id: uid(), ...SECTIONS[key].blank() }, true);
}));

$('#tabs').addEventListener('click', (e) => {
  const btn = e.target.closest('[data-tab]');
  if (btn) showTab(btn.dataset.tab);
});

$('#ideaFilters').addEventListener('click', (e) => {
  const btn = e.target.closest('[data-filter]');
  if (!btn) return;
  ideaFilter = btn.dataset.filter;
  paintFilters();
  renderSection('ideas');
});

// ---------- Semanas del viaje (calendario de lunes a domingo) ----------
const isoFromDayNumber = (n) => new Date(n * 86400000).toISOString().slice(0, 10);
const mondayIndex = (iso) => (new Date(toDayNumber(iso) * 86400000).getUTCDay() + 6) % 7;

function tripWeeksHtml(t) {
  if (!t.start || !t.end || daysBetween(t.start, t.end) < 0) {
    return '<p class="muted">Pon las fechas del viaje para verlo en el calendario.</p>';
  }
  const first = toDayNumber(t.start) - mondayIndex(t.start);
  const last = toDayNumber(t.end) + (6 - mondayIndex(t.end));
  const head = `<div class="wk wk-head">${['L', 'M', 'X', 'J', 'V', 'S', 'D'].map((d) => `<span>${d}</span>`).join('')}</div>`;
  const weeks = [];
  for (let week = first; week <= last; week += 7) {
    const cells = [];
    for (let i = 0; i < 7; i++) {
      const iso = isoFromDayNumber(week + i);
      const [, m, d] = iso.split('-').map(Number);
      const inTrip = iso >= t.start && iso <= t.end;
      const edge = iso === t.start || iso === t.end;
      const classes = ['wk-cell', inTrip ? 'in' : 'out', i >= 5 ? 'we' : '', edge ? 'edge' : ''];
      const label = d === 1 || iso === t.start ? `${d} ${MONTHS_SHORT[m - 1]}` : `${d}`;
      cells.push(`<div class="${classes.filter(Boolean).join(' ')}"><span class="n">${label}</span></div>`);
    }
    weeks.push(`<div class="wk">${cells.join('')}</div>`);
  }
  return head + weeks.join('');
}

$('#weeksBtn').addEventListener('click', () => {
  $('#weeksBody').innerHTML = tripWeeksHtml(current);
  $('#weeksDialog').showModal();
});

$('#weeksClose').addEventListener('click', () => $('#weeksDialog').close());

$('#tripNotes').addEventListener('input', (e) => {
  current.notes = e.target.value;
  save();
});

window.addEventListener('hashchange', route);
route();

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('./sw.js');
}
