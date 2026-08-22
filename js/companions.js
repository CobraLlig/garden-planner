/* Companion-planting recommendation engine. Works off App.PLANT_MAP good/bad lists. */
(function () {
  function isGood(aId, bId) {
    const a = App.PLANT_MAP[aId], b = App.PLANT_MAP[bId];
    if (!a || !b) return false;
    return a.goodWith.includes(bId) || b.goodWith.includes(aId);
  }

  function isBad(aId, bId) {
    const a = App.PLANT_MAP[aId], b = App.PLANT_MAP[bId];
    if (!a || !b) return false;
    return a.badWith.includes(bId) || b.badWith.includes(aId);
  }

  // uniquePlantIds: array of distinct plant ids currently in the bed
  function getConflicts(uniquePlantIds) {
    const conflicts = [];
    for (let i = 0; i < uniquePlantIds.length; i++) {
      for (let j = i + 1; j < uniquePlantIds.length; j++) {
        const a = uniquePlantIds[i], b = uniquePlantIds[j];
        if (isBad(a, b)) {
          conflicts.push({ a, b, aName: App.PLANT_MAP[a].name, bName: App.PLANT_MAP[b].name });
        }
      }
    }
    return conflicts;
  }

  // Returns ranked suggestions: plants not already in the bed, scored by
  // (# good matches with existing bed plants) - 3*(# bad matches), excluding any with a bad match.
  function getSuggestions(uniquePlantIds, opts) {
    opts = opts || {};
    const limit = opts.limit || 8;
    const inBed = new Set(uniquePlantIds);
    const results = [];

    App.PLANTS.forEach(candidate => {
      if (inBed.has(candidate.id)) return;
      let goodCount = 0, badCount = 0;
      const goodWithNames = [];
      uniquePlantIds.forEach(existingId => {
        if (isGood(candidate.id, existingId)) { goodCount++; goodWithNames.push(App.PLANT_MAP[existingId].name); }
        if (isBad(candidate.id, existingId)) badCount++;
      });
      if (goodCount === 0 || badCount > 0) return;
      results.push({ plant: candidate, score: goodCount, pairsWith: goodWithNames });
    });

    results.sort((a, b) => b.score - a.score || a.plant.name.localeCompare(b.plant.name));
    return results.slice(0, limit);
  }

  window.App = window.App || {};
  window.App.Companions = { isGood, isBad, getConflicts, getSuggestions };
})();
