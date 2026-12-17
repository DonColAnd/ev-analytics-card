const DEFINITIONS = {
  vehicle: {
    tag: "ev-vehicle-overview", title: "Vehicle Overview", description: "Battery, range, and odometer",
    fields: { soc: "Battery level", range: "Estimated range", odometer: "Odometer" },
  },
  trip: {
    tag: "ev-trip-analytics", title: "Trip Analytics", description: "Distance, energy, efficiency, and estimated energy cost",
    fields: { distance: "Distance", energy: "Energy used", consumption: "Consumption", duration: "Duration", trip_history: "Trip log sensor (optional)" },
  },
  energy: {
    tag: "ev-energy-statistics", title: "Energy Statistics", description: "Driving energy by day, week, or month",
    fields: { driving_energy_total: "Driving energy total", period_energy: "Current period energy (optional)", trip_history: "Trip log sensor (optional)" },
  },
};
const entityPattern = /^(sensor|input_number)\.[a-z0-9_]+$/;
const energyFactors = { Wh: 0.001, kWh: 1, MWh: 1000 };
const distanceFactors = { m: 0.001, km: 1, mi: 1.609344 };
const AUTO = {
  vehicle: { soc: "soc", range: "range", odometer: "odometer" },
  trip: { distance: "trip_distance", energy: "trip_energy", duration: "trip_duration", trip_history: "trip_history" },
  energy: { driving_energy_total: "driving_energy", trip_history: "trip_history" },
};
export function autoEntities(hass, kind) {
  const sources = new Map();
  for (const [id, state] of Object.entries(hass?.states ?? {})) {
    const group = state.attributes?.ev_analytics_vehicle;
    const key = state.attributes?.ev_analytics_key;
    if (!group || !key || !entityPattern.test(id)) continue;
    if (!sources.has(group)) sources.set(group, new Map());
    sources.get(group).set(key, id);
  }
  if (sources.size !== 1) return {};
  const ids = sources.values().next().value;
  return Object.fromEntries(Object.entries(AUTO[kind]).filter(([,key]) => ids.has(key)).map(([field,key]) => [field, ids.get(key)]));
}
const limits = { day: 14, week: 56, month: 365 };

export function numberOf(value) {
  if (typeof value !== "string" && typeof value !== "number") return null;
  if (typeof value === "string" && !value.trim()) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function read(hass, entity) {
  const state = entity && hass?.states?.[entity];
  const value = numberOf(state?.state);
  const unit = typeof state?.attributes?.unit_of_measurement === "string"
    ? state.attributes.unit_of_measurement.trim() : "";
  return { value: value !== null && value >= 0 ? value : null, unit };
}

function normalized({ value, unit }, factors) {
  const result = Object.hasOwn(factors, unit) && value !== null ? value * factors[unit] : null;
  return Number.isFinite(result) ? result : null;
}

export function readTrip(config, hass) {
  const result = {};
  for (const key of ["distance", "energy", "duration", "consumption"]) result[key] = read(hass, config[key]);
  const km = normalized(result.distance, distanceFactors);
  const kWh = normalized(result.energy, energyFactors);
  if (result.consumption.value === null && km !== null && km > 0 && kWh !== null) {
    const value = (kWh / km) * 100;
    if (Number.isFinite(value)) result.consumption = { value, unit: "kWh/100 km", estimated: true };
  }
  const estimate = kWh !== null && typeof config.price_per_kwh === "number" && config.price_per_kwh >= 0
    ? kWh * config.price_per_kwh : null;
  result.cost = { value: Number.isFinite(estimate) ? estimate : null, unit: config.currency ?? "EUR" };
  return result;
}

export function validateConfig(config, kind) {
  if (!config || typeof config !== "object") throw new Error("Missing card configuration");
  const next = { ...config };
  for (const field of Object.keys(DEFINITIONS[kind].fields)) {
    if (next[field] !== undefined && next[field] !== "" && (typeof next[field] !== "string" || !entityPattern.test(next[field]))) {
      throw new Error(field + " must be a sensor or input_number entity ID");
    }
  }
  if (kind === "vehicle" && next.image && (typeof next.image !== "string" || !/^\/local\/[^\s\\]+$/.test(next.image))) {
    throw new Error("Use a local image URL, such as /local/byd.webp");
  }
  if (kind === "trip") {
    if (next.price_per_kwh !== undefined &&
        (typeof next.price_per_kwh !== "number" || !Number.isFinite(next.price_per_kwh) || next.price_per_kwh < 0)) {
      throw new Error("price_per_kwh must be a non-negative number");
    }
    if (next.currency === "") delete next.currency;
    if (next.currency !== undefined && (typeof next.currency !== "string" || !/^[A-Z]{3}$/.test(next.currency))) {
      throw new Error("currency must be a three-letter uppercase code such as EUR");
    }
  }
  if (kind === "energy") {
    next.period ??= "day";
    if (!Object.hasOwn(limits, next.period)) throw new Error("period must be day, week, or month");
    next.days_to_show ??= limits[next.period];
    if (!Number.isInteger(next.days_to_show) || next.days_to_show < 1 || next.days_to_show > 730) {
      throw new Error("days_to_show must be an integer between 1 and 730");
    }
  }
  return next;
}

export function statisticsConfig(config) {
  return {
    type: "statistics-graph", chart_type: "bar", stat_types: ["change"],
    entities: [{ entity: config.driving_energy_total }], period: config.period,
    days_to_show: config.days_to_show, hide_legend: true,
  };
}

const RANGE_BASIS = {
  learned_temperature: "Your driving history at similar temperatures",
  learned: "Your driving history",
  since_charge: "Consumption since the last recognised charge",
  starting_value: "Configured starting value (not learned yet)",
};
const TRIP_BANDS = [[5, 15], [15, 30], [30, 60], [60, 120], [120, 240]];

export function readTripHistory(hass, entity) {
  const values = hass?.states?.[entity]?.attributes?.trips;
  if (!Array.isArray(values)) return [];
  return values.slice(-40).map(trip => {
    const end = numberOf(trip?.end), km = numberOf(trip?.km);
    const minutes = numberOf(trip?.min), kwh = numberOf(trip?.kwh), temp = numberOf(trip?.temp_c);
    if (end === null || end <= 0 || !Number.isFinite(new Date(end * 1000).getTime()) || km === null || km <= 0) return null;
    return {
      end, km,
      min: minutes !== null && minutes >= 0 ? minutes : null,
      kwh: kwh !== null && kwh > 0 ? kwh : null,
      temp: temp !== null && temp >= -60 && temp <= 65 ? temp : null,
    };
  }).filter(Boolean).sort((a,b) => b.end - a.end);
}

export function compareTemperatures(trips) {
  return TRIP_BANDS.flatMap(([low, high]) => {
    const group = trips.filter(t => t.km >= low && t.km < high && t.kwh > 0 && t.temp !== null);
    const cold = group.filter(t => t.temp <= 5);
    const warm = group.filter(t => t.temp >= 15);
    if (cold.length < 3 || warm.length < 3) return [];
    function consumption(values) {
      return 100 * values.reduce((n,t) => n + t.kwh, 0) / values.reduce((n,t) => n + t.km, 0);
    }
    return [{ low, high, cold: consumption(cold), warm: consumption(warm), coldCount: cold.length, warmCount: warm.length }];
  });
}

function dateText(value, lang, timeZone) {
  if (value === null || value === undefined) return null;
  const stamp = new Date(typeof value === "number" ? value * 1000 : value);
  if (!Number.isFinite(stamp.getTime())) return null;
  try { return new Intl.DateTimeFormat(lang, { dateStyle:"short", timeStyle:"short", timeZone }).format(stamp); }
  catch { return new Intl.DateTimeFormat("en", { dateStyle:"short", timeStyle:"short" }).format(stamp); }
}


const css = [
  ":host{display:block;color:var(--primary-text-color,#202124)}",
  "ha-card{overflow:hidden;background:var(--ha-card-background,var(--card-background-color,#fff))}",
  ".body{padding:18px;display:grid;gap:14px}",
  ".eyebrow{font-size:.72rem;letter-spacing:.13em;text-transform:uppercase;color:var(--secondary-text-color,#5f6368)}",
  "h2{font-size:1.35rem;margin:4px 0 0;line-height:1.2;font-weight:650}",
  ".metrics{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(126px,100%),1fr));gap:10px}",
  ".metric{border:1px solid var(--divider-color,#d7d9de);border-radius:12px;padding:12px;min-width:0}",
  ".label,.hint{color:var(--secondary-text-color,#5f6368);font-size:.85rem;line-height:1.4}",
  ".value{font-size:1.25rem;font-weight:650;line-height:1.45;overflow-wrap:anywhere;font-variant-numeric:tabular-nums}",
  "img{display:block;width:100%;height:auto;max-height:180px;object-fit:contain}",
  "progress{width:100%;height:9px;accent-color:var(--primary-color,#007b75)}",
  ".graph:empty{display:none}", ".graph>*{display:block}",
  "details{border:1px solid var(--divider-color,#d7d9de);border-radius:12px;padding:10px 12px;min-width:0}",
  "summary{cursor:pointer;font-weight:600;line-height:1.55}",
  "details[open] summary{margin-bottom:8px}",
  "details p{margin:8px 0 0}",
  "dl{display:grid;grid-template-columns: minmax(0,1.3fr) minmax(0,1fr);gap:7px 12px;margin:0;font-size:.88rem}",
  "dt{color:var(--secondary-text-color,#5f6368)}dd{margin:0;overflow-wrap:anywhere}",
  ".table-wrap{overflow:auto;max-width:100%}table{border-collapse:collapse;width:100%;font-size:.84rem;text-align:start}",
  "th,td{text-align:start;border-bottom:1px solid var(--divider-color,#d7d9de);padding:6px;vertical-align:top}",
  "th{font-weight:600}",

].join("\n");

function elem(tag, text, className) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

class AnalyticsCard extends HTMLElement {
  constructor() {
    super();
    const root = this.attachShadow({ mode: "open" });
    this.body = elem("div", undefined, "body");
    const shell = elem("ha-card");
    this.header = elem("header");
    this.image = elem("img");
    this.image.alt = "";
    this.image.hidden = true;
    this.list = elem("div", undefined, "metrics");
    this.meter = elem("progress");
    this.meter.max = 100;
    this.meter.setAttribute("aria-label", "Battery level");
    this.meter.hidden = true;
    this.hint = elem("div", undefined, "hint");
    this.graphSlot = elem("div", undefined, "graph");
    this.details = elem("details");
    this.details.hidden = true;
    this.detailTitle = elem("summary");
    this.detailContent = elem("div");
    this.details.append(this.detailTitle,this.detailContent);
    this.body.append(this.header, this.image, this.list, this.meter, this.graphSlot, this.hint, this.details);
    shell.append(this.body);
    root.append(elem("style", css + "\n[hidden]{display:none!important}"), shell);
  }

  static getStubConfig() { return {}; }

  static getConfigForm() {
    const kind = this.kind;
    const def = DEFINITIONS[kind];
    const schema = [{ name: "name", selector: { text: {} } }];
    for (const name of Object.keys(def.fields)) {
      schema.push({ name, selector: { entity: { filter: [{ domain: ["sensor", "input_number"] }] } } });
    }
    if (kind === "vehicle") schema.push({ name: "image", selector: { text: {} } });
    if (kind === "trip") schema.push(
      { name: "price_per_kwh", selector: { number: { min: 0, step: 0.001, mode: "box" } } },
      { name: "currency", selector: { text: {} } },
    );
    if (kind === "energy") schema.push(
      { name: "period", selector: { select: { options: ["day", "week", "month"], mode: "dropdown" } } },
      { name: "days_to_show", selector: { number: { min: 1, max: 730, step: 1, mode: "box" } } },
    );
    const extra = { name: "Title", image: "Vehicle image (/local/…)", price_per_kwh: "Price per kWh (estimate)",
      currency: "Currency code (default EUR)", period: "Chart period", days_to_show: "History window (days)" };
    return { schema, computeLabel: ({ name }) => def.fields[name] ?? extra[name] ?? name };
  }

  setConfig(config) {
    this.config = validateConfig(config, this.constructor.kind);
    const def = DEFINITIONS[this.constructor.kind];
    this.header.replaceChildren(elem("div", "EV Analytics", "eyebrow"), elem("h2", this.config.name || def.title));
    if (this.config.image) this.image.src = this.config.image;
    else this.image.removeAttribute("src");
    this.image.hidden = !this.config.image;
    this.graph = undefined;
    this.graphSlot.replaceChildren();
    this.graphState = "";
    this.graphToken = {};
    this.graphKey = undefined;
    this.syncGraph();
    this.update();
  }

  set hass(value) {
    this._hass = value;
    this.syncGraph();
    if (this.graph) this.graph.hass = value;
    this.update();
  }

  getCardSize() { return this.constructor.kind === "energy" ? 5 : 3; }

  resolved() {
    const c = this.config;
    const kind = this.constructor.kind;
    if (!c || Object.keys(DEFINITIONS[kind].fields).some(key => key !== "trip_history" && c[key])) return c;
    return { ...c, ...autoEntities(this._hass, kind), ...(c.trip_history ? { trip_history:c.trip_history } : {}) };
  }

  syncGraph() {
    if (this.constructor.kind !== "energy") return;
    const c = this.resolved();
    const key = c?.driving_energy_total;
    if (key === this.graphKey) return;
    this.graphKey = key;
    this.graph = undefined;
    this.graphState = "";
    this.graphSlot.replaceChildren();
    this.graphToken = {};
    if (key) this.mountGraph(this.graphToken, c);
  }

  async mountGraph(token, config) {
    this.graphState = "loading";
    this.update();
    try {
      if (typeof window.loadCardHelpers !== "function") throw new Error("Helpers unavailable");
      const helpers = await window.loadCardHelpers();
      if (token !== this.graphToken) return;
      const graph = helpers.createCardElement(statisticsConfig(config));
      if (this._hass) graph.hass = this._hass;
      this.graphSlot.replaceChildren(graph);
      this.graph = graph;
      this.graphState = "ready";
    } catch {
      if (token !== this.graphToken) return;
      this.graphState = "error";
    }
    this.update();
  }

  update() {
    const c = this.resolved();
    if (!c) return;
    const hass = this._hass;
    const kind = this.constructor.kind;
    const metrics = [];
    let message = "";
    const add = (label, metric) => metrics.push([label, metric]);
    if (kind === "vehicle") {
      const soc = read(hass, c.soc);
      if (soc.unit && soc.unit !== "%" || soc.value !== null && soc.value > 100) soc.value = null;
      soc.unit = "%";
      if (c.soc) add("Battery", soc);
      if (c.range) add("Estimated range", read(hass, c.range));
      if (c.odometer) add("Odometer", read(hass, c.odometer));
      this.meter.hidden = soc.value === null;
      if (soc.value !== null) this.meter.value = soc.value;
    } else if (kind === "trip") {
      const trip = readTrip(c, hass);
      if (c.distance) add("Distance", trip.distance);
      if (c.energy) add(hass?.states?.[c.energy]?.attributes?.estimate_method ? "Estimated driving energy" : "Energy used", trip.energy);
      if (c.consumption || c.distance && c.energy) add(trip.consumption.estimated ? "Calculated consumption" : "Consumption", trip.consumption);
      if (c.duration) add("Duration", trip.duration);
      if (c.price_per_kwh !== undefined) add("Estimated energy cost", trip.cost);
    } else {
      if (c.period_energy) add("Period energy", read(hass, c.period_energy));
      if (!c.driving_energy_total) message = "Select a cumulative driving-energy sensor to show the chart.";
      else if (this.graphState === "error") message = "Could not load the chart. Check Home Assistant and the selected sensor.";
      else if (this.graphState === "loading") message = "Loading energy chart…";
      else {
        const sensor = hass?.states?.[c.driving_energy_total];
        if (!sensor || sensor.state === "unavailable" || sensor.state === "unknown") message = "Current energy reading unavailable. Recorded history may still be visible.";
        else if (!["total", "total_increasing"].includes(sensor.attributes?.state_class)) {
          message = "The chart needs a cumulative driving-energy sensor with state class total or total_increasing.";
        }
      }
    }
    if (!message && !metrics.length && kind !== "energy") message = "Set up EV Analytics for one vehicle or choose sensors in the card editor.";
    const lang = hass?.locale?.language || hass?.language;
    let format;
    try { format = new Intl.NumberFormat(lang, { maximumFractionDigits: 2 }); }
    catch { format = new Intl.NumberFormat("en", { maximumFractionDigits: 2 }); }
    const tz = hass?.config?.time_zone;
    const rangeAttrs = kind === "vehicle" && c.range ? hass?.states?.[c.range]?.attributes : null;
    const trips = c.trip_history ? readTripHistory(hass,c.trip_history) : [];
    const comparison = kind === "energy" ? compareTemperatures(trips) : [];
    const key = JSON.stringify([metrics, message, lang, tz, rangeAttrs, trips, c.range, c.trip_history]);
    if (key === this.lastRender) return;
    this.lastRender = key;
    this.list.replaceChildren(...metrics.map(([label, m]) => {
      const item = elem("div", undefined, "metric");
      const value = m.value === null ? "—" : [format.format(m.value), m.unit].filter(Boolean).join(" ");
      item.append(elem("div", label, "label"), elem("div", value, "value"));
      return item;
    }));
    this.list.hidden = !metrics.length;
    this.hint.textContent = message;
    this.hint.hidden = !message;
    this.renderDetails(kind, rangeAttrs, trips, comparison, c, format, lang, tz);
  }

  renderDetails(kind, rangeAttrs, trips, stats, config, format, lang, tz) {
    const addUnit = (raw, unit) => {
      const n = numberOf(raw);
      return n === null ? "—" : format.format(n) + " " + unit;
    };
    this.details.hidden = kind === "vehicle" ? !config.range : !config.trip_history;
    if (this.details.hidden) return;
    if (kind === "vehicle") {
      this.detailTitle.textContent = "Why this range?";
      const basis = RANGE_BASIS[rangeAttrs?.range_basis];
      const details = [];
      if (basis) {
        details.push(["Estimate based on", basis], ["Equivalent range at 100%", addUnit(rangeAttrs.full_range,"km")]);
        const samples = numberOf(rangeAttrs.learned_ranges);
        if (samples !== null && (samples > 0 || rangeAttrs.range_basis.startsWith("learned"))) {
          details.push(["Learning samples", format.format(samples)]);
        }
        const similar = numberOf(rangeAttrs.comparable_temperature_samples);
        if (rangeAttrs.range_basis === "learned_temperature" && similar !== null) {
          details.push(["Similar-temperature samples", format.format(similar)]);
        }
        if (numberOf(rangeAttrs.outside_temperature_c) !== null) {
          details.push(["Outdoor temperature", addUnit(rangeAttrs.outside_temperature_c, "°C")]);
        }
        const vehicle = numberOf(rangeAttrs.factory_range);
        if (vehicle !== null && vehicle >= 0) details.push(["Vehicle-reported range", addUnit(vehicle,"km")]);
        const socUpdate = dateText(rangeAttrs.soc_updated,lang,tz);
        const odoUpdate = dateText(rangeAttrs.odometer_updated,lang,tz);
        if (socUpdate) details.push(["Battery reading last changed in HA", socUpdate]);
        if (odoUpdate) details.push(["Odometer reading last changed in HA", odoUpdate]);
      }
      if (!details.length) {
        this.detailContent.replaceChildren(elem("p","This range comes from the selected sensor. Estimate details are available with the EV Analytics range sensor.","hint"));
        return;
      }
      const dl = elem("dl");
      for (const [label, value] of details) dl.append(elem("dt",label),elem("dd",value));
      this.detailContent.replaceChildren(dl,elem("p","Timestamps show Home Assistant state changes, not when the vehicle last responded.","hint"));
      return;
    }
    if (kind === "trip") {
      this.detailTitle.textContent = "Trip log";
      if (!trips.length) {
        this.detailContent.replaceChildren(elem("p","No completed trips saved yet. New trips appear after the late odometer correction window.","hint"));
        return;
      }
      const rows = trips.slice(0,12).map(t => [
        dateText(t.end,lang,tz) ?? "—", addUnit(t.km,"km"), addUnit(t.min,"min"), addUnit(t.temp,"°C"),
        t.kwh === null ? "—" : format.format(t.kwh/t.km*100)
      ]);
      this.detailContent.replaceChildren(
        this.makeTable(["Ended","Distance","Duration","Outdoor","Est. kWh/100 km"],rows),
        elem("p",trips.length > 12 ? "Showing the latest 12 trips. The local log keeps up to 40; no location or route is recorded."
          : "Energy is estimated from battery percentage; a dash means insufficient data. No location or route is recorded.","hint"),
      );
      return;
    }
    this.detailTitle.textContent = "Cold vs warm trips";
    const note = elem("p","Cold ≤5 °C; warm ≥15 °C. Compares measured distance bands, not identical routes or driving conditions.","hint");
    if (!stats.length) {
      this.detailContent.replaceChildren(note,elem("p","Need at least three cold and three warm trips with temperature and energy estimates in the same distance band.","hint"));
      return;
    }
    this.detailContent.replaceChildren(
      this.makeTable(["Distance band","Cold est. kWh/100 km","Warm est. kWh/100 km"],stats.map(s => [
        format.format(s.low) + "–<" + format.format(s.high) + " km",
        format.format(s.cold) + " (" + s.coldCount + " trips)",
        format.format(s.warm) + " (" + s.warmCount + " trips)",
      ])), note,
    );
  }

  makeTable(headers, rows) {
    const region = elem("div", undefined, "table-wrap");
    const table = elem("table");
    const heading = elem("tr");
    for (const label of headers) {
      const th = elem("th",label);
      th.setAttribute("scope","col");
      heading.append(th);
    }
    const thead = elem("thead");
    const tbody = elem("tbody");
    thead.append(heading);
    table.append(thead,tbody);
    for (const row of rows) {
      const tr = elem("tr");
      for (const cell of row) tr.append(elem("td",cell));
      tbody.append(tr);
    }
    region.append(table);
    return region;
  }

}

export function registerCards(registry = window.customElements) {
  for (const [kind, { tag, title, description }] of Object.entries(DEFINITIONS)) {
    if (!registry.get(tag)) {
      registry.define(tag, class extends AnalyticsCard { static kind = kind; });
    }
    window.customCards ??= [];
    if (!window.customCards.some(card => card.type === tag)) {
      window.customCards.push({ type: tag, name: "EV Analytics: " + title, description, preview: true });
    }
  }
}
if (typeof window !== "undefined" && window.customElements) registerCards();
