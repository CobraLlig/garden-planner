/* Seed-starting / planting-plan engine, calibrated for Southern Maryland (USDA zone 7b).
   Builds a full schedule (indoor seed-starting dates, direct-sow dates, transplant dates,
   fall succession dates, dormant bulb planting) plus seed/plant/set quantities, from the
   plantings actually placed across a garden's beds. Consumed by the printable report in app.js. */
(function () {
  // Southern Maryland reference dates - average last spring frost and average first fall
  // frost. Every computed date in this module is an offset from one of these two anchors.
  const LAST_FROST = { month: 3, day: 15 };  // April 15
  const FIRST_FROST = { month: 10, day: 5 }; // November 5
  const ZONE_LABEL = 'USDA Zone 7b (Southern Maryland) - average last frost ~April 15, average first frost ~November 5';

  const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

  function addDays(date, days) { const d = new Date(date.getTime()); d.setDate(d.getDate() + Math.round(days)); return d; }
  function addWeeks(date, weeks) { return addDays(date, weeks * 7); }
  function formatDate(date) { return `${MONTH_NAMES[date.getMonth()]} ${date.getDate()}`; }
  function formatDateFull(date) { return `${MONTH_NAMES[date.getMonth()]} ${date.getDate()}, ${date.getFullYear()}`; }

  // Seed-starting method + timing per crop family, keyed by BASE plant id (variety ids like
  // 'tomato_sungold' inherit 'tomato''s rule via prefix match, same pattern as LIFECYCLE_RULES
  // in plants-data.js). springOffsetWeeks is relative to the last frost (negative = before,
  // positive = after). fallOffsetWeeks (dormant/fallOnly crops) is weeks BEFORE first frost.
  const GROUPS = [
    // Indoor start, long lead (10 weeks before last frost) - slow growers/germinators.
    { ids: ['onion', 'leek', 'celery', 'celeriac', 'artichoke', 'lavender', 'echinacea', 'yarrow',
        'bee_balm', 'anise_hyssop', 'valerian', 'chamomile', 'catnip', 'lovage', 'lemon_balm', 'parsley'],
      method: 'indoor', indoorWeeks: 10 },
    // Indoor start, medium lead (7 weeks before last frost) - warm-season transplants.
    { ids: ['tomato', 'tomato_cherry_indeterminate', 'pepper', 'eggplant', 'tomatillo', 'ground_cherry',
        'basil', 'aromatto_basil', 'marjoram', 'stevia', 'lemon_grass', 'okra'],
      method: 'indoor', indoorWeeks: 7 },
    // Indoor start, short lead (5 weeks before last frost) - brassicas & quick greens (also
    // classic fall crops - see the automatic fall-succession logic in buildPlan below).
    { ids: ['broccoli', 'cabbage', 'cauliflower', 'brussels_sprouts', 'kale', 'kohlrabi', 'collard_greens',
        'bok_choy', 'lettuce', 'swiss_chard', 'radicchio'],
      method: 'indoor', indoorWeeks: 5 },
    // Perennial - purchased/started as bare-root stock, crowns, divisions, or nursery starts,
    // not run through a seed-count/start-date schedule.
    { ids: ['asparagus', 'strawberry', 'rhubarb', 'horseradish', 'jerusalem_artichoke', 'fig', 'currant',
        'gooseberry', 'elderberry', 'kiwi', 'grape', 'blueberry', 'raspberry', 'blackberry', 'dahlia',
        'eucalyptus', 'mint', 'chives', 'sage', 'rosemary', 'thyme', 'oregano', 'comfrey'],
      method: 'perennial' },
    // Dormant bulb/clove/set - planted directly outdoors in fall, never seed-started.
    { ids: ['garlic', 'shallot'], method: 'dormant', fallOffsetWeeks: 4 },
    // Fall-planted grain or cover crop - not part of the spring cycle at all.
    { ids: ['wheat', 'rye'], method: 'direct', fallOnly: true, fallOffsetWeeks: 4 },
    { ids: ['crimson_clover', 'hairy_vetch'], method: 'direct', fallOnly: true, fallOffsetWeeks: 6 },
    // Direct sow, frost-hardy - go in ahead of the last frost while it's still cool.
    { ids: ['peas', 'spinach', 'radish', 'carrot', 'beet', 'turnip', 'parsnip', 'rutabaga', 'arugula',
        'mustard_greens', 'chervil', 'dill', 'cilantro', 'fennel', 'fava_beans', 'potato', 'oats', 'white_clover'],
      method: 'direct', springOffsetWeeks: -3 },
    // Direct sow, tender - wait until the soil has warmed past last frost.
    { ids: ['beans_bush', 'beans_pole', 'chickpea', 'lima_beans', 'edamame', 'cowpeas', 'corn', 'cucumber',
        'squash', 'zucchini', 'pumpkin', 'melon', 'watermelon', 'sunflower', 'zinnia', 'marigold', 'cosmos',
        'nasturtium', 'calendula', 'sweet_alyssum', 'borage', 'quinoa', 'amaranth_grain', 'buckwheat',
        'sweet_potato', 'scabiosa', 'snapdragon', 'stock', 'lisianthus', 'bachelor_buttons', 'cumin'],
      method: 'direct', springOffsetWeeks: 1 }
  ];

  const RULES_BY_ID = {};
  GROUPS.forEach(g => g.ids.forEach(id => { RULES_BY_ID[id] = g; }));

  function findStartingRule(plantId) {
    if (RULES_BY_ID[plantId]) return RULES_BY_ID[plantId];
    let best = null;
    for (const baseId in RULES_BY_ID) {
      if (plantId.startsWith(baseId + '_') && (!best || baseId.length > best.length)) best = baseId;
    }
    return best ? RULES_BY_ID[best] : null;
  }

  // Aggregates every planting across every bed in the garden, groups by plant, and computes
  // a full schedule + quantities for each. Returns null-safe even for an empty garden. `year`
  // is a single calendar year used for both frost anchors - the whole plan lives inside one
  // spring-through-fall cycle, regardless of what today's actual date is.
  function buildPlan(garden, year) {
    year = year || new Date().getFullYear();
    const springAnchor = new Date(year, LAST_FROST.month, LAST_FROST.day);
    const fallAnchor = new Date(year, FIRST_FROST.month, FIRST_FROST.day);

    const counts = {}; // plantId -> { count, bedNames: Set }
    const bedNameById = {};
    (garden.beds || []).forEach(b => { bedNameById[b.id] = b.name || 'Unnamed Bed'; });
    (garden.plantings || []).forEach(pl => {
      if (!counts[pl.plantId]) counts[pl.plantId] = { count: 0, bedIds: new Set() };
      counts[pl.plantId].count++;
      counts[pl.plantId].bedIds.add(pl.bedId);
    });

    const plantEntries = [];
    Object.keys(counts).forEach(plantId => {
      const plant = App.PLANT_MAP[plantId];
      if (!plant) return;
      const rule = findStartingRule(plantId) || { method: 'direct', springOffsetWeeks: 0 };
      const count = counts[plantId].count;
      const entry = {
        plantId, plant, count, method: rule.method,
        bedNames: [...counts[plantId].bedIds].map(id => bedNameById[id] || 'Unnamed Bed'),
        events: []
      };

      if (rule.method === 'perennial') {
        entry.plantsToBuy = Math.ceil(count * 1.1);
        entry.events.push({ type: 'plant', label: 'Plant bare-root stock, crowns, divisions, or nursery starts', date: springAnchor, cycle: 'spring' });
      } else if (rule.method === 'dormant') {
        entry.setsToBuy = Math.ceil(count * 1.1);
        entry.events.push({ type: 'direct-sow', label: 'Plant cloves/sets directly outdoors', date: addWeeks(fallAnchor, -rule.fallOffsetWeeks), cycle: 'fall' });
      } else {
        const buffer = rule.method === 'indoor' ? 1.25 : 1.5;
        entry.seedsToStart = Math.ceil(count * buffer);

        if (rule.fallOnly) {
          entry.events.push({ type: 'direct-sow', label: 'Direct sow outdoors', date: addWeeks(fallAnchor, -rule.fallOffsetWeeks), cycle: 'fall' });
        } else {
          if (rule.method === 'indoor') {
            const transplantDate = addWeeks(springAnchor, rule.springOffsetWeeks || 0);
            entry.events.push({ type: 'indoor-start', label: 'Start seeds indoors', date: addWeeks(transplantDate, -(rule.indoorWeeks || 6)), cycle: 'spring' });
            entry.events.push({ type: 'transplant', label: 'Transplant outdoors', date: transplantDate, cycle: 'spring' });
          } else {
            entry.events.push({ type: 'direct-sow', label: 'Direct sow outdoors', date: addWeeks(springAnchor, rule.springOffsetWeeks || 0), cycle: 'spring' });
          }

          // Southern Maryland's long fall shoulder season supports a second planting of any
          // crop whose own season guidance mentions "fall" - computed backward from first
          // frost so it matures (plus a 2-week safety buffer) before the cold arrives.
          const seasonText = (plant.season || '').toLowerCase();
          if (seasonText.includes('fall') && !plant.perennial) {
            const maturity = plant.daysToMaturity || 60;
            const outdoorDate = addDays(fallAnchor, -(maturity + 14));
            if (rule.method === 'indoor') {
              entry.events.push({ type: 'indoor-start', label: 'Start seeds indoors (fall crop)', date: addWeeks(outdoorDate, -(rule.indoorWeeks || 5)), cycle: 'fall' });
              entry.events.push({ type: 'transplant', label: 'Transplant outdoors (fall crop)', date: outdoorDate, cycle: 'fall' });
            } else {
              entry.events.push({ type: 'direct-sow', label: 'Direct sow outdoors (fall crop)', date: outdoorDate, cycle: 'fall' });
            }
          }
        }
      }
      entry.events.sort((a, b) => a.date - b.date);
      plantEntries.push(entry);
    });

    plantEntries.sort((a, b) => a.plant.name.localeCompare(b.plant.name));
    return { year, springAnchor, fallAnchor, plantEntries };
  }

  window.App = window.App || {};
  window.App.SeedPlan = { buildPlan, findStartingRule, MONTH_NAMES, formatDate, formatDateFull, LAST_FROST, FIRST_FROST, ZONE_LABEL };
})();
