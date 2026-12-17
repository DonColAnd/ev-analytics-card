const DEFINITIONS = {
  vehicle: {
    tag: "ev-vehicle-overview", title: "Vehicle Overview", description: "Battery, range, and odometer",
    fields: { soc: "Battery level", range: "Estimated range", odometer: "Odometer" },
  },
  trip: {
    tag: "ev-trip-analytics", title: "Trip Analytics", description: "Distance, energy, efficiency, and estimated energy cost",
    fields: { distance: "Distance", energy: "Energy used", consumption: "Consumption", duration: "Duration" },
  },
  energy: {
    tag: "ev-energy-statistics", title: "Energy Statistics", description: "Driving energy by day, week, or month",
    fields: { driving_energy_total: "Driving energy total", period_energy: "Current period energy (optional)" },
  },
};
const entityPattern = /^(sensor|input_number)\.[a-z0-9_]+$/;
const energyFactors = { Wh: 0.001, kWh: 1, MWh: 1000 };
const distanceFactors = { m: 0.001, km: 1, mi: 1.609344 };
const AUTO = {
  vehicle: { soc: "soc", range: "range", odometer: "odometer" },
  trip: { distance: "trip_distance", energy: "trip_energy", duration: "trip_duration" },
  energy: { driving_energy_total: "driving_energy" },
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
  ".graph:empty{display:none}", ".graph>*{display:block}"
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
    this.body.append(this.header, this.image, this.list, this.meter, this.graphSlot, this.hint);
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
    if (!c || Object.keys(DEFINITIONS[kind].fields).some(key => c[key])) return c;
    return { ...c, ...autoEntities(this._hass, kind) };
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
    const key = JSON.stringify([metrics, message, lang]);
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
