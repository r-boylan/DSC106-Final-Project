// Australian Black Summer explorer.
const [world, grid, monthly] = await Promise.all([
  d3.json("data/world.geojson"),
  d3.csv("data/australia_fire_grid_2019_2020.csv", d3.autoType),
  d3.csv("data/australia_fire_monthly_2019_2020.csv", d3.autoType)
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
