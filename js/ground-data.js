/* Ground surface types available for the ground-painting tool on the garden map. */
(function () {
  const GROUND_TYPES = [
    { id: 'grass', name: 'Grass', color: '#8fbf6b' },
    { id: 'mulch', name: 'Mulch', color: '#8a5a34' },
    { id: 'dirt_path', name: 'Dirt Path', color: '#c2a877' },
    { id: 'shell_path', name: 'Shell Path', color: '#ece4d3' },
    { id: 'pavers', name: 'Pavers', color: '#a8a8a2' },
    { id: 'gravel', name: 'Gravel', color: '#bfbfba' },
    { id: 'water', name: 'Water Feature', color: '#7fb3d5' },
    { id: 'other', name: 'Other', color: '#d8d3c4' }
  ];
  const GROUND_TYPE_MAP = {};
  GROUND_TYPES.forEach(g => { GROUND_TYPE_MAP[g.id] = g; });

  window.App = window.App || {};
  window.App.GROUND_TYPES = GROUND_TYPES;
  window.App.GROUND_TYPE_MAP = GROUND_TYPE_MAP;
})();
