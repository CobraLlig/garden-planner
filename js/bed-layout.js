/* Auto-layout engine for filling a bed with plants: grid fill, max-density (hex) fill, a
   single row, an exact count "wherever it fits", and multi-plant mixes (priority counts or
   area percentages). Pure functions - the caller (app.js) turns the returned {plantId,x,y}
   points into real planting records and persists them. */
(function () {
  function bedArea(bed) {
    if (bed.shape === 'circle') return Math.PI * (bed.width / 2) * (bed.height / 2);
    if (bed.shape === 'path' && Array.isArray(bed.points) && bed.points.length >= 2) {
      if (bed.closed) {
        let area = 0;
        const pts = bed.points;
        for (let i = 0; i < pts.length; i++) {
          const p1 = pts[i], p2 = pts[(i + 1) % pts.length];
          area += p1.x * p2.y - p2.x * p1.y;
        }
        return Math.abs(area) / 2;
      }
      let len = 0;
      const pts = bed.points;
      for (let i = 0; i < pts.length - 1; i++) len += Math.hypot(pts[i + 1].x - pts[i].x, pts[i + 1].y - pts[i].y);
      return len * (bed.ribbonWidth || 12);
    }
    return bed.width * bed.height;
  }

  // Square grid of candidate points spanning the bed's bounding box, inset by half-spacing
  // on every edge so a plant's full footprint always lands inside the box.
  function gridCandidates(bed, spacing) {
    const pts = [];
    const half = spacing / 2;
    for (let y = half; y <= bed.height - half + 0.001; y += spacing) {
      for (let x = half; x <= bed.width - half + 0.001; x += spacing) pts.push({ x, y });
    }
    return pts;
  }

  // Hexagonal/offset packing - alternating rows offset by half a spacing-width, with rows
  // spaced at spacing*sqrt(3)/2 instead of a full spacing - fits noticeably more than a
  // square grid for the same minimum center-to-center distance.
  function hexCandidates(bed, spacing) {
    const pts = [];
    const half = spacing / 2;
    const rowHeight = spacing * Math.sqrt(3) / 2;
    let row = 0;
    for (let y = half; y <= bed.height - half + 0.001; y += rowHeight) {
      const offset = (row % 2 === 1) ? half : 0;
      for (let x = half + offset; x <= bed.width - half + 0.001; x += spacing) pts.push({ x, y });
      row++;
    }
    return pts;
  }

  function rowCandidates(bed, spacing, orientation) {
    const pts = [];
    const half = spacing / 2;
    if (orientation === 'vertical') {
      const cx = bed.width / 2;
      for (let y = half; y <= bed.height - half + 0.001; y += spacing) pts.push({ x: cx, y });
    } else {
      const cy = bed.height / 2;
      for (let x = half; x <= bed.width - half + 0.001; x += spacing) pts.push({ x, y: cy });
    }
    return pts;
  }

  // Evenly-spaced sample of `count` items out of `arr` (assumed already in a sensible scan
  // order), used for "spread out" placement - as opposed to a compact cluster, this spreads a
  // partial count across the full candidate pool so it visually fills the whole bed at an even
  // interval rather than clumping into the smallest possible footprint.
  function sampleEvenly(arr, count) {
    if (count >= arr.length) return arr.slice();
    if (count <= 0) return [];
    const result = [];
    const step = arr.length / count;
    for (let i = 0; i < count; i++) result.push(arr[Math.floor(i * step)]);
    return result;
  }

  // Deterministic shuffle (seeded LCG) used only to pick the ORDER fine cells are handed out
  // in during the interleaved round-robin assignment below - a plain raster scan order can
  // alias badly against a regularly-spaced candidate grid (e.g. a plant on a wide spacing can
  // land its few candidate points exactly on the same repeating phase of the round-robin
  // pattern every time, systematically shutting it out of its own fair share). Shuffling
  // breaks that periodicity while keeping the run reproducible.
  function seededShuffle(arr, seed) {
    const a = arr.slice();
    let s = (seed >>> 0) || 1;
    function rand() { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; }
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      const tmp = a[i]; a[i] = a[j]; a[j] = tmp;
    }
    return a;
  }

  function overlapsAny(pt, r, occupied) {
    for (let i = 0; i < occupied.length; i++) {
      const c = occupied[i];
      if (Math.hypot(pt.x - c.x, pt.y - c.y) < r + c.r) return true;
    }
    return false;
  }

  function occupiedFromPlantings(plantings) {
    return (plantings || []).map(pl => {
      const plant = window.App.PLANT_MAP[pl.plantId];
      const r = (pl.spacingOverride || (plant ? plant.spacingIn : 12) || 12) / 2;
      return { x: pl.x, y: pl.y, r };
    });
  }

  // Core routine: places up to `targetCount` (Infinity = "as many as fit") instances of one
  // plant into `bed`, using candidates from `pattern` ('grid' | 'hex' | 'row'), skipping
  // anything outside the bed's real shape or overlapping `occupied`. Appends newly placed
  // circles to `occupied` in place, so a caller placing several plants in sequence
  // automatically has each later plant avoid all earlier ones. A finite targetCount normally
  // takes a compact cluster (scan order, starting from one corner/end) rather than spreading
  // across the whole bed - a request for fewer than the bed's full capacity should only use
  // the space it actually needs - unless `spread` is set, which instead evenly samples the
  // full valid candidate pool so the requested count fans out across the whole bed.
  function placePlant(bed, spacing, targetCount, pattern, orientation, occupied, spread) {
    const r = spacing / 2;
    let candidates;
    if (pattern === 'hex') candidates = hexCandidates(bed, spacing);
    else if (pattern === 'row') candidates = rowCandidates(bed, spacing, orientation);
    else candidates = gridCandidates(bed, spacing);
    candidates = candidates.filter(pt => window.App.Canvas.pointInBedShape(bed, pt.x, pt.y));

    let chosen;
    if (spread && isFinite(targetCount)) {
      const valid = candidates.filter(pt => !overlapsAny(pt, r, occupied));
      chosen = sampleEvenly(valid, Math.min(targetCount, valid.length));
    } else {
      chosen = [];
      for (let i = 0; i < candidates.length && chosen.length < targetCount; i++) {
        const pt = candidates[i];
        if (overlapsAny(pt, r, occupied)) continue;
        chosen.push(pt);
      }
    }
    chosen.forEach(pt => occupied.push({ x: pt.x, y: pt.y, r }));
    return chosen;
  }

  function resolveSpacing(plant, spacing) {
    return spacing || (plant && plant.spacingIn) || 12;
  }

  function fillGrid(bed, existingPlantings, plantId, spacing) {
    const plant = window.App.PLANT_MAP[plantId];
    if (!plant) return [];
    const occupied = occupiedFromPlantings(existingPlantings);
    const placed = placePlant(bed, resolveSpacing(plant, spacing), Infinity, 'grid', null, occupied);
    return placed.map(pt => ({ plantId, x: pt.x, y: pt.y }));
  }

  function fillHex(bed, existingPlantings, plantId, spacing) {
    const plant = window.App.PLANT_MAP[plantId];
    if (!plant) return [];
    const occupied = occupiedFromPlantings(existingPlantings);
    const placed = placePlant(bed, resolveSpacing(plant, spacing), Infinity, 'hex', null, occupied);
    return placed.map(pt => ({ plantId, x: pt.x, y: pt.y }));
  }

  function addCount(bed, existingPlantings, plantId, spacing, count, spread) {
    const plant = window.App.PLANT_MAP[plantId];
    if (!plant || !count || count <= 0) return [];
    const occupied = occupiedFromPlantings(existingPlantings);
    const placed = placePlant(bed, resolveSpacing(plant, spacing), count, 'grid', null, occupied, spread);
    return placed.map(pt => ({ plantId, x: pt.x, y: pt.y }));
  }

  function addRow(bed, existingPlantings, plantId, spacing, orientation, count) {
    const plant = window.App.PLANT_MAP[plantId];
    if (!plant) return [];
    const occupied = occupiedFromPlantings(existingPlantings);
    const target = (count && count > 0) ? count : Infinity;
    const placed = placePlant(bed, resolveSpacing(plant, spacing), target, 'row', orientation, occupied);
    return placed.map(pt => ({ plantId, x: pt.x, y: pt.y }));
  }

  // requests: [{ plantId, value }] in priority order, mode 'count' (unchanged below).
  function fillMultiCount(bed, requests, occupied) {
    const results = [];
    requests.forEach(req => {
      const plant = window.App.PLANT_MAP[req.plantId];
      if (!plant) return;
      const spacing = resolveSpacing(plant, req.spacing);
      const targetCount = Math.max(0, Math.round(req.value || 0));
      if (targetCount <= 0) return;
      const placed = placePlant(bed, spacing, targetCount, 'grid', null, occupied);
      placed.forEach(pt => results.push({ plantId: req.plantId, x: pt.x, y: pt.y }));
    });
    return results;
  }

  // Shared groundwork for both multi-plant area modes below: divides the bed's actual
  // plantable AREA (via a fine, shape-filtered grid) into cells and assigns each cell to a
  // request's plantId, so each plant later gets densely filled only inside its own assigned
  // cells at its own spacing - a request for "25%" really gets a quarter of the bed's area,
  // regardless of how many of a tiny-spacing plant like carrots would theoretically fit in the
  // whole bed. Each request's fair share of cells is proportional to a weight: in 'percent'
  // mode the weight is just the stated percentage; in 'count' mode a desired count is
  // converted into the area that count would actually occupy at that plant's own spacing, so
  // "distribute" still roughly honors the requested numbers instead of an even per-plant
  // split. `interleave` controls HOW cells get assigned: false clusters each plant into one
  // contiguous region (grouped/banded layout); true assigns cells via a "fair share"
  // round-robin (repeatedly giving the next cell to whichever plant is furthest behind its
  // target proportion) which, walked in scan order, scatters each type throughout the bed
  // instead of banding it - a mixed polyculture look, while still letting every plant pack at
  // its own true density inside its own share of the area.
  function buildAreaAssignment(bed, requests, mode, interleave) {
    const Canvas = window.App.Canvas;
    const spacings = requests.map(req => resolveSpacing(window.App.PLANT_MAP[req.plantId], req.spacing)).filter(s => s > 0);
    const fineSpacing = Math.max(2, Math.min(...spacings, 12) / 2);
    const half = fineSpacing / 2;

    const fineCells = [];
    let rowIdx = 0;
    for (let y = half; y <= bed.height - half + 0.001; y += fineSpacing) {
      let colIdx = 0;
      for (let x = half; x <= bed.width - half + 0.001; x += fineSpacing) {
        if (Canvas.pointInBedShape(bed, x, y)) fineCells.push({ row: rowIdx, col: colIdx });
        colIdx++;
      }
      rowIdx++;
    }

    const weights = requests.map(req => {
      const spacing = resolveSpacing(window.App.PLANT_MAP[req.plantId], req.spacing);
      if (mode === 'percent') return Math.max(0, req.value || 0);
      return Math.max(0, req.value || 0) * Math.PI * (spacing / 2) * (spacing / 2);
    });
    const totalWeight = weights.reduce((s, w) => s + w, 0);

    const regionOf = new Map(); // "row,col" -> plantId
    if (totalWeight > 0 && fineCells.length > 0) {
      if (interleave) {
        const items = requests.map((req, i) => ({ plantId: req.plantId, weight: weights[i], placed: 0 })).filter(it => it.weight > 0);
        const order = seededShuffle(fineCells, 0x9e3779b1);
        for (let i = 0; i < order.length; i++) {
          let best = null, bestScore = Infinity;
          items.forEach(it => {
            const score = (it.placed + 1) / it.weight;
            if (score < bestScore) { bestScore = score; best = it; }
          });
          if (!best) break;
          best.placed++;
          const c = order[i];
          regionOf.set(c.row + ',' + c.col, best.plantId);
        }
      } else {
        let idx = 0;
        requests.forEach((req, i) => {
          const chunkSize = Math.round((weights[i] / totalWeight) * fineCells.length);
          for (let j = idx; j < Math.min(idx + chunkSize, fineCells.length); j++) {
            const c = fineCells[j];
            regionOf.set(c.row + ',' + c.col, req.plantId);
          }
          idx += chunkSize;
        });
      }
    }

    return { fineSpacing, half, regionOf };
  }

  // Final packing step shared by both area modes: for each request, densely fills its own
  // spacing-sized grid restricted to the cells `regionInfo` assigned it. `capFn`, when given,
  // caps how many of those candidates a request actually uses (in scan order, so still a
  // compact cluster within its own region) - used by distributed 'count' mode so an exact
  // count request doesn't fill its entire fair-share area, just the number actually asked for.
  // Requests are filled widest-spacing-first: a region boundary that's area-correct can still
  // leave a wide-spaced plant's candidate points sitting right at the edge of its own
  // territory, close enough that a densely-packed neighbor filled first would block them
  // entirely (no partial credit - one plant needing 12in of clearance either fits or doesn't).
  // Placing the most spatially-constrained plant first lets it claim those edge spots while
  // they're still open; the denser filler that goes later simply skips the few grid points
  // that turn out too close, which barely dents its own much larger candidate pool.
  function fillByRegion(bed, requests, occupied, regionInfo, capFn) {
    const Canvas = window.App.Canvas;
    const { fineSpacing, half, regionOf } = regionInfo;
    const results = [];
    const ordered = requests.slice().sort((a, b) =>
      resolveSpacing(window.App.PLANT_MAP[b.plantId], b.spacing) - resolveSpacing(window.App.PLANT_MAP[a.plantId], a.spacing)
    );
    ordered.forEach(req => {
      const plant = window.App.PLANT_MAP[req.plantId];
      if (!plant || !(req.value > 0)) return;
      const spacing = resolveSpacing(plant, req.spacing);
      const r = spacing / 2;
      const candidates = gridCandidates(bed, spacing).filter(pt => {
        if (!Canvas.pointInBedShape(bed, pt.x, pt.y)) return false;
        const cellRow = Math.round((pt.y - half) / fineSpacing);
        const cellCol = Math.round((pt.x - half) / fineSpacing);
        return regionOf.get(cellRow + ',' + cellCol) === req.plantId;
      });
      let valid = candidates.filter(pt => !overlapsAny(pt, r, occupied));
      if (capFn) valid = valid.slice(0, Math.max(0, capFn(req)));
      valid.forEach(pt => { occupied.push({ x: pt.x, y: pt.y, r }); results.push({ plantId: req.plantId, x: pt.x, y: pt.y }); });
    });
    return results;
  }

  function fillMultiPercent(bed, requests, occupied) {
    return fillByRegion(bed, requests, occupied, buildAreaAssignment(bed, requests, 'percent', false));
  }

  // "Distributed throughout" mode: each plant should end up with the same total count it
  // would get from the grouped/banded layout (so 25% area still means 25% area, just not
  // banded into one region) - the interleaved fine-cell assignment used above works well when
  // every plant's own spacing is small relative to the fine grid, but a plant on a much wider
  // spacing than the others only has a handful of candidate spots in the whole bed, and
  // checking those sparse spots against fine-cell ownership can easily miss its fair share by
  // pure chance. A round-robin "take turns" approach has the same problem in a different
  // form: if one plant's target count vastly outnumbers another's (e.g. 384 carrots vs 2
  // tomatoes), fair-share-by-proportion doesn't give the scarce plant its first turn until
  // deep into the sequence, by which point the common plant may have already packed the bed
  // densely enough to block every one of the scarce plant's few valid spots.
  //
  // So instead: first figure out target counts per plant via a throwaway grouped/banded pass
  // (reliable, does real overlap-aware area accounting). Then place plants in ascending order
  // of target count - the scarcest, most spatially-constrained plant claims its (shuffled, so
  // not clustered) spots first while the bed is still wide open, then the next-scarcest, and
  // so on, with the most common/densest plant placed last so it simply packs in around
  // whatever space everyone else already claimed. Because every plant's own candidate spots
  // are shuffled before placing, the common "filler" plant ends up woven throughout the bed
  // around the others rather than banded into one region - a mixed, distributed look without
  // risking a scarce plant getting shut out.
  function fillMultiDistributed(bed, requests, occupied, mode) {
    const Canvas = window.App.Canvas;
    const capFn = mode === 'count' ? (req => Math.round(req.value || 0)) : null;
    const dryOccupied = occupied.slice();
    const dryResults = fillByRegion(bed, requests, dryOccupied, buildAreaAssignment(bed, requests, mode, false), capFn);
    const targetCounts = new Map();
    dryResults.forEach(r => targetCounts.set(r.plantId, (targetCounts.get(r.plantId) || 0) + 1));

    const items = requests.map(req => {
      const target = targetCounts.get(req.plantId) || 0;
      if (target <= 0) return null;
      const plant = window.App.PLANT_MAP[req.plantId];
      return { plantId: req.plantId, spacing: resolveSpacing(plant, req.spacing), target };
    }).filter(Boolean);
    items.sort((a, b) => a.target - b.target);

    const results = [];
    items.forEach(it => {
      const r = it.spacing / 2;
      const candidates = seededShuffle(
        gridCandidates(bed, it.spacing).filter(pt => Canvas.pointInBedShape(bed, pt.x, pt.y)),
        0x2545f491 ^ it.target
      );
      let placed = 0;
      for (let i = 0; i < candidates.length && placed < it.target; i++) {
        const pt = candidates[i];
        if (overlapsAny(pt, r, occupied)) continue;
        occupied.push({ x: pt.x, y: pt.y, r });
        results.push({ plantId: it.plantId, x: pt.x, y: pt.y });
        placed++;
      }
    });
    return results;
  }

  function fillMulti(bed, existingPlantings, requests, mode, distribute) {
    const occupied = occupiedFromPlantings(existingPlantings);
    requests = (requests || []).filter(req => window.App.PLANT_MAP[req.plantId]);
    if (requests.length === 0) return [];
    if (distribute) return fillMultiDistributed(bed, requests, occupied, mode);
    return mode === 'percent' ? fillMultiPercent(bed, requests, occupied) : fillMultiCount(bed, requests, occupied);
  }

  window.App = window.App || {};
  window.App.BedLayout = { fillGrid, fillHex, addCount, addRow, fillMulti, bedArea };
})();
