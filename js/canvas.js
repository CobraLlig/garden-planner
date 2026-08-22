/* SVG rendering + pointer-drag interaction for the garden map and the bed editor.
   Coordinates are always in inches (SVG viewBox = inches); CSS scales the element visually. */
(function () {
  const SVGNS = 'http://www.w3.org/2000/svg';
  const BED_COLORS = {
    'in-ground': { fill: '#dcc79a', stroke: '#8a6d3b' },
    'raised': { fill: '#e3b98f', stroke: '#7a4a24' },
    'trellis': { fill: '#cfe0c3', stroke: '#4c7a34' }
  };
  const CATEGORY_COLORS = {
    vegetable: '#7fb069', herb: '#a3c9a8', flower: '#e8a0bf', fruit: '#e3956b', foliage: '#8fa998'
  };
  const MAP_MARGIN = 30; // inches of buffer around the garden so bed labels/top beds aren't clipped
  const ZOOM_MIN_SPAN = 24;   // inches - closest zoom-in
  const ZOOM_MAX_SPAN = 3000; // inches - farthest zoom-out
  const MIN_SIZE = 6; // inches - smallest a bed/ground area can be resized to

  // Corner resize handles: which edge is "free" (moves with the cursor) on each axis.
  const HANDLE_DEFS = [
    { edgeX: 'left', edgeY: 'top', cursor: 'nwse-resize' },
    { edgeX: 'right', edgeY: 'top', cursor: 'nesw-resize' },
    { edgeX: 'left', edgeY: 'bottom', cursor: 'nesw-resize' },
    { edgeX: 'right', edgeY: 'bottom', cursor: 'nwse-resize' }
  ];

  const NAME_LABEL_PX = 13;
  const DIM_LABEL_PX = 10;

  function el(tag, attrs, parent) {
    const e = document.createElementNS(SVGNS, tag);
    for (const k in attrs) e.setAttribute(k, attrs[k]);
    if (parent) parent.appendChild(e);
    return e;
  }

  function clamp(v, min, max) { return Math.max(min, Math.min(max, v)); }

  // Native emoji glyphs are pre-colored - CSS `color` has no effect on them - but a CSS
  // hue-rotate filter operates on the rendered pixels regardless, so it's a reliable way to
  // give visually-identical icons (many herbs all share 🌿, many peppers share 🫑, etc.) a
  // distinct tint when a plant's profile explicitly asks for one. Deterministic hash of the
  // id -> 0-359 degrees, used only as a starting suggestion in the plant editor's color
  // picker - never applied automatically, so icons keep their natural color by default.
  function hueForId(id) {
    let hash = 0;
    for (let i = 0; i < id.length; i++) hash = (hash * 31 + id.charCodeAt(i)) % 360;
    return hash;
  }

  // Returns a hue-rotate style string only if this plant has an explicit color override set
  // (via the plant editor's "Custom icon color" option) - otherwise '', leaving the emoji's
  // default color untouched.
  function plantHueStyle(plant) {
    return typeof plant.hueOverride === 'number' ? `filter: hue-rotate(${plant.hueOverride}deg)` : '';
  }

  // Standard ray-casting point-in-polygon test, used to keep plant placement inside a
  // closed hand-drawn bed's actual outline rather than its rectangular bounding box.
  function pointInPolygon(x, y, points) {
    let inside = false;
    for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
      const xi = points[i].x, yi = points[i].y, xj = points[j].x, yj = points[j].y;
      const intersect = ((yi > y) !== (yj > y)) && (x < (xj - xi) * (y - yi) / (yj - yi) + xi);
      if (intersect) inside = !inside;
    }
    return inside;
  }

  function distToSegment(px, py, ax, ay, bx, by) {
    const dx = bx - ax, dy = by - ay;
    const lenSq = dx * dx + dy * dy;
    let t = lenSq === 0 ? 0 : ((px - ax) * dx + (py - ay) * dy) / lenSq;
    t = clamp(t, 0, 1);
    return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
  }

  // Used to keep plant placement inside an open (ribbon) hand-drawn bed's actual stroke
  // width, rather than its rectangular bounding box.
  function distToPolyline(x, y, points) {
    let min = Infinity;
    for (let i = 0; i < points.length - 1; i++) {
      min = Math.min(min, distToSegment(x, y, points[i].x, points[i].y, points[i + 1].x, points[i + 1].y));
    }
    return min;
  }

  // Shared bed-shape hit-test (in the bed's own local, unrotated coordinate space) - used by
  // both the bed editor's click validation and the auto-layout tool's candidate filtering, so
  // the two always agree on what counts as "inside" a rect/circle/closed-path/open-ribbon bed.
  function pointInBedShape(bed, x, y) {
    if (bed.shape === 'circle') {
      const rx = bed.width / 2, ry = bed.height / 2;
      if (rx <= 0 || ry <= 0) return false;
      const nx = (x - rx) / rx, ny = (y - ry) / ry;
      return nx * nx + ny * ny <= 1;
    }
    const hasPath = bed.shape === 'path' && Array.isArray(bed.points) && bed.points.length >= 2;
    if (hasPath && bed.closed) return pointInPolygon(x, y, bed.points);
    if (hasPath && !bed.closed) return distToPolyline(x, y, bed.points) <= (bed.ribbonWidth || 12) / 2;
    return x >= 0 && x <= bed.width && y >= 0 && y <= bed.height;
  }

  // Rotates a 2D vector by `deg` degrees (used to convert between world-space mouse
  // deltas and an object's own local axes when it's rotated).
  function rotateVec(vx, vy, deg) {
    const rad = deg * Math.PI / 180;
    const cos = Math.cos(rad), sin = Math.sin(rad);
    return { x: vx * cos - vy * sin, y: vx * sin + vy * cos };
  }

  function lockCursor(locked, fallback) { return locked ? 'not-allowed' : fallback; }

  function groupTransform(x, y, width, height, rotation) {
    return rotation ? `translate(${x},${y}) rotate(${rotation},${width / 2},${height / 2})` : `translate(${x},${y})`;
  }

  function svgPoint(svg, clientX, clientY) {
    const pt = svg.createSVGPoint();
    pt.x = clientX; pt.y = clientY;
    const ctm = svg.getScreenCTM();
    if (!ctm) return { x: 0, y: 0 };
    const loc = pt.matrixTransform(ctm.inverse());
    return { x: loc.x, y: loc.y };
  }

  function applyViewBox(svg, camera) {
    svg.setAttribute('viewBox', `${camera.x} ${camera.y} ${camera.w} ${camera.h}`);
  }

  // pixels-per-inch of the current view, honoring SVG's default "meet" (uniform, letterboxed) scaling.
  function pixelsPerInch(svg, camera) {
    const rect = svg.getBoundingClientRect();
    if (!rect.width || !rect.height) return 4;
    return Math.min(rect.width / camera.w, rect.height / camera.h);
  }

  function beginDragNoSelect() { document.body.classList.add('dragging-no-select'); }
  function endDragNoSelect() { document.body.classList.remove('dragging-no-select'); }
  function isDragging() { return document.body.classList.contains('dragging-no-select'); }

  function computeBaseCamera(garden) {
    const gw = garden.width || 180, gh = garden.height || 144;
    let maxX = gw, maxY = gh;
    (garden.beds || []).forEach(b => { maxX = Math.max(maxX, b.x + b.width); maxY = Math.max(maxY, b.y + b.height); });
    (garden.groundAreas || []).forEach(a => { maxX = Math.max(maxX, a.x + a.width); maxY = Math.max(maxY, a.y + a.height); });
    (garden.trees || []).forEach(t => {
      const type = App.TREE_MAP[t.treeId];
      const r = (t.spacingOverride || (type && type.spacingIn) || 180) / 2;
      maxX = Math.max(maxX, t.x + r); maxY = Math.max(maxY, t.y + r);
    });
    (garden.paths || []).forEach(p => {
      (p.points || []).forEach(pt => { maxX = Math.max(maxX, pt.x); maxY = Math.max(maxY, pt.y); });
    });
    return { x: -MAP_MARGIN, y: -MAP_MARGIN, w: maxX + MAP_MARGIN * 2, h: maxY + MAP_MARGIN * 2 };
  }

  // Default bed-editor view: the bed's bounding box plus a modest margin, so it opens
  // slightly zoomed out instead of cropped exactly to the bed's edges.
  function computeBedBaseCamera(bed) {
    const marginX = Math.max(bed.width * 0.15, 12), marginY = Math.max(bed.height * 0.15, 12);
    return { x: -marginX, y: -marginY, w: bed.width + marginX * 2, h: bed.height + marginY * 2 };
  }

  // Grid spacing is always 1ft minor / 5ft major, regardless of garden or bed size,
  // so a square always means the same thing on every plot.
  const GRID_MINOR_IN = 12; // 1ft
  const GRID_MAJOR_IN = 60; // 5ft

  // Draws a grid bounded to exactly [0,0]..[w,h] - the plot's own extent, not the
  // (pannable/zoomable) camera viewport - so it stays put behind the garden/bed.
  function drawGrid(svg, w, h, parent, opts) {
    opts = opts || {};
    if (opts.hidden) return;
    const minorOpacity = opts.minorOpacity != null ? opts.minorOpacity : 1;
    const majorOpacity = opts.majorOpacity != null ? opts.majorOpacity : 1;
    const g = el('g', { class: 'grid', 'pointer-events': 'none' }, parent || svg);
    const minX = 0, minY = 0, maxX = w, maxY = h;
    const minorStep = GRID_MINOR_IN;
    const majorStep = GRID_MAJOR_IN;
    const startX = 0, endX = Math.ceil(maxX / minorStep) * minorStep;
    const startY = 0, endY = Math.ceil(maxY / minorStep) * minorStep;
    for (let x = startX; x <= endX; x += minorStep) {
      const major = Math.round(x) % majorStep === 0;
      // vector-effect keeps the stroke a constant width in screen pixels, so lines
      // never shrink to sub-pixel (and vanish) when zoomed out over a large garden.
      el('line', {
        x1: x, y1: minY, x2: x, y2: maxY, stroke: major ? '#a9bc9e' : '#dde5d3',
        'stroke-width': major ? 1 : 0.6, 'vector-effect': 'non-scaling-stroke',
        opacity: major ? majorOpacity : minorOpacity
      }, g);
    }
    for (let y = startY; y <= endY; y += minorStep) {
      const major = Math.round(y) % majorStep === 0;
      el('line', {
        x1: minX, y1: y, x2: maxX, y2: y, stroke: major ? '#a9bc9e' : '#dde5d3',
        'stroke-width': major ? 1 : 0.6, 'vector-effect': 'non-scaling-stroke',
        opacity: major ? majorOpacity : minorOpacity
      }, g);
    }
  }

  // Creates the visible body of a bed/ground area as either a rect or an ellipse inscribed
  // in the same width x height bounding box, so corner-handle resize/rotate work identically
  // for both shapes - only how the "size" is expressed on the element differs.
  function createShapeBody(g, shape, width, height, attrs) {
    if (shape === 'circle') {
      const shapeEl = el('ellipse', { cx: width / 2, cy: height / 2, rx: width / 2, ry: height / 2, ...attrs }, g);
      return {
        el: shapeEl,
        setSize(w, h) {
          shapeEl.setAttribute('cx', w / 2); shapeEl.setAttribute('cy', h / 2);
          shapeEl.setAttribute('rx', w / 2); shapeEl.setAttribute('ry', h / 2);
        }
      };
    }
    const shapeEl = el('rect', { x: 0, y: 0, width, height, ...attrs }, g);
    return {
      el: shapeEl,
      setSize(w, h) { shapeEl.setAttribute('width', w); shapeEl.setAttribute('height', h); }
    };
  }

  function createHandles(g, width, height) {
    return HANDLE_DEFS.map(def => {
      const hx = def.edgeX === 'right' ? width : 0;
      const hy = def.edgeY === 'bottom' ? height : 0;
      // Invisible but still hit-testable: fill-opacity 0 (not fill:none) keeps it clickable
      // for the resize drag while drawing nothing on screen.
      const handleEl = el('rect', {
        x: hx - 3.5, y: hy - 3.5, width: 7, height: 7,
        fill: '#2f5d34', 'fill-opacity': 0, cursor: def.cursor, class: 'resize-handle'
      }, g);
      return { el: handleEl, edgeX: def.edgeX, edgeY: def.edgeY };
    });
  }

  function repositionHandles(handles, width, height) {
    handles.forEach(h => {
      const hx = h.edgeX === 'right' ? width : 0;
      const hy = h.edgeY === 'bottom' ? height : 0;
      h.el.setAttribute('x', hx - 3.5);
      h.el.setAttribute('y', hy - 3.5);
    });
  }

  // Generic drag-to-move (via the group) / drag-any-corner-to-resize / shift+drag-a-corner-
  // to-rotate interaction, shared by beds and ground areas. Positioning uses a group
  // transform so every child (rect, handles, plant markers, label) moves together with
  // zero lag. Locked items ignore everything except a shift+click, which unlocks them.
  function attachRectInteraction(svg, g, handles, item, cb, snapToGrid) {
    function startMoveResize(ev, handleDef) {
      ev.stopPropagation();
      ev.preventDefault();
      const isResize = !!handleDef;
      // Grabbing a member of an existing multi-selection keeps the whole group intact (and
      // draggable together) instead of collapsing back to just this one item.
      if (!isResize) { if (cb.isMultiSelected) { cb.onTouchSelect && cb.onTouchSelect(); } else if (cb.onSelect) cb.onSelect(); }
      beginDragNoSelect();
      const startPt = svgPoint(svg, ev.clientX, ev.clientY);
      const orig = { x: item.x, y: item.y, width: item.width, height: item.height };
      const rotation = item.rotation || 0;
      const compute = (mv) => {
        const p = svgPoint(svg, mv.clientX, mv.clientY);
        const worldDx = p.x - startPt.x, worldDy = p.y - startPt.y;
        if (!isResize) {
          let x = orig.x + worldDx, y = orig.y + worldDy;
          // Only the move (not resize/rotate) is grid-snapped, per spec - and only when
          // the toggle is on, so it never silently shifts a bed's saved position.
          if (snapToGrid) { x = Math.round(x / GRID_MINOR_IN) * GRID_MINOR_IN; y = Math.round(y / GRID_MINOR_IN) * GRID_MINOR_IN; }
          return { x: Math.round(x), y: Math.round(y), width: orig.width, height: orig.height };
        }
        // Un-rotate the mouse delta into the item's own local axes before resizing.
        const local = rotateVec(worldDx, worldDy, -rotation);
        let w = orig.width, h = orig.height;
        if (handleDef.edgeX === 'right') w = Math.max(MIN_SIZE, Math.round(orig.width + local.x));
        else if (handleDef.edgeX === 'left') w = Math.max(MIN_SIZE, Math.round(orig.width - local.x));
        if (handleDef.edgeY === 'bottom') h = Math.max(MIN_SIZE, Math.round(orig.height + local.y));
        else if (handleDef.edgeY === 'top') h = Math.max(MIN_SIZE, Math.round(orig.height - local.y));
        if (rotation === 0) {
          // Fast path, also avoids float noise when there's no rotation to compensate for.
          let x = orig.x, y = orig.y;
          if (handleDef.edgeX === 'left') x = orig.x + orig.width - w;
          if (handleDef.edgeY === 'top') y = orig.y + orig.height - h;
          return { x, y, width: w, height: h };
        }
        // Keep the opposite (anchor) corner visually fixed on screen: since the rotation
        // pivot (w/2,h/2) moves as the object resizes, x/y must be re-solved each frame.
        const origPivot = { x: orig.width / 2, y: orig.height / 2 };
        const origAnchorLocal = { x: handleDef.edgeX === 'right' ? 0 : orig.width, y: handleDef.edgeY === 'bottom' ? 0 : orig.height };
        const anchorOffset = rotateVec(origAnchorLocal.x - origPivot.x, origAnchorLocal.y - origPivot.y, rotation);
        const anchorWorld = { x: orig.x + origPivot.x + anchorOffset.x, y: orig.y + origPivot.y + anchorOffset.y };
        const newPivot = { x: w / 2, y: h / 2 };
        const anchorLocalNew = { x: handleDef.edgeX === 'right' ? 0 : w, y: handleDef.edgeY === 'bottom' ? 0 : h };
        const newOffset = rotateVec(anchorLocalNew.x - newPivot.x, anchorLocalNew.y - newPivot.y, rotation);
        const x = Math.round(anchorWorld.x - newPivot.x - newOffset.x);
        const y = Math.round(anchorWorld.y - newPivot.y - newOffset.y);
        return { x, y, width: w, height: h };
      };
      const move = (mv) => {
        const r = compute(mv);
        cb.onLiveUpdate(r.x, r.y, r.width, r.height, isResize);
        if (!isResize && cb.onLiveGroupMove) cb.onLiveGroupMove(r.x - orig.x, r.y - orig.y);
      };
      const up = (mv) => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        endDragNoSelect();
        const r = compute(mv);
        if (isResize) cb.onCommitResize && cb.onCommitResize(r.width, r.height, r.x, r.y);
        else cb.onCommitMove && cb.onCommitMove(r.x, r.y);
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
    }

    function startRotate(ev) {
      ev.stopPropagation();
      ev.preventDefault();
      beginDragNoSelect();
      const center = { x: item.x + item.width / 2, y: item.y + item.height / 2 };
      const startPt = svgPoint(svg, ev.clientX, ev.clientY);
      const startAngle = Math.atan2(startPt.y - center.y, startPt.x - center.x) * 180 / Math.PI;
      const origRotation = item.rotation || 0;
      let totalMoved = 0;
      let lastClient = { x: ev.clientX, y: ev.clientY };
      const compute = (mv) => {
        const p = svgPoint(svg, mv.clientX, mv.clientY);
        const angle = Math.atan2(p.y - center.y, p.x - center.x) * 180 / Math.PI;
        const deg = ((origRotation + (angle - startAngle)) % 360 + 360) % 360;
        return Math.round(deg * 10) / 10;
      };
      const move = (mv) => {
        totalMoved += Math.abs(mv.clientX - lastClient.x) + Math.abs(mv.clientY - lastClient.y);
        lastClient = { x: mv.clientX, y: mv.clientY };
        cb.onLiveRotate && cb.onLiveRotate(compute(mv));
      };
      const up = (mv) => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        endDragNoSelect();
        // Barely moved - this was a shift+CLICK (toggle multi-select), not a shift+DRAG
        // (rotate). A genuine rotate always covers real angular distance.
        if (totalMoved < 4) cb.onToggleSelect && cb.onToggleSelect();
        else cb.onCommitRotate && cb.onCommitRotate(compute(mv));
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
    }

    g.addEventListener('pointerdown', (ev) => {
      // Something's armed to be placed (a new bed/ground area/tree/path) - clicking on top of
      // an EXISTING object should still place it there, not select/drag the thing underneath.
      if (cb.placingCursor) {
        ev.stopPropagation();
        ev.preventDefault();
        const pt = svgPoint(svg, ev.clientX, ev.clientY);
        cb.onBackgroundClick && cb.onBackgroundClick(pt.x, pt.y);
        return;
      }
      if (item.locked) {
        ev.stopPropagation();
        ev.preventDefault();
        if (ev.shiftKey || cb.selectModeActive) cb.onToggleLock && cb.onToggleLock();
        return;
      }
      const handle = handles.find(h => h.el === ev.target);
      // Shift+drag rotates from anywhere on the shape's body, not just a corner handle -
      // consistent with how hand-drawn path/point beds (which have no handles) already work.
      // A shift+click with no real movement toggles multi-select instead (see startRotate).
      // selectModeActive is the touch-friendly stand-in for holding Shift (there's no
      // keyboard modifier on a tablet), toggled via a button instead of held down - it drives
      // the exact same rotate-or-toggle logic as a real shift+drag.
      if (ev.shiftKey || cb.selectModeActive) { startRotate(ev); return; }
      startMoveResize(ev, handle || null);
    });
  }

  // Pan (drag empty space) + zoom (wheel), mutating a local `camera` and syncing it out via opts.onCameraChange.
  function attachPanZoom(svg, camera, catchers, opts, onZoomTick) {
    // Shift+drag on empty space draws a selection rectangle instead of panning - the caller
    // (garden map or bed editor) decides what "inside" means in its own coordinate space and
    // shape rules, since this helper only knows about raw screen/camera space.
    function startMarquee(ev) {
      const startPt = svgPoint(svg, ev.clientX, ev.clientY);
      beginDragNoSelect();
      const marqueeEl = el('rect', {
        fill: 'rgba(47,93,52,0.15)', stroke: '#2f5d34', 'stroke-width': 1,
        'stroke-dasharray': '4,2', 'vector-effect': 'non-scaling-stroke', 'pointer-events': 'none'
      }, svg);
      let endPt = startPt;
      const move = (mv) => {
        endPt = svgPoint(svg, mv.clientX, mv.clientY);
        marqueeEl.setAttribute('x', Math.min(startPt.x, endPt.x));
        marqueeEl.setAttribute('y', Math.min(startPt.y, endPt.y));
        marqueeEl.setAttribute('width', Math.abs(endPt.x - startPt.x));
        marqueeEl.setAttribute('height', Math.abs(endPt.y - startPt.y));
      };
      const up = () => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        endDragNoSelect();
        marqueeEl.remove();
        opts.onMarqueeSelect && opts.onMarqueeSelect({
          x1: Math.min(startPt.x, endPt.x), y1: Math.min(startPt.y, endPt.y),
          x2: Math.max(startPt.x, endPt.x), y2: Math.max(startPt.y, endPt.y)
        });
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
    }

    function startPan(ev) {
      if (ev.button !== undefined && ev.button !== 0) return;
      if ((ev.shiftKey || opts.selectModeActive) && opts.onMarqueeSelect) { startMarquee(ev); return; }
      let lastX = ev.clientX, lastY = ev.clientY;
      let totalMoved = 0;
      beginDragNoSelect();
      const move = (mv) => {
        const rect = svg.getBoundingClientRect();
        const scaleX = camera.w / rect.width, scaleY = camera.h / rect.height;
        camera.x -= (mv.clientX - lastX) * scaleX;
        camera.y -= (mv.clientY - lastY) * scaleY;
        totalMoved += Math.abs(mv.clientX - lastX) + Math.abs(mv.clientY - lastY);
        lastX = mv.clientX; lastY = mv.clientY;
        applyViewBox(svg, camera);
      };
      const up = () => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        endDragNoSelect();
        // Treat as a plain click (not a pan) if the pointer barely moved.
        if (totalMoved < 4) {
          const pt = svgPoint(svg, lastX, lastY);
          opts.onBackgroundClick && opts.onBackgroundClick(pt.x, pt.y);
        } else {
          opts.onCameraChange && opts.onCameraChange(camera);
        }
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
    }
    catchers.forEach(c => { c.addEventListener('pointerdown', startPan); c.style.cursor = opts.placingCursor ? 'crosshair' : 'grab'; });

    // `svg` is a persistent element re-used across renders (only its children get replaced
    // via innerHTML=''), so a plain addEventListener here would stack one more wheel handler
    // on every render - each scroll tick then fires N times, compounding into ever-bigger
    // zoom jumps the longer a session runs. Track and remove the previous handler first so
    // there's always exactly one.
    if (svg._wheelHandler) svg.removeEventListener('wheel', svg._wheelHandler);
    const wheelHandler = (ev) => {
      ev.preventDefault();
      const rect = svg.getBoundingClientRect();
      const fx = (ev.clientX - rect.left) / rect.width, fy = (ev.clientY - rect.top) / rect.height;
      const svgX = camera.x + fx * camera.w, svgY = camera.y + fy * camera.h;
      const factor = ev.deltaY < 0 ? 0.88 : 1 / 0.88;
      const newW = clamp(camera.w * factor, ZOOM_MIN_SPAN, ZOOM_MAX_SPAN);
      const newH = clamp(camera.h * factor, ZOOM_MIN_SPAN * 0.75, ZOOM_MAX_SPAN * 0.75);
      camera.x = svgX - fx * newW; camera.y = svgY - fy * newH;
      camera.w = newW; camera.h = newH;
      applyViewBox(svg, camera);
      onZoomTick && onZoomTick();
      opts.onCameraChange && opts.onCameraChange(camera);
    };
    svg._wheelHandler = wheelHandler;
    svg.addEventListener('wheel', wheelHandler, { passive: false });
  }

  // A bed label rendered at a fixed on-screen pixel size, independent of bed size or zoom.
  function createBedLabel(g, name, getDimsText, ppi) {
    let currentPpi = ppi;
    const bgEl = el('rect', { fill: '#ffffff', 'fill-opacity': 0.85, rx: 2 }, g);
    const nameEl = el('text', { fill: '#2b2b20', 'font-weight': '600' }, g);
    nameEl.textContent = name;
    const dimEl = el('text', { fill: '#5a5640' }, g);
    dimEl.textContent = getDimsText();

    function layout() {
      const nameSize = NAME_LABEL_PX / currentPpi, dimSize = DIM_LABEL_PX / currentPpi;
      const line1 = nameEl.textContent, line2 = dimEl.textContent;
      const estWidthPx = Math.max(line1.length * NAME_LABEL_PX * 0.58, line2.length * DIM_LABEL_PX * 0.58) + 10;
      const estWidth = estWidthPx / currentPpi;
      const bgHPx = NAME_LABEL_PX + DIM_LABEL_PX + 10;
      const bgH = bgHPx / currentPpi;
      bgEl.setAttribute('x', -3 / currentPpi); bgEl.setAttribute('y', -bgH);
      bgEl.setAttribute('width', estWidth); bgEl.setAttribute('height', bgH);
      nameEl.setAttribute('font-size', nameSize);
      nameEl.setAttribute('x', 0); nameEl.setAttribute('y', -bgH + nameSize + 2 / currentPpi);
      dimEl.setAttribute('font-size', dimSize);
      dimEl.setAttribute('x', 0); dimEl.setAttribute('y', -3 / currentPpi);
    }
    layout();

    return {
      rescale(ppiNow) { currentPpi = ppiNow; layout(); },
      setDims(text) { dimEl.textContent = text; layout(); }
    };
  }

  function renderGardenMap(svg, garden, opts) {
    opts = opts || {};
    svg.innerHTML = '';
    let camera = opts.camera;
    if (!camera) { camera = computeBaseCamera(garden); opts.onCameraInit && opts.onCameraInit(camera); }
    applyViewBox(svg, camera);

    // Live drag preview for a multi-selected group: as each object (bed/ground/tree/path) is
    // rendered below it registers a cheap DOM-only `applyDelta(dx, dy)` here, keyed the same
    // way as state.multiSelectedMapIds ("bed:id" etc). While the user drags any ONE member,
    // that member's own drag code calls applyGroupDelta so every OTHER selected member's
    // marker shifts by the same delta immediately - actual model data (item.x/y) isn't
    // touched until the drag commits, same as the dragged item's own live-preview.
    const mapMarkerRegistry = {};
    function applyGroupDelta(movedKey, dx, dy) {
      if (!opts.multiSelectedMapIds || opts.multiSelectedMapIds.size <= 1) return;
      opts.multiSelectedMapIds.forEach(key => {
        if (key === movedKey) return;
        const entry = mapMarkerRegistry[key];
        if (entry) entry.applyDelta(dx, dy);
      });
    }

    const gw = garden.width || 180, gh = garden.height || 144;
    const showLabels = opts.showBedLabels !== false;
    const ppiNow = pixelsPerInch(svg, camera);

    // Oversized transparent catcher so panning never runs out of draggable empty space.
    const panCatcher = el('rect', { x: -100000, y: -100000, width: 200000, height: 200000, fill: 'transparent' }, svg);
    const bg = el('rect', {
      x: 0, y: 0, width: gw, height: gh, fill: '#f6f3e7',
      stroke: '#c8c2a8', 'stroke-width': 1, 'vector-effect': 'non-scaling-stroke'
    }, svg);
    // Purely cosmetic reference image, stretched to exactly fill the garden's own
    // dimensions - no independent position/scale/rotation, and never interactive.
    if (garden.backgroundImage) {
      el('image', {
        x: 0, y: 0, width: gw, height: gh, href: garden.backgroundImage,
        preserveAspectRatio: 'none', 'pointer-events': 'none'
      }, svg);
    }
    drawGrid(svg, gw, gh, null, {
      hidden: opts.showGrid === false,
      minorOpacity: garden.backgroundImage ? 0.1 : 1,
      majorOpacity: garden.backgroundImage ? 0.5 : 1
    });
    el('rect', {
      x: 0, y: 0, width: gw, height: gh, fill: 'none', stroke: '#8a8367',
      'stroke-width': 1.4, 'stroke-dasharray': '6,3', 'vector-effect': 'non-scaling-stroke', 'pointer-events': 'none'
    }, svg);

    const labelRefs = []; // { label } - rescaled on every zoom tick

    attachPanZoom(svg, camera, [panCatcher, bg], opts, () => {
      const ppi = pixelsPerInch(svg, camera);
      labelRefs.forEach(r => r.label.rescale(ppi));
    });

    // Ground areas render beneath beds.
    (garden.groundAreas || []).forEach(area => {
      const type = App.GROUND_TYPE_MAP[area.type] || App.GROUND_TYPE_MAP.other;
      const multiSelected = !!(opts.multiSelectedMapIds && opts.multiSelectedMapIds.has('ground:' + area.id));
      const selected = area.id === opts.selectedGroundAreaId || multiSelected;
      const rotation = area.rotation || 0;
      const g = el('g', {
        class: 'ground-group', 'data-ground-id': area.id, cursor: lockCursor(area.locked, 'grab'),
        transform: groupTransform(area.x, area.y, area.width, area.height, rotation)
      }, svg);
      const shapeBody = createShapeBody(g, area.shape, area.width, area.height, {
        fill: type.color, 'fill-opacity': 1,
        stroke: selected ? (multiSelected ? '#2563eb' : '#2f5d34') : 'none',
        'stroke-width': selected ? 1.5 : 0, 'stroke-dasharray': multiSelected ? '4,2' : 'none'
      });
      const handles = area.locked ? [] : createHandles(g, area.width, area.height);
      el('title', {}, g).textContent = `${type.name} (${(area.width / 12).toFixed(1)}ft x ${(area.height / 12).toFixed(1)}ft)`;
      mapMarkerRegistry['ground:' + area.id] = {
        applyDelta: (dx, dy) => g.setAttribute('transform', groupTransform(area.x + dx, area.y + dy, area.width, area.height, rotation))
      };

      attachRectInteraction(svg, g, handles, area, {
        placingCursor: opts.placingCursor,
        onBackgroundClick: opts.onBackgroundClick,
        selectModeActive: opts.selectModeActive,
        onSelect: () => opts.onSelectGroundArea && opts.onSelectGroundArea(area.id),
        onToggleSelect: () => opts.onToggleSelectGroundArea && opts.onToggleSelectGroundArea(area.id),
        isMultiSelected: multiSelected,
        onTouchSelect: () => opts.onTouchSelectMapItem && opts.onTouchSelectMapItem('ground:' + area.id),
        onLiveUpdate: (x, y, w, h, isResize) => {
          g.setAttribute('transform', groupTransform(x, y, w, h, rotation));
          if (isResize) {
            shapeBody.setSize(w, h);
            repositionHandles(handles, w, h);
          }
        },
        onLiveGroupMove: multiSelected ? (dx, dy) => applyGroupDelta('ground:' + area.id, dx, dy) : null,
        onLiveRotate: (deg) => { g.setAttribute('transform', groupTransform(area.x, area.y, area.width, area.height, deg)); },
        onCommitMove: (x, y) => opts.onMoveGroundArea && opts.onMoveGroundArea(area.id, x, y),
        onCommitResize: (w, h, x, y) => opts.onResizeGroundArea && opts.onResizeGroundArea(area.id, w, h, x, y),
        onCommitRotate: (deg) => opts.onRotateGroundArea && opts.onRotateGroundArea(area.id, deg),
        onToggleLock: () => opts.onToggleLockGroundArea && opts.onToggleLockGroundArea(area.id)
      }, opts.snapToGrid);
      // Hover shows the detail panel for any object, including locked ones (which can't be
      // selected via a plain click) - independent of the pointerdown/lock gate above.
      g.addEventListener('pointerenter', () => { if (!isDragging()) opts.onHoverGroundArea && opts.onHoverGroundArea(area.id); });
      g.addEventListener('pointerleave', () => { opts.onHoverEnd && opts.onHoverEnd(); });
    });

    // Paths: line-drawn ribbons with a constant width, same surface types as ground areas.
    const pathPointsAttr = (pts) => pts.map(p => `${Math.round(p.x)},${Math.round(p.y)}`).join(' ');
    const pathCenter = (pts) => {
      const xs = pts.map(p => p.x), ys = pts.map(p => p.y);
      return { x: (Math.min(...xs) + Math.max(...xs)) / 2, y: (Math.min(...ys) + Math.max(...ys)) / 2 };
    };
    (garden.paths || []).forEach(path => {
      const type = App.GROUND_TYPE_MAP[path.type] || App.GROUND_TYPE_MAP.other;
      const multiSelected = !!(opts.multiSelectedMapIds && opts.multiSelectedMapIds.has('path:' + path.id));
      const selected = path.id === opts.selectedPathId || multiSelected;
      const rotation = path.rotation || 0;
      const center = pathCenter(path.points);
      const g = el('g', {
        class: 'path-group', 'data-path-id': path.id, cursor: lockCursor(path.locked, 'grab'),
        transform: rotation ? `rotate(${rotation},${center.x},${center.y})` : ''
      }, svg);
      const shapeTag = path.closed ? 'polygon' : 'polyline';
      let selOutline = null, hit = null;
      if (selected) {
        selOutline = el(shapeTag, {
          points: pathPointsAttr(path.points), fill: 'none', stroke: multiSelected ? '#2563eb' : '#2f5d34',
          'stroke-width': path.closed ? 6 : path.width + 8,
          'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'stroke-opacity': 0.45,
          'stroke-dasharray': multiSelected ? '6,3' : 'none'
        }, g);
      }
      if (!path.closed) {
        // A closed shape is filled, so its own body already catches clicks anywhere inside;
        // an open line needs a fat invisible stroke so thin/narrow paths are easy to grab.
        hit = el('polyline', {
          points: pathPointsAttr(path.points), fill: 'none', stroke: '#000', 'stroke-opacity': 0,
          'stroke-width': Math.max(path.width, 24), 'stroke-linecap': 'round', 'stroke-linejoin': 'round'
        }, g);
      }
      const visible = el(shapeTag, path.closed ? {
        points: pathPointsAttr(path.points), fill: type.color, 'fill-opacity': 1, stroke: 'none'
      } : {
        points: pathPointsAttr(path.points), fill: 'none', stroke: type.color, 'stroke-width': path.width,
        'stroke-linecap': 'round', 'stroke-linejoin': 'round'
      }, g);
      const pathLabel = type.name.toLowerCase().includes('path') ? type.name : `${type.name} path`;
      el('title', {}, g).textContent = path.closed ? `${type.name} area` : `${pathLabel} (${(path.width / 12).toFixed(1)}ft wide)`;
      mapMarkerRegistry['path:' + path.id] = {
        applyDelta: (dx, dy) => {
          const next = path.points.map(pt => ({ x: pt.x + dx, y: pt.y + dy }));
          const attr = pathPointsAttr(next);
          if (hit) hit.setAttribute('points', attr);
          visible.setAttribute('points', attr);
          if (selOutline) selOutline.setAttribute('points', attr);
          if (rotation) {
            const newCenter = pathCenter(next);
            g.setAttribute('transform', `rotate(${rotation},${newCenter.x},${newCenter.y})`);
          }
        }
      };

      function startMove(ev) {
        beginDragNoSelect();
        const startPt = svgPoint(svg, ev.clientX, ev.clientY);
        const orig = path.points.map(p => ({ x: p.x, y: p.y }));
        let moved = false;
        const move = (mv) => {
          const p = svgPoint(svg, mv.clientX, mv.clientY);
          let worldDx = p.x - startPt.x, worldDy = p.y - startPt.y;
          // Snap the move DELTA (not each point individually) so the whole path shifts as
          // a rigid body by a grid-aligned amount, preserving its shape.
          if (opts.snapToGrid) { worldDx = Math.round(worldDx / GRID_MINOR_IN) * GRID_MINOR_IN; worldDy = Math.round(worldDy / GRID_MINOR_IN) * GRID_MINOR_IN; }
          // No un-rotation needed here: the rotate() pivot is the centroid of these very
          // points, so shifting every point by the same world-space vector shifts the
          // pivot by that identical vector too - the rotation's effect on the shift always
          // cancels out. A raw world delta is exactly correct, rotated or not.
          const next = orig.map(pt => ({ x: pt.x + worldDx, y: pt.y + worldDy }));
          const attr = pathPointsAttr(next);
          if (hit) hit.setAttribute('points', attr);
          visible.setAttribute('points', attr);
          if (selOutline) selOutline.setAttribute('points', attr);
          if (rotation) {
            // The rotate() pivot must track the moving centroid, or the shape swings
            // around a now-stale point instead of translating cleanly.
            const newCenter = pathCenter(next);
            g.setAttribute('transform', `rotate(${rotation},${newCenter.x},${newCenter.y})`);
          }
          path._pendingPoints = next;
          if (multiSelected) applyGroupDelta('path:' + path.id, worldDx, worldDy);
          if (Math.abs(worldDx) + Math.abs(worldDy) > 1) moved = true;
        };
        const up = () => {
          window.removeEventListener('pointermove', move);
          window.removeEventListener('pointerup', up);
          endDragNoSelect();
          if (moved) opts.onMovePath && opts.onMovePath(path.id, path._pendingPoints);
          else opts.onSelectPath && opts.onSelectPath(path.id);
          delete path._pendingPoints;
        };
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', up);
      }

      // Shift+drag anywhere on the path rotates it around its own center (paths have no
      // corner handles the way beds/ground areas do, so the whole body doubles as the handle).
      function startRotate(ev) {
        beginDragNoSelect();
        const startPt = svgPoint(svg, ev.clientX, ev.clientY);
        const startAngle = Math.atan2(startPt.y - center.y, startPt.x - center.x) * 180 / Math.PI;
        const origRotation = path.rotation || 0;
        let totalMoved = 0;
        let lastClient = { x: ev.clientX, y: ev.clientY };
        const compute = (mv) => {
          const p = svgPoint(svg, mv.clientX, mv.clientY);
          const angle = Math.atan2(p.y - center.y, p.x - center.x) * 180 / Math.PI;
          const deg = ((origRotation + (angle - startAngle)) % 360 + 360) % 360;
          return Math.round(deg * 10) / 10;
        };
        const move = (mv) => {
          totalMoved += Math.abs(mv.clientX - lastClient.x) + Math.abs(mv.clientY - lastClient.y);
          lastClient = { x: mv.clientX, y: mv.clientY };
          g.setAttribute('transform', `rotate(${compute(mv)},${center.x},${center.y})`);
        };
        const up = (mv) => {
          window.removeEventListener('pointermove', move);
          window.removeEventListener('pointerup', up);
          endDragNoSelect();
          // Barely moved - a shift+CLICK (toggle multi-select), not a shift+DRAG (rotate).
          if (totalMoved < 4) opts.onToggleSelectPath && opts.onToggleSelectPath(path.id);
          else opts.onRotatePath && opts.onRotatePath(path.id, compute(mv));
        };
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', up);
      }

      g.addEventListener('pointerdown', (ev) => {
        ev.stopPropagation();
        ev.preventDefault();
        // Something's armed to be placed - clicking on top of this path should place it
        // there, not select/drag the path underneath.
        if (opts.placingCursor) {
          const pt = svgPoint(svg, ev.clientX, ev.clientY);
          opts.onBackgroundClick && opts.onBackgroundClick(pt.x, pt.y);
          return;
        }
        if (path.locked) {
          if (ev.shiftKey || opts.selectModeActive) opts.onToggleLockPath && opts.onToggleLockPath(path.id);
          return;
        }
        // selectModeActive is the touch-friendly stand-in for holding Shift - it drives the
        // exact same rotate-or-toggle logic (see startRotate) as a real shift+drag.
        if (ev.shiftKey || opts.selectModeActive) startRotate(ev);
        else startMove(ev);
      });
      g.addEventListener('pointerenter', () => { if (!isDragging()) opts.onHoverPath && opts.onHoverPath(path.id); });
      g.addEventListener('pointerleave', () => { opts.onHoverEnd && opts.onHoverEnd(); });
    });

    // In-progress path preview: committed segments so far, plus vertex markers.
    if (opts.drawingPath && opts.drawingPath.points.length > 0) {
      const dp = opts.drawingPath;
      const previewColor = dp.forBed
        ? (BED_COLORS[dp.forBed.bedType] || BED_COLORS['in-ground']).fill
        : (App.GROUND_TYPE_MAP[dp.type] || App.GROUND_TYPE_MAP.other).color;
      const attr = pathPointsAttr(dp.points);
      if (dp.points.length > 1) {
        el('polyline', {
          points: attr, fill: 'none', stroke: previewColor, 'stroke-width': dp.width,
          'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'stroke-opacity': 0.6, 'pointer-events': 'none'
        }, svg);
      }
      el('polyline', {
        points: attr, fill: 'none', stroke: '#2f5d34', 'stroke-width': 1.5, 'stroke-dasharray': '6,4',
        'vector-effect': 'non-scaling-stroke', 'pointer-events': 'none'
      }, svg);
      dp.points.forEach((p, i) => {
        el('circle', {
          cx: p.x, cy: p.y, r: 4, fill: i === 0 ? '#c0392b' : '#2f5d34', 'pointer-events': 'none'
        }, svg);
      });
    }

    const labelMode = opts.labelMode || 'icon';

    // Trellis beds always render last (on top of every other bed), regardless of list order.
    const orderedBeds = [...garden.beds].sort((a, b) => (a.type === 'trellis' ? 1 : 0) - (b.type === 'trellis' ? 1 : 0));

    orderedBeds.forEach(bed => {
      const colors = BED_COLORS[bed.type] || BED_COLORS['in-ground'];
      const rotation = bed.rotation || 0;
      const g = el('g', {
        class: 'bed-group', 'data-bed-id': bed.id, cursor: lockCursor(bed.locked, 'grab'),
        transform: groupTransform(bed.x, bed.y, bed.width, bed.height, rotation)
      }, svg);
      const multiSelected = !!(opts.multiSelectedMapIds && opts.multiSelectedMapIds.has('bed:' + bed.id));
      const selected = bed.id === opts.selectedBedId || multiSelected;
      const selColor = multiSelected ? '#2563eb' : '#2f5d34';
      let rect, handles, setSize = () => {};

      if (bed.shape === 'path' && Array.isArray(bed.points) && bed.points.length >= 2) {
        // A hand-drawn bed: rendered as its actual outline (filled polygon if the loop was
        // closed, a constant-width ribbon otherwise), with no corner handles - resize isn't
        // supported for this shape, only move/rotate/lock, exactly like a ground-area path.
        const shapeTag = bed.closed ? 'polygon' : 'polyline';
        const ptsAttr = bed.points.map(p => `${Math.round(p.x)},${Math.round(p.y)}`).join(' ');
        const ribbonWidth = bed.ribbonWidth || 12;
        if (!bed.closed) {
          el('polyline', {
            points: ptsAttr, fill: 'none', stroke: '#000', 'stroke-opacity': 0,
            'stroke-width': Math.max(ribbonWidth, 24), 'stroke-linecap': 'round', 'stroke-linejoin': 'round'
          }, g);
        }
        rect = el(shapeTag, bed.closed ? {
          points: ptsAttr, fill: colors.fill, 'fill-opacity': 0.85,
          stroke: selected ? selColor : colors.stroke, 'stroke-width': selected ? 1.4 : 0.8,
          'stroke-dasharray': multiSelected ? '4,2' : 'none'
        } : {
          points: ptsAttr, fill: 'none', stroke: colors.fill, 'stroke-width': ribbonWidth,
          'stroke-linecap': 'round', 'stroke-linejoin': 'round'
        }, g);
        handles = [];
      } else {
        const shapeBody = createShapeBody(g, bed.shape, bed.width, bed.height, {
          fill: colors.fill, stroke: selected ? selColor : colors.stroke, 'stroke-width': selected ? 1.4 : 0.8,
          'stroke-dasharray': multiSelected ? '4,2' : 'none',
          'fill-opacity': 0.85
        });
        rect = shapeBody.el;
        setSize = shapeBody.setSize;
        if (bed.shape !== 'circle') rect.setAttribute('rx', 2);
        handles = bed.locked ? [] : createHandles(g, bed.width, bed.height);
      }
      if (bed.type === 'trellis' && bed.shape !== 'path') rect.setAttribute('stroke-dasharray', '3,2');

      // plant markers, drawn in the bed's LOCAL coordinate space so they move with the group (no lag)
      const bedPlantings = (garden.plantings || []).filter(p => p.bedId === bed.id);
      const plantLabelEls = []; // { el, x, y } - kept upright live during shift-drag rotation too
      bedPlantings.forEach(pl => {
        const plant = App.PLANT_MAP[pl.plantId];
        if (!plant) return;
        if (opts.isPlantingVisible && !opts.isPlantingVisible(pl)) return;
        const r = (pl.spacingOverride || plant.spacingIn) / 2;
        const mg = el('g', {}, g);
        const marker = el('circle', {
          cx: pl.x, cy: pl.y, r: r,
          fill: CATEGORY_COLORS[plant.category] || '#8fae6b', 'fill-opacity': 0.6,
          stroke: '#4a5c3c', 'stroke-width': 0.35
        }, mg);
        el('title', {}, marker).textContent = plant.name;
        // Counter-rotate the label only (never the marker's own position, which stays
        // wherever the bed's rotation puts it) so icons/names stay upright and readable
        // no matter how the bed itself is rotated.
        const labelRotate = rotation ? { transform: `rotate(${-rotation},${pl.x},${pl.y})` } : {};
        let labelEl = null;
        if (labelMode === 'icon') {
          const fontSize = Math.max(3, Math.min(r * 1.3, r * 2));
          labelEl = el('text', {
            x: pl.x, y: pl.y + fontSize * 0.35, 'font-size': fontSize, 'text-anchor': 'middle', 'pointer-events': 'none',
            style: plantHueStyle(plant),
            ...labelRotate
          }, mg);
          labelEl.textContent = plant.icon;
        } else if (r >= 4) {
          const fontSize = Math.max(2, Math.min(4, r / 2.2));
          labelEl = el('text', {
            x: pl.x, y: pl.y + fontSize / 3, 'font-size': fontSize, 'text-anchor': 'middle',
            fill: '#20291a', 'font-weight': '600', 'pointer-events': 'none',
            ...labelRotate
          }, mg);
          labelEl.textContent = plant.name;
        }
        if (labelEl) plantLabelEls.push({ el: labelEl, x: pl.x, y: pl.y });
      });

      let label = null;
      if (showLabels) {
        label = createBedLabel(g, bed.name, () => `${(bed.width / 12).toFixed(1)}ft x ${(bed.height / 12).toFixed(1)}ft`, ppiNow);
        labelRefs.push({ label });
      }
      mapMarkerRegistry['bed:' + bed.id] = {
        applyDelta: (dx, dy) => g.setAttribute('transform', groupTransform(bed.x + dx, bed.y + dy, bed.width, bed.height, rotation))
      };

      attachRectInteraction(svg, g, handles, bed, {
        placingCursor: opts.placingCursor,
        onBackgroundClick: opts.onBackgroundClick,
        selectModeActive: opts.selectModeActive,
        onSelect: () => opts.onSelectBed && opts.onSelectBed(bed.id),
        onToggleSelect: () => opts.onToggleSelectBed && opts.onToggleSelectBed(bed.id),
        isMultiSelected: multiSelected,
        onTouchSelect: () => opts.onTouchSelectMapItem && opts.onTouchSelectMapItem('bed:' + bed.id),
        onLiveUpdate: (x, y, w, h, isResize) => {
          g.setAttribute('transform', groupTransform(x, y, w, h, rotation));
          if (isResize) {
            setSize(w, h);
            repositionHandles(handles, w, h);
            if (label) label.setDims(`${(w / 12).toFixed(1)}ft x ${(h / 12).toFixed(1)}ft`);
          }
        },
        onLiveGroupMove: multiSelected ? (dx, dy) => applyGroupDelta('bed:' + bed.id, dx, dy) : null,
        onLiveRotate: (deg) => {
          g.setAttribute('transform', groupTransform(bed.x, bed.y, bed.width, bed.height, deg));
          plantLabelEls.forEach(ref => ref.el.setAttribute('transform', `rotate(${-deg},${ref.x},${ref.y})`));
        },
        onCommitMove: (x, y) => opts.onMoveBed && opts.onMoveBed(bed.id, x, y),
        onCommitResize: (w, h, x, y) => opts.onResizeBed && opts.onResizeBed(bed.id, w, h, x, y),
        onCommitRotate: (deg) => opts.onRotateBed && opts.onRotateBed(bed.id, deg),
        onToggleLock: () => opts.onToggleLockBed && opts.onToggleLockBed(bed.id)
      }, opts.snapToGrid);
      g.addEventListener('pointerenter', () => { if (!isDragging()) opts.onHoverBed && opts.onHoverBed(bed.id); });
      g.addEventListener('pointerleave', () => { opts.onHoverEnd && opts.onHoverEnd(); });
    });

    // Trees render above everything else - they're placed freely on the garden, not tied to a bed.
    (garden.trees || []).forEach(tr => {
      const treeType = App.TREE_MAP[tr.treeId];
      if (!treeType) return;
      const r = (tr.spacingOverride || treeType.spacingIn) / 2;
      const multiSelected = !!(opts.multiSelectedMapIds && opts.multiSelectedMapIds.has('tree:' + tr.id));
      const selected = tr.id === opts.selectedTreeId || multiSelected;
      const g = el('g', {
        class: 'tree-group', 'data-tree-id': tr.id, cursor: lockCursor(tr.locked, 'grab'),
        transform: `translate(${tr.x},${tr.y})`
      }, svg);
      el('circle', {
        cx: 0, cy: 0, r: r,
        fill: '#6b8f4e', 'fill-opacity': 0.55,
        stroke: selected ? (multiSelected ? '#2563eb' : '#2f5d34') : '#3f5c2a', 'stroke-width': selected ? 1.3 : 0.5,
        'stroke-dasharray': multiSelected ? '3,1.5' : 'none'
      }, g);
      el('title', {}, g).textContent = treeType.name;
      if (labelMode === 'icon') {
        const fontSize = Math.max(4, Math.min(r * 1.1, r * 1.8));
        el('text', { x: 0, y: fontSize * 0.35, 'font-size': fontSize, 'text-anchor': 'middle', 'pointer-events': 'none' }, g).textContent = treeType.icon;
      } else if (r >= 6) {
        const fontSize = Math.max(3, Math.min(6, r / 3));
        el('text', { x: 0, y: fontSize / 3, 'font-size': fontSize, 'text-anchor': 'middle', fill: '#1e2b16', 'font-weight': '600', 'pointer-events': 'none' }, g).textContent = treeType.name;
      }
      mapMarkerRegistry['tree:' + tr.id] = {
        applyDelta: (dx, dy) => g.setAttribute('transform', `translate(${tr.x + dx},${tr.y + dy})`)
      };

      g.addEventListener('pointerdown', (ev) => {
        ev.stopPropagation();
        ev.preventDefault();
        // Something's armed to be placed - clicking on top of this tree should place it
        // there, not select/drag the tree underneath.
        if (opts.placingCursor) {
          const pt = svgPoint(svg, ev.clientX, ev.clientY);
          opts.onBackgroundClick && opts.onBackgroundClick(pt.x, pt.y);
          return;
        }
        if (tr.locked) {
          if (ev.shiftKey) opts.onToggleLockTree && opts.onToggleLockTree(tr.id);
          return;
        }
        // Shift+click toggles multi-select - trees have no rotation, so shift has no other
        // meaning here the way it does for beds/ground areas/paths. selectModeActive is the
        // touch-friendly stand-in for holding Shift (toggled via a button instead of held).
        if (ev.shiftKey || opts.selectModeActive) { opts.onToggleSelectTree && opts.onToggleSelectTree(tr.id); return; }
        beginDragNoSelect();
        const startPt = svgPoint(svg, ev.clientX, ev.clientY);
        const origX = tr.x, origY = tr.y;
        let moved = false;
        const move = (mv) => {
          const p = svgPoint(svg, mv.clientX, mv.clientY);
          let nx = origX + (p.x - startPt.x), ny = origY + (p.y - startPt.y);
          if (opts.snapToGrid) { nx = Math.round(nx / GRID_MINOR_IN) * GRID_MINOR_IN; ny = Math.round(ny / GRID_MINOR_IN) * GRID_MINOR_IN; }
          nx = Math.round(nx); ny = Math.round(ny);
          g.setAttribute('transform', `translate(${nx},${ny})`);
          tr._pendingX = nx; tr._pendingY = ny;
          if (multiSelected) applyGroupDelta('tree:' + tr.id, nx - origX, ny - origY);
          if (Math.abs(nx - origX) + Math.abs(ny - origY) > 1) moved = true;
        };
        const up = () => {
          window.removeEventListener('pointermove', move);
          window.removeEventListener('pointerup', up);
          endDragNoSelect();
          if (moved) opts.onMoveTree && opts.onMoveTree(tr.id, tr._pendingX, tr._pendingY);
          else opts.onSelectTree && opts.onSelectTree(tr.id);
          delete tr._pendingX; delete tr._pendingY;
        };
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', up);
      });
      g.addEventListener('pointerenter', () => { if (!isDragging()) opts.onHoverTree && opts.onHoverTree(tr.id); });
      g.addEventListener('pointerleave', () => { opts.onHoverEnd && opts.onHoverEnd(); });
    });
  }

  function renderBedEditor(svg, bed, plantings, opts) {
    opts = opts || {};
    svg.innerHTML = '';
    let camera = opts.camera;
    if (!camera) { camera = computeBedBaseCamera(bed); opts.onCameraInit && opts.onCameraInit(camera); }
    applyViewBox(svg, camera);
    const colors = BED_COLORS[bed.type] || BED_COLORS['in-ground'];
    const rotation = bed.rotation || 0;
    const pivot = { x: bed.width / 2, y: bed.height / 2 };

    // bed.points / planting x,y always live in the bed's own unrotated local space, so a
    // screen click or drag delta (which lands in outer, unrotated camera space) has to be
    // un-rotated back around the (fixed, non-moving) pivot before it means anything here.
    function toLocalPoint(wx, wy) {
      if (!rotation) return { x: wx, y: wy };
      const rel = rotateVec(wx - pivot.x, wy - pivot.y, -rotation);
      return { x: rel.x + pivot.x, y: rel.y + pivot.y };
    }
    function toLocalDelta(dx, dy) {
      return rotation ? rotateVec(dx, dy, -rotation) : { x: dx, y: dy };
    }

    // Oversized invisible catcher for panning + background clicks, in outer (unrotated)
    // camera space - same pattern as the garden map's panCatcher.
    const panCatcher = el('rect', { x: -100000, y: -100000, width: 200000, height: 200000, fill: 'transparent' }, svg);

    // Tracks the mouse's current bed-local position (unclamped) so a paste can land under
    // the cursor instead of at a fixed offset - just a passive read, doesn't touch selection
    // or dragging state, so it's safe to fire on every move regardless of what's under it.
    if (opts.onHoverMove) {
      svg.addEventListener('pointermove', (ev) => {
        const p = svgPoint(svg, ev.clientX, ev.clientY);
        const loc = toLocalPoint(p.x, p.y);
        opts.onHoverMove(loc.x, loc.y);
      });
    }

    // Everything that should visually rotate with the bed (background, grid, boundary,
    // plantings) lives in this one group, so the editor reflects the bed's actual
    // orientation on the garden map instead of always showing it axis-aligned.
    const bedGroup = el('g', rotation ? { transform: `rotate(${rotation},${pivot.x},${pivot.y})` } : {}, svg);

    const isCircle = bed.shape === 'circle';
    const hasPath = bed.shape === 'path' && Array.isArray(bed.points) && bed.points.length >= 2;
    const isClosedPath = hasPath && bed.closed;
    const isOpenPath = hasPath && !bed.closed;
    const ribbonWidth = bed.ribbonWidth || 12;
    const ptsAttr = hasPath ? bed.points.map(p => `${Math.round(p.x)},${Math.round(p.y)}`).join(' ') : null;

    // Non-rectangular beds get their background/grid masked to the bed's real outline, so the
    // plantable area you SEE matches the shape you actually drew or picked, not its bounding
    // box. (clipPath can't do this for the open-ribbon case since clip regions ignore stroke -
    // a luminance mask, which does respect stroke, works for all three non-rect shapes.)
    let maskId = null;
    if (isCircle || isClosedPath || isOpenPath) {
      const defs = el('defs', {}, svg);
      maskId = 'bedShapeMask_' + bed.id;
      const mx = -bed.width, my = -bed.height, mw = bed.width * 3, mh = bed.height * 3;
      const mask = el('mask', { id: maskId, maskUnits: 'userSpaceOnUse', x: mx, y: my, width: mw, height: mh }, defs);
      el('rect', { x: mx, y: my, width: mw, height: mh, fill: 'black' }, mask);
      if (isCircle) {
        el('ellipse', { cx: bed.width / 2, cy: bed.height / 2, rx: bed.width / 2, ry: bed.height / 2, fill: 'white' }, mask);
      } else if (isClosedPath) {
        el('polygon', { points: ptsAttr, fill: 'white' }, mask);
      } else {
        el('polyline', {
          points: ptsAttr, fill: 'none', stroke: 'white', 'stroke-width': ribbonWidth,
          'stroke-linecap': 'round', 'stroke-linejoin': 'round'
        }, mask);
      }
    }

    // pointer-events:none on all of this purely-visual layer: it sits on top of the
    // (invisible) panCatcher below, and without opting out it would silently swallow every
    // click that lands inside the drawn bed, leaving only the empty margin around it
    // clickable - the exact inverted-feeling bug this comment is here to prevent regressing.
    const shapeGroup = el('g', Object.assign({ 'pointer-events': 'none' }, maskId ? { mask: `url(#${maskId})` } : {}), bedGroup);
    el('rect', { x: 0, y: 0, width: bed.width, height: bed.height, fill: colors.fill }, shapeGroup);
    drawGrid(svg, bed.width, bed.height, shapeGroup);

    if (isCircle) {
      el('ellipse', {
        cx: bed.width / 2, cy: bed.height / 2, rx: bed.width / 2, ry: bed.height / 2,
        fill: 'none', stroke: colors.stroke, 'stroke-width': 1.4, 'vector-effect': 'non-scaling-stroke',
        'pointer-events': 'none'
      }, bedGroup);
    } else if (isClosedPath) {
      el('polygon', {
        points: ptsAttr, fill: 'none', stroke: colors.stroke, 'stroke-width': 1.4, 'vector-effect': 'non-scaling-stroke',
        'pointer-events': 'none'
      }, bedGroup);
    } else if (!hasPath) {
      el('rect', {
        x: 0, y: 0, width: bed.width, height: bed.height, fill: 'none',
        stroke: colors.stroke, 'stroke-width': 1.4, 'vector-effect': 'non-scaling-stroke',
        'pointer-events': 'none'
      }, bedGroup);
    }
    // Open (ribbon) hand-drawn beds get no separate border, same as on the map - the masked,
    // colored ribbon area above already reads as the boundary.

    attachPanZoom(svg, camera, [panCatcher], {
      placingCursor: !!opts.placingCursor,
      selectModeActive: opts.selectModeActive,
      onCameraChange: (cam) => { opts.onCameraChange && opts.onCameraChange(cam); },
      onBackgroundClick: (wx, wy) => {
        const loc = toLocalPoint(wx, wy);
        // No shape/bounds gate: a plant can be placed outside the bed's plantable area (it
        // just renders with the same flagged outline an overlapping plant gets), so a click
        // never gets silently swallowed - it always places (or deselects) right where clicked.
        if (opts.onCanvasClick) opts.onCanvasClick(loc.x, loc.y);
      },
      onMarqueeSelect: opts.onMarqueeSelectPlantings ? (rect) => {
        // toLocalPoint un-rotates each corner around the bed's pivot - for a rotated bed the
        // result is a bounding box of the (now rotated) marquee rather than an exact rotated
        // hit-test, which is a reasonable approximation for this soft selection tool.
        const c1 = toLocalPoint(rect.x1, rect.y1), c2 = toLocalPoint(rect.x2, rect.y2);
        const lx1 = Math.min(c1.x, c2.x), lx2 = Math.max(c1.x, c2.x);
        const ly1 = Math.min(c1.y, c2.y), ly2 = Math.max(c1.y, c2.y);
        const ids = plantings.filter(pl => pl.x >= lx1 && pl.x <= lx2 && pl.y >= ly1 && pl.y <= ly2).map(pl => pl.id);
        opts.onMarqueeSelectPlantings(ids);
      } : null
    }, () => {});

    // Flags a planting (same red-dashed treatment either way) when two plants are crowded too
    // close together, OR when it sits outside the bed's actual plantable shape - which a
    // paste can now legitimately do (an unclamped paste keeps a group's relative layout intact
    // rather than collapsing everyone onto the nearest edge), so this is the visual cue that
    // it still wants dragging back in, not a rejection.
    const overlapIds = new Set();
    for (let i = 0; i < plantings.length; i++) {
      for (let j = i + 1; j < plantings.length; j++) {
        const a = plantings[i], b = plantings[j];
        const pa = App.PLANT_MAP[a.plantId], pb = App.PLANT_MAP[b.plantId];
        if (!pa || !pb) continue;
        const ra = (a.spacingOverride || pa.spacingIn) / 2, rb = (b.spacingOverride || pb.spacingIn) / 2;
        const dist = Math.hypot(a.x - b.x, a.y - b.y);
        if (dist < (ra + rb) * 0.85) { overlapIds.add(a.id); overlapIds.add(b.id); }
      }
    }
    plantings.forEach(pl => {
      if (!pointInBedShape(bed, pl.x, pl.y)) overlapIds.add(pl.id);
    });

    // Populated as each marker is built below, so a group-drag (moving every multi-selected
    // planting together) can reach any of their DOM elements regardless of scan order.
    const markerRegistry = {};

    plantings.forEach(pl => {
      const plant = App.PLANT_MAP[pl.plantId];
      if (!plant) return;
      const r = (pl.spacingOverride || plant.spacingIn) / 2;
      const selected = pl.id === opts.selectedPlantingId || (opts.multiSelectedIds && opts.multiSelectedIds.has(pl.id));
      const overlapping = overlapIds.has(pl.id);
      const g = el('g', { class: 'planting', 'data-planting-id': pl.id, cursor: 'grab' }, bedGroup);
      el('circle', {
        cx: pl.x, cy: pl.y, r: r,
        fill: CATEGORY_COLORS[plant.category] || '#8fae6b', 'fill-opacity': 0.55,
        stroke: overlapping ? '#c0392b' : (selected ? '#2f5d34' : '#4a5c3c'),
        'stroke-width': selected ? 1 : 0.5,
        'stroke-dasharray': overlapping ? '2,1.5' : 'none'
      }, g);
      const labelMode = opts.labelMode || 'icon';
      // Counter-rotate the label only (never the marker itself) around its own circle's
      // center, so icons/names stay upright and readable regardless of the bed's rotation.
      const labelTransform = (x, y) => rotation ? { transform: `rotate(${-rotation},${x},${y})` } : {};
      let t, fontSize, yOffsetRatio;
      if (labelMode === 'icon') {
        fontSize = Math.max(4, Math.min(r * 1.1, r * 1.8));
        yOffsetRatio = 0.35;
        t = el('text', { x: pl.x, y: pl.y + fontSize * yOffsetRatio, 'font-size': fontSize, 'text-anchor': 'middle', 'pointer-events': 'none', style: plantHueStyle(plant), ...labelTransform(pl.x, pl.y) }, g);
        t.textContent = plant.icon;
      } else {
        fontSize = Math.max(2.2, Math.min(4.5, r / 2));
        yOffsetRatio = 1 / 3;
        t = el('text', { x: pl.x, y: pl.y + fontSize * yOffsetRatio, 'font-size': fontSize, 'text-anchor': 'middle', fill: '#20291a', 'font-weight': '600', 'pointer-events': 'none', ...labelTransform(pl.x, pl.y) }, g);
        t.textContent = plant.name;
      }
      el('title', {}, g).textContent = plant.name;
      markerRegistry[pl.id] = { g, t, fontSize, yOffsetRatio, lastValid: { x: pl.x, y: pl.y } };

      g.addEventListener('pointerdown', (ev) => {
        ev.stopPropagation();
        ev.preventDefault();

        // Shift-click only toggles this planting's membership in the multi-selection - it
        // never starts a drag on its own. selectModeActive is the touch-friendly stand-in
        // for holding Shift, toggled via a button instead of held down.
        if (ev.shiftKey || opts.selectModeActive) {
          if (opts.onToggleSelectPlanting) opts.onToggleSelectPlanting(pl.id);
          return;
        }

        const isGroup = !!(opts.multiSelectedIds && opts.multiSelectedIds.size > 1 && opts.multiSelectedIds.has(pl.id));

        if (isGroup) {
          // Grabbing any member of an existing multi-selection drags the whole group together.
          // No shape/bounds gate: a plant already outside the bed (e.g. an unclamped paste)
          // needs to move freely with the mouse like any other, not snap back the instant a
          // drag starts - the flagged outline (see the overlap-detection pass above) is what
          // shows it's outside, not a clamp that fights the drag.
          if (opts.onTouchSelectPlanting) opts.onTouchSelectPlanting(pl.id);
          beginDragNoSelect();
          const start = svgPoint(svg, ev.clientX, ev.clientY);
          const members = plantings.filter(p => opts.multiSelectedIds.has(p.id) && markerRegistry[p.id]);
          const origins = new Map(members.map(p => [p.id, { x: p.x, y: p.y }]));
          let moved = false;
          const move = (mv) => {
            const p2 = svgPoint(svg, mv.clientX, mv.clientY);
            const worldDelta = { x: p2.x - start.x, y: p2.y - start.y };
            const localDelta = toLocalDelta(worldDelta.x, worldDelta.y);
            members.forEach(m => {
              const orig = origins.get(m.id);
              const nx = orig.x + localDelta.x, ny = orig.y + localDelta.y;
              const marker = markerRegistry[m.id];
              marker.lastValid = { x: nx, y: ny };
              marker.g.querySelector('circle').setAttribute('cx', nx);
              marker.g.querySelector('circle').setAttribute('cy', ny);
              marker.t.setAttribute('x', nx); marker.t.setAttribute('y', ny + marker.fontSize * marker.yOffsetRatio);
              if (rotation) marker.t.setAttribute('transform', `rotate(${-rotation},${nx},${ny})`);
            });
            moved = true;
          };
          const up = () => {
            window.removeEventListener('pointermove', move);
            window.removeEventListener('pointerup', up);
            endDragNoSelect();
            if (moved && opts.onMoveGroup) {
              opts.onMoveGroup(members.map(m => ({ id: m.id, x: markerRegistry[m.id].lastValid.x, y: markerRegistry[m.id].lastValid.y })));
            }
          };
          window.addEventListener('pointermove', move);
          window.addEventListener('pointerup', up);
          return;
        }

        if (opts.onSelectPlanting) opts.onSelectPlanting(pl.id);
        beginDragNoSelect();
        const start = svgPoint(svg, ev.clientX, ev.clientY);
        const origX = pl.x, origY = pl.y;
        let lastValid = { x: origX, y: origY };
        let moved = false;
        const move = (mv) => {
          const p = svgPoint(svg, mv.clientX, mv.clientY);
          const worldDelta = { x: p.x - start.x, y: p.y - start.y };
          const localDelta = toLocalDelta(worldDelta.x, worldDelta.y);
          // No shape/bounds gate here either - see the group-drag comment above, same reasoning.
          lastValid = { x: origX + localDelta.x, y: origY + localDelta.y };
          g.querySelector('circle').setAttribute('cx', lastValid.x);
          g.querySelector('circle').setAttribute('cy', lastValid.y);
          t.setAttribute('x', lastValid.x); t.setAttribute('y', lastValid.y + fontSize * yOffsetRatio);
          if (rotation) t.setAttribute('transform', `rotate(${-rotation},${lastValid.x},${lastValid.y})`);
          pl._pendingX = lastValid.x; pl._pendingY = lastValid.y;
          moved = true;
        };
        const up = () => {
          window.removeEventListener('pointermove', move);
          window.removeEventListener('pointerup', up);
          endDragNoSelect();
          if (moved) opts.onMovePlanting && opts.onMovePlanting(pl.id, pl._pendingX, pl._pendingY);
          delete pl._pendingX; delete pl._pendingY;
        };
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', up);
      });
    });
  }

  window.App = window.App || {};
  window.App.Canvas = { renderGardenMap, renderBedEditor, computeBaseCamera, computeBedBaseCamera, hueForId, pointInBedShape };
})();
