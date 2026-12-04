const slider = document.querySelector("#year");
const yearValue = document.querySelector("#year-value");

const width = 900;
const height = 400;

const mapContainer = d3.select("#map")
  .style("position", "relative")
  .style("width", "100%")
  .style("aspect-ratio", `${width} / ${height}`)
  .style("overflow", "hidden");

mapContainer.selectAll("svg, canvas").remove();

// Draw the canvas at 2x (or the screen's pixel ratio) so it stays sharp when zoomed
const pixelRatio = Math.max(2, window.devicePixelRatio || 1);

const canvas = mapContainer.append("canvas")
  .attr("width", width * pixelRatio)
  .attr("height", height * pixelRatio)
  .style("position", "absolute")
  .style("inset", "0")
  .style("width", "100%")
  .style("height", "100%")
  .node();

const ctx = canvas.getContext("2d");

const svg = mapContainer.append("svg")
  .attr("viewBox", `0 0 ${width} ${height}`)
  .style("position", "absolute")
  .style("inset", "0")
  .style("width", "100%")
  .style("height", "100%");

const projection = d3.geoNaturalEarth1()
  .fitExtent([[12, 12], [width - 12, height - 12]], {
    type: "Sphere"
  });

const path = d3.geoPath().projection(projection);
const canvasPath = d3.geoPath(projection, ctx);

const colorScale = d3.scaleSequential(d3.interpolateYlOrRd)
  .domain([0.05, 0.4])
  .clamp(true);

let selectedYear = +slider.value;
let selectedCountry = null;
let activeLayer = "aod";

let smokeData = [];
let smokeByYear = new Map();

const smokeColorScale = d3.scaleSequential(d3.interpolateBlues)
  .domain([1, 40])
  .clamp(true);

let countries;
let regionData = [];
let regionLookup = new Map(); // country -> year -> row
let yearRanks = new Map();    // year -> country -> rank (1 = highest AOD)
let dataByYear = new Map();

const countryLayer = svg.append("g");

// ---------- Zoom & pan ----------
// The current zoom transform (k = scale, x/y = translation)
let currentTransform = d3.zoomIdentity;

const zoom = d3.zoom()
  .scaleExtent([1, 8])
  .translateExtent([[0, 0], [width, height]])
  .extent([[0, 0], [width, height]])
  .on("zoom", (event) => {
    currentTransform = event.transform;

    if (event.sourceEvent?.type === "mousemove") hideTooltip();

    // Move/scale the country outlines (SVG)
    countryLayer.attr("transform", currentTransform);

    // Redraw the AOD heat map (canvas) with the same transform
    drawHeatmap();
  });

svg.call(zoom);

// Double-click a country opens its chart instead of zooming
svg.on("dblclick.zoom", null);

// Projected grid cells are cached per year, so zooming only re-paints
const cellCache = new Map();

function getCells(year) {
  if (cellCache.has(year)) return cellCache.get(year);

  const yearData = dataByYear.get(year) || [];
  const cells = [];

  for (const d of yearData) {
    const lon = d.longitude;
    const lat = d.latitude;

    const corners = [
      [lon - 1, lat - 1],
      [lon + 1, lat - 1],
      [lon + 1, lat + 1],
      [lon - 1, lat + 1]
    ].map(point => projection(point));

    if (corners.some(point => !point)) continue;

    cells.push({ corners, color: colorScale(d.aod) });
  }

  cellCache.set(year, cells);
  return cells;
}

function getSmokeCells(year) {
  const yearData = smokeByYear.get(year) || [];
  const cells = [];

  for (const d of yearData) {
    const lon = d.longitude;
    const lat = d.latitude;

    const corners = [
      [lon - 1, lat - 1],
      [lon + 1, lat - 1],
      [lon + 1, lat + 1],
      [lon - 1, lat + 1]
    ].map(point => projection(point));

    if (corners.some(point => !point)) continue;

    cells.push({
      corners,
      smokeDays: d.smoke_days,
      color: smokeColorScale(d.smoke_days)
    });
  }

  return cells;
}

function zoomBy(factor) {
  svg.transition().duration(400).call(zoom.scaleBy, factor);
}

function resetZoom() {
  svg.transition().duration(600).call(zoom.transform, d3.zoomIdentity);
}

// Zoom controls overlaid on the map
const zoomControls = mapContainer.append("div")
  .attr("class", "zoom-controls");

zoomControls.append("button")
  .attr("type", "button")
  .attr("aria-label", "Zoom in")
  .text("+")
  .on("click", () => zoomBy(1.6));

zoomControls.append("button")
  .attr("type", "button")
  .attr("aria-label", "Zoom out")
  .text("−")
  .on("click", () => zoomBy(1 / 1.6));

zoomControls.append("button")
  .attr("type", "button")
  .text("Reset")
  .on("click", resetZoom);

function drawHeatmap() {
  const t = currentTransform;

  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, canvas.width, canvas.height);

  ctx.fillStyle = "#e5edf4";
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  ctx.setTransform(
    pixelRatio * t.k, 0,
    0, pixelRatio * t.k,
    pixelRatio * t.x, pixelRatio * t.y
  );

  ctx.save();

  ctx.beginPath();
  canvasPath({ type: "Sphere" });
  ctx.clip();

  ctx.fillStyle = "#f4f7fa";
  ctx.fillRect(0, 0, width, height);

  // AOD layer
  if (activeLayer === "aod" || activeLayer === "combined") {
    for (const cell of getCells(selectedYear)) {
      const c = cell.corners;

      ctx.beginPath();
      ctx.moveTo(c[0][0], c[0][1]);
      ctx.lineTo(c[1][0], c[1][1]);
      ctx.lineTo(c[2][0], c[2][1]);
      ctx.lineTo(c[3][0], c[3][1]);
      ctx.closePath();

      ctx.fillStyle = cell.color;
      ctx.fill();
    }
  }

  // HMS smoke layer
  if (activeLayer === "smoke" || activeLayer === "combined") {
    for (const cell of getSmokeCells(selectedYear)) {
      const c = cell.corners;

      ctx.beginPath();
      ctx.moveTo(c[0][0], c[0][1]);
      ctx.lineTo(c[1][0], c[1][1]);
      ctx.lineTo(c[2][0], c[2][1]);
      ctx.lineTo(c[3][0], c[3][1]);
      ctx.closePath();

      if (activeLayer === "smoke") {
        ctx.fillStyle = cell.color;
        ctx.fill();
      } else {
        // Outline smoke-observed grid cells over the AOD map
        ctx.strokeStyle = "#111827";
        ctx.lineWidth = 1.1 / t.k;
        ctx.stroke();
      }
    }
  }

  ctx.restore();
}

function updateCountries() {
  if (!countries) return;

  countries
    .attr("fill", d =>
      d.properties.name === selectedCountry
        ? "rgba(37, 99, 235, 0.25)"
        : "transparent"
    )
    .attr("stroke", d =>
      d.properties.name === selectedCountry
        ? "#1d4ed8"
        : "#64748b"
    )
    .attr("stroke-width", d =>
      d.properties.name === selectedCountry ? 2.5 : 0.5
    )
    .style("pointer-events", "all");
}

// ---------- Hover tooltip ----------
const tooltip = d3.select("body")
  .append("div")
  .attr("class", "map-tooltip")
  .attr("hidden", true);

function displayNameOf(name) {
  return name === "USA" ? "United States" : name;
}

function sourceOf(name) {
  const labels = {
    dust: "Dust",
    wildfire: "Wildfire smoke",
    pollution: "Pollution"
  };

  const match = Object.keys(aerosolRegions)
    .find(source => aerosolRegions[source].includes(name));

  return match ? labels[match] : null;
}

function getRanks(year) {
  if (!yearRanks.has(year)) {
    const rows = regionData
      .filter(d => d.year === year && d.aod != null)
      .sort((a, b) => b.aod - a.aod);

    yearRanks.set(
      year,
      { total: rows.length, ranks: new Map(rows.map((d, i) => [d.country, i + 1])) }
    );
  }

  return yearRanks.get(year);
}

function showTooltip(event, d) {
  const name = d.properties.name;
  const byYear = regionLookup.get(name);
  const current = byYear?.get(selectedYear);
  const first = byYear?.get(2003);

  let html = `<strong>${displayNameOf(name)}</strong>`;

  if (current) {
    const { total, ranks } = getRanks(selectedYear);
    const level = current.aod < 0.1 ? "Low" : current.aod < 0.25 ? "Moderate" : "High";

    html += `
      <dl>
        <dt>AOD in ${selectedYear}</dt>
        <dd>
          <span class="swatch" style="background:${colorScale(current.aod)}"></span>
          ${current.aod.toFixed(3)} (${level})
        </dd>
        <dt>Rank</dt>
        <dd>#${ranks.get(name)} of ${total} countries</dd>
    `;

    if (first && selectedYear !== 2003) {
      const change = (current.aod - first.aod) / first.aod;
      const arrow = change > 0 ? "▲" : change < 0 ? "▼" : "";
      html += `
        <dt>Since 2003</dt>
        <dd class="${change > 0 ? "up" : "down"}">
          ${arrow} ${d3.format("+.0%")(change)}
        </dd>
      `;
    }

    html += `</dl>`;
  } else {
    html += `<p>No AOD data for ${selectedYear}.</p>`;
  }

  html += `<p class="hint">Click to see the trend</p>`;

  tooltip.html(html).attr("hidden", null);
  moveTooltip(event);
}

function moveTooltip(event) {
  const node = tooltip.node();
  const pad = 14;

  let left = event.clientX + pad;
  let top = event.clientY + pad;

  // keep the tooltip on screen
  if (left + node.offsetWidth > window.innerWidth) {
    left = event.clientX - node.offsetWidth - pad;
  }
  if (top + node.offsetHeight > window.innerHeight) {
    top = event.clientY - node.offsetHeight - pad;
  }

  tooltip.style("left", `${left}px`).style("top", `${top}px`);
}

function hideTooltip() {
  tooltip.attr("hidden", true);
}

function updateMap() {
  drawHeatmap();
  updateCountries();
}

function updateLegend() {
  const legend = d3.select("#map-legend");

  if (activeLayer === "aod") {
    legend.html(`
      <span>Low AOD</span>
      <div class="legend-color"></div>
      <span>High AOD</span>
    `);
  } else if (activeLayer === "smoke") {
    legend.html(`
      <span>Fewer smoke days</span>
      <div class="legend-color smoke-legend"></div>
      <span>More smoke days</span>
    `);
  } else {
    legend.html(`
      <span>AOD: yellow–red</span>
      <span class="smoke-outline-key"></span>
      <span>HMS smoke-observed cells</span>
    `);
  }
}

// ---------- Regional Trends: one chart shared by every visualization ----------
// Any vis can show its trend here with:
//   document.dispatchEvent(new CustomEvent("trend:show", { detail: spec }))
// spec = { source, title, summary?, yLabel, series: [{ name, color, values: [{x, y}] }],
//          year?, xDomain?, marks?: [{x, label}], empty?, initial? }
// initial: true paints only the in-section ".trend-mirror" copies and leaves #chart alone.
let trendSpec = null;
let globalAodValues = [];

function countrySpec(country) {
  const data = regionData
    .filter(d => d.country === country)
    .sort((a, b) => a.year - b.year);
  const name = displayNameOf(country);
  const current = data.find(d => d.year === selectedYear);

  return {
    source: "country",
    title: `${name} — Aerosol Optical Depth`,
    empty: "No satellite AOD measurements are available for this country.",
    summary: current
      ? `${selectedYear} average AOD: ${current.aod.toFixed(4)}`
      : `No AOD measurement available for ${selectedYear}.`,
    yLabel: "Average AOD",
    year: selectedYear,
    series: [{ name, color: "#2563eb", values: data.map(d => ({ x: d.year, y: d.aod })) }]
  };
}

function drawChart(country) {
  renderTrend(countrySpec(country));
}

function renderTrend(spec) {
  trendSpec = spec;
  d3.selectAll("#chart, .trend-mirror").each(function () {
    if (spec.initial && this.id === "chart") return;
    paintTrend(d3.select(this), spec);
  });
}

document.addEventListener("trend:show", event => renderTrend(event.detail));

function paintTrend(box, spec) {
  box.html("");
  box.append("h3").text(spec.title);

  if (!spec.series.some(s => s.values.length)) {
    box.append("p").text(spec.empty ?? "No data available.");
    return;
  }
  if (spec.summary) box.append("p").text(spec.summary);

  const chartWidth = 700;
  const chartHeight = 300;
  const margin = { top: 25, right: 30, bottom: 45, left: 65 };

  const chartSvg = box.append("svg")
    .attr("viewBox", `0 0 ${chartWidth} ${chartHeight}`)
    .attr("width", "100%");

  const x = d3.scaleLinear()
    .domain(spec.xDomain ?? [2003, 2024])
    .range([margin.left, chartWidth - margin.right]);

  const y = d3.scaleLinear()
    .domain([0, d3.max(spec.series, s => d3.max(s.values, v => v.y)) * 1.15 || 0.1])
    .range([chartHeight - margin.bottom, margin.top]);

  chartSvg.append("g")
    .attr("transform", `translate(0,${chartHeight - margin.bottom})`)
    .call(d3.axisBottom(x).ticks(11).tickFormat(d3.format("d")));

  chartSvg.append("g")
    .attr("transform", `translate(${margin.left},0)`)
    .call(d3.axisLeft(y).ticks(6));

  // Annotations (e.g. a notable year)
  for (const mark of spec.marks ?? []) {
    chartSvg.append("line")
      .attr("x1", x(mark.x)).attr("x2", x(mark.x))
      .attr("y1", margin.top).attr("y2", chartHeight - margin.bottom)
      .attr("stroke", "#94a3b8").attr("stroke-dasharray", "4 3");
    chartSvg.append("text")
      .attr("x", x(mark.x) - 6).attr("y", margin.top + 10)
      .attr("text-anchor", "end").attr("font-size", 12).attr("fill", "#475569")
      .text(mark.label);
  }

  spec.series.forEach(s => {
    chartSvg.append("path")
      .datum(s.values)
      .attr("fill", "none")
      .attr("stroke", s.color)
      .attr("stroke-width", 2.5)
      .attr("d", d3.line().x(d => x(d.x)).y(d => y(d.y)));

    chartSvg.selectAll(null)
      .data(s.values)
      .join("circle")
      .attr("class", "data-point")
      .attr("cx", d => x(d.x))
      .attr("cy", d => y(d.y))
      .attr("r", d => d.x === spec.year ? 5 : 3)
      .attr("fill", d => d.x === spec.year ? "#ef4444" : s.color)
      .append("title")
      .text(d => `${s.name}, ${d.x}: ${d.y.toFixed(3)}`);
  });

  if (spec.series.length > 1) {
    const legend = chartSvg.append("g")
      .attr("class", "trend-legend")
      .attr("transform", `translate(${margin.left + 10},${margin.top - 12})`);
    spec.series.forEach((s, i) => {
      const item = legend.append("g").attr("transform", `translate(${i * 190},0)`);
      item.append("line").attr("x2", 18).attr("stroke", s.color).attr("stroke-width", 3);
      item.append("text").attr("x", 24).attr("y", 4).text(s.name);
    });
  }

  chartSvg.append("text")
    .attr("x", chartWidth / 2).attr("y", chartHeight - 5)
    .attr("text-anchor", "middle").text(spec.xLabel ?? "Year");

  chartSvg.append("text")
    .attr("transform", "rotate(-90)")
    .attr("x", -chartHeight / 2).attr("y", 18)
    .attr("text-anchor", "middle").text(spec.yLabel);
}

// ---------- Global AOD Trends ----------

function updateGlobalChart() {

  const current = globalAodValues.find(
    d => d.x === selectedYear
  );

  const spec = {
    source: "global",
    title: "Global Average Aerosol Optical Depth",
    summary: current
      ? `${selectedYear} global average AOD: ${current.y.toFixed(4)}`
      : `No global AOD data available for ${selectedYear}.`,
    yLabel: "Area-weighted average AOD",
    year: selectedYear,
    series: [{
      name: "Global average AOD",
      color: "#167d85",
      values: globalAodValues
    }]
  };

  paintTrend(d3.select("#global-chart"), spec);
}

// One shared request for the world outline (main map and both case studies use it)
const worldPromise = d3.json("data/world.geojson");

Promise.all([
  worldPromise,
  d3.csv("data/aod_map.csv", d3.autoType),
  d3.csv("data/aod_regions.csv", d3.autoType),
  d3.csv("data/processed/hms_smoke_grid_2deg_annual.csv", d3.autoType)
])
.then(([world, map, regions, smoke]) => {
  dataByYear = d3.group(map, d => d.year);

// Calculate area-weighted global AOD averages.
// Grid cells closer to the poles represent less surface area.

globalAodValues = Array.from(dataByYear, ([year, rows]) => {

  const validRows = rows.filter(d =>
    Number.isFinite(d.aod) &&
    Number.isFinite(d.latitude)
  );

  const totalWeight = d3.sum(validRows, d =>
    Math.cos(d.latitude * Math.PI / 180)
  );

  const weightedAOD = totalWeight > 0
    ? d3.sum(validRows, d =>
        d.aod * Math.cos(d.latitude * Math.PI / 180)
      ) / totalWeight
    : null;

  return {
    x: +year,
    y: weightedAOD
  };

}).filter(d => Number.isFinite(d.y))
  .sort((a, b) => a.x - b.x);

updateGlobalChart();

regionData = regions;
  regionLookup = d3.index(regions, d => d.country, d => d.year);

  smokeData = smoke;
  smokeByYear = d3.group(smokeData, d => d.year);

  countries = countryLayer.selectAll(".country")
    .data(world.features)
    .join("path")
    .attr("class", "country")
    .attr("d", path)
    .attr("vector-effect", "non-scaling-stroke")
    .style("cursor", "pointer")
    .on("mouseenter", showTooltip)
    .on("mousemove", moveTooltip)
    .on("mouseleave", hideTooltip)
    .on("click", function(event, d) {
      selectedCountry = d.properties.name;
      updateCountries();
      drawChart(selectedCountry);
    });

  updateMap();

  updateLegend();

  d3.select("#chart")
    .html("<p>Click a country to view its aerosol optical depth trend.</p>");
})
.catch(error => {
  console.error("Error loading project data:", error);

  d3.select("#chart")
    .text("Unable to load project data. Check the browser console.");
});

slider.addEventListener("input", function() {
  selectedYear = +this.value;
  yearValue.textContent = selectedYear;

  updateMap();
  updateGlobalChart();

  // only refresh the chart if it is currently showing a country
  if (selectedCountry && trendSpec?.source === "country") {
    drawChart(selectedCountry);
  }
});


d3.selectAll(".buttons button")
  .on("click", function() {
    activeLayer = this.dataset.layer;

    d3.selectAll(".buttons button")
      .classed("active", false);

    d3.select(this)
      .classed("active", true);

    updateMap();
  });

// =====================================================================
// Case study: Canadian wildfires (feeds the shared Regional Trends chart)
// Wrapped in a function so its names cannot collide with the globals above.
// =====================================================================
(async () => {
// Canadian wildfire smoke explorer (module scope; uses the page's global d3 v7).
// Feeds the shared Regional Trends chart through the "trend:show" event (see main.js).
const [world, rows] = await Promise.all([
  worldPromise,
  d3.csv("data/canada_smoke_aod_annual.csv", d3.autoType)
]);

const canada = world.features.find(f => f.properties.name === "Canada");
const W = 760, H = 640;
const projection = d3.geoConicEqualArea().parallels([50, 70]).rotate([100, 0])
  .fitExtent([[6, 6], [W - 6, H - 6]], d3.geoGraticule().extent([[-170, 24], [-45, 84]]).outline());
const path = d3.geoPath(projection);

const key = d => `${d.latitude},${d.longitude}`;
const geom = new Map();
const cellD = d => {
  const k = key(d);
  if (!geom.has(k)) {
    const c = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => projection([d.longitude + a, d.latitude + b]));
    geom.set(k, `M${c.join("L")}Z`);
  }
  return geom.get(k);
};

const years = d3.range(2003, 2025);
const byYear = d3.group(rows, d => d.year);
const canadaCells = new Set(rows.filter(d => d.year === 2005 && d3.geoContains(canada, [d.longitude, d.latitude])).map(key));

// Canada-wide yearly means. HMS lists only cells where smoke was seen, so a missing cell counts as 0 smoke days.
const canadaSeries = { smoke: [], aod: [] };
for (const yr of years) {
  const cells = (byYear.get(yr) ?? []).filter(d => canadaCells.has(key(d)));
  canadaSeries.aod.push({ x: yr, y: d3.mean(cells, d => d.aod) });
  if (yr >= 2005) canadaSeries.smoke.push({ x: yr, y: d3.sum(cells, d => d.smoke_days ?? 0) / cells.length });
}
const baseline = k => d3.mean(canadaSeries[k].filter(v => v.x <= 2022), v => v.y);
const at = (k, yr) => canadaSeries[k].find(v => v.x === yr)?.y;

const smokeCap = d3.quantile(rows.map(d => d.smoke_days).filter(v => v != null).sort(d3.ascending), 0.95);
const metrics = {
  smoke: {
    title: "Wildfire smoke days", yLabel: "Mean smoke days per 2° cell", unit: "smoke days",
    scale: d3.scaleSequentialSqrt(d3.interpolateBlues).domain([0, smokeCap]).clamp(true),
    value: d => d.smoke_days, fmt: d3.format(".1f")
  },
  aod: {
    title: "Aerosol Optical Depth", yLabel: "Mean AOD", unit: "AOD",
    scale: d3.scaleSequential(d3.interpolateYlOrRd).domain([0.05, 0.4]).clamp(true), // same scale as the world map
    value: d => d.aod, fmt: d3.format(".3f")
  }
};

let year = 2023, metric = "smoke", sel = null, timer = null;
const slider = d3.select("#cs-year");
const tooltip = d3.select("body").append("div").attr("class", "map-tooltip").attr("hidden", true);

// ----- Map -----
const svg = d3.select("#cs-map").attr("viewBox", `0 0 ${W} ${H}`);
svg.append("defs").append("clipPath").attr("id", "cs-clip").append("path")
  .attr("d", path(d3.geoGraticule().extent([[-170, 24], [-45, 84]]).outline()));
const clipped = svg.append("g").attr("clip-path", "url(#cs-clip)");
clipped.append("rect").attr("width", W).attr("height", H).attr("fill", "#e5edf4");
clipped.append("g").selectAll("path").data(world.features).join("path")
  .attr("d", path).attr("fill", "#f4f7fa").attr("stroke", "#cbd5e1").attr("stroke-width", 0.5);
const cellLayer = clipped.append("g");
clipped.append("path").datum(canada).attr("d", path).attr("fill", "none")
  .attr("stroke", "#334155").attr("stroke-width", 1.4).attr("pointer-events", "none");

function moveTip(e) {
  const n = tooltip.node(), pad = 14;
  let l = e.clientX + pad, t = e.clientY + pad;
  if (l + n.offsetWidth > innerWidth) l = e.clientX - n.offsetWidth - pad;
  if (t + n.offsetHeight > innerHeight) t = e.clientY - n.offsetHeight - pad;
  tooltip.style("left", `${l}px`).style("top", `${t}px`);
}

function drawCells() {
  const m = metrics[metric];
  cellLayer.selectAll("path")
    .data((byYear.get(year) ?? []).filter(d => m.value(d) != null), key)
    .join("path")
    .attr("d", cellD)
    .attr("fill", d => m.scale(m.value(d)))
    .attr("fill-opacity", 0.9)
    .attr("stroke", d => key(d) === sel ? "#111827" : "none")
    .attr("stroke-width", 2)
    .style("cursor", "pointer")
    .each(function (d) { if (key(d) === sel) d3.select(this).raise(); })
    .on("mouseenter", (e, d) => {
      tooltip.html(`<strong>${year}</strong><dl>
        <dt>Smoke days</dt><dd>${d.smoke_days ?? 0} (${d.light_days ?? 0} light, ${d.medium_days ?? 0} medium, ${d.heavy_days ?? 0} heavy)</dd>
        <dt>AOD</dt><dd>${d.aod.toFixed(3)}</dd></dl><p class="hint">Click to compare with Canada's average</p>`).attr("hidden", null);
      moveTip(e);
    })
    .on("mousemove", moveTip)
    .on("mouseleave", () => tooltip.attr("hidden", true))
    .on("click", (e, d) => { sel = sel === key(d) ? null : key(d); update(); });
}

function drawLegend() {
  const m = metrics[metric], max = m.scale.domain()[1];
  d3.select("#cs-legend-bar").style("background",
    `linear-gradient(to right, ${d3.range(0, 1.01, 0.1).map(t => m.scale(max * t * t)).join(",")})`);
  d3.select("#cs-legend-min").text(metric === "aod" ? "0.05" : "0");
  d3.select("#cs-legend-max").text(`${m.fmt(max)}+ ${m.unit}`);
}

// ----- Shared Regional Trends chart -----
function cellSeries() {
  return years.filter(yr => metric === "aod" || yr >= 2005).map(yr => {
    const d = (byYear.get(yr) ?? []).find(r => key(r) === sel);
    return { x: yr, y: metric === "aod" ? d?.aod : (d?.smoke_days ?? 0) };
  }).filter(v => v.y != null);
}

function emitTrend(initial = false) {
  const m = metrics[metric];
  const series = [{ name: "Canada average", color: "#2563eb", values: canadaSeries[metric] }];
  let summary = `${year}: Canada average ${m.fmt(at(metric, year))} ${m.unit}`;
  if (sel) {
    const [la, lo] = sel.split(",");
    const vals = cellSeries();
    series.push({ name: `Selected cell (${la}°, ${lo}°)`, color: "#f59e0b", values: vals });
    summary += `; selected cell ${m.fmt(vals.find(v => v.x === year)?.y ?? 0)}`;
  }
  document.dispatchEvent(new CustomEvent("trend:show", { detail: {
    source: "canada", initial, title: `Canada — ${m.title}`, yLabel: m.yLabel, summary, series,
    year, marks: [{ x: 2023, label: "2023 fires" }]
  } }));
}

// ----- Stats, state -----
function drawStats() {
  const card = k => {
    const m = metrics[k], v = at(k, year), r = v / baseline(k);
    return `<div class="bs-stat"><div class="bs-stat-value">${m.fmt(v)}</div>
      <div class="bs-stat-sub">${m.unit}, Canada average<br>${r.toFixed(1)}× the ${k === "smoke" ? "2005" : "2003"}–2022 average</div></div>`;
  };
  d3.select("#cs-stats").html(card("smoke") + card("aod"));
}

function update() {
  slider.property("value", year);
  d3.select("#cs-year-label").text(year);
  drawCells(); drawStats(); emitTrend();
}

function stop() { timer?.stop(); timer = null; d3.select("#cs-play").text("▶ Play"); }
d3.select("#cs-play").on("click", () => {
  if (timer) return stop();
  if (year >= 2024) year = 2005;
  d3.select("#cs-play").text("❚❚ Pause");
  update();
  timer = d3.interval(() => { if (year >= 2024) return stop(); year++; update(); }, 800);
});
slider.on("input", function () { stop(); year = +this.value; update(); });
d3.selectAll("#cs-explorer .cs-toggle button").on("click", function () {
  metric = this.dataset.metric;
  d3.selectAll("#cs-explorer .cs-toggle button").classed("active", false);
  d3.select(this).classed("active", true);
  drawLegend(); update();
});

const prior = canadaSeries.smoke.filter(v => v.x <= 2022), rec = d3.greatest(prior, v => v.y), v23 = at("smoke", 2023);
d3.select("#cs-takeaway").text(
  `In 2023 the average Canadian grid cell saw ${v23.toFixed(0)} smoke days: ${(v23 / baseline("smoke")).toFixed(1)}× the 2005–2022 average ` +
  `and ${(v23 / rec.y).toFixed(1)}× the previous record year (${rec.x}).`);

drawLegend(); drawCells(); drawStats(); emitTrend(true);

})().catch(err => console.error("Canada explorer failed to load:", err));


// =====================================================================
// Case study: Australian Black Summer
// Wrapped in a function so its names cannot collide with the globals above.
// =====================================================================
(async () => {
// Australian Black Summer explorer.
const [world, grid, monthly] = await Promise.all([
  worldPromise,
  d3.csv("data/processed/australia_fire_grid_2019_2020.csv", d3.autoType),
  d3.csv("data/processed/australia_fire_monthly_2019_2020.csv", d3.autoType)
]);

const W = 720, H = 680;
const projection = d3.geoMercator().fitExtent([[8, 8], [W - 8, H - 8]],
  { type: "MultiPoint", coordinates: [[111, -45], [155, -8]] });
const path = d3.geoPath(projection);

const byMonth = d3.group(grid, d => d.MONTH_INDEX);
const seasonTotal = d3.sum(monthly, d => d.detections);
const peak = d3.greatest(monthly, d => d.detections);
const cap = f => d3.quantile(grid.map(f).sort(d3.ascending), 0.95);

// Scales are fixed across all months so months can be compared.
const modes = {
  detections: {
    scale: d3.scaleSequentialSqrt(d3.interpolateYlOrRd).domain([0, cap(d => d.detections)]).clamp(true),
    value: d => d.detections, fmt: d3.format(","), unit: "detections per cell"
  },
  frp: {
    scale: d3.scaleSequential(d3.interpolateYlOrRd).domain([0, cap(d => d.median_frp)]).clamp(true),
    value: d => d.median_frp, fmt: v => `${v.toFixed(0)} MW`, unit: "median FRP per cell"
  }
};

let month = 0, mode = "detections", timer = null;

const slider = d3.select("#bs-month");
const tooltip = d3.select("body").append("div").attr("class", "map-tooltip").attr("hidden", true);

// ----- Map -----
const svg = d3.select("#bs-map").attr("viewBox", `0 0 ${W} ${H}`);
svg.append("rect").attr("width", W).attr("height", H).attr("fill", "#e5edf4");
svg.append("g").selectAll("path").data(world.features).join("path")
  .attr("d", path).attr("fill", "#f4f7fa").attr("stroke", "#cbd5e1").attr("stroke-width", 0.5);
const cellLayer = svg.append("g");
svg.append("g").selectAll("path")
  .data(world.features.filter(d => d.properties.name === "Australia")).join("path")
  .attr("d", path).attr("fill", "none").attr("stroke", "#475569").attr("stroke-width", 1)
  .attr("pointer-events", "none");

function moveTip(event) {
  const n = tooltip.node(), pad = 14;
  let left = event.clientX + pad, top = event.clientY + pad;
  if (left + n.offsetWidth > innerWidth) left = event.clientX - n.offsetWidth - pad;
  if (top + n.offsetHeight > innerHeight) top = event.clientY - n.offsetHeight - pad;
  tooltip.style("left", `${left}px`).style("top", `${top}px`);
}

function drawCells() {
  const m = modes[mode];
  cellLayer.selectAll("rect")
    .data(byMonth.get(month) ?? [], d => `${d.latitude},${d.longitude}`)
    .join("rect")
    .attr("x", d => projection([d.longitude - 1, d.latitude + 1])[0])
    .attr("y", d => projection([d.longitude - 1, d.latitude + 1])[1])
    .attr("width", d => projection([d.longitude + 1, 0])[0] - projection([d.longitude - 1, 0])[0])
    .attr("height", d => projection([0, d.latitude - 1])[1] - projection([0, d.latitude + 1])[1])
    .attr("fill", d => m.scale(m.value(d)))
    .attr("fill-opacity", 0.88)
    .on("mouseenter", (event, d) => {
      tooltip.html(`<strong>${d.MONTH_LABEL}</strong><dl>
        <dt>Detections</dt><dd>${d.detections.toLocaleString()}</dd>
        <dt>Median FRP</dt><dd>${d.median_frp.toFixed(1)} MW</dd></dl>`).attr("hidden", null);
      moveTip(event);
    })
    .on("mousemove", moveTip)
    .on("mouseleave", () => tooltip.attr("hidden", true));
}

function drawLegend() {
  const m = modes[mode], max = m.scale.domain()[1];
  const stops = d3.range(0, 1.01, 0.1).map(t => m.scale(max * t * t)).join(",");
  d3.select("#bs-legend-bar").style("background", `linear-gradient(to right, ${stops})`);
  d3.select("#bs-legend-min").text("0");
  d3.select("#bs-legend-max").text(`${m.fmt(Math.round(max))}+ ${m.unit}`);
}

// ----- Monthly bar chart -----
const cw = 440, ch = 280, mg = { top: 30, right: 10, bottom: 50, left: 52 };
const chart = d3.select("#bs-chart").attr("viewBox", `0 0 ${cw} ${ch}`);
const x = d3.scaleBand().domain(monthly.map(d => d.MONTH_INDEX)).range([mg.left, cw - mg.right]).padding(0.15);
const y = d3.scaleLinear().domain([0, peak.detections]).nice().range([ch - mg.bottom, mg.top]);

chart.append("g").attr("transform", `translate(0,${ch - mg.bottom})`)
  .call(d3.axisBottom(x).tickFormat(i => monthly[i].MONTH_LABEL.slice(0, 3)).tickSizeOuter(0));
chart.append("g").attr("transform", `translate(${mg.left},0)`).call(d3.axisLeft(y).ticks(5, "~s"));
chart.append("text").attr("transform", "rotate(-90)").attr("x", -ch / 2).attr("y", 14)
  .attr("text-anchor", "middle").attr("font-size", 11).text("Fire detections per month");
for (const yr of [2019, 2020]) {
  const idx = monthly.filter(d => d.YEAR === yr).map(d => x(d.MONTH_INDEX));
  chart.append("text").attr("x", (d3.min(idx) + d3.max(idx) + x.bandwidth()) / 2).attr("y", ch - 12)
    .attr("text-anchor", "middle").attr("font-size", 11).attr("fill", "#475569").text(yr);
}
const bars = chart.selectAll(".bs-bar").data(monthly).join("rect")
  .attr("class", "bs-bar").attr("x", d => x(d.MONTH_INDEX)).attr("width", x.bandwidth())
  .attr("y", d => y(d.detections)).attr("height", d => y(0) - y(d.detections))
  .style("cursor", "pointer")
  .on("click", (e, d) => { stop(); setMonth(d.MONTH_INDEX); });
bars.append("title").text(d => `${d.MONTH_LABEL}: ${d.detections.toLocaleString()} detections`);
chart.append("text").attr("x", x(peak.MONTH_INDEX) + x.bandwidth() / 2).attr("y", y(peak.detections) - 8)
  .attr("text-anchor", "middle").attr("font-size", 11).attr("font-weight", 600)
  .text(`Peak: ${peak.detections.toLocaleString()}`);

// ----- State updates -----
function render() {
  const d = monthly[month];
  slider.property("value", month).attr("aria-valuetext", d.MONTH_LABEL);
  d3.select("#bs-month-label").text(d.MONTH_LABEL);
  d3.select("#bs-stats").html(`
    <div class="bs-stat"><div class="bs-stat-value">${d.detections.toLocaleString()}</div>
      <div class="bs-stat-sub">detections (${d3.format(".0%")(d.detections / seasonTotal)} of the season)</div></div>
    <div class="bs-stat"><div class="bs-stat-value">${d.median_frp.toFixed(1)} MW</div>
      <div class="bs-stat-sub">median fire radiative power</div></div>`);
  bars.attr("fill", b => b.MONTH_INDEX === month ? "#ef4444" : "#2563eb");
  drawCells();
}
function setMonth(i) { month = i; render(); }

function stop() {
  if (timer) { timer.stop(); timer = null; }
  d3.select("#bs-play").text("▶ Play");
}
d3.select("#bs-play").on("click", () => {
  if (timer) return stop();
  if (month >= monthly.length - 1) setMonth(0);
  d3.select("#bs-play").text("❚❚ Pause");
  timer = d3.interval(() => {
    if (month >= monthly.length - 1) return stop();
    setMonth(month + 1);
  }, 900);
});
slider.on("input", function () { stop(); setMonth(+this.value); });
d3.selectAll(".bs-toggle button").on("click", function () {
  mode = this.dataset.mode;
  d3.selectAll(".bs-toggle button").classed("active", false);
  d3.select(this).classed("active", true);
  drawLegend(); drawCells();
});

// Takeaway is computed from the data so it can't drift from the charts.
const feb = monthly.find(d => d.MONTH_LABEL.startsWith("Feb"));
d3.select("#bs-takeaway").text(
  `${peak.MONTH_LABEL} alone holds ${d3.format(".0%")(peak.detections / seasonTotal)} of the season's ` +
  `${seasonTotal.toLocaleString()} detections. By ${feb.MONTH_LABEL}, monthly detections are ` +
  `${d3.format(".0%")(feb.detections / peak.detections)} of that peak.`);

drawLegend();
render();

})().catch(err => console.error("Black Summer explorer failed to load:", err));


// =====================================================================
// Case study: Sahara Dust and Dense Aerosol Patterns
// =====================================================================

(async () => {
    const [world, mapData, regionData] = await Promise.all([
        worldPromise,
        d3.csv("data/aod_map.csv", d3.autoType),
        d3.csv("data/aod_regions.csv", d3.autoType)
    ]);
    // ----- Map dimensions and projection -----
    const W = 900;
    const H = 480;

    const bounds = {
        west: -20,
        east: 45,
        south: 5,
        north: 38
    };

    const region = {
        type: "Polygon",
        coordinates: [[
            [bounds.west, bounds.south],
            [bounds.east, bounds.south],
            [bounds.east, bounds.north],
            [bounds.west, bounds.north],
            [bounds.west, bounds.south]
        ]]
    };

    
    const projection = d3.geoMercator()
    .fitExtent(
        [[20, 20], [W - 20, H - 20]],
        region
    );

    // Zoom in while keeping the map centered.
    const zoom = 5;
    const translate = projection.translate();

    projection
        .scale(projection.scale() * zoom)
        .translate([
            W / 2 + (translate[0] - W / 2) * zoom - 150,
            H / 2 + (translate[1] - H /2 ) * zoom 
        ]);

    const path = d3.geoPath(projection);


    // ----- Map SVG -----
    const map = d3.select("#sahara-map")
        .attr("viewBox", `0 0 ${W} ${H}`);
    map.append("defs")
        .append("clipPath")
        .attr("id", "sahara-clip")
        .append("rect")
        .attr("width", W)
        .attr("height", H);
    const mapLayer = map.append("g")
        .attr("clip-path", "url(#sahara-clip)");

    // Background
    mapLayer.append("rect")
        .attr("width", W)
        .attr("height", H)
        .attr("fill", "#e5edf4");

    // Countries: background
    mapLayer.append("g")
        .selectAll("path")
        .data(world.features)
        .join("path")
        .attr("d", path)
        .attr("fill", "#f4f7fa")
        .attr("stroke", "none");

    // AOD grid cells

    const cellLayer = mapLayer.append("g");

    // Country outlines: draw ABOVE the aerosol data

    const countryOutlineLayer = mapLayer.append("g")
        .selectAll("path")
        .data(world.features)
        .join("path")
        .attr("d", path)
        .attr("fill", "none")
        .attr("stroke", "#64748b")
        .attr("stroke-width", 1)
        .attr("vector-effect", "non-scaling-stroke")
        .style("pointer-events", "none");
    const colorScale = d3.scaleSequential(
        d3.interpolateYlOrRd
    )
        .domain([0.05, 0.4])
        .clamp(true);

    const years = d3.range(2003, 2025);
    const mapByYear = d3.group(
      mapData,
      d => d.year
    );

    // ----- Comparison regions -----
    const regions = {
        "Sahara region": [
            "Algeria",
            "Chad",
            "Egypt",
            "Libya",
            "Mali",
            "Mauritania",
            "Morocco",
            "Niger",
            "Sudan",
            "Tunisia"
        ],

        "India": [
            "India"
        ],

        "China": [
            "China"
        ]
    };

    const regionColors = {
        "Sahara region": "#d97706",
        "India": "#2563eb",
        "China": "#0d9488"
    };

    // Calculate annual averages from country-level AOD data.
    // Each country contributes equally to its regional average.

    const comparisonData = [];
    for (const year of years) {
        for (const [regionName, countries] of Object.entries(regions)) {

            const values = regionData.filter(d =>
                d.year === year &&
                countries.includes(d.country) &&
                d.aod != null
            );

            comparisonData.push({
                year,
                region: regionName,
                aod: d3.mean(values, d => d.aod)
            });

        }

    }

    const comparisonByRegion = d3.group(
        comparisonData,
        d => d.region
    );

    // ----- Chart dimensions -----
    const chartWidth = 760;
    const chartHeight = 340
    const margin = {
        top: 35,
        right: 35,
        bottom: 50,
        left: 65
    };

    const chart = d3.select("#sahara-chart")
        .append("svg")
        .attr("viewBox", `0 0 ${chartWidth} ${chartHeight}`)
        .attr("width", "100%");
    // ----- Chart hover tooltip -----
    const chartTooltip = d3.select("body")
    .append("div")
    .attr("class", "map-tooltip")
    .style("position", "fixed")
    .style("display", "none");
    const x = d3.scaleLinear()
        .domain([2003, 2024])
        .range([margin.left, chartWidth - margin.right]);
    const maxAOD = d3.max(comparisonData, d => d.aod) || 0.5;
    const y = d3.scaleLinear()
        .domain([0, maxAOD * 1.1])
        .nice()
        .range([chartHeight - margin.bottom, margin.top]);
    chart.append("g")
        .attr("transform", `translate(0,${chartHeight - margin.bottom})`)
        .call(
            d3.axisBottom(x)
                .ticks(11)
                .tickFormat(d3.format("d"))
        );
    chart.append("g")
        .attr("transform", `translate(${margin.left},0)`)
        .call(d3.axisLeft(y));

    // Axis labels
    chart.append("text")
        .attr("x", chartWidth / 2)
        .attr("y", chartHeight - 8)
        .attr("text-anchor", "middle")
        .text("Year");

    chart.append("text")
        .attr("transform", "rotate(-90)")
        .attr("x", -chartHeight / 2)
        .attr("y", 17)
        .attr("text-anchor", "middle")
        .text("Average AOD");

    // ----- Draw comparison lines -----
    const line = d3.line()
        .defined(d => d.aod != null)
        .x(d => x(d.year))
        .y(d => y(d.aod));

    for (const [name, values] of comparisonByRegion) {

        chart.append("path")
            .datum(values)
            .attr("class", "sahara-line")
            .attr("fill", "none")
            .attr("stroke", regionColors[name])
            .attr("stroke-width", 3)
            .attr("d", line);

        chart.selectAll(`.point-${name.replaceAll(" ", "-")}`)
            .data(values.filter(d => d.aod != null))
            .join("circle")
            .attr("class", `sahara-point point-${name.replaceAll(" ", "-")}`)
            .attr("cx", d => x(d.year))
            .attr("cy", d => y(d.aod))
            .attr("r", 3)
            .attr("fill", regionColors[name])
            .style("cursor", "pointer")
            .on("mouseenter", function(event, d) {

                chartTooltip
                    .style("display", "block")
                    .html(`
                        <strong>${name}</strong>
                        <dl>
                            <dt>Year</dt>
                            <dd>${d.year}</dd>
                            <dt>Average AOD</dt>
                            <dd>${d.aod.toFixed(3)}</dd>
                        </dl>
                    `);

                d3.select(this)
                    .attr("r", 6);

            })
            .on("mousemove", function(event) {

                chartTooltip
                    .style("left", `${event.clientX + 12}px`)
                    .style("top", `${event.clientY + 12}px`);

            })
            .on("mouseleave", function() {

                chartTooltip.style("display", "none");

                d3.select(this)
                    .attr("r", 3);

            });

    }
    // Chart legend
    const legend = chart.append("g")
        .attr("class", "sahara-chart-legend")
        .attr("transform", `translate(${margin.left},15)`);
    Object.entries(regionColors).forEach(([name, color], i) => {
        const item = legend.append("g")
            .attr("transform", `translate(${i * 190},0)`);
        item.append("line")
            .attr("x2", 20)
            .attr("stroke", color)
            .attr("stroke-width", 3);
        item.append("text")
            .attr("x", 27)
            .attr("y", 4)
            .text(name);
    });

    // ----- Selected year indicator -----
    const yearLine = chart.append("line")
        .attr("y1", margin.top + 25)
        .attr("y2", chartHeight - margin.bottom - 25)
        .attr("stroke", "#dc2626")
        .attr("stroke-width", 2)
        .attr("stroke-dasharray", "4 3");

    const yearCircle = chart.append("circle")
        .attr("r", 6)
        .attr("fill", "#dc2626")
        .attr("stroke", "white")
        .attr("stroke-width", 2);

    const yearLabel = chart.append("text")
        .attr("y", margin.top + 15)
        .attr("text-anchor", "middle")
        .attr("font-size", 13)
        .attr("font-weight", "bold")
        .attr("fill", "#dc2626");

          // ----- Drag selected year indicator -----

    const dragYear = d3.drag()
        .on("start", function() {
            stop();
        })
        .on("drag", function(event) {

            const position = d3.pointer(event, chart.node());
            const year = Math.round(x.invert(position[0]));

            setYear(Math.max(2003, Math.min(2024, year)));

        });

    yearLine
        .style("cursor", "ew-resize")
        .style("pointer-events", "stroke")
        .call(dragYear);

    yearCircle
        .style("cursor", "ew-resize")
        .call(dragYear);

    yearLabel
        .style("cursor", "ew-resize")
        .call(dragYear);

    // ----- Chart interaction -----
    const chartOverlay = chart.append("rect")
        .attr("x", margin.left)
        .attr("y", margin.top)
        .attr("width", chartWidth - margin.left - margin.right)
        .attr("height", chartHeight - margin.top - margin.bottom)
        .attr("fill", "transparent")
        .style("cursor", "crosshair")
        .on("click", function(event) {

            const position = d3.pointer(event, this);
            const selected = Math.round(x.invert(position[0]));
            setYear(Math.max(2003, Math.min(2024, selected)));

        });

        chartOverlay.lower();

    // ----- Controls -----

    let selectedYear = 2003;
    let timer = null;

    const slider = d3.select("#sahara-year");
    const playButton = d3.select("#sahara-play");


    const mapTooltip = d3.select("body")
    .append("div")
    .attr("class", "map-tooltip")
    .style("position", "fixed")
    .style("display", "none")
    .style("pointer-events", "none");

    
    // Draw the map for the selected year

    
    function drawMap() {

      const rows = mapByYear.get(selectedYear) || [];

      const cells = rows.map(d => {

          const corners = [
              [d.longitude - 1, d.latitude - 1],
              [d.longitude + 1, d.latitude - 1],
              [d.longitude + 1, d.latitude + 1],
              [d.longitude - 1, d.latitude + 1]
          ].map(point => projection(point));

          return {
              corners,
              aod: d.aod
          };

      }).filter(d =>
          d.corners.every(point =>
              point &&
              Number.isFinite(point[0]) &&
              Number.isFinite(point[1])
          ) &&
          Number.isFinite(d.aod)
      );

      cellLayer.selectAll("path")
          .data(cells)
          .join("path")
          .attr("d", d => `M${d.corners.join("L")}Z`)
          .attr("fill", d => colorScale(d.aod))
          .attr("stroke", "none")
          .style("pointer-events", "all")
          .on("mouseenter", function(event, d) {

            mapTooltip
                .style("display", "block")
                .html(`
                  <strong>AOD</strong>
                  <p><strong>${d.aod.toFixed(3)}</strong></p>
              `);
        
        })
          .on("mousemove", function(event) {

              mapTooltip
                  .style("left", `${event.clientX + 12}px`)
                  .style("top", `${event.clientY + 12}px`);

          })
          .on("mouseleave", function() {

              mapTooltip.style("display", "none");

          });
    }


    // Update the chart's selected year indicator

    function updateChartYear() {

        yearLine
            .attr("x1", x(selectedYear))
            .attr("x2", x(selectedYear));

        yearLabel
            .attr("x", x(selectedYear))
            .text(selectedYear);

        const sahara = comparisonByRegion
            .get("Sahara region")
            .find(d => d.year === selectedYear);

        if (sahara && sahara.aod != null) {

            yearCircle
                .attr("cx", x(selectedYear))
                .attr("cy", y(sahara.aod))
                .attr("display", null);

        } else {

            yearCircle.attr("display", "none");

        }

    }

    // Update map, slider, and chart together

    function setYear(year) {

        selectedYear = year;

        slider.property("value", selectedYear);

        d3.select("#sahara-year-label")
            .text(selectedYear);

        drawMap();
        updateChartYear();

    }

    // ----- Play and pause -----

    function stop() {

        if (timer) {
            timer.stop();
            timer = null;
        }

        playButton.text("▶ Play");

    }

    playButton.on("click", () => {

        if (timer) {
            stop();
            return;
        }

        if (selectedYear >= 2024) {
            setYear(2003);
        }

        playButton.text("❚❚ Pause");

        timer = d3.interval(() => {

            if (selectedYear >= 2024) {
                stop();
                return;
            }

            setYear(selectedYear + 1);

        }, 900);

    });

    slider.on("input", function() {

        stop();
        setYear(+this.value);

    });

    // ----- Initial display -----

    setYear(2003);

})().catch(error => {

    console.error("Sahara explorer failed to load:", error);

    d3.select("#sahara-map")
        .append("text")
        .attr("x", 20)
        .attr("y", 30)
        .text("Unable to load Sahara data. Check the browser console.");

});
