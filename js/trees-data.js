/* Fruit tree database: mature canopy spread (used as the default placement size). */
(function () {
  const TREES = [
    { id: 'apple', name: 'Apple Tree', spacingIn: 180, icon: '🍎' },
    { id: 'pear', name: 'Pear Tree', spacingIn: 180, icon: '🍐' },
    { id: 'peach', name: 'Peach Tree', spacingIn: 144, icon: '🍑' },
    { id: 'nectarine', name: 'Nectarine Tree', spacingIn: 144, icon: '🍑',
      notes: 'A fuzzless peach - same culture and hardiness, grows well in Southern Maryland (zone 7b).' },
    { id: 'plum', name: 'Plum Tree', spacingIn: 144, icon: '🟣' },
    { id: 'cherry', name: 'Cherry Tree', spacingIn: 216, icon: '🍒' },
    { id: 'apricot', name: 'Apricot Tree', spacingIn: 168, icon: '🟠' },
    { id: 'fig', name: 'Fig Tree', spacingIn: 120, icon: '🟤' },
    { id: 'persimmon', name: 'Persimmon Tree', spacingIn: 360, icon: '🟧',
      notes: 'American persimmon is native to Maryland and very hardy; choose a self-fertile or non-astringent variety for easier fruiting.' },
    { id: 'pawpaw', name: 'Pawpaw Tree', spacingIn: 216, icon: '🥭',
      notes: 'Native understory tree, thrives in zone 7b; plant two genetically distinct trees for pollination and fruit set.' },
    { id: 'mulberry', name: 'Mulberry Tree', spacingIn: 300, icon: '⚫',
      notes: 'Very productive and easy to grow in Southern Maryland; heavy fruit drop can stain patios/walkways, so site it away from those.' },
    { id: 'quince', name: 'Quince Tree', spacingIn: 144, icon: '🟨',
      notes: 'Hardy and reliable in zone 7b; fruit is typically cooked (jams, preserves) rather than eaten fresh.' },
    { id: 'lemon', name: 'Lemon Tree', spacingIn: 120, icon: '🍋',
      notes: 'Not cold-hardy in Southern Maryland (zone 7b) - grow in a container and move it indoors or to a greenhouse for winter.' },
    { id: 'lime', name: 'Lime Tree', spacingIn: 96, icon: '🟢',
      notes: 'Not cold-hardy in Southern Maryland (zone 7b) - grow in a container and move it indoors or to a greenhouse for winter.' },
    { id: 'orange', name: 'Orange Tree', spacingIn: 144, icon: '🍊',
      notes: 'Not cold-hardy in Southern Maryland (zone 7b) - grow in a container and move it indoors or to a greenhouse for winter.' },
    { id: 'grapefruit', name: 'Grapefruit Tree', spacingIn: 168, icon: '🟡',
      notes: 'Not cold-hardy in Southern Maryland (zone 7b) - grow in a container and move it indoors or to a greenhouse for winter.' },
    { id: 'pomegranate', name: 'Pomegranate Tree', spacingIn: 96, icon: '🔴',
      notes: 'Choose a cold-hardy cultivar (e.g. Salavatski) - marginal but generally winter-survivable in zone 7b.' },
    { id: 'walnut_black', name: 'Black Walnut Tree', spacingIn: 600, icon: '🌰',
      notes: 'Roots release juglone, which is toxic to many garden plants (tomatoes, peppers, apples) - keep it well away from vegetable beds.' },
    { id: 'pecan', name: 'Pecan Tree', spacingIn: 600, icon: '🌰',
      notes: 'Large, long-lived tree; plant two varieties for reliable pollination and expect several years before first nuts.' },
    { id: 'chestnut', name: 'Chestnut Tree', spacingIn: 420, icon: '🌰',
      notes: 'Choose a blight-resistant type (Chinese chestnut or hybrid) - American chestnut is not blight-resistant and rarely reaches maturity.' },
    { id: 'hazelnut', name: 'Hazelnut Tree', spacingIn: 144, icon: '🌰',
      notes: 'Compact, well-suited to smaller home gardens; plant two varieties for cross-pollination.' },
    { id: 'generic', name: 'Tree (generic)', spacingIn: 180, icon: '🌳' }
  ];
  const TREE_MAP = {};
  TREES.forEach(t => { TREE_MAP[t.id] = t; });

  window.App = window.App || {};
  window.App.TREES = TREES;
  window.App.TREE_MAP = TREE_MAP;
})();
