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

function drawChart(country) {
  const data = regionData
    .filter(d => d.country === country)
    .sort((a, b) => a.year - b.year);

  const chart = d3.select("#chart");
  chart.html("");

  const displayName = country === "USA"
    ? "United States"
    : country;

  chart.append("h3")
    .text(`${displayName} — Aerosol Optical Depth`);

  if (!data.length) {
    chart.append("p")
      .text("No satellite AOD measurements are available for this country.");
    return;
  }

  const current = data.find(d => d.year === selectedYear);

  if (current) {
    chart.append("p")
      .text(`${selectedYear} average AOD: ${current.aod.toFixed(4)}`);
  } else {
    chart.append("p")
      .text(`No AOD measurement available for ${selectedYear}.`);
  }

  const chartWidth = 700;
  const chartHeight = 300;

  const margin = {
    top: 25,
    right: 30,
    bottom: 45,
    left: 65
  };

  const chartSvg = chart.append("svg")
    .attr("viewBox", `0 0 ${chartWidth} ${chartHeight}`)
    .attr("width", "100%");

  const x = d3.scaleLinear()
    .domain([2003, 2024])
    .range([margin.left, chartWidth - margin.right]);

  const y = d3.scaleLinear()
    .domain([0, d3.max(data, d => d.aod) * 1.15 || 0.1])
    .range([chartHeight - margin.bottom, margin.top]);

  chartSvg.append("g")
    .attr("transform", `translate(0,${chartHeight - margin.bottom})`)
    .call(
      d3.axisBottom(x)
        .ticks(11)
        .tickFormat(d3.format("d"))
    );

  chartSvg.append("g")
    .attr("transform", `translate(${margin.left},0)`)
    .call(d3.axisLeft(y).ticks(6));

  chartSvg.append("path")
    .datum(data)
    .attr("fill", "none")
    .attr("stroke", "#2563eb")
    .attr("stroke-width", 2.5)
    .attr("d", d3.line()
      .x(d => x(d.year))
      .y(d => y(d.aod))
    );

  chartSvg.selectAll(".data-point")
    .data(data)
    .join("circle")
    .attr("class", "data-point")
    .attr("cx", d => x(d.year))
    .attr("cy", d => y(d.aod))
    .attr("r", d => d.year === selectedYear ? 5 : 3)
    .attr("fill", d =>
      d.year === selectedYear ? "#ef4444" : "#2563eb"
    )
    .append("title")
    .text(d => `${d.year}: ${d.aod.toFixed(4)}`);

  chartSvg.append("text")
    .attr("x", chartWidth / 2)
    .attr("y", chartHeight - 5)
    .attr("text-anchor", "middle")
    .text("Year");

  chartSvg.append("text")
    .attr("transform", "rotate(-90)")
    .attr("x", -chartHeight / 2)
    .attr("y", 18)
    .attr("text-anchor", "middle")
    .text("Average AOD");
}

Promise.all([
  d3.json("data/world.geojson"),
  d3.csv("data/aod_map.csv", d3.autoType),
  d3.csv("data/aod_regions.csv", d3.autoType),
  d3.csv("data/processed/hms_smoke_grid_2deg_annual.csv", d3.autoType)
])
.then(([world, map, regions, smoke]) => {
  dataByYear = d3.group(map, d => d.year);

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

  if (selectedCountry) {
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