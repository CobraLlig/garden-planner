/* Builds the printable Planting Plan report (opened in a new tab, then sent to the browser's
   print dialog so the user can "Save as PDF"). Pure HTML-string generation - no PDF library
   needed, consistent with the rest of this app's zero-dependency, no-build-step design. */
(function () {
  function escapeHtml(str) {
    return String(str).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  const SeedPlan = () => window.App.SeedPlan;

  function monthYear(date) {
    return `${SeedPlan().MONTH_NAMES[date.getMonth()]} ${date.getFullYear()}`;
  }

  // Groups a chronologically-sorted list of {date, ...} rows into "Month Year" buckets,
  // preserving overall date order, for a scannable month-by-month calendar layout.
  function groupByMonth(rows) {
    const groups = [];
    let currentKey = null, currentGroup = null;
    rows.forEach(row => {
      const key = monthYear(row.date);
      if (key !== currentKey) {
        currentGroup = { label: key, rows: [] };
        groups.push(currentGroup);
        currentKey = key;
      }
      currentGroup.rows.push(row);
    });
    return groups;
  }

  function cycleTag(cycle) {
    return cycle === 'fall' ? '<span class="tag tag-fall">Fall crop</span>' : '<span class="tag tag-spring">Spring crop</span>';
  }

  function buildIndoorSection(plantEntries) {
    const rows = [];
    plantEntries.forEach(e => {
      const start = e.events.find(ev => ev.type === 'indoor-start' && ev.cycle === 'spring');
      const transplant = e.events.find(ev => ev.type === 'transplant' && ev.cycle === 'spring');
      if (start) rows.push({ date: start.date, plant: e.plant, seeds: e.seedsToStart, transplant, cycle: 'spring' });
      const fallStart = e.events.find(ev => ev.type === 'indoor-start' && ev.cycle === 'fall');
      const fallTransplant = e.events.find(ev => ev.type === 'transplant' && ev.cycle === 'fall');
      if (fallStart) rows.push({ date: fallStart.date, plant: e.plant, seeds: e.seedsToStart, transplant: fallTransplant, cycle: 'fall' });
    });
    rows.sort((a, b) => a.date - b.date);
    if (!rows.length) return '<p class="empty-note">Nothing needs to be started indoors.</p>';
    const groups = groupByMonth(rows);
    return groups.map(g => `
      <h3 class="month-heading">${g.label}</h3>
      <table>
        <thead><tr><th class="date-cell">Start Date</th><th>Plant</th><th>Seeds to Start</th><th class="date-cell">Transplant Date</th><th>Cycle</th></tr></thead>
        <tbody>
          ${g.rows.map(r => `<tr>
            <td class="date-cell">${SeedPlan().formatDate(r.date)}</td>
            <td>${escapeHtml(r.plant.name)}</td>
            <td>${r.seeds}</td>
            <td class="date-cell">${r.transplant ? SeedPlan().formatDate(r.transplant.date) : '-'}</td>
            <td>${cycleTag(r.cycle)}</td>
          </tr>`).join('')}
        </tbody>
      </table>`).join('');
  }

  function buildDirectSowSection(plantEntries) {
    const rows = [];
    plantEntries.forEach(e => {
      if (e.method !== 'direct') return;
      e.events.forEach(ev => {
        if (ev.type === 'direct-sow') rows.push({ date: ev.date, plant: e.plant, seeds: e.seedsToStart, cycle: ev.cycle });
      });
    });
    rows.sort((a, b) => a.date - b.date);
    if (!rows.length) return '<p class="empty-note">Nothing needs to be direct sown.</p>';
    const groups = groupByMonth(rows);
    return groups.map(g => `
      <h3 class="month-heading">${g.label}</h3>
      <table>
        <thead><tr><th class="date-cell">Sow Date</th><th>Plant</th><th>Seeds Needed</th><th>Cycle</th></tr></thead>
        <tbody>
          ${g.rows.map(r => `<tr>
            <td class="date-cell">${SeedPlan().formatDate(r.date)}</td>
            <td>${escapeHtml(r.plant.name)}</td>
            <td>${r.seeds}</td>
            <td>${cycleTag(r.cycle)}</td>
          </tr>`).join('')}
        </tbody>
      </table>`).join('');
  }

  function buildPerennialSection(plantEntries) {
    const perennials = plantEntries.filter(e => e.method === 'perennial').sort((a, b) => a.plant.name.localeCompare(b.plant.name));
    const bulbs = plantEntries.filter(e => e.method === 'dormant').sort((a, b) => a.plant.name.localeCompare(b.plant.name));
    let html = '';
    if (perennials.length) {
      html += `<h3 class="month-heading">Perennials &amp; Bare-Root Plants</h3>
        <table>
          <thead><tr><th>Plant</th><th class="date-cell">Plant By</th><th>Qty to Buy</th><th>Notes</th></tr></thead>
          <tbody>
            ${perennials.map(e => `<tr>
              <td>${escapeHtml(e.plant.name)}</td>
              <td class="date-cell">${SeedPlan().formatDate(e.events[0].date)} (early spring) or fall</td>
              <td>${e.plantsToBuy}</td>
              <td>Purchase as bare-root stock, crowns, divisions, or potted nursery starts - not typically seed-started at home.</td>
            </tr>`).join('')}
          </tbody>
        </table>`;
    }
    if (bulbs.length) {
      html += `<h3 class="month-heading">Fall Bulbs, Cloves &amp; Sets</h3>
        <table>
          <thead><tr><th>Plant</th><th class="date-cell">Plant By</th><th>Qty to Buy</th></tr></thead>
          <tbody>
            ${bulbs.map(e => `<tr>
              <td>${escapeHtml(e.plant.name)}</td>
              <td class="date-cell">${SeedPlan().formatDate(e.events[0].date)}</td>
              <td>${e.setsToBuy}</td>
            </tr>`).join('')}
          </tbody>
        </table>`;
    }
    return html || '<p class="empty-note">No perennials or fall bulbs in this garden.</p>';
  }

  function buildBedSection(garden, plantEntries) {
    const beds = garden.beds || [];
    if (!beds.length) return '<p class="empty-note">No beds in this garden.</p>';
    return beds.map(bed => {
      const bedEntries = plantEntries.filter(e => e.bedNames.includes(bed.name || 'Unnamed Bed'));
      if (!bedEntries.length) {
        return `<h3 class="month-heading">${escapeHtml(bed.name || 'Unnamed Bed')}</h3><p class="empty-note">Nothing planted yet.</p>`;
      }
      const rows = [];
      bedEntries.forEach(e => {
        e.events.forEach(ev => rows.push({ date: ev.date, label: ev.label, plant: e.plant, cycle: ev.cycle }));
      });
      rows.sort((a, b) => a.date - b.date);
      return `<h3 class="month-heading">${escapeHtml(bed.name || 'Unnamed Bed')}</h3>
        <table>
          <thead><tr><th class="date-cell">Date</th><th>Action</th><th>Plant</th><th>Cycle</th></tr></thead>
          <tbody>
            ${rows.map(r => `<tr>
              <td class="date-cell">${SeedPlan().formatDate(r.date)}</td>
              <td>${escapeHtml(r.label)}</td>
              <td>${escapeHtml(r.plant.name)}</td>
              <td>${cycleTag(r.cycle)}</td>
            </tr>`).join('')}
          </tbody>
        </table>`;
    }).join('');
  }

  function buildTimelineByDateSection(plantEntries) {
    const rows = [];
    plantEntries.forEach(e => {
      e.events.forEach(ev => rows.push({ date: ev.date, label: ev.label, plant: e.plant, cycle: ev.cycle, beds: e.bedNames }));
    });
    if (!rows.length) return '<p class="empty-note">Nothing planted yet.</p>';
    rows.sort((a, b) => a.date - b.date);
    const groups = groupByMonth(rows);
    return groups.map(g => `
      <h3 class="month-heading">${g.label}</h3>
      <table>
        <thead><tr><th class="date-cell">Date</th><th>Bed(s)</th><th>Action</th><th>Plant</th><th>Cycle</th></tr></thead>
        <tbody>
          ${g.rows.map(r => `<tr>
            <td class="date-cell">${SeedPlan().formatDate(r.date)}</td>
            <td>${escapeHtml(r.beds.join(', '))}</td>
            <td>${escapeHtml(r.label)}</td>
            <td>${escapeHtml(r.plant.name)}</td>
            <td>${cycleTag(r.cycle)}</td>
          </tr>`).join('')}
        </tbody>
      </table>`).join('');
  }

  function buildTimelineSection(garden, plantEntries, groupBy) {
    return groupBy === 'date' ? buildTimelineByDateSection(plantEntries) : buildBedSection(garden, plantEntries);
  }

  function shoppingItems(plantEntries) {
    return plantEntries.map(e => {
      if (e.method === 'perennial') return { name: e.plant.name, type: 'Plant / Crown', qty: e.plantsToBuy, category: e.plant.category };
      if (e.method === 'dormant') return { name: e.plant.name, type: 'Bulb / Set', qty: e.setsToBuy, category: e.plant.category };
      return { name: e.plant.name, type: 'Seed', qty: e.seedsToStart, category: e.plant.category };
    }).sort((a, b) => a.name.localeCompare(b.name));
  }

  function buildShoppingSection(items) {
    if (!items.length) return '<p class="empty-note">Nothing to buy - no plantings in this garden yet.</p>';
    return `<table>
      <thead><tr><th>Item</th><th>Type</th><th>Category</th><th>Qty Needed</th></tr></thead>
      <tbody>
        ${items.map(it => `<tr>
          <td>${escapeHtml(it.name)}</td>
          <td>${it.type}</td>
          <td>${escapeHtml(it.category)}</td>
          <td>${it.qty}</td>
        </tr>`).join('')}
      </tbody>
    </table>`;
  }

  function buildAiPrompt(garden, items) {
    const lines = items.map(it => `- ${it.name} (${it.type}) x${it.qty}`).join('\n');
    return `I'm shopping for seeds and plants for my organic home garden in Southern Maryland (USDA zone 7b), called "${garden.name || 'My Garden'}". Please search these two seed catalogs for each item below:
- https://www.johnnyseeds.com/
- https://territorialseed.com/

For each item, check BOTH sites and find the closest matching product on each (prefer an exact named-variety match where available; otherwise the closest match for that crop/plant). If a comparable match exists on both sites, compare their prices and add it to the cart on whichever site is cheaper for that item - carts can end up split across both sites, that's fine. If it's only available on one site, add it there. Do NOT complete checkout, and do NOT enter any payment, account, or personal information - just get the cart(s) ready for me to review and finish myself.

When you're done, give me a summary table with: item, which site(s) had it, the price on each (if found on both), which site you added it to and why, and a separate list of anything you couldn't find on either site so I can search for it manually.

Shopping list:
${lines}`;
  }

  function buildDoc(garden, year, timelineGroupBy) {
    const plan = window.App.SeedPlan.buildPlan(garden, year);
    const items = shoppingItems(plan.plantEntries);
    const generatedOn = new Date().toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
    const groupBy = timelineGroupBy === 'date' ? 'date' : 'bed';

    return `<!doctype html>
<html>
<head>
<meta charset="UTF-8">
<title>Planting Plan - ${escapeHtml(garden.name || 'My Garden')}</title>
<style>
  body { font-family: Georgia, 'Times New Roman', serif; color: #1b1b1b; max-width: 900px; margin: 0 auto; padding: 24px; }
  h1 { font-size: 1.6rem; margin-bottom: 2px; }
  h2 { font-size: 1.25rem; margin-top: 36px; border-bottom: 2px solid #3f5c2a; padding-bottom: 4px; page-break-after: avoid; }
  h3.month-heading { font-size: 1rem; margin: 18px 0 6px; color: #3f5c2a; page-break-after: avoid; }
  .subtitle { color: #555; margin-top: 0; font-size: 0.95rem; }
  .intro-box { background: #f3f1e6; border: 1px solid #ccc4a3; border-radius: 6px; padding: 10px 14px; margin: 14px 0; font-size: 0.9rem; }
  table { width: 100%; border-collapse: collapse; margin-bottom: 10px; font-size: 0.88rem; }
  th, td { border: 1px solid #ccc; padding: 5px 8px; text-align: left; overflow-wrap: break-word; }
  td.date-cell, th.date-cell { white-space: nowrap; width: 1%; }
  th { background: #eef1e6; }
  tr { page-break-inside: avoid; }
  .tag { display: inline-block; font-size: 0.72rem; padding: 1px 6px; border-radius: 8px; }
  .tag-spring { background: #dff0d8; color: #2f5d34; }
  .tag-fall { background: #fbe6d0; color: #8a4a10; }
  .empty-note { color: #777; font-style: italic; }
  pre.ai-prompt { white-space: pre-wrap; background: #f7f7f2; border: 1px solid #ccc; border-radius: 6px; padding: 12px; font-family: Consolas, Menlo, monospace; font-size: 0.82rem; }
  .footnote { font-size: 0.78rem; color: #666; margin-top: 6px; }
  @media print {
    body { padding: 0; }
    h2 { page-break-before: auto; }
  }
</style>
</head>
<body>
  <h1>Planting Plan &mdash; ${escapeHtml(garden.name || 'My Garden')}</h1>
  <p class="subtitle">Generated ${generatedOn}</p>
  <div class="intro-box">
    Plan year: <strong>${plan.year}</strong>. Calibrated for <strong>${escapeHtml(window.App.SeedPlan.ZONE_LABEL)}</strong>. Seed-starting and sowing dates below are estimates based on these average frost dates, not a precise almanac - always adjust for the actual forecast in a given year.
  </div>

  <h2>Part 1: Start Seeds Indoors</h2>
  ${buildIndoorSection(plan.plantEntries)}
  <p class="footnote">"Seeds to Start" includes a buffer above the number of plants you actually want, to cover germination failures and let you cull the weakest seedlings.</p>

  <h2>Part 2: Direct Sow Outdoors</h2>
  ${buildDirectSowSection(plan.plantEntries)}
  <p class="footnote">Direct-sown seed counts include a larger buffer, since outdoor germination is less reliable and some crops (carrots, radishes, etc.) are traditionally oversown and thinned.</p>

  <h2>Part 3: Perennials &amp; Fall Bulbs</h2>
  ${buildPerennialSection(plan.plantEntries)}

  <h2>Part 4: Planting Timeline (by ${groupBy === 'date' ? 'Date' : 'Bed'})</h2>
  ${buildTimelineSection(garden, plan.plantEntries, groupBy)}

  <h2>Part 5: Seed &amp; Plant Shopping List</h2>
  ${buildShoppingSection(items)}

  <h2>Part 6: AI Shopping Assistant Prompt</h2>
  <p>Copy the text below into an AI assistant that can browse the web (e.g. an agentic browser assistant) to have it search for these items on Johnny's Selected Seeds and Territorial Seed and stage a shopping cart for your review.</p>
  <pre class="ai-prompt">${escapeHtml(buildAiPrompt(garden, items))}</pre>
</body>
</html>`;
  }

  function openAndPrint(garden, year, timelineGroupBy) {
    const html = buildDoc(garden, year, timelineGroupBy);
    let win = null;
    try { win = window.open('', '_blank'); } catch (e) { win = null; }
    if (win) {
      win.document.open();
      win.document.write(html);
      win.document.close();
      win.focus();
      return;
    }
    // Pop-up blocked - fall back to downloading the report as a standalone HTML file the
    // user can open directly and print / "Save as PDF" from there.
    const blob = new Blob([html], { type: 'text/html' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `Planting Plan - ${(garden.name || 'My Garden').replace(/[^a-z0-9\-_ ]/gi, '_')}.html`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    window.alert('Pop-ups are blocked, so the planting plan was downloaded as an HTML file instead. Open it and use your browser\'s Print > Save as PDF.');
  }

  window.App = window.App || {};
  window.App.PlantingReport = { buildDoc, openAndPrint };
})();
