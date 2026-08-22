/* localStorage persistence for gardens, plus JSON export/import. */
(function () {
  const STORAGE_KEY = 'gardenPlannerData_v1';
  const DEFAULT_WIDTH_IN = 180;  // 15ft
  const DEFAULT_HEIGHT_IN = 144; // 12ft
  // The tracked "current month" is a simple 0-11 cyclic value - the calendar is one
  // repeating year, not an absolute timeline (plant visibility is season-based, not a
  // one-way clock), so there's nothing to unwrap beyond wrapping any out-of-range value.
  function defaultCurrentMonth() { return new Date().getMonth(); }
  function wrapMonth(m) { return ((m % 12) + 12) % 12; }
  const DEFAULT_PREFS = { unit: 'ft', labelMode: 'icon', showBedLabels: true, currentMonth: defaultCurrentMonth(), snapToGrid: false, showGrid: true, planYear: new Date().getFullYear(), timelineGroupBy: 'bed', yearMode: false, prevYearLabel: false };

  function normalizePrefs(prefs) {
    prefs = prefs || {};
    return {
      unit: prefs.unit === 'in' ? 'in' : 'ft',
      labelMode: prefs.labelMode === 'name' ? 'name' : 'icon',
      showBedLabels: prefs.showBedLabels !== false,
      currentMonth: typeof prefs.currentMonth === 'number' ? wrapMonth(prefs.currentMonth) : defaultCurrentMonth(),
      snapToGrid: prefs.snapToGrid === true,
      showGrid: prefs.showGrid !== false,
      planYear: typeof prefs.planYear === 'number' ? prefs.planYear : new Date().getFullYear(),
      timelineGroupBy: prefs.timelineGroupBy === 'date' ? 'date' : 'bed',
      yearMode: prefs.yearMode === true,
      prevYearLabel: prefs.prevYearLabel === true
    };
  }

  function uid(prefix) {
    return prefix + '_' + Math.random().toString(36).slice(2, 9);
  }

  function blankGarden(name) {
    return {
      id: uid('garden'), name: name || 'My Garden',
      width: DEFAULT_WIDTH_IN, height: DEFAULT_HEIGHT_IN,
      beds: [], plantings: [], groundAreas: [], trees: [], paths: []
    };
  }

  // Fills in fields that may be missing from gardens saved by an earlier version of the app.
  function normalizeGarden(g) {
    if (typeof g.width !== 'number' || g.width <= 0) g.width = DEFAULT_WIDTH_IN;
    if (typeof g.height !== 'number' || g.height <= 0) g.height = DEFAULT_HEIGHT_IN;
    if (!Array.isArray(g.beds)) g.beds = [];
    if (!Array.isArray(g.plantings)) g.plantings = [];
    if (!Array.isArray(g.groundAreas)) g.groundAreas = [];
    if (!Array.isArray(g.trees)) g.trees = [];
    if (!Array.isArray(g.paths)) g.paths = [];
    g.beds.forEach(b => { if (typeof b.rotation !== 'number') b.rotation = 0; if (typeof b.locked !== 'boolean') b.locked = false; if (b.shape !== 'circle' && b.shape !== 'path') b.shape = 'rect'; });
    g.groundAreas.forEach(a => { if (typeof a.rotation !== 'number') a.rotation = 0; if (typeof a.locked !== 'boolean') a.locked = false; if (a.shape !== 'circle') a.shape = 'rect'; });
    g.trees.forEach(t => { if (typeof t.locked !== 'boolean') t.locked = false; });
    g.paths.forEach(p => {
      if (typeof p.rotation !== 'number') p.rotation = 0;
      if (typeof p.locked !== 'boolean') p.locked = false;
      if (typeof p.closed !== 'boolean') p.closed = false;
    });
    return g;
  }

  function load() {
    let raw;
    try { raw = localStorage.getItem(STORAGE_KEY); } catch (e) { raw = null; }
    if (!raw) {
      const g = blankGarden('My Garden');
      const data = { activeGardenId: g.id, gardens: { [g.id]: g }, prefs: { ...DEFAULT_PREFS }, plantOverrides: {}, customPlants: [] };
      save(data);
      return data;
    }
    try {
      const data = JSON.parse(raw);
      if (!data.gardens || Object.keys(data.gardens).length === 0) {
        const g = blankGarden('My Garden');
        data.gardens = { [g.id]: g };
        data.activeGardenId = g.id;
      } else {
        Object.values(data.gardens).forEach(normalizeGarden);
      }
      data.prefs = normalizePrefs(data.prefs);
      if (!data.plantOverrides || typeof data.plantOverrides !== 'object') data.plantOverrides = {};
      if (!Array.isArray(data.customPlants)) data.customPlants = [];
      return data;
    } catch (e) {
      const g = blankGarden('My Garden');
      return { activeGardenId: g.id, gardens: { [g.id]: g }, prefs: { ...DEFAULT_PREFS }, plantOverrides: {}, customPlants: [] };
    }
  }

  function save(data) {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(data)); } catch (e) { /* storage unavailable */ }
  }

  function exportGardenJSON(garden) {
    const blob = new Blob([JSON.stringify(garden, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = (garden.name || 'garden').replace(/[^a-z0-9\-_ ]/gi, '_') + '.json';
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  window.App = window.App || {};
  window.App.Storage = { uid, blankGarden, normalizeGarden, load, save, exportGardenJSON, STORAGE_KEY };
})();
