// =====================================================================
// Shared helpers and data, used by both the intro globe and the overview map
// =====================================================================

// Color ranges shared by both maps: AOD runs yellow to red, annual smoke days light to dark blue
const AOD_DOMAIN = [0.05, 0.4];
const SMOKE_DAYS_MAX = 250; // about the 99th percentile of all cell-years

// Corners of the 2-degree grid cell centered on (lon, lat), run through a projection
function cellCorners(lon, lat, projection) {
  return [[lon - 1, lat - 1], [lon + 1, lat - 1], [lon + 1, lat + 1], [lon - 1, lat + 1]].map(p => projection(p));
}

// World map labels the United States "USA"
function displayNameOf(name) {
  return name === "USA" ? "United States" : name;
}

// Data files used by both maps, requested once
const worldPromise = d3.json("data/world.geojson");
const aodMapPromise = d3.csv("data/aod_map.csv", d3.autoType);
const smokeGridPromise = d3.csv("data/processed/hms_smoke_grid_2deg_annual.csv", d3.autoType);
const aodRegionsPromise = d3.csv("data/aod_regions.csv", d3.autoType);


// =====================================================================
// "Explore any country": global overview map (D3 + canvas) and the Regional Trends chart
// =====================================================================
const slider = document.querySelector("#year");
const yearValue = document.querySelector("#year-value");

const aodColor = d3.scaleSequential(d3.interpolateYlOrRd).domain(AOD_DOMAIN).clamp(true);

// Hover tooltip for countries
const tooltip = d3.select("body").append("div").attr("class", "map-tooltip").attr("hidden", true);

function showTip(event, html) {
  tooltip.html(html).attr("hidden", null);
  moveTip(event);
}

// Follow the cursor, flipping to the other side near the window edges
function moveTip(event) {
  const node = tooltip.node();
  const pad = 14;
  let left = event.clientX + pad;
  let top = event.clientY + pad;
  if (left + node.offsetWidth > window.innerWidth) left = event.clientX - node.offsetWidth - pad;
  if (top + node.offsetHeight > window.innerHeight) top = event.clientY - node.offsetHeight - pad;
  tooltip.style("left", `${left}px`).style("top", `${top}px`);
}

function hideTip() {
  tooltip.attr("hidden", true);
}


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

let selectedYear = +slider.value;
let selectedCountry = null;
let activeLayer = "aod";

let smokeByYear = new Map();

const smokeColorScale = d3.scaleSequential(t => d3.interpolateBlues(0.1 + 0.9 * t))
  .domain([0, SMOKE_DAYS_MAX])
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

    if (event.sourceEvent?.type === "mousemove") hideTip();

    // Move/scale the country outlines (SVG)
    countryLayer.attr("transform", currentTransform);

    // Redraw the AOD heat map (canvas) with the same transform
    drawHeatmap();
  });

svg.call(zoom);

// Double-click a country opens its chart instead of zooming
svg.on("dblclick.zoom", null);

// Projected grid cells are cached per layer and year, so zooming only re-paints
const cellCache = new Map();

function projectedCells(kind, year) {
  const key = `${kind}:${year}`;
  if (!cellCache.has(key)) {
    const rows = (kind === "aod" ? dataByYear : smokeByYear).get(year) || [];
    cellCache.set(key, rows
      .map(d => ({
        corners: cellCorners(d.longitude, d.latitude, projection),
        color: kind === "aod" ? aodColor(d.aod) : smokeColorScale(d.smoke_days)
      }))
      .filter(cell => cell.corners.every(point => point)));
  }
  return cellCache.get(key);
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
    for (const cell of projectedCells("aod", selectedYear)) {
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
    for (const cell of projectedCells("smoke", selectedYear)) {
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

// ---------- Hover tooltip (country details) ----------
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

function showCountryTip(event, d) {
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
          <span class="swatch" style="background:${aodColor(current.aod)}"></span>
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

  showTip(event, html);
}

function updateMap() {
  drawHeatmap();
  updateCountries();
}

function updateLegend() {
  const legend = d3.select("#map-legend");
  const ramp = (scale, [a, b]) => `linear-gradient(to right, ${d3.range(0, 1.01, 0.125).map(t => scale(a + t * (b - a))).join(",")})`;
  const aodKey = `<span>AOD ${AOD_DOMAIN[0]}</span>
    <div class="legend-color" style="background:${ramp(aodColor, AOD_DOMAIN)}"></div>
    <span>${AOD_DOMAIN[1]}+</span>`;

  if (activeLayer === "aod") {
    legend.html(aodKey);
  } else if (activeLayer === "smoke") {
    legend.html(`
      <span>0</span>
      <div class="legend-color" style="background:${ramp(smokeColorScale, [0, SMOKE_DAYS_MAX])}"></div>
      <span>${SMOKE_DAYS_MAX}+ smoke days per year</span>
    `);
  } else {
    legend.html(`${aodKey}
      <span class="smoke-outline-key"></span>
      <span>HMS smoke observed</span>
    `);
  }
}

// ---------- Regional Trends: the clicked country's AOD over time ----------
function drawCountryTrend(country) {
  const box = d3.select("#chart").html("");
  const data = regionData.filter(d => d.country === country).sort((a, b) => a.year - b.year);
  const name = displayNameOf(country);

  box.append("h3").text(`${name} — Aerosol Optical Depth`);
  if (!data.length) {
    box.append("p").text("No satellite AOD measurements are available for this country.");
    return;
  }
  const current = data.find(d => d.year === selectedYear);
  box.append("p").text(current
    ? `${selectedYear} average AOD: ${current.aod.toFixed(4)}`
    : `No AOD measurement available for ${selectedYear}.`);

  const W = 700, H = 300, m = { top: 25, right: 30, bottom: 45, left: 65 };
  const svg = box.append("svg").attr("viewBox", `0 0 ${W} ${H}`).attr("width", "100%");
  const x = d3.scaleLinear().domain([2003, 2024]).range([m.left, W - m.right]);
  const y = d3.scaleLinear().domain([0, d3.max(data, d => d.aod) * 1.15]).range([H - m.bottom, m.top]);

  svg.append("g").attr("transform", `translate(0,${H - m.bottom})`)
    .call(d3.axisBottom(x).ticks(11).tickFormat(d3.format("d")));
  svg.append("g").attr("transform", `translate(${m.left},0)`).call(d3.axisLeft(y).ticks(6));

  svg.append("path").datum(data).attr("fill", "none").attr("stroke", "#2563eb").attr("stroke-width", 2.5)
    .attr("d", d3.line().x(d => x(d.year)).y(d => y(d.aod)));
  svg.selectAll(null).data(data).join("circle").attr("class", "data-point")
    .attr("cx", d => x(d.year)).attr("cy", d => y(d.aod))
    .attr("r", d => d.year === selectedYear ? 5 : 3)
    .attr("fill", d => d.year === selectedYear ? "#ef4444" : "#2563eb")
    .append("title").text(d => `${name}, ${d.year}: ${d.aod.toFixed(3)}`);

  svg.append("text").attr("x", W / 2).attr("y", H - 5).attr("text-anchor", "middle").text("Year");
  svg.append("text").attr("transform", "rotate(-90)").attr("x", -H / 2).attr("y", 18)
    .attr("text-anchor", "middle").text("Average AOD");
}

Promise.all([
  worldPromise,
  aodMapPromise,
  aodRegionsPromise,
  smokeGridPromise
])
.then(([world, map, regions, smoke]) => {
  dataByYear = d3.group(map, d => d.year);
  regionData = regions;
  regionLookup = d3.index(regions, d => d.country, d => d.year);

  smokeByYear = d3.group(smoke, d => d.year);

  countries = countryLayer.selectAll(".country")
    .data(world.features)
    .join("path")
    .attr("class", "country")
    .attr("d", path)
    .attr("vector-effect", "non-scaling-stroke")
    .style("cursor", "pointer")
    .on("mouseenter", showCountryTip)
    .on("mousemove", moveTip)
    .on("mouseleave", hideTip)
    .on("click", function(event, d) {
      selectedCountry = d.properties.name;
      updateCountries();
      drawCountryTrend(selectedCountry);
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
  if (selectedCountry) drawCountryTrend(selectedCountry);
});


d3.selectAll(".buttons button")
  .on("click", function() {
    activeLayer = this.dataset.layer;

    d3.selectAll(".buttons button")
      .classed("active", false);

    d3.select(this)
      .classed("active", true);

    updateMap();
    updateLegend();
  });

// =====================================================================
// Intro: one scrollytelling globe for every case study
//
// The left column is a list of .intro-step elements. Each step belongs to a
// phase (data-phase = global | canada | australia | pollution | sahara) and
// sets that phase's state through data-* attributes:
//   camera:  data-zoom="world", or data-lng / data-lat / data-zoom
//   scale:   data-scale="annual" | "monthly"   (Canada and Australia)
//   time:    data-year="2023" (annual) or data-month="2019-12" (monthly)
//   options: data-layer (global), data-metric (canada, australia)
//   label:   data-label / data-label-lng / data-label-lat (optional)
//
// Every phase draws on the SAME MapLibre globe. A phase decides which layers
// are visible, which countries are outlined, which controls appear above the
// map, the legend, and the D3 chart under the map (click the chart to jump to
// a year or month).
//
// Notes on putting everything on one globe:
//  * Time: annual values are keyed by year; monthly values by a month index
//    m = (year - 2003) * 12 + (month - 1), so Jan 2003 = 0. Each phase keeps
//    its own time value and scale.
//  * Grids: AOD/HMS cells are centered on odd half-degrees (..., 144.5, 146.5),
//    the Australia fire cells on odd whole degrees (..., 143, 145). They are
//    separate layers with separate lookups.
//  * The monthly files (code/process_monthly.py) load in the background.
//  * A globe (not Web Mercator) keeps every 2-degree cell its true shape.
// =====================================================================
(async () => {
  const container = document.getElementById("intro-map");
  const steps = Array.from(document.querySelectorAll(".intro-step"));
  const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const narrow = window.matchMedia("(max-width: 900px)").matches;

  // ---------- Step activation (works even if the map fails) ----------
  let activeStep = null;
  let ready = false;

  function activate(step) {
    if (step === activeStep) return;
    activeStep = step;
    steps.forEach(s => s.classList.toggle("is-active", s === step));
    if (ready) applyStep(step);
  }

  const observer = new IntersectionObserver(entries => {
    entries.forEach(entry => { if (entry.isIntersecting) activate(entry.target); });
  }, {
    // On narrow screens the map is pinned to the top, so trigger lower down
    rootMargin: narrow ? "-72% 0px -22% 0px" : "-45% 0px -45% 0px"
  });
  steps.forEach(s => observer.observe(s));
  activate(steps[0]);

  const hasWebGL = (() => {
    try { return !!document.createElement("canvas").getContext("webgl2"); } catch { return false; }
  })();
  if (typeof maplibregl === "undefined" || !hasWebGL) {
    container.innerHTML = "<p class='intro-fallback'>The interactive globe needs WebGL 2, which this browser doesn't support. The maps further down show the same data.</p>";
    return;
  }

  // ---------- Map (created first so it loads while the data downloads) ----------
  const map = new maplibregl.Map({
    container,
    style: {
      version: 8,
      projection: { type: "globe" },
      sources: {},
      // The background layer paints the ocean on the globe's surface
      layers: [{ id: "background", type: "background", paint: { "background-color": "#dbe6ef" } }]
    },
    center: [-35, 25],
    zoom: 1,
    minZoom: 0,
    maxZoom: 6,
    dragRotate: false,
    pitchWithRotate: false,
    attributionControl: false
  });

  // Let the page scroll over the globe; zoom with the buttons instead
  map.scrollZoom.disable();
  map.touchZoomRotate.disableRotation();
  if (window.matchMedia("(pointer: coarse)").matches) map.dragPan.disable();
  map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-right");
  map.addControl(new maplibregl.AttributionControl({
    compact: true,
    customAttribution: "AOD: NASA MODIS · Smoke: NOAA HMS · Fires: MODIS active fire"
  }));
  new ResizeObserver(() => map.resize()).observe(container);
  // Start the compact attribution collapsed (it opens expanded on small maps)
  map.once("load", () =>
    container.querySelector(".maplibregl-ctrl-attrib")?.classList.remove("maplibregl-compact-show"));

  // Play / pause button that steps a time value forward one unit at a time.
  // Pressing play at the end starts over from the beginning. Returns { stop }.
  function createPlayer(button, { get, set, min, max, interval }) {
    let timer = null;
    const stop = () => {
      timer?.stop();
      timer = null;
      button.text("▶ Play");
    };
    button.on("click", () => {
      if (timer) return stop();
      if (get() >= max()) set(min());
      button.text("❚❚ Pause");
      timer = d3.interval(() => (get() >= max() ? stop() : set(get() + 1)), interval());
    });
    return { stop };
  }

  const [world, aodRows, smokeRows, regionRows] = await Promise.all([
    worldPromise, aodMapPromise, smokeGridPromise, aodRegionsPromise,
    new Promise(resolve => map.on("load", resolve))
  ]);

  // ---------- Time helpers ----------
  const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const mIndex = (year, month) => (year - 2003) * 12 + (month - 1);
  const mYear = m => 2003 + Math.floor(m / 12);
  const mLabel = m => `${MONTHS[m % 12]} ${mYear(m)}`;
  const parseMonth = s => { const [y, mo] = s.split("-").map(Number); return mIndex(y, mo); };

  // ---------- Grids ----------
  // GeoJSON square for a 2-degree cell (shared corner helper, unprojected, ring closed)
  const square = (lon, lat) => {
    const c = cellCorners(lon, lat, p => p);
    return { type: "Polygon", coordinates: [[...c, c[0]]] };
  };
  const cellId = (lon, lat) => `${lon.toFixed(1)},${lat.toFixed(1)}`;
  // AOD + HMS: cells centered on lon = -179.5 + 2k, lat = -77.5 + 2k
  const snapAod = (lng, lat) =>
    cellId(-179.5 + 2 * Math.round((lng + 179.5) / 2), -77.5 + 2 * Math.round((lat + 77.5) / 2));
  // Australia fires: cells centered on odd whole degrees
  const snapFire = (lng, lat) =>
    cellId(1 + 2 * Math.round((lng - 1) / 2), 1 + 2 * Math.round((lat - 1) / 2));

  // Every gridded dataset, keyed by name. Each holds rows grouped by time step.
  const sources = {};
  function addSource(name, rows, timeOf, props) {
    sources[name] = { byTime: d3.group(rows, timeOf), props };
  }
  addSource("aod", aodRows.filter(d => Number.isFinite(d.aod)), d => d.year, d => ({ aod: d.aod }));
  addSource("smoke", smokeRows, d => d.year, d => ({ days: d.smoke_days }));

  const fcCache = new Map();
  const lookupCache = new Map();
  const emptyFC = { type: "FeatureCollection", features: [] };

  // GeoJSON for one source at one time step (null if that source hasn't loaded yet)
  function geojson(name, t) {
    if (!sources[name]) return null;
    const id = `${name}:${t}`;
    if (!fcCache.has(id)) {
      const rows = sources[name].byTime.get(t) ?? [];
      fcCache.set(id, {
        type: "FeatureCollection",
        features: rows.map(d => ({ type: "Feature", properties: sources[name].props(d), geometry: square(d.longitude, d.latitude) }))
      });
    }
    return fcCache.get(id);
  }

  // cellId -> row for one source at one time step
  function lookup(name, t) {
    if (!sources[name]) return new Map();
    const id = `${name}:${t}`;
    if (!lookupCache.has(id)) {
      lookupCache.set(id, new Map((sources[name].byTime.get(t) ?? []).map(d => [cellId(d.longitude, d.latitude), d])));
    }
    return lookupCache.get(id);
  }

  // ---------- Annual series ----------
  const yearsAll = d3.range(2003, 2025);
  // Area-weighted: cells nearer the poles cover less of Earth's surface
  const cosLat = d => Math.cos(d.latitude * Math.PI / 180);
  const globalSeries = yearsAll.map(t => {
    const rows = sources.aod.byTime.get(t) ?? [];
    return { t, y: d3.sum(rows, d => d.aod * cosLat(d)) / d3.sum(rows, cosLat) };
  });

  // Cells whose centers lie inside a country (from the 2005 AOD grid; the bounding box skips most of the world)
  const cellsIn = (name, [lo0, lo1, la0, la1]) => {
    const feature = world.features.find(f => f.properties.name === name);
    const candidates = (sources.aod.byTime.get(2005) ?? [])
      .filter(d => d.longitude > lo0 && d.longitude < lo1 && d.latitude > la0 && d.latitude < la1);
    return candidates.filter(d => d3.geoContains(feature, [d.longitude, d.latitude])).map(d => cellId(d.longitude, d.latitude));
  };
  const canadaCells = cellsIn("Canada", [-142, -50, 40, 85]);
  const australiaCells = cellsIn("Australia", [110, 156, -45, -9]);

  // Mean AOD over a set of cells; smoke days averaged with missing cells = 0
  const meanAod = (name, t, cells) => { const l = lookup(name, t); return d3.mean(cells, id => l.get(id)?.aod); };
  const meanSmoke = (name, t, cells) => { const l = lookup(name, t); return d3.sum(cells, id => l.get(id)?.smoke_days ?? 0) / cells.length; };

  const series = {
    canadaSmoke: { annual: d3.range(2005, 2025).map(t => ({ t, y: meanSmoke("smoke", t, canadaCells) })), monthly: [] },
    canadaAod: { annual: d3.range(2005, 2025).map(t => ({ t, y: meanAod("aod", t, canadaCells) })), monthly: [] },
    ausAod: { annual: yearsAll.map(t => ({ t, y: meanAod("aod", t, australiaCells) })), monthly: [] },
    ausDetections: { annual: [], monthly: [] },
    ausFrp: { monthly: [] }
  };

  // Yearly mean of country-level AOD across a group of countries (each country weighs the same)
  const SAHARA_COUNTRIES = ["Algeria", "Chad", "Egypt", "Libya", "Mali", "Mauritania", "Morocco", "Niger", "Sudan", "Tunisia"];
  const regionSeries = countries => yearsAll.map(t => ({
    t, y: d3.mean(regionRows.filter(d => d.year === t && countries.includes(d.country)), d => d.aod)
  }));
  const indiaSeries = regionSeries(["India"]);
  const chinaSeries = regionSeries(["China"]);
  const saharaSeries = regionSeries(SAHARA_COUNTRIES);

  // ---------- Monthly data (loads in the background) ----------
  let monthlyReady = false;
  let fireCaps = { monthly: { det: 1, frp: 1 }, annual: { det: 1 } };

  Promise.all([
    d3.csv("data/processed/hms_smoke_grid_2deg_monthly.csv", d3.autoType),
    d3.csv("data/processed/aod_monthly_north_america.csv", d3.autoType),
    d3.csv("data/processed/aod_monthly_australia.csv", d3.autoType),
    d3.csv("data/processed/australia_fire_grid_2003_2025.csv", d3.autoType),
    d3.csv("data/processed/australia_fire_monthly_2003_2025.csv", d3.autoType)
  ]).then(([smokeM, aodNA, aodAU, fireGrid, fireMonthly]) => {
    const lastMonth = mIndex(2024, 12);
    const byMonth = d => mIndex(d.year, d.month);
    addSource("smoke-m", smokeM, byMonth, d => ({ days: d.smoke_days }));
    addSource("aod-na", aodNA, byMonth, d => ({ aod: d.aod }));
    addSource("aod-au", aodAU, byMonth, d => ({ aod: d.aod }));

    const fires = fireGrid.filter(d => d.MONTH_INDEX <= lastMonth);
    addSource("fire-m", fires, d => d.MONTH_INDEX, d => ({ det: d.detections, frp: d.median_frp }));
    // Annual fires: detections summed per cell per calendar year
    const fireAnnual = d3.flatRollup(fires, v => d3.sum(v, d => d.detections), d => d.YEAR, d => d.latitude, d => d.longitude)
      .map(([year, latitude, longitude, detections]) => ({ year, latitude, longitude, detections }));
    addSource("fire-a", fireAnnual, d => d.year, d => ({ det: d.detections }));

    // Color caps at the 95th percentile, fixed across time so steps are comparable
    const q95 = values => d3.quantile(values.sort(d3.ascending), 0.95);
    fireCaps = {
      monthly: { det: q95(fires.map(d => d.detections)), frp: q95(fires.map(d => d.median_frp)) },
      annual: { det: q95(fireAnnual.map(d => d.detections)) }
    };

    const months = d3.range(0, lastMonth + 1);
    const canadaMonths = months.filter(m => mYear(m) >= 2005);
    series.canadaSmoke.monthly = canadaMonths.map(t => ({ t, y: meanSmoke("smoke-m", t, canadaCells) }));
    series.canadaAod.monthly = canadaMonths.map(t => ({ t, y: meanAod("aod-na", t, canadaCells) }));
    series.ausAod.monthly = months.map(t => ({ t, y: meanAod("aod-au", t, australiaCells) }));
    const fm = fireMonthly.filter(d => d.MONTH_INDEX <= lastMonth);
    series.ausDetections.monthly = fm.map(d => ({ t: d.MONTH_INDEX, y: d.detections }));
    series.ausFrp.monthly = fm.map(d => ({ t: d.MONTH_INDEX, y: d.median_frp }));
    series.ausDetections.annual = d3.rollups(fm, v => d3.sum(v, d => d.detections), d => d.YEAR)
      .map(([t, y]) => ({ t, y }));

    monthlyReady = true;
    if (ready) render();
  }).catch(err => console.error("Monthly data failed to load:", err));

  // ---------- Color scales ----------
  const [AOD_MIN, AOD_MAX] = AOD_DOMAIN;
  const SMOKE_MAX = { annual: SMOKE_DAYS_MAX, monthly: 31 };
  const ramp = (n, f) => d3.range(0, 1.0001, 1 / n).flatMap(f);
  const aodStops = ramp(8, t => [AOD_MIN + t * (AOD_MAX - AOD_MIN), d3.interpolateYlOrRd(t)]);
  const smokeStops = max => ramp(8, t => [t * max, d3.interpolateBlues(0.1 + 0.9 * t)]);
  // Fires use a pink-purple ramp so they can't be mistaken for AOD; detections use a square-root scale
  const fireStops = (max, sqrt) => ramp(8, t => [(sqrt ? t * t : t) * max, d3.interpolatePuRd(0.15 + 0.85 * t)]);
  const gradient = s => `linear-gradient(to right, ${s.filter((_, i) => i % 2).join(",")})`;

  // ---------- Layers (bottom to top) ----------
  map.addSource("countries", { type: "geojson", data: world });
  ["aod", "smoke", "fire"].forEach(id => map.addSource(id, { type: "geojson", data: emptyFC }));

  map.addLayer({ id: "land", type: "fill", source: "countries", paint: { "fill-color": "#f4f7fa" } });
  map.addLayer({ id: "aod-fill", type: "fill", source: "aod", paint: {
    "fill-color": ["interpolate", ["linear"], ["get", "aod"], ...aodStops], "fill-opacity": 0.9, "fill-antialias": false } });
  map.addLayer({ id: "smoke-fill", type: "fill", source: "smoke", paint: {
    "fill-color": "#000", "fill-opacity": 0.9, "fill-antialias": false } });
  map.addLayer({ id: "smoke-line", type: "line", source: "smoke", paint: {
    "line-color": "#111827", "line-width": 0.7, "line-opacity": 0.75 } });
  map.addLayer({ id: "fire-fill", type: "fill", source: "fire", paint: {
    "fill-color": "#000", "fill-opacity": 0.92, "fill-antialias": false } });
  map.addLayer({ id: "borders", type: "line", source: "countries", paint: { "line-color": "#64748b", "line-width": 0.5 } });
  map.addLayer({ id: "highlight", type: "line", source: "countries", filter: ["in", ["get", "name"], ["literal", []]],
    paint: { "line-color": "#0f172a", "line-width": 2.2 } });

  // ---------- Phases ----------
  const fmt3 = d3.format(".3f");
  const fmt0 = d3.format(",.0f");
  const fmt1 = d3.format(".1f");
  const annualTime = (min, max) => ({ min, max, label: String, tickValues: null, tickFormat: d3.format("d"), speed: 900 });
  const monthlyTime = (y0, y1) => ({
    min: mIndex(y0, 1), max: mIndex(y1, 12), label: mLabel, speed: 250,
    tickValues: d3.range(y0, y1 + 1, y1 - y0 > 12 ? 2 : 1).map(y => mIndex(y, 1)),
    tickFormat: m => String(mYear(m))
  });
  const scaleOption = { key: "scale", choices: [["annual", "Annual"], ["monthly", "Monthly"]] };

  // A view says which source feeds each map layer:
  //   { aod, smoke, smokeStyle: "fill" | "line", fire, fireField: "det" | "frp" }
  const phases = {
    global: {
      title: "Global Aerosols and Observed Wildfire Smoke",
      time: () => annualTime(2003, 2024),
      options: () => [{ key: "layer", choices: [["aod", "AOD"], ["smoke", "HMS smoke"], ["combined", "Combined"]] }],
      highlight: [],
      view: s => ({
        aod: s.layer !== "smoke" ? "aod" : null,
        smoke: s.layer !== "aod" ? "smoke" : null,
        smokeStyle: s.layer === "combined" ? "line" : "fill"
      }),
      chart: () => ({ yLabel: "Mean AOD", fmt: fmt3,
        series: [{ name: "Global average (area-weighted)", color: "#167d85", values: globalSeries }] })
    },
    canada: {
      title: "Canada: Wildfire Smoke and Aerosols",
      time: s => s.scale.canada === "monthly" ? monthlyTime(2005, 2024) : annualTime(2005, 2024),
      options: () => [{ key: "metric", choices: [["smoke", "Smoke days"], ["aod", "AOD"]] }, scaleOption],
      highlight: ["Canada"],
      view: s => {
        const monthly = s.scale.canada === "monthly";
        return s.metric === "aod"
          ? { aod: monthly ? "aod-na" : "aod" }
          : { smoke: monthly ? "smoke-m" : "smoke", smokeStyle: "fill" };
      },
      chart: s => {
        const sc = s.scale.canada;
        return s.metric === "aod"
          ? { yLabel: "Mean AOD", fmt: fmt3, series: [{ name: "Canada average AOD", color: "#c2410c", values: series.canadaAod[sc] }] }
          : { yLabel: "Smoke days", fmt: fmt1, series: [{ name: `Canada average, smoke days per cell per ${sc === "monthly" ? "month" : "year"}`, color: "#2563eb", values: series.canadaSmoke[sc] }] };
      }
    },
    australia: {
      title: "Australia: Fires and Aerosols",
      time: s => s.scale.australia === "monthly" ? monthlyTime(2003, 2024) : annualTime(2003, 2024),
      options: s => [
        { key: "metric", choices: [["detections", "Detections"], ["frp", "Median FRP", s.scale.australia !== "monthly"], ["aod", "AOD"]] },
        scaleOption],
      highlight: ["Australia"],
      view: s => {
        const monthly = s.scale.australia === "monthly";
        if (s.metric === "aod") return { aod: monthly ? "aod-au" : "aod" };
        return { fire: monthly ? "fire-m" : "fire-a", fireField: s.metric === "frp" ? "frp" : "det" };
      },
      chart: s => {
        const sc = s.scale.australia;
        if (s.metric === "aod") return { yLabel: "Mean AOD", fmt: fmt3, series: [{ name: "Australia average AOD", color: "#c2410c", values: series.ausAod[sc] }] };
        if (s.metric === "frp") return { yLabel: "Median FRP (MW)", fmt: fmt1, series: [{ name: "Median fire radiative power, all Australian fires", color: "#9d174d", values: series.ausFrp.monthly }] };
        return { yLabel: "Detections", fmt: fmt0, series: [{ name: `Fire detections per ${sc === "monthly" ? "month" : "year"}, all of Australia`, color: "#be185d", values: series.ausDetections[sc] }] };
      }
    },
    pollution: {
      title: "Persistent Pollution: India and China",
      time: () => annualTime(2003, 2024),
      options: () => [],
      highlight: ["India", "China"],
      view: () => ({ aod: "aod" }),
      chart: () => ({ yLabel: "Mean AOD", fmt: fmt3, series: [
        { name: "India", color: "#2563eb", values: indiaSeries },
        { name: "China", color: "#0d9488", values: chinaSeries }] })
    },
    sahara: {
      title: "Saharan Dust",
      time: () => annualTime(2003, 2024),
      options: () => [],
      highlight: SAHARA_COUNTRIES,
      view: () => ({ aod: "aod" }),
      chart: () => ({ yLabel: "Mean AOD", fmt: fmt3, series: [
        { name: "Sahara-region countries", color: "#d97706", values: saharaSeries },
        { name: "India", color: "#2563eb", values: indiaSeries },
        { name: "China", color: "#0d9488", values: chinaSeries }] })
    }
  };

  // Shared state; each phase keeps its own time value and scale
  const state = {
    phase: null,
    t: { global: 2023, canada: 2023, australia: mIndex(2019, 12), pollution: 2011, sahara: 2015 },
    scale: { global: "annual", canada: "annual", australia: "monthly", pollution: "annual", sahara: "annual" },
    layer: "combined",
    metric: "smoke"
  };
  const phase = () => phases[state.phase];
  const now = () => state.t[state.phase];
  const isMonthly = () => state.scale[state.phase] === "monthly";
  const timeCfg = () => phase().time(state);

  // Switch a phase between annual and monthly, keeping the reader in the same year
  function setScale(scale) {
    const p = state.phase;
    if (state.scale[p] === scale) return;
    const t = state.t[p];
    state.scale[p] = scale;
    const cfg = timeCfg();
    if (scale === "monthly") {
      // Jump to that year's peak month on the current chart, or July if it isn't loaded yet
      const vals = (phase().chart(state).series[0].values ?? []).filter(v => mYear(v.t) === t && Number.isFinite(v.y));
      state.t[p] = vals.length ? d3.greatest(vals, v => v.y).t : mIndex(t, 7);
    } else {
      state.t[p] = mYear(t);
    }
    state.t[p] = Math.max(cfg.min, Math.min(cfg.max, state.t[p]));
    if (state.metric === "frp" && scale === "annual") state.metric = "detections";
  }

  // ---------- Controls above the map ----------
  const controls = d3.select("#intro-controls");
  let player = null; // rebuilt with the controls whenever the phase or scale changes

  function stopPlay() {
    player?.stop();
  }

  function buildControls() {
    const cfg = timeCfg();
    stopPlay();
    controls.html("");
    player = createPlayer(controls.append("button").attr("type", "button").attr("class", "intro-play").text("▶ Play"), {
      get: now,
      set: v => { state.t[state.phase] = v; render(); },
      min: () => timeCfg().min,
      max: () => timeCfg().max,
      interval: () => timeCfg().speed
    });

    const time = controls.append("label").attr("class", "intro-time");
    time.append("strong").attr("class", "intro-time-value");
    time.append("input").attr("type", "range").attr("min", cfg.min).attr("max", cfg.max).attr("step", 1)
      .attr("aria-label", isMonthly() ? "Month" : "Year")
      .on("input", function () { stopPlay(); state.t[state.phase] = +this.value; render(); });

    for (const group of phase().options(state)) {
      controls.append("div").attr("class", "intro-options").attr("role", "group").attr("data-key", group.key)
        .selectAll("button").data(group.choices).join("button")
        .attr("type", "button").text(d => d[1])
        .property("disabled", d => !!d[2])
        .attr("title", d => d[2] ? "Only available in the monthly view" : null)
        .on("click", (event, d) => {
          stopPlay();
          if (group.key === "scale") { setScale(d[0]); buildControls(); }
          else state[group.key] = d[0];
          render();
        });
    }
  }

  // ---------- Legend ----------
  function renderLegend(view) {
    const parts = [];
    const sc = isMonthly() ? "monthly" : "annual";
    if (view.aod) {
      parts.push(`<span>AOD ${AOD_MIN}</span><div class="bar" style="background:${gradient(aodStops)}"></div><span>${AOD_MAX}+</span>` +
        "<span class='gap'></span><span class='nodata-key'></span><span>No AOD retrieval</span>");
    }
    if (view.smoke && view.smokeStyle === "fill") {
      parts.push(`<span>0</span><div class="bar" style="background:${gradient(smokeStops(SMOKE_MAX[sc]))}"></div><span>${SMOKE_MAX[sc]}${sc === "annual" ? "+" : ""} smoke days per ${sc === "monthly" ? "month" : "year"}</span>`);
    }
    if (view.smoke && view.smokeStyle === "line") parts.push("<span class='gap'></span><span class='outline-key'></span><span>HMS smoke observed</span>");
    if (view.fire) {
      const cap = view.fireField === "frp" ? fireCaps.monthly.frp : fireCaps[sc].det;
      const what = view.fireField === "frp" ? " MW median fire power" : ` detections per cell per ${sc === "monthly" ? "month" : "year"}`;
      parts.push(`<span>0</span><div class="bar" style="background:${gradient(fireStops(cap, view.fireField !== "frp"))}"></div><span>${fmt0(cap)}+${what}</span>`);
    }
    const needsMonthly = [view.aod, view.smoke, view.fire].some(v => v && v !== "aod" && v !== "smoke");
    let note = "";
    if (needsMonthly && !monthlyReady) note = "Loading monthly data…";
    else if (view.smoke && (isMonthly() ? mYear(now()) : now()) < 2005) note = "HMS smoke records begin in 2005, so the smoke layer is empty here.";
    else if (view.smoke) note = "HMS covers North America and nearby waters only. A blank cell means no observation, not necessarily clean air.";
    else if (view.fire) note = "MODIS active-fire detections per 2° cell. FRP (fire radiative power) is the energy a fire gives off, in megawatts.";
    d3.select("#intro-legend").html(parts.join("") + (note ? `<span class="note">${note}</span>` : ""));
  }

  // ---------- D3 chart under the map (click or drag to choose the year or month) ----------
  const chartBox = d3.select("#intro-chart");

  function renderChart() {
    const spec = phase().chart(state);
    const cfg = timeCfg();
    const W = 640, H = 165, m = { top: 22, right: 16, bottom: 26, left: 52 };
    chartBox.html("");
    const svg = chartBox.append("svg").attr("viewBox", `0 0 ${W} ${H}`)
      .attr("role", "img").attr("aria-label", `${spec.yLabel} over time. Click to choose a ${isMonthly() ? "month" : "year"}.`);

    const all = spec.series.flatMap(s => s.values).filter(d => Number.isFinite(d.y));
    if (!all.length) {
      svg.append("text").attr("x", W / 2).attr("y", H / 2).attr("text-anchor", "middle").attr("class", "chart-loading").text("Loading monthly data…");
      return;
    }
    const x = d3.scaleLinear().domain([cfg.min, cfg.max]).range([m.left, W - m.right]);
    const y = d3.scaleLinear().domain([0, d3.max(all, d => d.y) * 1.12]).nice().range([H - m.bottom, m.top]);
    svg.append("g").attr("class", "axis").attr("transform", `translate(${m.left},0)`)
      .call(d3.axisLeft(y).ticks(4).tickFormat(y.domain()[1] < 5 ? d3.format(".2f") : d3.format("~s")).tickSizeOuter(0));
    svg.append("text").attr("class", "axis-label").attr("transform", "rotate(-90)")
      .attr("x", -(H - m.bottom + m.top) / 2).attr("y", 12).attr("text-anchor", "middle").text(spec.yLabel);
    const xAxis = d3.axisBottom(x).tickFormat(cfg.tickFormat).tickSizeOuter(0);
    if (cfg.tickValues) xAxis.tickValues(cfg.tickValues); else xAxis.ticks(Math.min(11, cfg.max - cfg.min));
    svg.append("g").attr("class", "axis").attr("transform", `translate(0,${H - m.bottom})`).call(xAxis);

    const t = now();
    const line = d3.line().defined(d => Number.isFinite(d.y)).x(d => x(d.t)).y(d => y(d.y));
    spec.series.forEach((s, i) => {
      svg.append("path").datum(s.values).attr("fill", "none").attr("stroke", s.color)
        .attr("stroke-width", isMonthly() ? 1.4 : 2.2).attr("d", line);
      const sel = s.values.find(v => v.t === t);
      if (sel && Number.isFinite(sel.y)) {
        svg.append("circle").attr("cx", x(t)).attr("cy", y(sel.y)).attr("r", 4.5)
          .attr("fill", s.color).attr("stroke", "white").attr("stroke-width", 1.5);
      }
      const item = svg.append("g").attr("class", "chart-legend").attr("transform", `translate(${m.left + 8 + i * 175},10)`);
      item.append("line").attr("x2", 14).attr("stroke", s.color).attr("stroke-width", 3);
      const v = sel && Number.isFinite(sel.y) ? `: ${spec.fmt(sel.y)}` : "";
      item.append("text").attr("x", 19).attr("y", 4).text(`${s.name}${v}`);
    });

    svg.append("line").attr("class", "chart-now").attr("x1", x(t)).attr("x2", x(t)).attr("y1", m.top).attr("y2", H - m.bottom);
    svg.append("text").attr("class", "chart-now-label").attr("x", x(t)).attr("y", H - m.bottom - 4)
      .attr("text-anchor", x(t) > W - 60 ? "end" : x(t) < m.left + 30 ? "start" : "middle").text(cfg.label(t));

    const pick = event => {
      const v = Math.round(x.invert(d3.pointer(event, svg.node())[0]));
      const clamped = Math.max(cfg.min, Math.min(cfg.max, v));
      if (clamped !== now()) { stopPlay(); state.t[state.phase] = clamped; render(); }
    };
    svg.append("rect").attr("class", "chart-hit").attr("x", m.left).attr("y", m.top)
      .attr("width", W - m.left - m.right).attr("height", H - m.top - m.bottom)
      .on("click", pick)
      .call(d3.drag().on("drag", pick));
  }

  // ---------- Render the current state onto the globe ----------
  function render() {
    const p = phase();
    const t = now();
    const cfg = timeCfg();
    const view = p.view(state);
    const sc = isMonthly() ? "monthly" : "annual";

    controls.select(".intro-time-value").text(cfg.label(t));
    controls.select(".intro-time input").property("value", t).attr("aria-valuetext", cfg.label(t));
    for (const group of p.options(state)) {
      controls.select(`.intro-options[data-key="${group.key}"]`).selectAll("button")
        .classed("active", d => d[0] === (group.key === "scale" ? sc : state[group.key]));
    }

    map.getSource("aod").setData((view.aod && geojson(view.aod, t)) || emptyFC);
    map.getSource("smoke").setData((view.smoke && geojson(view.smoke, t)) || emptyFC);
    map.getSource("fire").setData((view.fire && geojson(view.fire, t)) || emptyFC);
    map.setLayoutProperty("aod-fill", "visibility", view.aod ? "visible" : "none");
    map.setLayoutProperty("smoke-fill", "visibility", view.smoke && view.smokeStyle === "fill" ? "visible" : "none");
    map.setLayoutProperty("smoke-line", "visibility", view.smoke && view.smokeStyle === "line" ? "visible" : "none");
    map.setLayoutProperty("fire-fill", "visibility", view.fire ? "visible" : "none");
    if (view.smoke) {
      map.setPaintProperty("smoke-fill", "fill-color", ["interpolate", ["linear"], ["get", "days"], ...smokeStops(SMOKE_MAX[sc])]);
    }
    if (view.fire) {
      const frp = view.fireField === "frp";
      const cap = frp ? fireCaps.monthly.frp : fireCaps[sc].det;
      map.setPaintProperty("fire-fill", "fill-color", ["interpolate", ["linear"], ["get", view.fireField], ...fireStops(cap, !frp)]);
    }
    map.setFilter("highlight", ["in", ["get", "name"], ["literal", p.highlight]]);

    renderLegend(view);
    renderChart();
  }

  function setPhase(name) {
    if (state.phase === name) return;
    stopPlay();
    state.phase = name;
    d3.select("#intro-phase-title").text(phase().title);
  }

  // ---------- Step -> phase, state and camera ----------
  const WORLD_ZOOM = 1.75; // whole globe fits a ~700px-tall map
  let label = null;

  function applyStep(step) {
    const ds = step.dataset;
    stopPlay();
    setPhase(ds.phase || "global");
    if (ds.scale) state.scale[state.phase] = ds.scale;
    if (ds.year) state.t[state.phase] = +ds.year;
    if (ds.month) state.t[state.phase] = parseMonth(ds.month);
    if (ds.layer) state.layer = ds.layer;
    if (ds.metric) state.metric = ds.metric;
    buildControls();
    render();

    // Zoom levels in the HTML assume an ~800px-wide map; scale for other sizes
    const camera = ds.zoom === "world"
      ? { center: [-35, 25], zoom: Math.max(0, WORLD_ZOOM + Math.log2(Math.min(container.clientWidth, container.clientHeight) / 700)) }
      : { center: [+ds.lng, +ds.lat], zoom: Math.max(0, +ds.zoom + Math.log2(container.clientWidth / 800)) };
    if (reduceMotion) map.jumpTo(camera);
    else map.flyTo({ ...camera, duration: 1800, essential: false });

    label?.remove();
    label = null;
    if (ds.label) {
      const el = document.createElement("div");
      el.className = "intro-label";
      el.innerHTML = ds.label;
      label = new maplibregl.Marker({ element: el, anchor: "bottom", offset: [0, -4] })
        .setLngLat([+ds.labelLng, +ds.labelLat])
        .addTo(map);
    }
  }

  // ---------- Hover readout ----------
  const popup = new maplibregl.Popup({ closeButton: false, closeOnClick: false, className: "intro-popup", offset: 10 });

  map.on("mousemove", e => {
    // Points in the space around the globe would otherwise snap to its edge
    if (map.transform.isPointOnMapSurface && !map.transform.isPointOnMapSurface(e.point)) { popup.remove(); return; }
    const { lng, lat } = e.lngLat;
    const t = now();
    const view = phase().view(state);
    const per = isMonthly() ? "month" : "year";
    const country = map.queryRenderedFeatures(e.point, { layers: ["land"] })[0]?.properties.name;

    let html = `<strong>${country ? displayNameOf(country) : "Ocean"} · ${timeCfg().label(t)}</strong>`;
    if (view.aod) {
      const aod = lookup(view.aod, t).get(snapAod(lng, lat))?.aod;
      html += `<br>AOD: ${Number.isFinite(aod) ? aod.toFixed(3) : "no retrieval"}`;
    }
    if (view.smoke) {
      const s = lookup(view.smoke, t).get(snapAod(lng, lat));
      const year = isMonthly() ? mYear(t) : t;
      html += year < 2005 ? "<br>HMS records begin in 2005"
        : s ? `<br>Smoke days this ${per}: ${s.smoke_days}${s.heavy_days ? ` (${s.heavy_days} heavy)` : ""}`
        : lng > 16 || lat < -3 ? "<br>Outside HMS coverage" : "<br>No HMS smoke recorded";
    }
    if (view.fire) {
      const f = lookup(view.fire, t).get(snapFire(lng, lat));
      html += !f ? "<br>No fire detections"
        : `<br>Fire detections: ${f.detections.toLocaleString()}` + (Number.isFinite(f.median_frp) ? `<br>Median FRP: ${f.median_frp.toFixed(1)} MW` : "");
    }
    popup.setLngLat(e.lngLat).setHTML(html).addTo(map);
  });
  map.getCanvas().addEventListener("mouseleave", () => popup.remove());

  ready = true;
  applyStep(activeStep);

})().catch(err => {
  console.error("Intro globe failed to load:", err);
  const el = document.getElementById("intro-map");
  if (el) el.insertAdjacentHTML("beforeend", "<p class='intro-fallback'>Unable to load the globe. Check the browser console.</p>");
});
