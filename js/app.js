(function () {
  const Storage = App.Storage, Companions = App.Companions, Canvas = App.Canvas;

  // Deep-cloned snapshot of the built-in plant database, captured before any saved
  // customization is applied (applyPlantCustomizations mutates App.PLANT_MAP entries in
  // place), so "Reset to Default" always has an untouched original to restore from.
  const BUILTIN_PLANTS_SNAPSHOT = {};
  App.PLANTS.forEach(p => { BUILTIN_PLANTS_SNAPSHOT[p.id] = JSON.parse(JSON.stringify(p)); });

  const state = {
    data: null,
    view: 'map',
    selectedBedId: null,
    selectedPlantingId: null,
    multiSelectedIds: new Set(),
    placingPlantId: null,
    unit: 'ft',
    plantFilter: '',
    companionFilter: false,
    seasonFilter: false,
    labelMode: 'icon',
    showBedLabels: true,
    mapCamera: null,
    selectedGroundAreaId: null,
    selectedTreeId: null,
    placingTreeId: null,
    treeFilter: '',
    pendingBed: null,
    pendingGroundArea: null,
    selectedPathId: null,
    multiSelectedMapIds: new Set(),
    drawingPath: null,
    hoverObj: null,
    bedCamera: null,
    currentMonth: null,
    snapToGrid: false,
    showGrid: true,
    planYear: new Date().getFullYear(),
    timelineGroupBy: 'bed',
    // Touch-friendly stand-ins for holding Shift (there's no keyboard on a tablet) - toggled
    // via a button instead of held down; while active, taps/drags behave as if Shift were
    // down (toggle-select, rotate, marquee-select). Independent per view.
    mapSelectMode: false,
    bedSelectMode: false,
    // When on, the month tracker is disabled entirely - every planting is shown regardless of
    // its own timing, new plantings get no fixed month at all, and the planting plan works out
    // each one's optimal window on its own (from the plant's own season info) instead of from
    // a month you set by hand.
    yearMode: false,
    // Whether the tracker's active month was set via the "Prev Yr" entry point rather than a
    // direct month click - purely a display flag (see renderMonthTracker) so a fall planting
    // reads as last year's, without changing how currentMonth itself is used anywhere else.
    prevYearLabel: false
  };

  // In-memory only (never persisted) - lets you copy a planting or a multi-selected group in
  // one bed and paste it into any bed, including a different one after navigating there.
  let plantingClipboard = [];
  // Last known mouse position in bed-local coordinates (unclamped), kept fresh by the bed
  // editor's onHoverMove - lets Paste land the group under the cursor instead of a fixed
  // offset. Reset whenever a different bed is opened, so a stale point from one bed can't
  // leak into a paste in another before the mouse has moved over the new one.
  let lastBedHoverPoint = null;

  const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const MONTH_ABBR = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const MONTH_DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]; // approx, ignores leap years
  const monthMod = (m) => ((m % 12) + 12) % 12;

  // This app is calibrated for a Southern Maryland garden - USDA zone 7b, with an average
  // last spring frost around April 15 and an average first fall frost around November 5.
  // "after last frost" in plant.season text is clamped to this real local date below, rather
  // than the generic (often earlier) "spring" default.
  const MD_LAST_FROST_MONTH = 3; // April
  const MD_FIRST_FROST_MONTH = 10; // November

  // Coarse month ranges for each season keyword that shows up in plant.season strings
  // (0=Jan...11=Dec). Used only to flag likely-mistimed plantings - a soft nudge, not a
  // precise almanac, since plant.season is free-form text written for human reading.
  const SEASON_ANCHORS = {
    'early spring': { start: 1, end: 2 }, 'late spring': { start: 3, end: 4 }, 'spring': { start: 2, end: 4 },
    'early summer': { start: 5, end: 5 }, 'late summer': { start: 7, end: 8 }, 'summer': { start: 5, end: 7 },
    'early fall': { start: 8, end: 8 }, 'late fall': { start: 9, end: 10 }, 'fall': { start: 8, end: 10 }, 'autumn': { start: 8, end: 10 },
    'early winter': { start: 11, end: 11 }, 'winter': { start: 11, end: 1 }
  };
  const SEASON_KEYS_BY_LENGTH = Object.keys(SEASON_ANCHORS).sort((a, b) => b.length - a.length);

  function monthRangeSet(start, end) {
    const set = new Set();
    let m = start;
    while (true) { set.add(m); if (m === end) break; m = (m + 1) % 12; }
    return set;
  }

  // Parses a free-text season string (e.g. "Late spring - summer", "Spring or fall") into
  // the set of valid planting months, returning null if nothing recognizable is found (in
  // which case callers should skip any out-of-season check rather than risk a false alarm).
  function parseSeasonMonths(seasonText) {
    if (!seasonText) return null;
    const text = seasonText.toLowerCase().replace(/\([^)]*\)/g, ' ');
    let months = null;
    const dashIdx = text.indexOf(' - ');
    if (dashIdx !== -1) {
      const left = text.slice(0, dashIdx), right = text.slice(dashIdx + 3);
      const leftKey = SEASON_KEYS_BY_LENGTH.find(k => left.includes(k));
      const rightKey = SEASON_KEYS_BY_LENGTH.find(k => right.includes(k));
      if (leftKey && rightKey) months = monthRangeSet(SEASON_ANCHORS[leftKey].start, SEASON_ANCHORS[rightKey].end);
    }
    if (!months) {
      let remaining = text;
      SEASON_KEYS_BY_LENGTH.forEach(key => {
        if (remaining.includes(key)) {
          months = months || new Set();
          monthRangeSet(SEASON_ANCHORS[key].start, SEASON_ANCHORS[key].end).forEach(m => months.add(m));
          remaining = remaining.split(key).join(' '.repeat(key.length));
        }
      });
    }
    if (!months) return null;
    // Southern Maryland calibration: "after last frost" pushes the safe start to the real
    // local last-frost month, even when the matched season keyword (e.g. plain "spring")
    // would otherwise default to an earlier, more generic start.
    if (/after (the )?last frost/.test(text)) {
      const clamped = new Set([...months].filter(m => m >= MD_LAST_FROST_MONTH));
      if (clamped.size) months = clamped;
    }
    return months;
  }

  function seasonWarningHtml(plant, month) {
    const validMonths = parseSeasonMonths(plant.season);
    if (!validMonths || validMonths.has(monthMod(month))) return '';
    return `<div class="season-warning">&#9888; ${MONTH_NAMES[monthMod(month)]} is outside ${escapeHtml(plant.name)}'s recommended planting window (${escapeHtml(plant.season)}).</div>`;
  }

  // Walks forward day-by-day (by whole months, using real month lengths) from day 1 of
  // plantedMonth and returns the month index one past the one daysToMaturity days lands in -
  // i.e. "the month after maturity". The returned index is plantedMonth plus a step count, so
  // subtracting plantedMonth back off gives how many months the plant stays in season for,
  // regardless of where in the year plantedMonth itself falls.
  function monthAfterMaturity(plantedMonth, daysToMaturity) {
    let remaining = daysToMaturity, m = plantedMonth;
    while (remaining > MONTH_DAYS[monthMod(m)]) {
      remaining -= MONTH_DAYS[monthMod(m)];
      m++;
    }
    return m + 1;
  }

  // How many months (starting at plantedMonth, inclusive) a planting stays in season for.
  function monthsInSeason(plantedMonth, days) {
    if (!days) return Infinity;
    return monthAfterMaturity(plantedMonth, days) - plantedMonth;
  }

  // A planting is "in season" purely based on how many months separate the tracked month from
  // its planted month (see monthsSincePlanted) - within the current year that's a plain count
  // forward with no wraparound, so a planting only ever shows from its planted month through
  // however long it stays in the ground, and stepping the tracker back to an earlier-but-still-
  // in-window month makes it reappear instead of it being gone for good. Nothing is ever removed
  // from data here - only Delete does that.
  //
  // Uses lifecycleDays (how long the plant actually stays in the bed per traditional
  // practice), NOT daysToMaturity (which is just "time to first harvest" for the bio
  // display) - a tomato keeps producing for months after its first ripe fruit, and a
  // perennial like rosemary or asparagus never leaves on its own at all.
  // A single planting can override its species' perennial/lifecycle defaults (e.g. a pepper
  // being overwintered indoors, or a normally-perennial herb pulled early), mirroring the
  // existing per-planting spacingOverride pattern.
  function effectivePerennial(pl, plant) {
    return pl.perennialOverride != null ? pl.perennialOverride : !!plant.perennial;
  }
  function effectiveLifecycleDays(pl, plant) {
    return pl.lifecycleDaysOverride || plant.lifecycleDays || plant.daysToMaturity;
  }

  // Months elapsed from pl.plantedMonth to fromMonth, on a plain linear timeline - Prev Yr is
  // months -12..-1, the regular buttons are the current year's 0..11, and nothing wraps past
  // December back around to January. A plain current-year planting only runs forward through
  // the rest of THIS year's buttons and stops there, even if its natural lifecycle would run
  // longer - carrying a planting across the year boundary (like fall-planted garlic reaching
  // into next summer) is what the Prev Yr control is for, not something every planting does
  // automatically. The result can come out negative (fromMonth is chronologically before the
  // planting), which callers must treat as "not in season yet/anymore", not wrap into range.
  function monthsSincePlanted(pl, fromMonth, fromPrevYear) {
    const plantedAbs = pl.plantedMonth - (pl.plantedPrevYear ? 12 : 0);
    const fromAbs = fromMonth - (fromPrevYear ? 12 : 0);
    return fromAbs - plantedAbs;
  }

  // How many months (starting at pl.plantedMonth) this planting actually occupies its spot
  // for - Infinity for "never leaves on its own" (perennial, or no known lifecycle length).
  // An early pull (see pullUpEarly) always wins if it would end things sooner than the
  // natural lifecycle would have.
  function effectiveSeasonSpan(pl, plant) {
    let span = Infinity;
    if (plant && !effectivePerennial(pl, plant)) {
      const lifecycleDays = effectiveLifecycleDays(pl, plant);
      if (lifecycleDays) span = monthsInSeason(pl.plantedMonth, lifecycleDays);
    }
    if (typeof pl.pulledMonth === 'number') {
      const pulledDist = monthsSincePlanted(pl, pl.pulledMonth, pl.pulledPrevYear);
      if (pulledDist >= 0) span = Math.min(span, pulledDist);
    }
    return span;
  }

  function isPlantingInSeason(pl) {
    // Year mode has no "current month" to filter against - everything for the bed shows at
    // once, and the planting plan works out each one's own optimal window separately.
    if (state.yearMode) return true;
    if (typeof pl.plantedMonth !== 'number') return true;
    const plant = App.PLANT_MAP[pl.plantId];
    const span = effectiveSeasonSpan(pl, plant);
    if (span >= 12) return true; // spans a full year or more - treat as always in season
    const dist = monthsSincePlanted(pl, state.currentMonth, state.prevYearLabel);
    return dist >= 0 && dist < span;
  }

  // How many months (starting at `fromMonth`) a fresh planting of these species would occupy
  // their spot for, worst-case - used to decide how far into the future Mass Plant needs to
  // look for existing plantings that would actually still be sharing the ground. Any perennial,
  // or any species with no known lifecycle length, occupies its spot indefinitely (Infinity).
  function futureOccupancySpan(plantIds, fromMonth) {
    let maxSpan = 0;
    for (const id of plantIds) {
      const plant = App.PLANT_MAP[id];
      if (!plant) continue;
      if (plant.perennial) return Infinity;
      const days = plant.lifecycleDays || plant.daysToMaturity;
      if (!days) return Infinity;
      const span = monthsInSeason(fromMonth, days);
      if (span >= 12) return Infinity;
      maxSpan = Math.max(maxSpan, span);
    }
    return maxSpan || 1;
  }

  // Whether an existing planting's own in-ground window could actually still overlap a new
  // planting placed at `fromMonth` and occupying it for `futureSpan` months - both windows are
  // plain intervals on the linear Prev Yr/current-year timeline (see monthsSincePlanted), so
  // this is a standard interval-overlap check, not a cyclic one.
  function plantingOverlapsFutureWindow(pl, fromMonth, fromPrevYear, futureSpan) {
    if (futureSpan === Infinity) return true;
    if (typeof pl.plantedMonth !== 'number') return true;
    const plant = App.PLANT_MAP[pl.plantId];
    const existingSpan = effectiveSeasonSpan(pl, plant);
    if (existingSpan >= 12) return true;
    const fromAbs = fromMonth - (fromPrevYear ? 12 : 0);
    const plantedAbs = pl.plantedMonth - (pl.plantedPrevYear ? 12 : 0);
    return plantedAbs < fromAbs + futureSpan && fromAbs < plantedAbs + existingSpan;
  }

  // Only one placement/selection mode is ever active at a time.
  function clearPlacementModes() {
    state.pendingBed = null;
    state.pendingGroundArea = null;
    state.placingTreeId = null;
    state.drawingPath = null;
  }
  function clearSelection() {
    state.selectedBedId = null;
    state.selectedGroundAreaId = null;
    state.selectedTreeId = null;
    state.selectedPathId = null;
    state.multiSelectedMapIds.clear();
  }

  // Garden Map multi-select: objects are tracked as "type:id" keys (bed/ground/tree/path) in
  // state.multiSelectedMapIds, alongside the existing single-select fields (selectedBedId etc.)
  // which still drive the sidebar detail panel - same two-tier model as plantings' multi-select.
  function currentMapSelectionKey() {
    if (state.selectedBedId) return 'bed:' + state.selectedBedId;
    if (state.selectedGroundAreaId) return 'ground:' + state.selectedGroundAreaId;
    if (state.selectedTreeId) return 'tree:' + state.selectedTreeId;
    if (state.selectedPathId) return 'path:' + state.selectedPathId;
    return null;
  }
  function setSingleMapSelection(key) {
    state.selectedBedId = null; state.selectedGroundAreaId = null;
    state.selectedTreeId = null; state.selectedPathId = null;
    if (!key) return;
    const sep = key.indexOf(':');
    const type = key.slice(0, sep), id = key.slice(sep + 1);
    if (type === 'bed') state.selectedBedId = id;
    else if (type === 'ground') state.selectedGroundAreaId = id;
    else if (type === 'tree') state.selectedTreeId = id;
    else if (type === 'path') state.selectedPathId = id;
  }
  function toggleMapMultiSelect(key) {
    if (state.multiSelectedMapIds.size === 0) {
      const current = currentMapSelectionKey();
      if (current && current !== key) state.multiSelectedMapIds.add(current);
    }
    let added;
    if (state.multiSelectedMapIds.has(key)) { state.multiSelectedMapIds.delete(key); added = false; }
    else { state.multiSelectedMapIds.add(key); added = true; }

    if (state.multiSelectedMapIds.size <= 1) {
      const remaining = [...state.multiSelectedMapIds][0] || null;
      state.multiSelectedMapIds.clear();
      setSingleMapSelection(remaining);
    } else if (added) {
      setSingleMapSelection(key);
    } else {
      const cur = currentMapSelectionKey();
      if (!cur || !state.multiSelectedMapIds.has(cur)) setSingleMapSelection([...state.multiSelectedMapIds][0]);
    }
    renderMapScreen();
  }
  // Applies the same world-space delta to every OTHER multi-selected object (any type) after
  // the one actually dragged has already been moved by its own handler.
  function applyMapGroupMove(garden, movedKey, dx, dy) {
    state.multiSelectedMapIds.forEach(key => {
      if (key === movedKey) return;
      const sep = key.indexOf(':');
      const type = key.slice(0, sep), id = key.slice(sep + 1);
      if (type === 'bed') {
        const b = garden.beds.find(x => x.id === id);
        if (b) { b.x += dx; b.y += dy; }
      } else if (type === 'ground') {
        const a = garden.groundAreas.find(x => x.id === id);
        if (a) { a.x += dx; a.y += dy; }
      } else if (type === 'tree') {
        const t = garden.trees.find(x => x.id === id);
        if (t) { t.x += dx; t.y += dy; }
      } else if (type === 'path') {
        const p = garden.paths.find(x => x.id === id);
        if (p) p.points = p.points.map(pt => ({ x: pt.x + dx, y: pt.y + dy }));
      }
    });
  }

  // Same two-tier selection model as effectiveSelection() for plantings: an active
  // multi-select group takes priority, otherwise fall back to whatever single object is
  // currently selected.
  function effectiveMapSelection() {
    if (state.multiSelectedMapIds.size > 0) return [...state.multiSelectedMapIds];
    const key = currentMapSelectionKey();
    return key ? [key] : [];
  }

  function deleteMapItemByKey(garden, key) {
    const sep = key.indexOf(':');
    const type = key.slice(0, sep), id = key.slice(sep + 1);
    if (type === 'bed') {
      garden.beds = garden.beds.filter(b => b.id !== id);
      garden.plantings = garden.plantings.filter(p => p.bedId !== id);
    } else if (type === 'ground') {
      garden.groundAreas = garden.groundAreas.filter(a => a.id !== id);
    } else if (type === 'tree') {
      garden.trees = garden.trees.filter(t => t.id !== id);
    } else if (type === 'path') {
      garden.paths = garden.paths.filter(p => p.id !== id);
    }
  }

  // Deletes whatever's currently selected on the Garden Map - one object or a whole
  // shift-click/shift-drag group. Always confirms when a bed is involved (deleting a bed also
  // wipes everything planted in it, matching the bed list's own delete button) or when
  // deleting more than one object at once; a single non-bed object matches the detail panel's
  // own Delete button, which has never confirmed.
  function deleteSelectedMapItems() {
    const keys = effectiveMapSelection();
    if (keys.length === 0) return false;
    const garden = activeGarden();
    const bedKeys = keys.filter(k => k.startsWith('bed:'));
    let msg = null;
    if (keys.length === 1 && bedKeys.length === 1) {
      const bed = garden.beds.find(b => b.id === bedKeys[0].slice(4));
      msg = `Delete bed "${bed ? bed.name : ''}" and everything planted in it?`;
    } else if (keys.length > 1) {
      const bedNote = bedKeys.length > 0
        ? ` (including ${bedKeys.length} bed${bedKeys.length === 1 ? '' : 's'} and everything planted in ${bedKeys.length === 1 ? 'it' : 'them'})`
        : '';
      msg = `Delete ${keys.length} selected objects${bedNote}?`;
    }
    if (msg && !window.confirm(msg)) return false;
    keys.forEach(key => deleteMapItemByKey(garden, key));
    clearSelection();
    persist();
    renderMapScreen();
    return true;
  }

  const $ = (id) => document.getElementById(id);

  // Collapsible "Beds"/"Ground Areas"/"Paths"/"Trees" list headers. Purely a DOM-level
  // toggle (display:none on the <ul> that immediately follows the header) so it survives
  // list re-renders untouched - renderXList() only ever replaces the <ul>'s children, never
  // the <ul> element itself.
  document.querySelectorAll('h2.collapsible').forEach(header => {
    header.addEventListener('click', () => {
      const target = header.nextElementSibling;
      const collapsed = header.classList.toggle('collapsed');
      target.style.display = collapsed ? 'none' : '';
    });
  });

  function activeGarden() {
    return state.data.gardens[state.data.activeGardenId];
  }

  function persist() { Storage.save(state.data); }

  function toInches(value) { return state.unit === 'ft' ? value * 12 : value; }
  function fromInches(inches) { return state.unit === 'ft' ? +(inches / 12).toFixed(2) : Math.round(inches); }

  /* ---------- Garden-level controls ---------- */

  function renderGardenSelect() {
    const sel = $('gardenSelect');
    sel.innerHTML = '';
    Object.values(state.data.gardens).forEach(g => {
      const opt = document.createElement('option');
      opt.value = g.id; opt.textContent = g.name;
      if (g.id === state.data.activeGardenId) opt.selected = true;
      sel.appendChild(opt);
    });
  }

  $('gardenSelect').addEventListener('change', (e) => {
    state.data.activeGardenId = e.target.value;
    clearSelection(); clearPlacementModes();
    state.selectedPlantingId = null; state.multiSelectedIds.clear(); state.placingPlantId = null; state.mapCamera = null;
    state.view = 'map';
    persist();
    renderAll();
  });

  $('newGardenBtn').addEventListener('click', () => {
    const name = window.prompt('Name for the new garden:', 'New Garden');
    if (!name) return;
    const g = Storage.blankGarden(name);
    state.data.gardens[g.id] = g;
    state.data.activeGardenId = g.id;
    clearSelection(); clearPlacementModes();
    state.selectedPlantingId = null; state.multiSelectedIds.clear(); state.mapCamera = null;
    persist();
    renderAll();
  });

  $('renameGardenBtn').addEventListener('click', () => {
    const g = activeGarden();
    const name = window.prompt('Rename garden:', g.name);
    if (!name) return;
    g.name = name;
    persist();
    renderAll();
  });

  $('deleteGardenBtn').addEventListener('click', () => {
    const g = activeGarden();
    if (!window.confirm(`Delete garden "${g.name}"? This cannot be undone.`)) return;
    delete state.data.gardens[g.id];
    if (Object.keys(state.data.gardens).length === 0) {
      const fresh = Storage.blankGarden('My Garden');
      state.data.gardens[fresh.id] = fresh;
      state.data.activeGardenId = fresh.id;
    } else {
      state.data.activeGardenId = Object.keys(state.data.gardens)[0];
    }
    clearSelection(); clearPlacementModes();
    state.selectedPlantingId = null; state.multiSelectedIds.clear(); state.mapCamera = null; state.view = 'map';
    persist();
    renderAll();
  });

  function persistPrefs() {
    state.data.prefs = { unit: state.unit, labelMode: state.labelMode, showBedLabels: state.showBedLabels, currentMonth: state.currentMonth, snapToGrid: state.snapToGrid, showGrid: state.showGrid, planYear: state.planYear, timelineGroupBy: state.timelineGroupBy, yearMode: state.yearMode, prevYearLabel: state.prevYearLabel };
    persist();
  }

  // Rounds to the nearest 1ft (12in) grid point when snapping is on, otherwise just to the
  // nearest whole inch (matching the app's usual precision). Only used for MOVING/PLACING
  // beds, ground areas, paths, and trees - never for plants, and never for resize/rotate.
  function snapCoord(v) {
    return state.snapToGrid ? Math.round(v / 12) * 12 : Math.round(v);
  }
  $('snapToGridInput').addEventListener('change', (e) => {
    state.snapToGrid = e.target.checked;
    persistPrefs();
    renderMapScreen();
  });
  $('yearModeInput').addEventListener('change', (e) => {
    state.yearMode = e.target.checked;
    persistPrefs();
    renderAll();
  });
  $('showGridInput').addEventListener('change', (e) => {
    state.showGrid = e.target.checked;
    persistPrefs();
    renderMapScreen();
  });

  // Removes any planting (in ANY garden, since the tracked month is app-wide, not
  // per-garden) that's reached the month after its computed maturity date. Plantings with no
  // recorded plantedMonth (placed before this feature existed) are left alone - there's no
  // planting date to compute a removal date from.
  function renderMonthTracker() {
    const nav = $('monthTracker');
    nav.innerHTML = '';
    nav.classList.toggle('year-mode', state.yearMode);

    // "Prev Yr" picks a real month, same as the buttons below, but also flags anything placed
    // right now as belonging to the year BEFORE the one the regular month buttons represent
    // (see monthsSincePlanted) - a genuinely separate 12 months, not the same repeating cycle.
    // So "planted last November" runs Prev Yr Nov, Prev Yr Dec, then Jan-Dec of the regular
    // buttons in order, aging out partway through on its own timeline - it does NOT reappear
    // when the regular buttons cycle back around to November again.
    const prevYearSelect = document.createElement('select');
    prevYearSelect.id = 'prevYearMonthSelect';
    prevYearSelect.title = "For something planted last fall (like garlic) - pick the real month it went in, and this year's harvest timing calculates from that just like any other month.";
    prevYearSelect.disabled = state.yearMode;
    prevYearSelect.classList.toggle('active', !state.yearMode && state.prevYearLabel);
    const placeholderOpt = document.createElement('option');
    placeholderOpt.value = '';
    placeholderOpt.textContent = 'Prev Yr';
    prevYearSelect.appendChild(placeholderOpt);
    MONTH_ABBR.forEach((abbr, i) => {
      const opt = document.createElement('option');
      opt.value = i;
      opt.textContent = abbr;
      prevYearSelect.appendChild(opt);
    });
    if (!state.yearMode && state.prevYearLabel) prevYearSelect.value = String(state.currentMonth);
    prevYearSelect.addEventListener('change', (e) => {
      if (e.target.value === '') return;
      state.currentMonth = parseInt(e.target.value, 10);
      state.prevYearLabel = true;
      persistPrefs();
      renderAll();
    });
    nav.appendChild(prevYearSelect);

    MONTH_ABBR.forEach((abbr, i) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = abbr;
      btn.title = MONTH_NAMES[i];
      if (!state.yearMode && !state.prevYearLabel && i === state.currentMonth) btn.classList.add('active');
      if (state.yearMode) {
        btn.disabled = true;
      } else {
        btn.addEventListener('click', () => {
          if (i === state.currentMonth && !state.prevYearLabel) return;
          state.currentMonth = i;
          state.prevYearLabel = false;
          persistPrefs();
          renderAll();
        });
      }
      nav.appendChild(btn);
    });
  }

  $('unitSelect').addEventListener('change', (e) => {
    state.unit = e.target.value;
    document.querySelectorAll('.unit-label').forEach(el => el.textContent = state.unit === 'ft' ? 'ft' : 'in');
    const w = $('bedWidthInput'), h = $('bedHeightInput');
    w.step = state.unit === 'ft' ? '0.5' : '1';
    h.step = state.unit === 'ft' ? '0.5' : '1';
    w.value = state.unit === 'ft' ? 4 : 48;
    h.value = state.unit === 'ft' ? 8 : 96;
    const gw = $('groundWidthInput'), gh = $('groundHeightInput');
    gw.step = state.unit === 'ft' ? '0.5' : '1';
    gh.step = state.unit === 'ft' ? '0.5' : '1';
    gw.value = state.unit === 'ft' ? 3 : 36;
    gh.value = state.unit === 'ft' ? 3 : 36;
    syncGardenSizeInputs();
    persistPrefs();
  });

  $('labelModeSelect').addEventListener('change', (e) => {
    state.labelMode = e.target.value;
    renderAll();
    persistPrefs();
  });

  $('showBedLabelsInput').addEventListener('change', (e) => {
    state.showBedLabels = e.target.checked;
    renderAll();
    persistPrefs();
  });

  $('exportBtn').addEventListener('click', () => Storage.exportGardenJSON(activeGarden()));

  $('planYearInput').addEventListener('change', (e) => {
    const y = parseInt(e.target.value, 10);
    if (y) { state.planYear = y; persistPrefs(); }
  });

  $('timelineGroupInput').addEventListener('change', (e) => {
    state.timelineGroupBy = e.target.value === 'date' ? 'date' : 'bed';
    persistPrefs();
  });

  // The plan opens in a full-screen in-app viewer (not a new window), so there's always a
  // Back button - on the Android app a new window had no way to return. A history entry is
  // pushed while it's open so the device's Back gesture/button closes the viewer too.
  let reportHtml = '';
  function openReport() {
    reportHtml = App.PlantingReport.buildDoc(activeGarden(), state.planYear, state.timelineGroupBy);
    $('reportFrame').srcdoc = reportHtml;
    $('reportOverlay').style.display = 'flex';
    history.pushState({ report: true }, '');
  }
  function closeReport(fromPopState) {
    if ($('reportOverlay').style.display === 'none') return;
    $('reportOverlay').style.display = 'none';
    $('reportFrame').srcdoc = '';
    if (!fromPopState && history.state && history.state.report) history.back();
  }
  function printReport() {
    const g = activeGarden();
    const name = `Planting Plan - ${g.name || 'My Garden'}`;
    const cap = window.Capacitor;
    const nativePrint = cap && cap.isNativePlatform && cap.isNativePlatform() && cap.Plugins && cap.Plugins.GardenPrint;
    if (nativePrint) {
      // Android app: the system print dialog (which includes "Save as PDF") via a native plugin.
      cap.Plugins.GardenPrint.print({ html: reportHtml, name }).catch(err => window.alert('Could not open the print dialog: ' + (err && err.message || err)));
      return;
    }
    const w = $('reportFrame').contentWindow;
    w.focus();
    w.print();
  }
  // --- In-app update check (Android app only) ---
  // Reads version.json from the website, and if it's newer than the installed build, downloads
  // the APK and opens Android's installer (the user taps Install once; Android requires that).
  const UPDATE_BASE = 'https://cobrallig.github.io/garden-planner/';
  (function setupUpdater() {
    const cap = window.Capacitor;
    const native = cap && cap.isNativePlatform && cap.isNativePlatform() && cap.Plugins && cap.Plugins.GardenPrint;
    if (!native) return;
    const plugin = cap.Plugins.GardenPrint;
    const btn = $('updateBtn');
    btn.style.display = '';
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      try {
        const cur = await plugin.getVersion();
        const res = await fetch(UPDATE_BASE + 'version.json?t=' + Date.now(), { cache: 'no-store' });
        if (!res.ok) throw new Error('Could not reach the update server (HTTP ' + res.status + ')');
        const latest = await res.json();
        if (!(latest.versionCode > cur.versionCode)) {
          window.alert('You are up to date (version ' + cur.versionName + ').');
          return;
        }
        if (!window.confirm('Version ' + latest.versionName + ' is available (you have ' + cur.versionName + '). Download and install it now? Your gardens are kept.')) return;
        btn.textContent = 'Downloading...';
        await plugin.downloadAndInstall({ url: UPDATE_BASE + (latest.apk || 'garden-planner.apk') + '?v=' + latest.versionCode });
      } catch (err) {
        const msg = (err && err.message) || String(err);
        if (msg === 'NEEDS_PERMISSION') {
          window.alert('Android needs your permission first: turn on "Allow from this source" for Garden Planner on the screen that just opened, press Back, then tap Check for updates again.');
        } else {
          window.alert('Update check failed: ' + msg);
        }
      } finally {
        btn.disabled = false;
        btn.textContent = 'Check for updates';
      }
    });
  })();

  $('planPdfBtn').addEventListener('click', openReport);
  $('reportBackBtn').addEventListener('click', () => closeReport(false));
  $('reportPrintBtn').addEventListener('click', printReport);
  window.addEventListener('popstate', () => closeReport(true));

  $('importBtn').addEventListener('click', () => $('importFile').click());
  $('importFile').addEventListener('change', (e) => {
    const file = e.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const imported = JSON.parse(reader.result);
        if (!Array.isArray(imported.beds) || !Array.isArray(imported.plantings)) {
          throw new Error('Not a valid garden file');
        }
        imported.id = Storage.uid('garden');
        if (!imported.name) imported.name = 'Imported Garden';
        Storage.normalizeGarden(imported);
        state.data.gardens[imported.id] = imported;
        state.data.activeGardenId = imported.id;
        clearSelection(); clearPlacementModes();
        state.selectedPlantingId = null; state.multiSelectedIds.clear(); state.mapCamera = null; state.view = 'map';
        persist();
        renderAll();
      } catch (err) {
        alert('Could not import that file: ' + err.message);
      }
      e.target.value = '';
    };
    reader.readAsText(file);
  });

  /* ---------- Map screen ---------- */

  function syncGardenSizeInputs() {
    const garden = activeGarden();
    $('gardenWidthInput').value = fromInches(garden.width);
    $('gardenHeightInput').value = fromInches(garden.height);
    $('gardenWidthInput').step = state.unit === 'ft' ? '0.5' : '1';
    $('gardenHeightInput').step = state.unit === 'ft' ? '0.5' : '1';
  }

  $('gardenSizeForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const width = toInches(parseFloat($('gardenWidthInput').value));
    const height = toInches(parseFloat($('gardenHeightInput').value));
    if (!width || !height) return;
    const garden = activeGarden();
    garden.width = width; garden.height = height;
    state.mapCamera = null;
    persist();
    renderMapScreen();
  });

  $('bgImageInput').addEventListener('change', (e) => {
    const file = e.target.files[0];
    if (!file) return;
    if (file.size > 3 * 1024 * 1024) {
      if (!window.confirm('That image is over 3MB and may be too large for the browser to save reliably. Use it anyway?')) {
        e.target.value = '';
        return;
      }
    }
    const reader = new FileReader();
    reader.onload = () => {
      activeGarden().backgroundImage = reader.result;
      persist();
      renderMapScreen();
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  });
  $('clearBgImageBtn').addEventListener('click', () => {
    delete activeGarden().backgroundImage;
    persist();
    renderMapScreen();
  });

  // Populate the ground-type dropdown once from the ground-type database.
  const groundTypeSelect = $('groundTypeInput');
  App.GROUND_TYPES.forEach(t => {
    const opt = document.createElement('option');
    opt.value = t.id; opt.textContent = t.name;
    groundTypeSelect.appendChild(opt);
  });

  $('addGroundForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const type = $('groundTypeInput').value;
    const shape = $('groundShapeInput').value;
    const width = toInches(parseFloat($('groundWidthInput').value));
    const height = toInches(parseFloat($('groundHeightInput').value));
    if (!width || !height) return;
    clearPlacementModes();
    state.pendingGroundArea = { type, shape, width, height };
    renderMapScreen();
  });

  function renderGroundList() {
    const garden = activeGarden();
    const ul = $('groundList');
    ul.innerHTML = '';
    if (garden.groundAreas.length === 0) {
      const li = document.createElement('li');
      li.className = 'empty-note';
      li.textContent = 'No ground areas yet. Add one above.';
      ul.appendChild(li);
      return;
    }
    garden.groundAreas.forEach(area => {
      const type = App.GROUND_TYPE_MAP[area.type] || App.GROUND_TYPE_MAP.other;
      const li = document.createElement('li');
      if (area.id === state.selectedGroundAreaId) li.classList.add('selected');
      li.innerHTML = `
        <div class="bed-name">${escapeHtml(type.name)}</div>
        <div class="dim-edit-row">
          <input type="number" data-field="width" min="0.5" step="0.5" value="${fromInches(area.width)}"><span class="unit-label">${state.unit}</span>
          <span class="x-sep">x</span>
          <input type="number" data-field="height" min="0.5" step="0.5" value="${fromInches(area.height)}"><span class="unit-label">${state.unit}</span>
        </div>
        <div class="bed-actions">
          <button data-act="select">Select</button>
          <button data-act="delete" class="danger">Delete</button>
        </div>`;
      li.querySelector('[data-act="select"]').addEventListener('click', () => {
        clearSelection();
        state.selectedGroundAreaId = area.id;
        renderMapScreen();
      });
      li.querySelector('[data-act="delete"]').addEventListener('click', () => {
        if (!window.confirm(`Delete this ${type.name.toLowerCase()} area?`)) return;
        const garden = activeGarden();
        garden.groundAreas = garden.groundAreas.filter(a => a.id !== area.id);
        if (state.selectedGroundAreaId === area.id) state.selectedGroundAreaId = null;
        persist();
        renderMapScreen();
      });
      li.querySelector('[data-field="width"]').addEventListener('change', (e) => {
        const v = toInches(parseFloat(e.target.value));
        if (v > 0) { area.width = v; persist(); renderMapScreen(); }
      });
      li.querySelector('[data-field="height"]').addEventListener('change', (e) => {
        const v = toInches(parseFloat(e.target.value));
        if (v > 0) { area.height = v; persist(); renderMapScreen(); }
      });
      ul.appendChild(li);
    });
  }

  function renderGroundLegend() {
    const el = $('groundLegend');
    el.innerHTML = '';
    App.GROUND_TYPES.forEach(t => {
      const row = document.createElement('div');
      row.className = 'swatch-row';
      row.innerHTML = `<span class="swatch" style="background:${t.color}"></span><span>${escapeHtml(t.name)}</span>`;
      el.appendChild(row);
    });
  }

  /* ---------- Paths (click a route of points, rendered as a constant-width ribbon) ---------- */

  const pathTypeSelect = $('pathTypeInput');
  App.GROUND_TYPES.forEach(t => {
    const opt = document.createElement('option');
    opt.value = t.id; opt.textContent = t.name;
    pathTypeSelect.appendChild(opt);
  });

  $('startPathBtn').addEventListener('click', () => {
    const type = $('pathTypeInput').value;
    const width = toInches(parseFloat($('pathWidthInput').value));
    if (!width) return;
    clearPlacementModes();
    state.drawingPath = { type, width, points: [] };
    renderMapScreen();
  });

  function finishPath() {
    if (!state.drawingPath) return;
    const pts = state.drawingPath.points;
    if (pts.length >= 2) {
      const garden = activeGarden();
      let points = pts, closed = false;
      // Ending near the starting point closes the loop and fills it in as a solid area
      // instead of a constant-width ribbon.
      if (pts.length >= 3) {
        const first = pts[0], last = pts[pts.length - 1];
        const dist = Math.hypot(last.x - first.x, last.y - first.y);
        const threshold = Math.max(24, state.drawingPath.width);
        if (dist <= threshold) {
          closed = true;
          points = pts.slice(0, -1); // the closing click just duplicates the start; polygons auto-close
        }
      }
      if (state.drawingPath.forBed) {
        // A hand-drawn bed: same draw/close/width logic as a ground path, but the result
        // is a real bed - "Edit Plantings" works off its bounding box, same as any other
        // bed shape, while the map shows the actual drawn outline.
        const xs = points.map(p => p.x), ys = points.map(p => p.y);
        const minX = Math.min(...xs), minY = Math.min(...ys);
        const maxX = Math.max(...xs), maxY = Math.max(...ys);
        const width = Math.max(6, Math.round(maxX - minX));
        const height = Math.max(6, Math.round(maxY - minY));
        const localPoints = points.map(p => ({ x: Math.round(p.x - minX), y: Math.round(p.y - minY) }));
        const bed = {
          id: Storage.uid('bed'), name: state.drawingPath.forBed.name, type: state.drawingPath.forBed.bedType,
          shape: 'path', x: Math.round(minX), y: Math.round(minY), width, height, rotation: 0, locked: false,
          points: localPoints, closed, ribbonWidth: state.drawingPath.width
        };
        garden.beds.push(bed);
        state.selectedBedId = bed.id;
      } else {
        garden.paths.push({
          id: Storage.uid('path'), type: state.drawingPath.type,
          width: state.drawingPath.width, points, rotation: 0, locked: false, closed
        });
      }
      persist();
    }
    state.drawingPath = null;
    renderMapScreen();
  }

  $('finishPathBtn').addEventListener('click', finishPath);
  $('cancelPathBtn').addEventListener('click', () => {
    state.drawingPath = null;
    renderMapScreen();
  });

  function renderPathList() {
    const garden = activeGarden();
    const ul = $('pathList');
    ul.innerHTML = '';
    if (garden.paths.length === 0) {
      const li = document.createElement('li');
      li.className = 'empty-note';
      li.textContent = 'No paths yet. Use "Draw Path" above.';
      ul.appendChild(li);
      return;
    }
    garden.paths.forEach(path => {
      const type = App.GROUND_TYPE_MAP[path.type] || App.GROUND_TYPE_MAP.other;
      const li = document.createElement('li');
      if (path.id === state.selectedPathId) li.classList.add('selected');
      const label = path.closed ? `${escapeHtml(type.name)} Area` : `${escapeHtml(type.name)}${type.name.toLowerCase().includes('path') ? '' : ' Path'}`;
      const widthRow = path.closed ? '' : `
        <div class="dim-edit-row">
          Width
          <input type="number" data-field="width" min="0.25" step="0.25" value="${fromInches(path.width)}"><span class="unit-label">${state.unit}</span>
        </div>`;
      li.innerHTML = `
        <div class="bed-name">${label}</div>
        ${widthRow}
        <div class="bed-actions">
          <button data-act="select">Select</button>
          <button data-act="delete" class="danger">Delete</button>
        </div>`;
      li.querySelector('[data-act="select"]').addEventListener('click', () => {
        clearSelection();
        state.selectedPathId = path.id;
        renderMapScreen();
      });
      li.querySelector('[data-act="delete"]').addEventListener('click', () => {
        if (!window.confirm(`Delete this ${type.name.toLowerCase()} ${path.closed ? 'area' : 'path'}?`)) return;
        const garden = activeGarden();
        garden.paths = garden.paths.filter(p => p.id !== path.id);
        if (state.selectedPathId === path.id) state.selectedPathId = null;
        persist();
        renderMapScreen();
      });
      const widthInput = li.querySelector('[data-field="width"]');
      if (widthInput) widthInput.addEventListener('change', (e) => {
        const v = toInches(parseFloat(e.target.value));
        if (v > 0) { path.width = v; persist(); renderMapScreen(); }
      });
      ul.appendChild(li);
    });
  }

  /* ---------- Trees (placed directly on the garden, like a plant is placed in a bed) ---------- */

  $('treeSearch').addEventListener('input', (e) => {
    state.treeFilter = e.target.value.toLowerCase();
    renderTreePalette();
  });

  function renderTreePalette() {
    const container = $('treePalette');
    container.innerHTML = '';
    const list = App.TREES
      .filter(t => t.name.toLowerCase().includes(state.treeFilter))
      .sort((a, b) => a.name.localeCompare(b.name));
    list.forEach(tree => {
      const chip = document.createElement('div');
      chip.className = 'palette-chip' + (state.placingTreeId === tree.id ? ' active' : '');
      chip.innerHTML = `<span>${tree.icon} ${escapeHtml(tree.name)}</span><span class="spacing">${Math.round(tree.spacingIn / 12)}ft</span>`;
      chip.addEventListener('click', () => {
        const next = state.placingTreeId === tree.id ? null : tree.id;
        clearPlacementModes();
        state.placingTreeId = next;
        renderMapScreen();
      });
      container.appendChild(chip);
    });
  }

  // Garden-wide rollup of everything planted, across every bed, plus every tree - trees
  // used to have their own separate interactive list here, but selecting/editing/deleting a
  // tree already works fully by clicking it directly on the canvas (opens the same detail
  // panel beds/ground areas/paths use), so this replaces that list rather than duplicating it.
  function renderInGardenList() {
    const garden = activeGarden();
    const container = $('inGardenList');
    container.innerHTML = '';
    const counts = {};
    garden.beds.forEach(bed => {
      plantingsForBed(bed.id).forEach(pl => {
        const plant = App.PLANT_MAP[pl.plantId];
        if (!plant) return;
        counts[plant.name] = (counts[plant.name] || 0) + 1;
      });
    });
    garden.trees.forEach(tr => {
      const type = App.TREE_MAP[tr.treeId];
      if (!type) return;
      counts[type.name] = (counts[type.name] || 0) + 1;
    });
    const names = Object.keys(counts).sort((a, b) => a.localeCompare(b));
    if (names.length === 0) {
      container.innerHTML = '<div class="empty-note">Nothing planted in this garden yet.</div>';
      return;
    }
    names.forEach(name => {
      const row = document.createElement('div');
      row.className = 'chip-row';
      row.innerHTML = `<span>${escapeHtml(name)}</span><span class="count">x${counts[name]}</span>`;
      container.appendChild(row);
    });
  }

  const BED_TYPE_LABELS = { 'in-ground': 'In-ground row', raised: 'Raised bed', trellis: 'Trellis / vertical' };

  // One shared "selection detail" popup for beds, ground areas, paths, and trees - same
  // spot/style as the plant detail popup in the bed editor, so selecting anything on the
  // garden map behaves consistently.
  function renderMapObjectDetail() {
    const panel = $('mapObjectDetail');
    const garden = activeGarden();

    // Hovering previews any object's detail (even locked ones, which a plain click can't
    // select) without disturbing the actual selection; it reverts once the hover ends.
    let obj = null, kind = null;
    if (state.hoverObj) {
      const lists = { bed: garden.beds, ground: garden.groundAreas, path: garden.paths, tree: garden.trees };
      const found = (lists[state.hoverObj.kind] || []).find(o => o.id === state.hoverObj.id);
      if (found) { obj = found; kind = state.hoverObj.kind; }
    }
    if (!obj) {
      if (state.selectedBedId) { obj = garden.beds.find(b => b.id === state.selectedBedId); kind = 'bed'; }
      else if (state.selectedGroundAreaId) { obj = garden.groundAreas.find(a => a.id === state.selectedGroundAreaId); kind = 'ground'; }
      else if (state.selectedPathId) { obj = garden.paths.find(p => p.id === state.selectedPathId); kind = 'path'; }
      else if (state.selectedTreeId) { obj = garden.trees.find(t => t.id === state.selectedTreeId); kind = 'tree'; }
    }

    if (!obj) { panel.style.display = 'none'; return; }
    panel.style.display = 'block';

    const lockLabel = obj.locked ? '\u{1F513} Unlock' : '\u{1F512} Lock';
    const actionsHtml = `
      <div class="actions">
        ${kind === 'bed' ? '<button id="objEditPlantingsBtn" class="secondary">Edit Plantings</button>' : ''}
        <button id="objLockBtn" class="secondary">${lockLabel}</button>
        <button id="objDeleteBtn">Delete</button>
        <button id="objCloseBtn" class="secondary">Close</button>
      </div>`;

    if (kind === 'bed') {
      const isPathShape = obj.shape === 'path';
      const shapeLabel = obj.shape === 'circle' ? 'Circle / oval' : (isPathShape ? 'Path / Point' : 'Rectangle');
      // A hand-drawn bed's outline isn't rescaled by editing its bounding box, so editing
      // width/height here would silently desync the shown shape from the plantable area -
      // resizing it means redrawing it.
      const dimsFields = isPathShape ? `<div class="empty-note">${obj.closed ? 'Closed shape' : `Ribbon width: ${fromInches(obj.ribbonWidth || 12)}${state.unit}`}. Bounding area ${fromInches(obj.width)}${state.unit} x ${fromInches(obj.height)}${state.unit}.</div>` : `
        <label>Width (${state.unit})<input type="number" id="objWidthInput" min="0.1" step="0.1" value="${fromInches(obj.width)}"></label>
        <label>Length (${state.unit})<input type="number" id="objHeightInput" min="0.1" step="0.1" value="${fromInches(obj.height)}"></label>`;
      panel.innerHTML = `
        <h3>${escapeHtml(obj.name)}</h3>
        <div class="empty-note">${escapeHtml(BED_TYPE_LABELS[obj.type] || obj.type)} - ${shapeLabel}${obj.locked ? ' - locked' : ''}</div>
        ${dimsFields}
        <label>Rotation (degrees)<input type="number" id="objRotationInput" min="0" max="359" step="1" value="${Math.round(obj.rotation || 0)}"></label>
        ${actionsHtml}`;
      const wInput = panel.querySelector('#objWidthInput'), hInput = panel.querySelector('#objHeightInput');
      if (wInput) wInput.addEventListener('change', (e) => { const v = toInches(parseFloat(e.target.value)); if (v > 0) { obj.width = v; persist(); renderMapScreen(); } });
      if (hInput) hInput.addEventListener('change', (e) => { const v = toInches(parseFloat(e.target.value)); if (v > 0) { obj.height = v; persist(); renderMapScreen(); } });
      panel.querySelector('#objRotationInput').addEventListener('change', (e) => {
        let v = parseFloat(e.target.value); if (isNaN(v)) v = 0;
        obj.rotation = ((v % 360) + 360) % 360;
        persist(); renderMapScreen();
      });
    } else if (kind === 'ground') {
      const type = App.GROUND_TYPE_MAP[obj.type] || App.GROUND_TYPE_MAP.other;
      const shapeLabel = obj.shape === 'circle' ? 'Circle / oval' : 'Rectangle';
      panel.innerHTML = `
        <h3>${escapeHtml(type.name)}</h3>
        <div class="empty-note">Ground area - ${shapeLabel}${obj.locked ? ' - locked' : ''}</div>
        <label>Width (${state.unit})<input type="number" id="objWidthInput" min="0.1" step="0.1" value="${fromInches(obj.width)}"></label>
        <label>Length (${state.unit})<input type="number" id="objHeightInput" min="0.1" step="0.1" value="${fromInches(obj.height)}"></label>
        <label>Rotation (degrees)<input type="number" id="objRotationInput" min="0" max="359" step="1" value="${Math.round(obj.rotation || 0)}"></label>
        ${actionsHtml}`;
      panel.querySelector('#objWidthInput').addEventListener('change', (e) => { const v = toInches(parseFloat(e.target.value)); if (v > 0) { obj.width = v; persist(); renderMapScreen(); } });
      panel.querySelector('#objHeightInput').addEventListener('change', (e) => { const v = toInches(parseFloat(e.target.value)); if (v > 0) { obj.height = v; persist(); renderMapScreen(); } });
      panel.querySelector('#objRotationInput').addEventListener('change', (e) => {
        let v = parseFloat(e.target.value); if (isNaN(v)) v = 0;
        obj.rotation = ((v % 360) + 360) % 360;
        persist(); renderMapScreen();
      });
    } else if (kind === 'path') {
      const type = App.GROUND_TYPE_MAP[obj.type] || App.GROUND_TYPE_MAP.other;
      const label = obj.closed ? `${type.name} Area` : (type.name.toLowerCase().includes('path') ? type.name : `${type.name} Path`);
      const widthField = obj.closed ? '' : `<label>Width (${state.unit})<input type="number" id="objWidthInput" min="0.1" step="0.1" value="${fromInches(obj.width)}"></label>`;
      panel.innerHTML = `
        <h3>${escapeHtml(label)}</h3>
        <div class="empty-note">${obj.points.length} points${obj.closed ? ', filled area' : ''}${obj.locked ? ' - locked' : ''}</div>
        ${widthField}
        <label>Rotation (degrees)<input type="number" id="objRotationInput" min="0" max="359" step="1" value="${Math.round(obj.rotation || 0)}"></label>
        ${actionsHtml}`;
      const widthInput = panel.querySelector('#objWidthInput');
      if (widthInput) widthInput.addEventListener('change', (e) => { const v = toInches(parseFloat(e.target.value)); if (v > 0) { obj.width = v; persist(); renderMapScreen(); } });
      panel.querySelector('#objRotationInput').addEventListener('change', (e) => {
        let v = parseFloat(e.target.value); if (isNaN(v)) v = 0;
        obj.rotation = ((v % 360) + 360) % 360;
        persist(); renderMapScreen();
      });
    } else if (kind === 'tree') {
      const type = App.TREE_MAP[obj.treeId];
      panel.innerHTML = `
        <h3>${type.icon} ${escapeHtml(type.name)}</h3>
        <div class="empty-note">Default canopy: ${Math.round(type.spacingIn / 12)}ft${obj.locked ? ' - locked' : ''}</div>
        ${type.notes ? `<div class="empty-note">${escapeHtml(type.notes)}</div>` : ''}
        <label>Canopy size (in)<input type="number" id="objSpacingInput" min="1" value="${obj.spacingOverride || type.spacingIn}"></label>
        ${actionsHtml}`;
      panel.querySelector('#objSpacingInput').addEventListener('change', (e) => {
        const v = parseFloat(e.target.value);
        obj.spacingOverride = v > 0 ? v : null;
        persist(); renderMapScreen();
      });
    }

    if (kind === 'bed') {
      panel.querySelector('#objEditPlantingsBtn').addEventListener('click', () => openBedEditor(obj.id));
    }
    panel.querySelector('#objLockBtn').addEventListener('click', () => {
      obj.locked = !obj.locked;
      persist();
      renderMapScreen();
    });
    panel.querySelector('#objDeleteBtn').addEventListener('click', () => {
      if (kind === 'bed') {
        garden.beds = garden.beds.filter(b => b.id !== obj.id);
        garden.plantings = garden.plantings.filter(p => p.bedId !== obj.id);
        state.selectedBedId = null;
      } else if (kind === 'ground') {
        garden.groundAreas = garden.groundAreas.filter(a => a.id !== obj.id);
        state.selectedGroundAreaId = null;
      } else if (kind === 'path') {
        garden.paths = garden.paths.filter(p => p.id !== obj.id);
        state.selectedPathId = null;
      } else if (kind === 'tree') {
        garden.trees = garden.trees.filter(t => t.id !== obj.id);
        state.selectedTreeId = null;
      }
      persist();
      renderMapScreen();
    });
    panel.querySelector('#objCloseBtn').addEventListener('click', () => {
      clearSelection();
      renderMapScreen();
    });
  }

  // Hover previews an object's detail panel without touching selection. Skipped while the
  // user has a field in that panel focused, so mousing over something else mid-edit doesn't
  // yank the panel out from under an in-progress edit.
  function detailPanelFocused() {
    return $('mapObjectDetail').contains(document.activeElement);
  }
  // The panel overlays the canvas, so moving the mouse off the hovered shape and onto the
  // panel (e.g. to click "Edit Plantings") fires pointerleave first - clearing on a short
  // delay, cancelable by the panel's own pointerenter, gives that hand-off time to land
  // instead of the panel vanishing out from under the cursor.
  let hoverClearTimer = null;
  function cancelHoverClear() {
    if (hoverClearTimer) { clearTimeout(hoverClearTimer); hoverClearTimer = null; }
  }
  function setHover(kind, id) {
    cancelHoverClear();
    if (detailPanelFocused()) return;
    state.hoverObj = { kind, id };
    renderMapObjectDetail();
  }
  function clearHover() {
    cancelHoverClear();
    hoverClearTimer = setTimeout(() => {
      hoverClearTimer = null;
      if (detailPanelFocused()) return;
      if (state.hoverObj) { state.hoverObj = null; renderMapObjectDetail(); }
    }, 150);
  }
  $('mapObjectDetail').addEventListener('pointerenter', cancelHoverClear);
  $('mapObjectDetail').addEventListener('pointerleave', clearHover);

  $('zoomInBtn').addEventListener('click', () => zoomMap(0.7));
  $('zoomOutBtn').addEventListener('click', () => zoomMap(1 / 0.7));
  $('zoomResetBtn').addEventListener('click', () => {
    state.mapCamera = null;
    renderMapScreen();
  });
  $('deleteMapSelectionBtn').addEventListener('click', () => deleteSelectedMapItems());
  $('mapSelectModeBtn').addEventListener('click', () => {
    state.mapSelectMode = !state.mapSelectMode;
    renderMapScreen();
  });
  $('cancelBedPlacementBtn').addEventListener('click', () => {
    state.pendingBed = null;
    renderMapScreen();
  });
  $('cancelGroundPlacementBtn').addEventListener('click', () => {
    state.pendingGroundArea = null;
    renderMapScreen();
  });

  function zoomMap(factor) {
    const cam = state.mapCamera || Canvas.computeBaseCamera(activeGarden());
    const cx = cam.x + cam.w / 2, cy = cam.y + cam.h / 2;
    const newW = Math.max(24, Math.min(3000, cam.w * factor));
    const newH = Math.max(18, Math.min(2250, cam.h * factor));
    state.mapCamera = { x: cx - newW / 2, y: cy - newH / 2, w: newW, h: newH };
    renderMapScreen();
  }

  $('bedShapeInput').addEventListener('change', (e) => {
    const isPath = e.target.value === 'path';
    $('bedRectDims').style.display = isPath ? 'none' : 'flex';
    $('bedRibbonWidthRow').style.display = isPath ? 'flex' : 'none';
    $('addBedSubmitBtn').textContent = isPath ? 'Draw Bed' : 'Add Bed';
  });

  $('addBedForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const name = $('bedNameInput').value.trim();
    const type = $('bedTypeInput').value;
    const shape = $('bedShapeInput').value;
    if (!name) return;
    if (shape === 'path') {
      const width = toInches(parseFloat($('bedRibbonWidthInput').value));
      if (!width) return;
      clearPlacementModes();
      state.drawingPath = { forBed: { name, bedType: type }, width, points: [] };
      renderMapScreen();
      return;
    }
    const width = toInches(parseFloat($('bedWidthInput').value));
    const height = toInches(parseFloat($('bedHeightInput').value));
    if (!width || !height) return;
    clearPlacementModes();
    state.pendingBed = { name, type, shape, width, height };
    renderMapScreen();
  });

  function renderBedList() {
    const garden = activeGarden();
    const ul = $('bedList');
    ul.innerHTML = '';
    if (garden.beds.length === 0) {
      const li = document.createElement('li');
      li.className = 'empty-note';
      li.textContent = 'No beds yet. Add one above.';
      ul.appendChild(li);
      return;
    }
    garden.beds.forEach(bed => {
      const li = document.createElement('li');
      if (bed.id === state.selectedBedId) li.classList.add('selected');
      const typeLabel = { 'in-ground': 'In-ground', raised: 'Raised bed', trellis: 'Trellis' }[bed.type] || bed.type;
      li.innerHTML = `
        <div class="bed-name">${escapeHtml(bed.name)}</div>
        <div class="bed-meta">${typeLabel}</div>
        <div class="dim-edit-row">
          <input type="number" data-field="width" min="0.5" step="0.5" value="${fromInches(bed.width)}"><span class="unit-label">${state.unit}</span>
          <span class="x-sep">x</span>
          <input type="number" data-field="height" min="0.5" step="0.5" value="${fromInches(bed.height)}"><span class="unit-label">${state.unit}</span>
        </div>
        <div class="bed-actions">
          <button data-act="edit">Edit Plantings</button>
          <button data-act="select">Select</button>
          <button data-act="copy" title="Duplicate this bed and everything planted in it">Copy</button>
          <button data-act="delete" class="danger">Delete</button>
        </div>`;
      li.querySelector('[data-act="select"]').addEventListener('click', () => {
        clearSelection();
        state.selectedBedId = bed.id;
        renderMapScreen();
      });
      li.querySelector('[data-act="edit"]').addEventListener('click', () => openBedEditor(bed.id));
      li.querySelector('[data-act="copy"]').addEventListener('click', () => {
        const garden = activeGarden();
        const newBed = JSON.parse(JSON.stringify(bed));
        newBed.id = Storage.uid('bed');
        newBed.name = bed.name + ' (Copy)';
        newBed.x = (bed.x || 0) + 24;
        newBed.y = (bed.y || 0) + 24;
        newBed.locked = false;
        garden.beds.push(newBed);
        garden.plantings
          .filter(p => p.bedId === bed.id)
          .forEach(p => garden.plantings.push({ ...p, id: Storage.uid('plant'), bedId: newBed.id }));
        clearSelection();
        state.selectedBedId = newBed.id;
        persist();
        renderMapScreen();
      });
      li.querySelector('[data-act="delete"]').addEventListener('click', () => {
        if (!window.confirm(`Delete bed "${bed.name}" and everything planted in it?`)) return;
        const garden = activeGarden();
        garden.beds = garden.beds.filter(b => b.id !== bed.id);
        garden.plantings = garden.plantings.filter(p => p.bedId !== bed.id);
        if (state.selectedBedId === bed.id) state.selectedBedId = null;
        persist();
        renderMapScreen();
      });
      li.querySelector('[data-field="width"]').addEventListener('change', (e) => {
        const v = toInches(parseFloat(e.target.value));
        if (v > 0) { bed.width = v; persist(); renderMapScreen(); }
      });
      li.querySelector('[data-field="height"]').addEventListener('change', (e) => {
        const v = toInches(parseFloat(e.target.value));
        if (v > 0) { bed.height = v; persist(); renderMapScreen(); }
      });
      ul.appendChild(li);
    });
  }

  function renderMapScreen() {
    renderGardenSelect();
    renderBedList();
    renderGroundList();
    renderGroundLegend();
    renderTreePalette();
    renderInGardenList();
    renderMapObjectDetail();
    renderPathList();
    syncGardenSizeInputs();
    $('clearBgImageBtn').style.display = activeGarden().backgroundImage ? '' : 'none';
    $('addBedHint').style.display = state.pendingBed ? 'block' : 'none';
    $('cancelBedPlacementBtn').style.display = state.pendingBed ? '' : 'none';
    $('addGroundHint').style.display = state.pendingGroundArea ? 'block' : 'none';
    $('cancelGroundPlacementBtn').style.display = state.pendingGroundArea ? '' : 'none';
    $('startPathBtn').style.display = state.drawingPath ? 'none' : 'block';
    $('pathDrawControls').style.display = state.drawingPath ? 'flex' : 'none';
    $('pathDrawHint').style.display = state.drawingPath ? 'block' : 'none';
    $('deleteMapSelectionBtn').style.display = effectiveMapSelection().length > 0 ? '' : 'none';
    $('mapSelectModeBtn').classList.toggle('active', state.mapSelectMode);
    const svg = $('gardenMapSvg');
    const garden = activeGarden();
    Canvas.renderGardenMap(svg, garden, {
      selectModeActive: state.mapSelectMode,
      selectedBedId: state.selectedBedId,
      selectedGroundAreaId: state.selectedGroundAreaId,
      selectedTreeId: state.selectedTreeId,
      selectedPathId: state.selectedPathId,
      multiSelectedMapIds: state.multiSelectedMapIds,
      onMarqueeSelect: (rect) => {
        const keys = [];
        (garden.beds || []).forEach(b => {
          const cx = b.x + b.width / 2, cy = b.y + b.height / 2;
          if (cx >= rect.x1 && cx <= rect.x2 && cy >= rect.y1 && cy <= rect.y2) keys.push('bed:' + b.id);
        });
        (garden.groundAreas || []).forEach(a => {
          const cx = a.x + a.width / 2, cy = a.y + a.height / 2;
          if (cx >= rect.x1 && cx <= rect.x2 && cy >= rect.y1 && cy <= rect.y2) keys.push('ground:' + a.id);
        });
        (garden.trees || []).forEach(t => {
          if (t.x >= rect.x1 && t.x <= rect.x2 && t.y >= rect.y1 && t.y <= rect.y2) keys.push('tree:' + t.id);
        });
        (garden.paths || []).forEach(p => {
          if (!p.points || p.points.length === 0) return;
          const cx = p.points.reduce((s, pt) => s + pt.x, 0) / p.points.length;
          const cy = p.points.reduce((s, pt) => s + pt.y, 0) / p.points.length;
          if (cx >= rect.x1 && cx <= rect.x2 && cy >= rect.y1 && cy <= rect.y2) keys.push('path:' + p.id);
        });
        if (keys.length === 0) return;
        if (state.multiSelectedMapIds.size === 0) {
          const current = currentMapSelectionKey();
          if (current && !keys.includes(current)) state.multiSelectedMapIds.add(current);
        }
        keys.forEach(k => state.multiSelectedMapIds.add(k));
        if (state.multiSelectedMapIds.size <= 1) {
          const remaining = [...state.multiSelectedMapIds][0] || null;
          state.multiSelectedMapIds.clear();
          setSingleMapSelection(remaining);
        } else {
          setSingleMapSelection(keys[keys.length - 1]);
        }
        renderMapScreen();
      },
      // Grabbing a member of an existing multi-selection to drag the group - follow it in the
      // detail panel without collapsing the rest of the group (same caution as onSelectBed
      // about not tearing down the SVG mid-drag).
      onTouchSelectMapItem: (key) => {
        setSingleMapSelection(key);
        renderBedList(); renderGroundList(); renderInGardenList(); renderPathList(); renderMapObjectDetail();
      },
      drawingPath: state.drawingPath,
      labelMode: state.labelMode,
      showBedLabels: state.showBedLabels,
      camera: state.mapCamera,
      placingCursor: !!(state.pendingBed || state.pendingGroundArea || state.placingTreeId || state.drawingPath),
      isPlantingVisible: isPlantingInSeason,
      snapToGrid: state.snapToGrid,
      showGrid: state.showGrid,
      onCameraInit: (cam) => { state.mapCamera = cam; },
      onCameraChange: (cam) => { state.mapCamera = { x: cam.x, y: cam.y, w: cam.w, h: cam.h }; },
      onBackgroundClick: (x, y) => {
        if (state.drawingPath) {
          state.drawingPath.points.push({ x: snapCoord(x), y: snapCoord(y) });
          renderMapScreen();
          return;
        }
        if (state.pendingBed) {
          const b = state.pendingBed;
          const bed = { id: Storage.uid('bed'), name: b.name, type: b.type, shape: b.shape || 'rect', x: snapCoord(x), y: snapCoord(y), width: b.width, height: b.height, rotation: 0, locked: false };
          garden.beds.push(bed);
          state.selectedBedId = bed.id;
          state.pendingBed = null;
          $('addBedForm').reset();
          $('bedTypeInput').value = b.type;
          $('bedWidthInput').value = state.unit === 'ft' ? 4 : 48;
          $('bedHeightInput').value = state.unit === 'ft' ? 8 : 96;
          persist();
          renderMapScreen();
          return;
        }
        if (state.pendingGroundArea) {
          const a = state.pendingGroundArea;
          const area = { id: Storage.uid('ground'), type: a.type, shape: a.shape || 'rect', x: snapCoord(x), y: snapCoord(y), width: a.width, height: a.height, rotation: 0, locked: false };
          garden.groundAreas.push(area);
          state.selectedGroundAreaId = area.id;
          state.pendingGroundArea = null;
          $('groundWidthInput').value = state.unit === 'ft' ? 3 : 36;
          $('groundHeightInput').value = state.unit === 'ft' ? 3 : 36;
          persist();
          renderMapScreen();
          return;
        }
        if (state.placingTreeId) {
          garden.trees.push({ id: Storage.uid('tree'), treeId: state.placingTreeId, x: snapCoord(x), y: snapCoord(y), spacingOverride: null, locked: false });
          persist();
          renderMapScreen();
          return;
        }
        clearSelection();
        renderMapScreen();
      },
      onSelectTree: (id) => {
        clearSelection();
        state.selectedTreeId = id;
        renderMapScreen();
      },
      onToggleSelectTree: (id) => toggleMapMultiSelect('tree:' + id),
      onMoveTree: (id, x, y) => {
        const tr = garden.trees.find(t => t.id === id);
        const key = 'tree:' + id;
        if (state.multiSelectedMapIds.size > 1 && state.multiSelectedMapIds.has(key)) {
          applyMapGroupMove(garden, key, x - tr.x, y - tr.y);
        }
        tr.x = x; tr.y = y;
        persist();
        renderMapScreen();
      },
      onSelectPath: (id) => {
        clearSelection();
        state.selectedPathId = id;
        renderMapScreen();
      },
      onToggleSelectPath: (id) => toggleMapMultiSelect('path:' + id),
      onMovePath: (id, points) => {
        const path = garden.paths.find(p => p.id === id);
        const rounded = points.map(p => ({ x: Math.round(p.x), y: Math.round(p.y) }));
        const key = 'path:' + id;
        if (state.multiSelectedMapIds.size > 1 && state.multiSelectedMapIds.has(key) && path.points[0] && rounded[0]) {
          applyMapGroupMove(garden, key, rounded[0].x - path.points[0].x, rounded[0].y - path.points[0].y);
        }
        path.points = rounded;
        persist();
        renderMapScreen();
      },
      onRotatePath: (id, deg) => {
        const path = garden.paths.find(p => p.id === id);
        path.rotation = deg;
        persist();
        renderMapScreen();
      },
      // Deliberately NOT a full renderMapScreen() here: that would tear down and rebuild
      // the SVG mid-drag (since this fires on pointerdown, before any drag has happened),
      // which orphans the very group the drag handlers are bound to and freezes the visual
      // position until release. Only refresh the lightweight sidebar lists; the canvas
      // picks up the selection highlight on the next natural re-render (e.g. drag-end commit).
      onSelectBed: (id) => { clearSelection(); state.selectedBedId = id; renderBedList(); renderGroundList(); renderInGardenList(); renderPathList(); renderMapObjectDetail(); },
      onToggleSelectBed: (id) => toggleMapMultiSelect('bed:' + id),
      onMoveBed: (id, x, y) => {
        const bed = garden.beds.find(b => b.id === id);
        const key = 'bed:' + id;
        if (state.multiSelectedMapIds.size > 1 && state.multiSelectedMapIds.has(key)) {
          applyMapGroupMove(garden, key, x - bed.x, y - bed.y);
        }
        bed.x = x; bed.y = y;
        persist();
        renderMapScreen();
      },
      onResizeBed: (id, w, h, x, y) => {
        const bed = garden.beds.find(b => b.id === id);
        bed.width = w; bed.height = h; bed.x = x; bed.y = y;
        persist();
        renderMapScreen();
      },
      onRotateBed: (id, deg) => {
        const bed = garden.beds.find(b => b.id === id);
        bed.rotation = deg;
        persist();
        renderMapScreen();
      },
      onToggleLockBed: (id) => {
        const bed = garden.beds.find(b => b.id === id);
        bed.locked = !bed.locked;
        persist();
        renderMapScreen();
      },
      onSelectGroundArea: (id) => { clearSelection(); state.selectedGroundAreaId = id; renderGroundList(); renderBedList(); renderInGardenList(); renderPathList(); renderMapObjectDetail(); },
      onToggleSelectGroundArea: (id) => toggleMapMultiSelect('ground:' + id),
      onMoveGroundArea: (id, x, y) => {
        const area = garden.groundAreas.find(a => a.id === id);
        const key = 'ground:' + id;
        if (state.multiSelectedMapIds.size > 1 && state.multiSelectedMapIds.has(key)) {
          applyMapGroupMove(garden, key, x - area.x, y - area.y);
        }
        area.x = x; area.y = y;
        persist();
        renderMapScreen();
      },
      onRotateGroundArea: (id, deg) => {
        const area = garden.groundAreas.find(a => a.id === id);
        area.rotation = deg;
        persist();
        renderMapScreen();
      },
      onToggleLockGroundArea: (id) => {
        const area = garden.groundAreas.find(a => a.id === id);
        area.locked = !area.locked;
        persist();
        renderMapScreen();
      },
      onResizeGroundArea: (id, w, h, x, y) => {
        const area = garden.groundAreas.find(a => a.id === id);
        area.width = w; area.height = h; area.x = x; area.y = y;
        persist();
        renderMapScreen();
      },
      onToggleLockTree: (id) => {
        const tr = garden.trees.find(t => t.id === id);
        tr.locked = !tr.locked;
        persist();
        renderMapScreen();
      },
      onToggleLockPath: (id) => {
        const path = garden.paths.find(p => p.id === id);
        path.locked = !path.locked;
        persist();
        renderMapScreen();
      },
      onHoverBed: (id) => setHover('bed', id),
      onHoverGroundArea: (id) => setHover('ground', id),
      onHoverPath: (id) => setHover('path', id),
      onHoverTree: (id) => setHover('tree', id),
      onHoverEnd: () => clearHover()
    });
  }

  /* ---------- Bed editor screen ---------- */

  function openBedEditor(bedId) {
    state.selectedBedId = bedId;
    state.selectedPlantingId = null; state.multiSelectedIds.clear();
    state.placingPlantId = null;
    state.bedCamera = null;
    state.bedSelectMode = false;
    lastBedHoverPoint = null;
    state.view = 'bed';
    renderAll();
  }

  $('backToMapBtn').addEventListener('click', () => {
    state.view = 'map';
    state.placingPlantId = null;
    lastBedHoverPoint = null;
    renderAll();
  });

  function zoomBed(factor) {
    const bed = currentBed();
    if (!bed) return;
    const cam = state.bedCamera || Canvas.computeBedBaseCamera(bed);
    const cx = cam.x + cam.w / 2, cy = cam.y + cam.h / 2;
    const newW = Math.max(12, Math.min(3000, cam.w * factor));
    const newH = Math.max(9, Math.min(2250, cam.h * factor));
    state.bedCamera = { x: cx - newW / 2, y: cy - newH / 2, w: newW, h: newH };
    renderBedScreen();
  }
  $('bedZoomInBtn').addEventListener('click', () => zoomBed(0.7));
  $('bedZoomOutBtn').addEventListener('click', () => zoomBed(1 / 0.7));
  $('bedZoomResetBtn').addEventListener('click', () => {
    state.bedCamera = null;
    renderBedScreen();
  });

  $('plantSearch').addEventListener('input', (e) => {
    state.plantFilter = e.target.value.toLowerCase();
    renderPalette();
  });
  $('companionFilterInput').addEventListener('change', (e) => {
    state.companionFilter = e.target.checked;
    renderPalette();
  });
  $('seasonFilterInput').addEventListener('change', (e) => {
    state.seasonFilter = e.target.checked;
    renderPalette();
  });

  // Whether `plant` falls inside its own recommended planting window for the tracked month -
  // reuses the same season text parsing as the placement warning (see seasonWarningHtml).
  // Plants with no parseable season text are never hidden by this filter, since there's no
  // data to judge them against.
  function plantInSeasonNow(plant) {
    const validMonths = parseSeasonMonths(plant.season);
    return !validMonths || validMonths.has(monthMod(state.currentMonth));
  }

  function renderPalette() {
    const container = $('plantPalette');
    container.innerHTML = '';
    const bed = currentBed();
    const inBedIds = bed
      ? [...new Set(activeGarden().plantings.filter(p => p.bedId === bed.id && isPlantingInSeason(p)).map(p => p.plantId))]
      : [];
    const list = App.PLANTS
      .filter(p => p.name.toLowerCase().includes(state.plantFilter))
      .filter(p => !state.companionFilter || inBedIds.some(id => Companions.isGood(p.id, id)))
      .filter(p => !state.seasonFilter || plantInSeasonNow(p))
      .sort((a, b) => a.name.localeCompare(b.name));
    if (list.length === 0 && (state.companionFilter || state.seasonFilter)) {
      container.innerHTML = '<div class="empty-note">No plants match the current filters.</div>';
      return;
    }
    list.forEach(plant => {
      const chip = document.createElement('div');
      chip.className = 'palette-chip' + (state.placingPlantId === plant.id ? ' active' : '');
      chip.innerHTML = `
        <span class="chip-label"><span>${escapeHtml(plant.name)}</span><span class="spacing">${plant.spacingIn}in${plant.trellis ? ' ⬆' : ''}</span></span>
        <button type="button" class="chip-edit-btn" title="Edit ${escapeHtml(plant.name)}'s profile">&#9998;</button>`;
      chip.title = plant.notes || '';
      chip.addEventListener('click', () => {
        state.placingPlantId = state.placingPlantId === plant.id ? null : plant.id;
        state.selectedPlantingId = null; state.multiSelectedIds.clear();
        renderBedScreen();
      });
      chip.querySelector('.chip-edit-btn').addEventListener('click', (e) => {
        e.stopPropagation();
        openPlantEditor(plant.id);
      });
      container.appendChild(chip);
    });
  }

  /* ---------- Plant profile customization (edit built-ins, add custom plants) ---------- */

  // Applies any saved edits/custom plants on top of the freshly-loaded plants-data.js
  // database, so every consumer that reads App.PLANT_MAP/App.PLANTS directly (canvas.js,
  // companions.js) transparently sees the user's customizations without needing changes.
  function applyPlantCustomizations() {
    const overrides = state.data.plantOverrides || {};
    Object.keys(overrides).forEach(id => {
      const base = App.PLANT_MAP[id];
      if (base) Object.assign(base, overrides[id]);
    });
    (state.data.customPlants || []).forEach(cp => {
      if (!App.PLANT_MAP[cp.id]) App.PLANTS.push(cp);
      App.PLANT_MAP[cp.id] = cp;
    });
  }

  let editingPlantId = null; // null while the modal is in "create a new plant" mode
  let editorGoodWith = []; // plant ids - working copy edited via the tag list + search-to-add UI
  let editorBadWith = [];

  // Renders the current selections as removable tag chips, and the live search-filtered
  // candidate list (excluding whatever's already added and the plant being edited itself).
  function renderTagEditor(opts) {
    const listEl = $(opts.listId), searchEl = $(opts.searchId), resultsEl = $(opts.resultsId);
    listEl.innerHTML = '';
    if (opts.ids.length === 0) {
      listEl.innerHTML = '<div class="empty-note">None yet.</div>';
    } else {
      opts.ids.forEach(id => {
        const plant = App.PLANT_MAP[id];
        if (!plant) return;
        const chip = document.createElement('div');
        chip.className = 'tag-chip';
        chip.innerHTML = `<span>${escapeHtml(plant.name)}</span><button type="button" class="tag-remove-btn" title="Remove">&times;</button>`;
        chip.querySelector('.tag-remove-btn').addEventListener('click', () => {
          opts.ids.splice(opts.ids.indexOf(id), 1);
          renderTagEditor(opts);
        });
        listEl.appendChild(chip);
      });
    }
    const query = searchEl.value.trim().toLowerCase();
    resultsEl.innerHTML = '';
    if (!query) return;
    const matches = App.PLANTS
      .filter(p => p.id !== editingPlantId && !opts.ids.includes(p.id) && p.name.toLowerCase().includes(query))
      .sort((a, b) => a.name.localeCompare(b.name))
      .slice(0, 8);
    if (matches.length === 0) {
      resultsEl.innerHTML = '<div class="empty-note">No matches.</div>';
      return;
    }
    matches.forEach(p => {
      const row = document.createElement('div');
      row.className = 'chip-row';
      row.innerHTML = `<span>${escapeHtml(p.name)}</span>`;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = '+ Add';
      btn.addEventListener('click', () => {
        opts.ids.push(p.id);
        searchEl.value = '';
        renderTagEditor(opts);
      });
      row.appendChild(btn);
      resultsEl.appendChild(row);
    });
  }

  function refreshGoodWithEditor() {
    renderTagEditor({ ids: editorGoodWith, listId: 'peGoodWithList', searchId: 'peGoodWithSearch', resultsId: 'peGoodWithResults' });
  }
  function refreshBadWithEditor() {
    renderTagEditor({ ids: editorBadWith, listId: 'peBadWithList', searchId: 'peBadWithSearch', resultsId: 'peBadWithResults' });
  }
  $('peGoodWithSearch').addEventListener('input', refreshGoodWithEditor);
  $('peBadWithSearch').addEventListener('input', refreshBadWithEditor);

  function openPlantEditor(plantId) {
    editingPlantId = plantId;
    const plant = plantId ? App.PLANT_MAP[plantId] : null;
    $('plantEditorTitle').textContent = plant ? `Edit ${plant.name}` : 'New Plant';
    $('peName').value = plant ? plant.name : '';
    $('peCategory').value = plant ? plant.category : 'vegetable';
    $('peIcon').value = plant ? (plant.icon || '') : '';
    $('peSpacing').value = plant ? plant.spacingIn : 12;
    $('peDays').value = plant && plant.daysToMaturity ? plant.daysToMaturity : '';
    $('peTrellis').checked = plant ? !!plant.trellis : false;
    $('peSeason').value = plant ? (plant.season || '') : '';
    $('pePerennial').checked = plant ? !!plant.perennial : false;
    $('peLifecycleDays').value = plant && plant.lifecycleDays ? plant.lifecycleDays : '';
    $('peLifecycleRow').style.display = $('pePerennial').checked ? 'none' : '';
    $('peNotes').value = plant ? (plant.notes || '') : '';
    const autoHue = App.Canvas.hueForId(plant ? plant.id : 'new_plant');
    const hasHueOverride = plant && typeof plant.hueOverride === 'number';
    $('peHueCustom').checked = hasHueOverride;
    $('peHue').value = hasHueOverride ? plant.hueOverride : autoHue;
    $('peHueRow').style.display = hasHueOverride ? '' : 'none';
    updateHuePreview();
    editorGoodWith = plant && plant.goodWith ? [...plant.goodWith] : [];
    editorBadWith = plant && plant.badWith ? [...plant.badWith] : [];
    $('peGoodWithSearch').value = '';
    $('peBadWithSearch').value = '';
    refreshGoodWithEditor();
    refreshBadWithEditor();
    const dangerRow = $('peDangerRow'), resetBtn = $('peResetBtn'), deleteBtn = $('peDeleteBtn');
    const isCustom = plant && plant.custom;
    const isEditableBuiltIn = plant && !plant.custom && BUILTIN_PLANTS_SNAPSHOT[plantId];
    dangerRow.style.display = (isCustom || isEditableBuiltIn) ? 'flex' : 'none';
    resetBtn.style.display = isEditableBuiltIn ? '' : 'none';
    deleteBtn.style.display = isCustom ? '' : 'none';
    $('plantEditorModal').style.display = 'flex';
  }

  function resetPlantToDefault(plantId) {
    const defaults = BUILTIN_PLANTS_SNAPSHOT[plantId];
    if (!defaults) return;
    if (!window.confirm(`Reset "${defaults.name}" to its default profile? Your customizations will be lost.`)) return;
    delete App.PLANT_MAP[plantId].hueOverride;
    Object.assign(App.PLANT_MAP[plantId], JSON.parse(JSON.stringify(defaults)));
    if (state.data.plantOverrides) delete state.data.plantOverrides[plantId];
    persist();
  }

  // Cascades to remove every planting of this custom plant across ALL gardens (not just the
  // active one), since leaving orphaned plantId references would break rendering/lists that
  // assume App.PLANT_MAP[plantId] always resolves. Returns false if the user cancels.
  function deleteCustomPlant(plantId) {
    const plant = App.PLANT_MAP[plantId];
    if (!plant || !plant.custom) return false;
    let plantingCount = 0;
    Object.values(state.data.gardens).forEach(g => { plantingCount += g.plantings.filter(p => p.plantId === plantId).length; });
    const msg = plantingCount > 0
      ? `Delete "${plant.name}"? This will also remove ${plantingCount} planting${plantingCount === 1 ? '' : 's'} of it from your garden${plantingCount === 1 ? '' : 's'}.`
      : `Delete "${plant.name}"?`;
    if (!window.confirm(msg)) return false;
    Object.values(state.data.gardens).forEach(g => { g.plantings = g.plantings.filter(p => p.plantId !== plantId); });
    App.PLANTS = App.PLANTS.filter(p => p.id !== plantId);
    delete App.PLANT_MAP[plantId];
    state.data.customPlants = (state.data.customPlants || []).filter(p => p.id !== plantId);
    if (state.placingPlantId === plantId) state.placingPlantId = null;
    if (state.selectedPlantingId && !Object.values(state.data.gardens).some(g => g.plantings.some(p => p.id === state.selectedPlantingId))) {
      state.selectedPlantingId = null; state.multiSelectedIds.clear();
    }
    persist();
    return true;
  }

  $('peResetBtn').addEventListener('click', () => {
    if (!editingPlantId) return;
    resetPlantToDefault(editingPlantId);
    closePlantEditor();
    renderPalette();
    if (state.view === 'bed') renderBedScreen();
  });
  $('peDeleteBtn').addEventListener('click', () => {
    if (!editingPlantId) return;
    if (!deleteCustomPlant(editingPlantId)) return;
    closePlantEditor();
    renderPalette();
    if (state.view === 'bed') renderBedScreen();
  });

  function closePlantEditor() {
    $('plantEditorModal').style.display = 'none';
    editingPlantId = null;
  }

  $('newPlantBtn').addEventListener('click', () => openPlantEditor(null));
  $('peCancelBtn').addEventListener('click', closePlantEditor);
  $('plantEditorModal').addEventListener('click', (e) => { if (e.target.id === 'plantEditorModal') closePlantEditor(); });
  $('pePerennial').addEventListener('change', (e) => {
    $('peLifecycleRow').style.display = e.target.checked ? 'none' : '';
  });

  function updateHuePreview() {
    const icon = $('peIcon').value.trim() || (editingPlantId && App.PLANT_MAP[editingPlantId] ? App.PLANT_MAP[editingPlantId].icon : '') || '🌱';
    const preview = $('peHuePreview');
    preview.textContent = icon;
    preview.style.filter = `hue-rotate(${$('peHue').value}deg)`;
  }
  $('peHueCustom').addEventListener('change', (e) => {
    $('peHueRow').style.display = e.target.checked ? '' : 'none';
    updateHuePreview();
  });
  $('peHue').addEventListener('input', updateHuePreview);
  $('peIcon').addEventListener('input', updateHuePreview);

  $('plantEditorForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const fields = {
      name: $('peName').value.trim(),
      category: $('peCategory').value,
      icon: $('peIcon').value.trim(),
      spacingIn: parseFloat($('peSpacing').value) || 0,
      daysToMaturity: parseFloat($('peDays').value) || null,
      trellis: $('peTrellis').checked,
      season: $('peSeason').value.trim(),
      perennial: $('pePerennial').checked,
      lifecycleDays: parseFloat($('peLifecycleDays').value) || null,
      hueOverride: $('peHueCustom').checked ? parseInt($('peHue').value, 10) : null,
      notes: $('peNotes').value.trim(),
      goodWith: [...editorGoodWith],
      badWith: [...editorBadWith]
    };
    if (!fields.name || !fields.spacingIn) return;
    if (editingPlantId) {
      const base = App.PLANT_MAP[editingPlantId];
      const prevIcon = base.icon;
      Object.assign(base, fields);
      base.icon = fields.icon || prevIcon || '🌱';
      state.data.plantOverrides = state.data.plantOverrides || {};
      state.data.plantOverrides[editingPlantId] = { ...base };
    } else {
      const id = Storage.uid('customplant');
      const plant = Object.assign({ id, custom: true }, fields, { icon: fields.icon || '🌱' });
      App.PLANTS.push(plant);
      App.PLANT_MAP[id] = plant;
      state.data.customPlants = state.data.customPlants || [];
      state.data.customPlants.push(plant);
    }
    persist();
    closePlantEditor();
    renderPalette();
    if (state.view === 'bed') renderBedScreen();
  });

  /* ---------- Auto-layout tool ---------- */
  let ltSelectedPlantId = null;
  let ltMultiRows = []; // [{plantId, value, spacing}], list order = priority order for count mode

  function ltPattern() { return $('ltPattern').value; }
  function ltMultiMode() { return document.querySelector('input[name="ltMultiMode"]:checked').value; }

  function renderLtPlantSelected() {
    const plant = ltSelectedPlantId ? App.PLANT_MAP[ltSelectedPlantId] : null;
    const box = $('ltPlantSelected');
    box.innerHTML = '';
    if (!plant) { box.innerHTML = '<div class="empty-note">No plant selected.</div>'; return; }
    const chip = document.createElement('div');
    chip.className = 'tag-chip';
    chip.innerHTML = `<span>${escapeHtml(plant.name)}</span><button type="button" class="tag-remove-btn" title="Change">&times;</button>`;
    chip.querySelector('.tag-remove-btn').addEventListener('click', () => { ltSelectedPlantId = null; renderLtPlantSelected(); });
    box.appendChild(chip);
  }

  function renderLtPlantResults() {
    const query = $('ltPlantSearch').value.trim().toLowerCase();
    const resultsEl = $('ltPlantResults');
    resultsEl.innerHTML = '';
    if (!query) return;
    const matches = App.PLANTS.filter(p => p.name.toLowerCase().includes(query)).sort((a, b) => a.name.localeCompare(b.name)).slice(0, 8);
    if (matches.length === 0) { resultsEl.innerHTML = '<div class="empty-note">No matches.</div>'; return; }
    matches.forEach(p => {
      const row = document.createElement('div');
      row.className = 'chip-row';
      row.innerHTML = `<span>${escapeHtml(p.name)}</span>`;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = 'Select';
      btn.addEventListener('click', () => {
        ltSelectedPlantId = p.id;
        $('ltSpacing').value = p.spacingIn;
        $('ltPlantSearch').value = '';
        resultsEl.innerHTML = '';
        renderLtPlantSelected();
      });
      row.appendChild(btn);
      resultsEl.appendChild(row);
    });
  }
  $('ltPlantSearch').addEventListener('input', renderLtPlantResults);

  function renderLtMultiList() {
    const listEl = $('ltMultiList');
    listEl.innerHTML = '';
    const mode = ltMultiMode();
    ltMultiRows.forEach((row, idx) => {
      const plant = App.PLANT_MAP[row.plantId];
      if (!plant) return;
      const rowEl = document.createElement('div');
      rowEl.className = 'lt-multi-row';
      rowEl.innerHTML = `
        <span class="lt-multi-name">${escapeHtml(plant.name)}</span>
        <input type="number" class="lt-multi-value" min="0" step="1" value="${row.value}">
        <span class="lt-multi-unit">${mode === 'percent' ? '%' : 'ct'}</span>
        <input type="number" class="lt-multi-spacing" min="1" step="0.5" placeholder="${plant.spacingIn}" value="${row.spacing != null ? row.spacing : ''}" title="Spacing (in) - blank uses this plant's default">
        <span class="lt-multi-unit">in</span>
        <button type="button" class="lt-up" title="Higher priority"${idx === 0 ? ' disabled' : ''}>&uarr;</button>
        <button type="button" class="lt-down" title="Lower priority"${idx === ltMultiRows.length - 1 ? ' disabled' : ''}>&darr;</button>
        <button type="button" class="lt-remove" title="Remove">&times;</button>`;
      rowEl.querySelector('.lt-multi-value').addEventListener('change', (e) => { row.value = parseFloat(e.target.value) || 0; });
      rowEl.querySelector('.lt-multi-spacing').addEventListener('change', (e) => {
        const v = parseFloat(e.target.value);
        row.spacing = (v && v > 0) ? v : null;
      });
      rowEl.querySelector('.lt-up').addEventListener('click', () => {
        if (idx === 0) return;
        [ltMultiRows[idx - 1], ltMultiRows[idx]] = [ltMultiRows[idx], ltMultiRows[idx - 1]];
        renderLtMultiList();
      });
      rowEl.querySelector('.lt-down').addEventListener('click', () => {
        if (idx === ltMultiRows.length - 1) return;
        [ltMultiRows[idx + 1], ltMultiRows[idx]] = [ltMultiRows[idx], ltMultiRows[idx + 1]];
        renderLtMultiList();
      });
      rowEl.querySelector('.lt-remove').addEventListener('click', () => { ltMultiRows.splice(idx, 1); renderLtMultiList(); });
      listEl.appendChild(rowEl);
    });
  }

  function renderLtMultiResults() {
    const query = $('ltMultiSearch').value.trim().toLowerCase();
    const resultsEl = $('ltMultiResults');
    resultsEl.innerHTML = '';
    if (!query) return;
    const existingIds = ltMultiRows.map(r => r.plantId);
    const matches = App.PLANTS.filter(p => !existingIds.includes(p.id) && p.name.toLowerCase().includes(query)).sort((a, b) => a.name.localeCompare(b.name)).slice(0, 8);
    if (matches.length === 0) { resultsEl.innerHTML = '<div class="empty-note">No matches.</div>'; return; }
    matches.forEach(p => {
      const row = document.createElement('div');
      row.className = 'chip-row';
      row.innerHTML = `<span>${escapeHtml(p.name)}</span>`;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = '+ Add';
      btn.addEventListener('click', () => {
        ltMultiRows.push({ plantId: p.id, value: ltMultiMode() === 'percent' ? 25 : 5, spacing: null });
        $('ltMultiSearch').value = '';
        resultsEl.innerHTML = '';
        renderLtMultiList();
      });
      row.appendChild(btn);
      resultsEl.appendChild(row);
    });
  }
  $('ltMultiSearch').addEventListener('input', renderLtMultiResults);
  document.querySelectorAll('input[name="ltMultiMode"]').forEach(r => r.addEventListener('change', renderLtMultiList));

  function updateLtPatternVisibility() {
    const pattern = ltPattern();
    $('ltSinglePanel').style.display = pattern === 'multi' ? 'none' : '';
    $('ltMultiPanel').style.display = pattern === 'multi' ? '' : 'none';
    $('ltOrientationRow').style.display = pattern === 'row' ? '' : 'none';
    $('ltCountRow').style.display = (pattern === 'row' || pattern === 'count') ? '' : 'none';
    $('ltRowHint').style.display = pattern === 'row' ? '' : 'none';
    $('ltSpreadRow').style.display = pattern === 'count' ? '' : 'none';
    $('ltSpreadCompactLabel').style.display = pattern === 'count' ? '' : 'none';
    $('ltSpreadSpreadLabel').style.display = pattern === 'count' ? '' : 'none';
  }
  $('ltPattern').addEventListener('change', updateLtPatternVisibility);

  function openLayoutTool() {
    if (!currentBed()) return;
    ltSelectedPlantId = null;
    ltMultiRows = [];
    $('ltPattern').value = 'grid';
    $('ltPlantSearch').value = '';
    $('ltPlantResults').innerHTML = '';
    $('ltSpacing').value = '';
    $('ltOrientation').value = 'horizontal';
    $('ltCount').value = '';
    $('ltMultiSearch').value = '';
    $('ltMultiResults').innerHTML = '';
    document.querySelector('input[name="ltMultiMode"][value="count"]').checked = true;
    document.querySelector('input[name="ltMultiLayout"][value="grouped"]').checked = true;
    document.querySelector('input[name="ltSpread"][value="compact"]').checked = true;
    renderLtPlantSelected();
    renderLtMultiList();
    updateLtPatternVisibility();
    $('layoutToolModal').style.display = 'flex';
  }
  function closeLayoutTool() { $('layoutToolModal').style.display = 'none'; }

  $('openLayoutToolBtn').addEventListener('click', openLayoutTool);
  $('ltCancelBtn').addEventListener('click', closeLayoutTool);
  $('layoutToolModal').addEventListener('click', (e) => { if (e.target.id === 'layoutToolModal') closeLayoutTool(); });

  function openHelp() { $('helpModal').style.display = 'flex'; }
  function closeHelp() { $('helpModal').style.display = 'none'; }
  $('mapHelpBtn').addEventListener('click', openHelp);
  $('bedHelpBtn').addEventListener('click', openHelp);
  $('closeHelpBtn').addEventListener('click', closeHelp);
  $('helpModal').addEventListener('click', (e) => { if (e.target.id === 'helpModal') closeHelp(); });

  $('layoutToolForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const bed = currentBed();
    if (!bed) return;
    const garden = activeGarden();
    const pattern = ltPattern();
    let results = [];

    // Only plantings that will actually still be sharing the ground with what's about to be
    // placed count as obstacles - something the winter kale record already finished with, or a
    // spring crop that won't go in for another 8 months, shouldn't block a bed from filling up
    // now just because it's technically still "in the data" from some other month.
    const relevantPlantIds = pattern === 'multi' ? ltMultiRows.map(r => r.plantId) : (ltSelectedPlantId ? [ltSelectedPlantId] : []);
    const futureSpan = futureOccupancySpan(relevantPlantIds, state.currentMonth);
    const existing = garden.plantings.filter(p => p.bedId === bed.id && plantingOverlapsFutureWindow(p, state.currentMonth, state.prevYearLabel, futureSpan));

    if (pattern === 'multi') {
      if (ltMultiRows.length === 0) { window.alert('Add at least one plant to the mix first.'); return; }
      const requests = ltMultiRows.map(r => ({ plantId: r.plantId, value: r.value, spacing: r.spacing || null }));
      const distribute = document.querySelector('input[name="ltMultiLayout"]:checked').value === 'distributed';
      results = App.BedLayout.fillMulti(bed, existing, requests, ltMultiMode(), distribute);
      const overrideByPlant = new Map(ltMultiRows.map(r => [r.plantId, r.spacing || null]));
      results.forEach(r => { r.spacingOverride = overrideByPlant.get(r.plantId) || null; });
    } else {
      if (!ltSelectedPlantId) { window.alert('Pick a plant first.'); return; }
      const plant = App.PLANT_MAP[ltSelectedPlantId];
      const spacingVal = parseFloat($('ltSpacing').value) || plant.spacingIn;
      const spacingOverride = spacingVal !== plant.spacingIn ? spacingVal : null;
      if (pattern === 'grid') {
        results = App.BedLayout.fillGrid(bed, existing, ltSelectedPlantId, spacingVal);
      } else if (pattern === 'hex') {
        results = App.BedLayout.fillHex(bed, existing, ltSelectedPlantId, spacingVal);
      } else if (pattern === 'row') {
        const count = parseInt($('ltCount').value, 10) || null;
        results = App.BedLayout.addRow(bed, existing, ltSelectedPlantId, spacingVal, $('ltOrientation').value, count);
      } else if (pattern === 'count') {
        const count = parseInt($('ltCount').value, 10);
        if (!count || count <= 0) { window.alert('Enter how many to add.'); return; }
        const spread = document.querySelector('input[name="ltSpread"]:checked').value === 'spread';
        results = App.BedLayout.addCount(bed, existing, ltSelectedPlantId, spacingVal, count, spread);
      }
      results.forEach(r => { r.spacingOverride = spacingOverride; });
    }

    if (results.length === 0) {
      window.alert('No room found - try a smaller spacing, a different pattern, or clearing some space first.');
      return;
    }

    results.forEach(r => {
      garden.plantings.push({
        id: Storage.uid('plant'), bedId: bed.id, plantId: r.plantId, x: r.x, y: r.y,
        spacingOverride: r.spacingOverride != null ? r.spacingOverride : null,
        plantedMonth: defaultPlantedMonth(), plantedPrevYear: defaultPlantedPrevYear()
      });
    });
    persist();
    closeLayoutTool();
    renderBedScreen();
  });

  function currentBed() {
    return activeGarden().beds.find(b => b.id === state.selectedBedId);
  }

  function effectiveSelection() {
    if (state.multiSelectedIds.size > 0) return [...state.multiSelectedIds];
    if (state.selectedPlantingId) return [state.selectedPlantingId];
    return [];
  }

  function copySelectedPlantings() {
    const ids = effectiveSelection();
    if (ids.length === 0) return false;
    const idSet = new Set(ids);
    plantingClipboard = activeGarden().plantings
      .filter(p => idSet.has(p.id))
      .map(p => ({ plantId: p.plantId, x: p.x, y: p.y, spacingOverride: p.spacingOverride || null }));
    return plantingClipboard.length > 0;
  }

  // Pastes the clipboard into the currently open bed (which may be a different bed than the
  // one it was copied from), re-centered so the group's centroid lands under the mouse's
  // last known position over the canvas (falling back to a small diagonal offset from the
  // originals if the mouse hasn't hovered the canvas yet). Every item pastes at its exact
  // relative offset from the rest of the group, uncapped - clamping to the bed would collapse
  // a spread-out group onto a single edge/corner (stacking every plant on top of each other,
  // making them indistinguishable and impossible to separate again). Landing outside the
  // bed's plantable area is fine: overlap highlighting (see the overlap-detection pass below)
  // still applies wherever a plant ends up, and the whole group can simply be selected and
  // dragged back into place afterward.
  function pastePlantings() {
    const bed = currentBed();
    if (!bed || plantingClipboard.length === 0) return;
    const garden = activeGarden();
    const centroid = {
      x: plantingClipboard.reduce((s, it) => s + it.x, 0) / plantingClipboard.length,
      y: plantingClipboard.reduce((s, it) => s + it.y, 0) / plantingClipboard.length
    };
    const target = lastBedHoverPoint || { x: centroid.x + 12, y: centroid.y + 12 };
    const dx = target.x - centroid.x, dy = target.y - centroid.y;
    const placed = [], newIds = [];
    plantingClipboard.forEach(item => {
      const nx = item.x + dx, ny = item.y + dy;
      const newPl = { id: Storage.uid('plant'), bedId: bed.id, plantId: item.plantId, x: nx, y: ny, spacingOverride: item.spacingOverride || null, plantedMonth: defaultPlantedMonth(), plantedPrevYear: defaultPlantedPrevYear() };
      garden.plantings.push(newPl);
      placed.push({ plantId: item.plantId, x: nx, y: ny, spacingOverride: item.spacingOverride || null });
      newIds.push(newPl.id);
    });
    state.multiSelectedIds.clear();
    if (newIds.length > 1) newIds.forEach(id => state.multiSelectedIds.add(id));
    state.selectedPlantingId = newIds[newIds.length - 1];
    persist();
    renderBedScreen();
  }

  // Clears the WHOLE bed, including out-of-season plantings (unlike the per-plant "Remove
  // All" buttons, which are scoped to what's currently shown) - it's meant as a full reset.
  $('clearBedBtn').addEventListener('click', () => {
    const bed = currentBed();
    if (!bed) return;
    const garden = activeGarden();
    const total = garden.plantings.filter(p => p.bedId === bed.id).length;
    if (total === 0) return;
    if (!window.confirm(`Remove all ${total} planting${total === 1 ? '' : 's'} from "${bed.name}"? This cannot be undone.`)) return;
    garden.plantings = garden.plantings.filter(p => p.bedId !== bed.id);
    state.selectedPlantingId = null; state.multiSelectedIds.clear();
    persist();
    renderBedScreen();
  });

  // Deletes whatever's currently selected (single planting or a shift-click/shift-drag
  // group), mirroring copy/paste's use of effectiveSelection() so Delete acts on the same
  // set the user sees highlighted. Only confirms for multi-item deletes - a single plant's
  // own Delete button in the detail panel has never confirmed, so a lone keypress shouldn't
  // either, but wiping out a whole selected group deserves a safety check.
  function deleteSelectedPlantings() {
    const ids = effectiveSelection();
    if (ids.length === 0) return false;
    if (ids.length > 1 && !window.confirm(`Delete ${ids.length} selected plants?`)) return false;
    const idSet = new Set(ids);
    const garden = activeGarden();
    garden.plantings = garden.plantings.filter(p => !idSet.has(p.id));
    state.selectedPlantingId = null;
    state.multiSelectedIds.clear();
    persist();
    renderBedScreen();
    return true;
  }

  // "Pull up early": records the current month as where a planting's time in the bed ends,
  // without touching plantedMonth or deleting the record - it still shows normally for every
  // month before now (nothing about its past is rewritten), it just stops counting as
  // occupying the bed from this month forward, exactly like reaching the end of its natural
  // lifecycle early. Undoing this later just means clearing pulledMonth on the record.
  function pullUpEarly(ids) {
    const garden = activeGarden();
    const targets = ids
      .map(id => garden.plantings.find(p => p.id === id))
      .filter(pl => pl && typeof pl.plantedMonth === 'number');
    if (targets.length === 0) return false;
    const label = targets.length === 1 ? 'this plant' : `these ${targets.length} plants`;
    if (!window.confirm(`Pull ${label} up now? It'll disappear from this month onward, but stays in the record for the months already behind it.`)) return false;
    targets.forEach(pl => { pl.pulledMonth = state.currentMonth; pl.pulledPrevYear = state.prevYearLabel; });
    state.selectedPlantingId = null;
    state.multiSelectedIds.clear();
    persist();
    renderBedScreen();
    return true;
  }

  $('bedSelectModeBtn').addEventListener('click', () => {
    state.bedSelectMode = !state.bedSelectMode;
    renderBedScreen();
  });
  $('copyPlantingsBtn').addEventListener('click', () => {
    if (!copySelectedPlantings()) window.alert('Select one or more plants first (shift+click to select several).');
  });
  $('pastePlantingsBtn').addEventListener('click', pastePlantings);
  $('deletePlantingsBtn').addEventListener('click', () => {
    if (!deleteSelectedPlantings()) window.alert('Select one or more plants first (shift+click to select several).');
  });

  // Only plantings currently "in season" (see isPlantingInSeason) are shown in the bed
  // editor, companion panels, and conflict/overlap checks - out-of-season ones stay in the
  // data untouched and simply reappear if the tracked month is moved back into their window.
  // What a freshly-placed planting's plantedMonth should start as - the tracked month, unless
  // Year mode is on, in which case nothing gets a fixed month at all (the planting plan picks
  // each one's own optimal window later instead).
  function defaultPlantedMonth() {
    return state.yearMode ? null : state.currentMonth;
  }
  // Whether a freshly-placed planting should be flagged as belonging to the year before the
  // one the regular month buttons represent (see monthsSincePlanted) - true only while the
  // Prev Yr control is the active way of picking the tracked month.
  function defaultPlantedPrevYear() {
    return !state.yearMode && state.prevYearLabel === true;
  }

  function plantingsForBed(bedId) {
    return activeGarden().plantings.filter(p => p.bedId === bedId && isPlantingInSeason(p));
  }

  function formatDuration(days) {
    if (!days) return '';
    if (days >= 365) {
      const yrs = Math.round(days / 365 * 10) / 10;
      return `~${yrs} yr${yrs === 1 ? '' : 's'} to maturity (perennial)`;
    }
    return `~${days} days to maturity`;
  }
  function plantedDateHtml(pl, plant) {
    if (typeof pl.plantedMonth !== 'number') {
      if (state.yearMode) {
        const season = plant && plant.season ? ` (${escapeHtml(plant.season)})` : '';
        return `<div class="empty-note">No fixed month - the planting plan will pick this one's optimal window${season}.</div>`;
      }
      return '<div class="empty-note">Planted: not tracked (placed before planting dates were added)</div>';
    }
    const yearNote = pl.plantedPrevYear ? ' (last year)' : '';
    let html = `<div class="empty-note">Planted: ${MONTH_NAMES[monthMod(pl.plantedMonth)]}${yearNote}</div>`;
    if (!plant) return html;
    if (effectivePerennial(pl, plant)) {
      html += '<div class="empty-note">Perennial - stays in the bed indefinitely.</div>';
    } else {
      const lifecycleDays = effectiveLifecycleDays(pl, plant);
      if (lifecycleDays) {
        const span = monthsInSeason(pl.plantedMonth, lifecycleDays);
        if (span < 12) {
          const plantedAbs = pl.plantedMonth - (pl.plantedPrevYear ? 12 : 0);
          const outOfSeasonAbs = plantedAbs + span;
          if (!pl.plantedPrevYear && outOfSeasonAbs > 11) {
            html += `<div class="empty-note">Stays in season through December this year - only a Prev Yr planting carries across into next year's months.</div>`;
          } else {
            html += `<div class="empty-note">Out of season starting: ${MONTH_NAMES[monthMod(outOfSeasonAbs)]} (reappears if the tracker is moved back into its window)</div>`;
          }
        }
      }
    }
    return html;
  }

  // Lets one specific planting diverge from its species' perennial/lifecycle defaults (e.g.
  // overwintering a normally-annual pepper indoors), mirroring the existing per-planting
  // spacingOverride pattern rather than editing the whole species just for one plant.
  function lifecycleOverrideHtml(pl, plant) {
    const isPerennial = effectivePerennial(pl, plant);
    const currentSelect = pl.perennialOverride == null ? '' : String(pl.perennialOverride);
    return `
      <label>Perennial override
        <select id="perennialOverrideInput">
          <option value="" ${currentSelect === '' ? 'selected' : ''}>Use species default (${plant.perennial ? 'perennial' : 'not perennial'})</option>
          <option value="true" ${currentSelect === 'true' ? 'selected' : ''}>Force perennial</option>
          <option value="false" ${currentSelect === 'false' ? 'selected' : ''}>Force not perennial</option>
        </select>
      </label>
      <label id="lifecycleOverrideRow" style="${isPerennial ? 'display:none' : ''}">
        Days in bed override
        <input type="number" id="lifecycleOverrideInput" min="1" value="${pl.lifecycleDaysOverride || ''}"
          placeholder="Default: ${plant.lifecycleDays || plant.daysToMaturity || ''}">
      </label>`;
  }
  function bioHtml(plant) {
    const parts = [];
    if (plant.season) parts.push(`Best planted: ${escapeHtml(plant.season)}`);
    if (plant.daysToMaturity) parts.push(formatDuration(plant.daysToMaturity));
    return parts.length ? `<div class="empty-note">${parts.join(' · ')}</div>` : '';
  }

  // A group of 2+ selected plantings gets a bulk-edit panel instead of one plant's own detail:
  // every field here starts blank/"leave unchanged" (the selection can mix species, spacing,
  // months, etc., so there's no single current value to show), and touching a field applies
  // that one new value to every selected planting at once, in one interaction, instead of
  // opening each planting individually.
  function renderBulkPlantingDetail(ids) {
    const panel = $('plantingDetail');
    const garden = activeGarden();
    const plantings = ids.map(id => garden.plantings.find(p => p.id === id)).filter(Boolean);
    if (plantings.length === 0) return false;
    const speciesIds = new Set(plantings.map(p => p.plantId));
    const label = speciesIds.size === 1
      ? escapeHtml(App.PLANT_MAP[plantings[0].plantId].name)
      : `${speciesIds.size} kinds of plant`;
    panel.style.display = 'block';
    panel.innerHTML = `
      <h3>${plantings.length} ${label} selected</h3>
      <div class="empty-note">Change a field to apply it to all ${plantings.length} selected plants at once. Leave a field blank to leave that attribute alone.</div>
      <label>Spacing override (in)
        <input type="number" id="bulkSpacingInput" min="1" placeholder="Keep each plant's own">
      </label>
      <label>Perennial override
        <select id="bulkPerennialInput">
          <option value="">Leave unchanged</option>
          <option value="clear">Use species default</option>
          <option value="true">Force perennial</option>
          <option value="false">Force not perennial</option>
        </select>
      </label>
      <label>Days in bed override
        <input type="number" id="bulkLifecycleInput" min="1" placeholder="Keep each plant's own">
      </label>
      ${state.yearMode ? '' : `<label>Move to month
        <select id="bulkMonthInput">
          <option value="">Leave unchanged</option>
          ${MONTH_NAMES.map((m, i) => `<option value="${i}">${m}</option>`).join('')}
        </select>
      </label>`}
      <div class="actions">
        ${state.yearMode ? '' : '<button id="bulkPullEarlyBtn" class="secondary">Pull Up Early</button>'}
        <button id="bulkDeleteBtn">Delete All</button>
        <button id="closeBulkDetailBtn" class="secondary">Close</button>
      </div>`;
    panel.querySelector('#bulkSpacingInput').addEventListener('change', (e) => {
      const v = parseFloat(e.target.value);
      if (!(v > 0)) return;
      plantings.forEach(pl => { pl.spacingOverride = v; });
      persist();
      renderBedScreen();
    });
    panel.querySelector('#bulkPerennialInput').addEventListener('change', (e) => {
      const v = e.target.value;
      if (v === '') return;
      const value = v === 'clear' ? null : v === 'true';
      plantings.forEach(pl => { pl.perennialOverride = value; });
      persist();
      renderBedScreen();
    });
    panel.querySelector('#bulkLifecycleInput').addEventListener('change', (e) => {
      const v = parseFloat(e.target.value);
      if (!(v > 0)) return;
      plantings.forEach(pl => { pl.lifecycleDaysOverride = v; });
      persist();
      renderBedScreen();
    });
    const bulkMonthInput = panel.querySelector('#bulkMonthInput');
    if (bulkMonthInput) {
      bulkMonthInput.addEventListener('change', (e) => {
        if (e.target.value === '') return;
        const month = parseInt(e.target.value, 10);
        plantings.forEach(pl => { pl.plantedMonth = month; pl.plantedPrevYear = false; });
        persist();
        renderBedScreen();
      });
    }
    const bulkPullEarlyBtn = panel.querySelector('#bulkPullEarlyBtn');
    if (bulkPullEarlyBtn) bulkPullEarlyBtn.addEventListener('click', () => pullUpEarly(ids));
    panel.querySelector('#bulkDeleteBtn').addEventListener('click', deleteSelectedPlantings);
    panel.querySelector('#closeBulkDetailBtn').addEventListener('click', () => {
      state.selectedPlantingId = null; state.multiSelectedIds.clear();
      renderBedScreen();
    });
    return true;
  }

  // Shows either an existing planting's editable detail, or (if none is selected but a
  // palette plant is armed for placement) a read-only preview of that plant - so picking a
  // plant to place surfaces its info immediately instead of only after it's been placed.
  function renderPlantingDetail() {
    const panel = $('plantingDetail');
    const garden = activeGarden();

    if (state.multiSelectedIds.size > 1) {
      if (renderBulkPlantingDetail([...state.multiSelectedIds])) return;
    }

    if (state.selectedPlantingId) {
      const pl = garden.plantings.find(p => p.id === state.selectedPlantingId);
      if (pl) {
        const plant = App.PLANT_MAP[pl.plantId];
        panel.style.display = 'block';
        panel.innerHTML = `
          <h3>${escapeHtml(plant.name)}</h3>
          <div class="empty-note">Default spacing: ${plant.spacingIn}in${plant.trellis ? ' (needs a trellis)' : ''}</div>
          ${bioHtml(plant)}
          ${typeof pl.plantedMonth === 'number' ? seasonWarningHtml(plant, pl.plantedMonth) : ''}
          ${plantedDateHtml(pl, plant)}
          <label>Spacing override (in)
            <input type="number" id="spacingOverrideInput" min="1" value="${pl.spacingOverride || plant.spacingIn}">
          </label>
          ${typeof pl.plantedMonth === 'number' ? lifecycleOverrideHtml(pl, plant) : ''}
          ${plant.notes ? `<div class="empty-note">${escapeHtml(plant.notes)}</div>` : ''}
          <div class="actions">
            ${typeof pl.plantedMonth === 'number' ? '<button id="pullEarlyBtn" class="secondary">Pull Up Early</button>' : ''}
            <button id="deletePlantingBtn">Delete</button>
            <button id="closeDetailBtn" class="secondary">Close</button>
          </div>`;
        panel.querySelector('#spacingOverrideInput').addEventListener('change', (e) => {
          const v = parseFloat(e.target.value);
          pl.spacingOverride = v > 0 ? v : null;
          persist();
          renderBedScreen();
        });
        const perennialOverrideInput = panel.querySelector('#perennialOverrideInput');
        if (perennialOverrideInput) {
          perennialOverrideInput.addEventListener('change', (e) => {
            pl.perennialOverride = e.target.value === '' ? null : e.target.value === 'true';
            persist();
            renderBedScreen();
          });
        }
        const lifecycleOverrideInput = panel.querySelector('#lifecycleOverrideInput');
        if (lifecycleOverrideInput) {
          lifecycleOverrideInput.addEventListener('change', (e) => {
            const v = parseFloat(e.target.value);
            pl.lifecycleDaysOverride = v > 0 ? v : null;
            persist();
            renderBedScreen();
          });
        }
        const pullEarlyBtn = panel.querySelector('#pullEarlyBtn');
        if (pullEarlyBtn) pullEarlyBtn.addEventListener('click', () => pullUpEarly([pl.id]));
        panel.querySelector('#deletePlantingBtn').addEventListener('click', () => {
          garden.plantings = garden.plantings.filter(p => p.id !== pl.id);
          state.selectedPlantingId = null; state.multiSelectedIds.clear();
          persist();
          renderBedScreen();
        });
        panel.querySelector('#closeDetailBtn').addEventListener('click', () => {
          state.selectedPlantingId = null; state.multiSelectedIds.clear();
          renderBedScreen();
        });
        return;
      }
    }

    if (state.placingPlantId) {
      const plant = App.PLANT_MAP[state.placingPlantId];
      if (plant) {
        panel.style.display = 'block';
        panel.innerHTML = `
          <h3>${escapeHtml(plant.name)}</h3>
          <div class="empty-note">Spacing: ${plant.spacingIn}in${plant.trellis ? ' (needs a trellis)' : ''}</div>
          ${bioHtml(plant)}
          ${state.yearMode ? '' : seasonWarningHtml(plant, state.currentMonth)}
          ${plant.notes ? `<div class="empty-note">${escapeHtml(plant.notes)}</div>` : ''}
          <div class="actions">
            <button id="stopPlacingBtn" class="secondary">Stop Placing</button>
          </div>`;
        panel.querySelector('#stopPlacingBtn').addEventListener('click', () => {
          state.placingPlantId = null;
          renderBedScreen();
        });
        return;
      }
    }

    panel.style.display = 'none';
  }

  function renderCompanionPanels() {
    const bed = currentBed();
    const plantings = plantingsForBed(bed.id);
    const uniqueIds = [...new Set(plantings.map(p => p.plantId))];

    const inBedList = $('inBedList');
    inBedList.innerHTML = '';
    $('clearBedBtn').style.display = plantings.length > 0 ? '' : 'none';
    if (uniqueIds.length === 0) {
      inBedList.innerHTML = '<div class="empty-note">Nothing planted yet.</div>';
    } else {
      uniqueIds.forEach(id => {
        const plant = App.PLANT_MAP[id];
        const matching = plantings.filter(p => p.plantId === id);
        const count = matching.length;
        const row = document.createElement('div');
        row.className = 'chip-row';
        row.innerHTML = `<span class="chip-label"><span>${escapeHtml(plant.name)}</span><span class="count">x${count}</span></span>`;
        const selectBtn = document.createElement('button');
        selectBtn.type = 'button';
        selectBtn.textContent = 'Select';
        selectBtn.title = `Select all ${count} ${plant.name} planting${count === 1 ? '' : 's'} to edit or move them together`;
        selectBtn.addEventListener('click', () => {
          const ids = matching.map(p => p.id);
          state.multiSelectedIds.clear();
          if (ids.length > 1) ids.forEach(id => state.multiSelectedIds.add(id));
          state.selectedPlantingId = ids[ids.length - 1] || null;
          renderBedScreen();
        });
        row.appendChild(selectBtn);
        const removeBtn = document.createElement('button');
        removeBtn.type = 'button';
        removeBtn.textContent = 'Remove All';
        removeBtn.addEventListener('click', () => {
          if (!window.confirm(`Remove all ${count} ${plant.name} planting${count === 1 ? '' : 's'} from this bed?`)) return;
          const idsToRemove = new Set(matching.map(p => p.id));
          const g = activeGarden();
          g.plantings = g.plantings.filter(p => !idsToRemove.has(p.id));
          if (state.selectedPlantingId && idsToRemove.has(state.selectedPlantingId)) state.selectedPlantingId = null;
          idsToRemove.forEach(id => state.multiSelectedIds.delete(id));
          persist();
          renderBedScreen();
        });
        row.appendChild(removeBtn);
        inBedList.appendChild(row);
      });
    }

    const conflictList = $('conflictList');
    conflictList.innerHTML = '';
    const conflicts = Companions.getConflicts(uniqueIds);
    // Same season-mismatch check as the placement preview/planting detail warnings, just
    // rolled up bed-wide so an out-of-season planting is visible without having to click
    // through to it individually. Deduped by (plant, planted month) so several plantings of
    // the same mistimed batch don't repeat the same line.
    const seasonIssueKeys = new Set();
    const seasonIssues = [];
    plantings.forEach(p => {
      const plant = App.PLANT_MAP[p.plantId];
      if (!plant || typeof p.plantedMonth !== 'number') return;
      const validMonths = parseSeasonMonths(plant.season);
      if (!validMonths || validMonths.has(monthMod(p.plantedMonth))) return;
      const key = p.plantId + '|' + p.plantedMonth;
      if (seasonIssueKeys.has(key)) return;
      seasonIssueKeys.add(key);
      seasonIssues.push({ plant, month: p.plantedMonth });
    });
    if (conflicts.length === 0 && seasonIssues.length === 0) {
      conflictList.innerHTML = '<div class="empty-note">No conflicts detected.</div>';
    } else {
      conflicts.forEach(c => {
        const row = document.createElement('div');
        row.className = 'chip-row';
        row.textContent = `${c.aName} and ${c.bName} don't grow well together`;
        conflictList.appendChild(row);
      });
      seasonIssues.forEach(({ plant, month }) => {
        const row = document.createElement('div');
        row.className = 'chip-row';
        row.textContent = `${plant.name} was planted in ${MONTH_NAMES[monthMod(month)]}, outside its recommended window (${plant.season})`;
        conflictList.appendChild(row);
      });
    }

    const suggestionList = $('suggestionList');
    suggestionList.innerHTML = '';
    if (uniqueIds.length === 0) {
      suggestionList.innerHTML = '<div class="empty-note">Place a plant to see companion suggestions.</div>';
    } else {
      const suggestions = Companions.getSuggestions(uniqueIds, { limit: 8 });
      if (suggestions.length === 0) {
        suggestionList.innerHTML = '<div class="empty-note">No strong companion matches found for this combination.</div>';
      } else {
        suggestions.forEach(s => {
          const row = document.createElement('div');
          row.className = 'chip-row';
          row.innerHTML = `<span>${escapeHtml(s.plant.name)}<br><span class="count">pairs with ${escapeHtml(s.pairsWith.join(', '))}</span></span>`;
          const btn = document.createElement('button');
          btn.textContent = '+ Add';
          btn.addEventListener('click', () => {
            state.placingPlantId = s.plant.id;
            state.selectedPlantingId = null; state.multiSelectedIds.clear();
            renderBedScreen();
          });
          row.appendChild(btn);
          suggestionList.appendChild(row);
        });
      }
    }
  }

  function renderBedScreen() {
    const bed = currentBed();
    if (!bed) { state.view = 'map'; renderAll(); return; }
    $('bedEditorTitle').textContent = `${bed.name} — ${(bed.width / 12).toFixed(1)}ft x ${(bed.height / 12).toFixed(1)}ft`;
    renderPalette();
    const svg = $('bedEditorSvg');
    const garden = activeGarden();
    $('bedSelectModeBtn').classList.toggle('active', state.bedSelectMode);
    Canvas.renderBedEditor(svg, bed, plantingsForBed(bed.id), {
      onHoverMove: (x, y) => { lastBedHoverPoint = { x, y }; },
      selectModeActive: state.bedSelectMode,
      selectedPlantingId: state.selectedPlantingId,
      multiSelectedIds: state.multiSelectedIds,
      labelMode: state.labelMode,
      camera: state.bedCamera,
      placingCursor: !!state.placingPlantId,
      onCameraInit: (cam) => { state.bedCamera = cam; },
      onCameraChange: (cam) => { state.bedCamera = { x: cam.x, y: cam.y, w: cam.w, h: cam.h }; },
      onCanvasClick: (x, y) => {
        // A full re-render (not just the detail panel) so the just-cleared selection's
        // highlight/dashed-outline on the plant markers themselves actually disappears -
        // renderPlantingDetail() alone only updates the sidebar, leaving stale selected
        // styling on the canvas until some other action happens to trigger a re-render.
        if (!state.placingPlantId) { state.selectedPlantingId = null; state.multiSelectedIds.clear(); renderBedScreen(); return; }
        garden.plantings.push({ id: Storage.uid('plant'), bedId: bed.id, plantId: state.placingPlantId, x, y, spacingOverride: null, plantedMonth: defaultPlantedMonth(), plantedPrevYear: defaultPlantedPrevYear() });
        persist();
        renderBedScreen();
      },
      onSelectPlanting: (id) => { state.selectedPlantingId = id; state.multiSelectedIds.clear(); renderPlantingDetail(); },
      // Grabbing a member of an existing multi-selection to drag the group - follow it in the
      // detail panel without collapsing the rest of the group.
      onTouchSelectPlanting: (id) => { state.selectedPlantingId = id; renderPlantingDetail(); },
      onToggleSelectPlanting: (id) => {
        if (state.multiSelectedIds.size === 0 && state.selectedPlantingId && state.selectedPlantingId !== id) {
          state.multiSelectedIds.add(state.selectedPlantingId);
        }
        let added;
        if (state.multiSelectedIds.has(id)) { state.multiSelectedIds.delete(id); added = false; }
        else { state.multiSelectedIds.add(id); added = true; }

        if (state.multiSelectedIds.size <= 1) {
          const remaining = [...state.multiSelectedIds][0] || null;
          state.multiSelectedIds.clear();
          state.selectedPlantingId = remaining;
        } else if (added) {
          state.selectedPlantingId = id;
        } else if (!state.multiSelectedIds.has(state.selectedPlantingId)) {
          // The "last touched" id just got removed from the group - fall back to some other
          // remaining member so the detail panel still points at something in the selection.
          state.selectedPlantingId = [...state.multiSelectedIds][0];
        }
        renderBedScreen();
      },
      onMarqueeSelectPlantings: (ids) => {
        if (ids.length === 0) return;
        if (state.multiSelectedIds.size === 0 && state.selectedPlantingId) {
          state.multiSelectedIds.add(state.selectedPlantingId);
        }
        ids.forEach(id => state.multiSelectedIds.add(id));
        if (state.multiSelectedIds.size <= 1) {
          const remaining = [...state.multiSelectedIds][0] || null;
          state.multiSelectedIds.clear();
          state.selectedPlantingId = remaining;
        } else {
          state.selectedPlantingId = ids[ids.length - 1];
        }
        renderBedScreen();
      },
      onMovePlanting: (id, x, y) => {
        const pl = garden.plantings.find(p => p.id === id);
        pl.x = x; pl.y = y;
        persist();
        renderBedScreen();
      },
      onMoveGroup: (moves) => {
        moves.forEach(m => {
          const pl = garden.plantings.find(p => p.id === m.id);
          if (pl) { pl.x = m.x; pl.y = m.y; }
        });
        persist();
        renderBedScreen();
      }
    });
    renderPlantingDetail();
    renderCompanionPanels();
  }

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (state.placingPlantId) {
        state.placingPlantId = null;
        renderBedScreen();
      }
      if (state.pendingBed || state.pendingGroundArea || state.placingTreeId || state.drawingPath) {
        clearPlacementModes();
        renderMapScreen();
      }
      return;
    }
    if (e.key === 'Enter' && state.drawingPath) {
      // don't hijack Enter while the user is typing in a form field
      const tag = (e.target && e.target.tagName) || '';
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
      e.preventDefault();
      finishPath();
    }
    if ((e.ctrlKey || e.metaKey) && state.view === 'bed') {
      const tag = (e.target && e.target.tagName) || '';
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
      if (e.key === 'c' || e.key === 'C') { if (copySelectedPlantings()) e.preventDefault(); }
      else if (e.key === 'v' || e.key === 'V') { e.preventDefault(); pastePlantings(); }
    }
    if (e.key === 'Delete' || e.key === 'Backspace') {
      const tag = (e.target && e.target.tagName) || '';
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
      if (state.view === 'bed') { if (deleteSelectedPlantings()) e.preventDefault(); }
      else if (state.view === 'map') { if (deleteSelectedMapItems()) e.preventDefault(); }
    }
  });

  /* ---------- Top-level render ---------- */

  function renderAll() {
    renderMonthTracker();
    renderGardenSelect();
    $('mapScreen').style.display = state.view === 'map' ? 'flex' : 'none';
    $('bedScreen').style.display = state.view === 'bed' ? 'flex' : 'none';
    if (state.view === 'map') renderMapScreen();
    else renderBedScreen();
  }

  function escapeHtml(str) {
    return String(str).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function init() {
    state.data = Storage.load();
    applyPlantCustomizations();
    const prefs = state.data.prefs || {};
    state.unit = prefs.unit === 'in' ? 'in' : 'ft';
    state.labelMode = prefs.labelMode === 'name' ? 'name' : 'icon';
    state.showBedLabels = prefs.showBedLabels !== false;
    state.currentMonth = typeof prefs.currentMonth === 'number' ? monthMod(prefs.currentMonth) : new Date().getMonth();
    state.snapToGrid = prefs.snapToGrid === true;
    state.showGrid = prefs.showGrid !== false;
    state.planYear = typeof prefs.planYear === 'number' ? prefs.planYear : new Date().getFullYear();
    state.timelineGroupBy = prefs.timelineGroupBy === 'date' ? 'date' : 'bed';
    state.yearMode = prefs.yearMode === true;
    state.prevYearLabel = prefs.prevYearLabel === true;
    $('unitSelect').value = state.unit;
    $('labelModeSelect').value = state.labelMode;
    $('showBedLabelsInput').checked = state.showBedLabels;
    $('snapToGridInput').checked = state.snapToGrid;
    $('yearModeInput').checked = state.yearMode;
    $('showGridInput').checked = state.showGrid;
    $('planYearInput').value = state.planYear;
    $('timelineGroupInput').value = state.timelineGroupBy;
    renderAll();
  }

  init();
})();
