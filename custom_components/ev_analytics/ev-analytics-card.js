import { createWallboxCard } from "./wallbox-card.js?v=0.8.2-alpha.25";
import { createStudioCard } from "./studio-card.js?v=0.8.2-alpha.25";
const DEFINITIONS = {
  vehicle: {
    tag: "ev-vehicle-overview", title: "Vehicle Overview", description: "Battery, range, and odometer",
    fields: { soc: "Battery level", range: "Estimated range", odometer: "Odometer" },
  },
  trip: {
    tag: "ev-trip-analytics", title: "Trip Analytics", description: "Distance, energy, efficiency, and estimated energy cost",
    fields: { distance: "Distance", energy: "Energy used", consumption: "Consumption", duration: "Duration", cost: "Estimated trip replacement cost", allocated_cost:"Last trip allocated energy cost", allocated_cost_per_km:"Last trip allocated cost per km", ledger_avg_cost:"Average allocated cost per 100 km", ledger_price:"Weighted battery energy price", ledger_value:"Current battery energy value", ledger_price_coverage:"Battery price coverage", ledger_distance_coverage:"Fully priced distance coverage", trip_history: "Trip log sensor (optional)" },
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
  trip: { distance: "trip_distance", energy: "trip_energy", consumption: "trip_consumption", duration: "trip_duration", cost: "trip_cost", allocated_cost:"ledger_last_trip_cost", allocated_cost_per_km:"ledger_last_trip_cost_per_km", ledger_avg_cost:"ledger_avg_cost_per_100km", ledger_price:"ledger_price_per_kwh", ledger_value:"ledger_battery_value", ledger_price_coverage:"ledger_price_coverage", ledger_distance_coverage:"ledger_trip_coverage", trip_history: "trip_history" },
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

function readSigned(hass,entity){
  const state=entity&&hass?.states?.[entity];
  return {value:numberOf(state?.state),unit:typeof state?.attributes?.unit_of_measurement==="string"?state.attributes.unit_of_measurement:""};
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
  learning_provisional: "Provisional estimate from two learning samples and the previous baseline",
  coarse_aggregate: "Provisional range from aggregated trips",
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
      end, km, recordId: numberOf(trip.record_id),
      startSoc:numberOf(trip.start_soc), endSoc:numberOf(trip.end_soc),
      min: minutes !== null && minutes >= 0 ? minutes : null,
      kwh: kwh !== null && kwh > 0 ? kwh : null,
      temp: temp !== null && temp >= -60 && temp <= 65 ? temp : null,
      allocatedCost:numberOf(trip?.allocated_cost), allocatedPerKm:numberOf(trip?.allocated_cost_per_km), allocatedCoverage:numberOf(trip?.allocated_coverage), allocatedCurrency:typeof trip?.allocated_currency==="string"?trip.allocated_currency:null,
      estimatedConsumption:numberOf(trip?.estimated_consumption),lowResolution:typeof trip?.low_soc_resolution==="boolean"?trip.low_soc_resolution:null,referenceConsumption:numberOf(trip?.reference_consumption), referenceKm:numberOf(trip?.reference_km), referenceTrips:numberOf(trip?.reference_trips),
      estimatedCost:numberOf(trip?.estimated_trip_cost), estimatedRate:numberOf(trip?.estimated_trip_cost_per_100km), estimatedCurrency:trip?.estimated_trip_currency, estimatedBasis:trip?.estimated_trip_cost_basis, estimatedCoverage:numberOf(trip?.estimated_trip_price_coverage),
      cost: numberOf(trip?.cost), price: numberOf(trip?.price_per_kwh), priceSource: trip?.price_source, currency: typeof trip?.currency==="string" ? trip.currency : null,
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
  ".body{padding:16px;display:grid;gap:12px}",
  ".eyebrow{font-size:.72rem;letter-spacing:.13em;text-transform:uppercase;color:var(--secondary-text-color,#5f6368)}",
  "h2{font-size:1.35rem;margin:4px 0 0;line-height:1.2;font-weight:650}",
  ".metrics{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(126px,100%),1fr));gap:10px}",
  ".metric{background:var(--secondary-background-color,rgba(127,127,127,.07));border-radius:12px;padding:10px;min-width:0}",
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
  ".price-editor{display:grid;grid-template-columns:1fr auto;gap:6px;align-items:center;margin-top:8px}.price-editor .hint{grid-column:1/-1}.price-editor input,.price-editor button{font:inherit;color:inherit;background:var(--card-background-color,#fff);border:1px solid var(--divider-color,#999);border-radius:8px;padding:8px;min-width:0}.price-editor button{cursor:pointer;color:var(--primary-color,#007b75)}",
  ".table-wrap{overflow:auto;max-width:100%}table{border-collapse:collapse;width:100%;font-size:.84rem;text-align:start}",
  "th,td{text-align:start;border-bottom:1px solid var(--divider-color,#d7d9de);padding:6px;vertical-align:top}",
  "th{font-weight:600}",

].join("\n");


function priceEditor(owner,hass,entryId,recordType,recordId,existing,currency,translate=s=>s){
  if(typeof hass?.callService!=="function"||typeof entryId!=="string"||!entryId||!Number.isInteger(recordId)||recordId<=0)return null;
  owner.priceDrafts??=new Map();
  const key=JSON.stringify([entryId,recordType,recordId]);
  const box=elem("div",undefined,"price-editor"), input=elem("input"), button=elem("button",translate("Save price")), feedback=elem("span",undefined,"hint");
  input.type="number";input.min="0";input.max="10";input.step="0.001";input.inputMode="decimal";
  input.setAttribute("aria-label",translate("Electricity price per grid kWh"));input.placeholder=translate("Price / kWh");
  const draft=owner.priceDrafts.get(key);
  input.value=draft??(numberOf(existing)===null?"":String(existing));
  input.addEventListener("input",()=>owner.priceDrafts.set(key,input.value));
  button.type="button";button.addEventListener("click",async()=>{
    const price=numberOf(input.value);
    if(price===null||price<0||price>10){feedback.textContent=translate("Enter a price from 0 to 10.");return;}
    button.disabled=true;feedback.textContent=translate("Saving…");
    try{
      await (owner._hass??hass).callService("ev_analytics","set_record_price",{entry_id:entryId,record_type:recordType,record_id:recordId,price_per_kwh:price});
      owner.priceDrafts.delete(key);feedback.textContent=translate("Saved");
    }catch{feedback.textContent=translate("Could not save this price. Check that the record still exists and has an energy estimate.");}
    finally{button.disabled=false;}
  });
  box.append(elem("div",translate("Electricity price")+" ("+(currency??hass.config?.currency??"currency")+"/kWh)","hint"),input,button,feedback);
  return box;
}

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
    if (kind === "vehicle") schema.push({ name: "image", selector: { text: {} } }, { name: "hide_range_explanation", selector: { boolean: {} } });
    if (kind === "trip") schema.push(
      { name: "price_per_kwh", selector: { number: { min: 0, step: 0.001, mode: "box" } } },
      { name: "currency", selector: { text: {} } },
    );
    if (kind === "energy") schema.push(
      { name: "period", selector: { select: { options: ["day", "week", "month"], mode: "dropdown" } } },
      { name: "days_to_show", selector: { number: { min: 1, max: 730, step: 1, mode: "box" } } },
    );
    const extra = { name: "Title", image: "Vehicle image (/local/…)", hide_range_explanation: "Hide range explanation", price_per_kwh: "Price per kWh (estimate)",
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
      else if (c.cost) add("Estimated replacement cost",read(hass,c.cost));
      for(const [key,label] of [["allocated_cost","Allocated trip cost"],["allocated_cost_per_km","Allocated cost/km"],["ledger_avg_cost","Average allocated cost/100 km"],["ledger_price","Weighted battery price"],["ledger_value","Battery energy value"],["ledger_price_coverage","Battery price coverage"],["ledger_distance_coverage","Fully priced distance coverage"]])
        if(c[key])add(label,readSigned(hass,c[key]));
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
    const key = JSON.stringify([metrics, message, lang, tz, rangeAttrs, trips, c.range, c.trip_history, c.hide_range_explanation]);
    if (key === this.lastRender) return;
    this.lastRender = key;
    this.list.replaceChildren(...metrics.map(([label, m]) => {
      const item = elem("div", undefined, "metric");
      const precise=/\/(?:km|kWh)$/.test(m.unit)&&Number.isFinite(m.value);
      const value = m.value === null ? "—" : [precise?new Intl.NumberFormat(format.resolvedOptions().locale,{maximumFractionDigits:4}).format(m.value):format.format(m.value), m.unit].filter(Boolean).join(" ");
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
    this.details.hidden = kind === "vehicle" ? !config.range || config.hide_range_explanation === true : !config.trip_history;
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
      const showAllocated=!!config.allocated_cost||trips.some(t=>t.allocatedCurrency);
      const rows = trips.slice(0,12).map(t => [
        dateText(t.end,lang,tz) ?? "—", addUnit(t.km,"km"), addUnit(t.min,"min"), addUnit(t.temp,"°C"),
        t.kwh === null ? "—" : format.format(t.kwh/t.km*100),
        t.cost===null?"—":format.format(t.cost)+" "+(t.currency??"")+(t.priceSource==="manual"?" (manual)":""),
        ...(showAllocated?[t.allocatedCost===null?"—"+(t.allocatedCoverage!==null?" ("+format.format(t.allocatedCoverage)+"% priced)":""):format.format(t.allocatedCost)+" "+(t.allocatedCurrency??"")+(t.allocatedPerKm!==null?" · "+new Intl.NumberFormat(lang,{maximumFractionDigits:4}).format(t.allocatedPerKm)+" /km":"")]:[])
      ]);
      const edit=elem("details");edit.open=!!this.priceEditDetails?.open;this.priceEditDetails=edit;edit.append(elem("summary","Edit trip electricity prices"));
      const hass=this._hass, vehicle=hass?.states?.[config.trip_history]?.attributes?.ev_analytics_vehicle;
      let editable=0;
      for(const trip of trips.slice(0,12)){
        if(trip.kwh===null)continue;
        const editor=priceEditor(this,hass,vehicle,"trip",trip.recordId,trip.price,trip.currency);
        if(!editor)continue;
        const row=elem("div",undefined,"metric");
        row.append(elem("div",(dateText(trip.end,lang,tz)??"")+" · "+addUnit(trip.km,"km"),"label"),editor);
        edit.append(row);editable++;
      }
      this.detailContent.replaceChildren(
        this.makeTable(["Ended","Distance","Duration","Outdoor","Est. kWh/100 km","Replacement cost",...(showAllocated?["Allocated cost"]:[])],rows),
        ...(editable?[edit]:[]),
        ...(showAllocated?[elem("p","Allocated cost uses the historic weighted battery energy price. Unknown energy stays unpriced. A later manual charge correction can revise retained allocations; changing a current tariff cannot. Replacement cost is a separate estimate.","hint")]:[]),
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


const ULTRA_FIELDS = {
  vehicle: "Vehicle battery sensor (optional: pin one vehicle)",
  lock: "Lock status", doors: "Door status", ignition: "Vehicle ready",
  plug: "Charge cable", charging: "Charging status", charge_power: "Charging power",
  charge_target: "Charge target", charge_time: "Charging time remaining",
  cabin_temperature: "Cabin temperature", outdoor_temperature: "Outdoor temperature", location: "Vehicle GPS / location",
  headlights: "Headlights", climate_control: "Climate control", front_left_seat: "Driver seat heating", front_right_seat: "Passenger seat heating", rear_left_seat: "Rear left seat heating", rear_right_seat: "Rear right seat heating",
  front_left: "Front left door / window", front_right: "Front right door / window",
  rear_left: "Rear left door / window", rear_right: "Rear right door / window",
  hood: "Hood", trunk: "Trunk",
  windows: "Combined window status", windows_control:"All windows control (single cover)", windows_open_all:"Open all windows button", windows_close_all:"Close all windows button", window_front_left: "Front left window control", window_front_right: "Front right window control", window_rear_left: "Rear left window control", window_rear_right: "Rear right window control", lock_control: "Central lock control", trunk_control: "Trunk control", front_defrost: "Front windshield heating / defrost", rear_defrost: "Rear windshield heating", front_left_vent: "Driver seat ventilation", front_right_vent: "Passenger seat ventilation", charge_energy: "Vehicle session energy", charge_end: "Vehicle estimated charging end (timestamp)", charge_cost: "Vehicle-specific current session cost", charge_mode: "Vehicle-specific charging mode", charge_pv: "Vehicle-specific PV share", charge_error: "Vehicle charging fault", charge_complete: "Vehicle charging completed",
};
const ULTRA_KEYS = Object.keys(ULTRA_FIELDS).filter(key=>key!=="vehicle");
const ultraPattern = /^(sensor|binary_sensor|lock|cover|switch|number|input_number|input_boolean|input_select|climate|select|device_tracker|light|button)\.[a-z0-9_]+$/;
const locationPattern = /^(device_tracker|sensor|person)\.[a-z0-9_]+$/;
const localImage = /^\/local\/[^\s\\]+$/;
const nativeImage = /^\/api\/image\/serve\/[a-zA-Z0-9_-]{1,128}\/original$/;
const nativeMedia = /^media-source:\/\/image_upload\/([a-zA-Z0-9_-]{1,128})$/;
function imagePath(value){
  if(typeof value==="string"&&((localImage.test(value)&&!value.includes(".."))||nativeImage.test(value)))return value;
  const match=typeof value?.media_content_id==="string"&&value.media_content_id.match(nativeMedia);
  return match?"/api/image/serve/"+match[1]+"/original":null;
}
const INTERIOR_MARKERS = [
  ["hood",50,9,"Hood"],["headlights",76,18,"Lights"],["front_left",14,33,"Door L"],["front_right",86,33,"Door R"],
  ["front_left_seat",37,42,"Seat L"],["front_right_seat",63,42,"Seat R"],["cabin_temperature",50,28,"Cabin"],["climate_control",50,53,"Climate"],
  ["rear_left",14,67,"Rear L"],["rear_right",86,67,"Rear R"],["rear_left_seat",37,72,"Seat RL"],["rear_right_seat",63,72,"Seat RR"],["trunk",50,90,"Trunk"],
];
const ULTRA_PAGES = [["overview","Overview","mdi:car-electric"],["interior","Interior","mdi:car-seat"],
  ["insights","Insights","mdi:chart-line"],["charging","Charging","mdi:ev-station"],["location","Location","mdi:map-marker"]];

export function validateUltra(config) {
  if (!config || typeof config !== "object" || Array.isArray(config)) throw new Error("Missing card configuration");
  const check = (v, allowVehicle) => {
    if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error("Expected a vehicle configuration");
    const result = {...v};
    if (v.name !== undefined && typeof v.name !== "string") throw new Error("Name must be text");
    if(v.map_history_hours!==undefined) validateMapHours(v.map_history_hours);
    for (const key of [...ULTRA_KEYS,...(allowVehicle ? ["vehicle"] : [])]) {
      if (v[key] && (typeof v[key] !== "string" || !(key === "vehicle" ? entityPattern : key === "location" ? locationPattern : ultraPattern).test(v[key]))) {
        throw new Error(key + " must be an entity ID");
      }
    }
    for(const [key,domain] of [["windows_control","cover"],["windows_open_all","button"],["windows_close_all","button"]])if(v[key]&&!v[key].startsWith(domain+"."))throw new Error(key+" requires a "+domain+" entity");
    for (const key of ["image","interior_image"]) {
      if (v[key] && !imagePath(v[key])) throw new Error(key + " must be a /local/ path or a native HA upload");
      const upload=v[key+"_upload"];
      if(upload && !imagePath(upload))throw new Error(key+" upload must be an image stored by Home Assistant");
    }
    if (v.markers !== undefined) {
      if (!Array.isArray(v.markers) || v.markers.length > 24) throw new Error("markers must be a list of up to 24 markers");
      result.markers = v.markers.map(m => {
        if (!m || typeof m.entity !== "string" || !ultraPattern.test(m.entity) ||
            typeof m.label !== "string" || !m.label.trim() || (m.control!==undefined&&(typeof m.control!=="string"||!ultraPattern.test(m.control))) ||
            ![m.x,m.y].every(n => typeof n === "number" && Number.isFinite(n) && n >= 5 && n <= 95)) {
          throw new Error("Each marker needs an entity, label, and x/y between 5 and 95");
        }
        return {...m};
      });
    }
    return result;
  };
  const out = check(config,true);
  if (config.vehicles !== undefined) {
    if (!config.vehicles || typeof config.vehicles !== "object" || Array.isArray(config.vehicles)) throw new Error("vehicles must be keyed by EV Analytics battery sensor ID");
    out.vehicles = Object.fromEntries(Object.entries(config.vehicles).map(([id,v])=>{
      if (!entityPattern.test(id)) throw new Error("vehicles key must be an EV Analytics battery sensor ID");
      return [id, check(v,false)];
    }));
  }
  return out;
}

export function ultraVehicles(hass, config={}) {
  const groups = new Map();
  for (const [id,state] of Object.entries(hass?.states ?? {})) {
    const attr = state.attributes ?? {};
    if (!entityPattern.test(id) || !attr.ev_analytics_vehicle || !attr.ev_analytics_key) continue;
    if (!groups.has(attr.ev_analytics_vehicle)) groups.set(attr.ev_analytics_vehicle,{id:attr.ev_analytics_vehicle,entities:{}});
    const group = groups.get(attr.ev_analytics_vehicle);
    group.entities[attr.ev_analytics_key] = id;
    if (["soc","vehicle"].includes(attr.ev_analytics_key)) {
      if(attr.ev_analytics_vehicle_key)group.vehicleKey=attr.ev_analytics_vehicle_key;
      group.evcc = attr.ev_analytics_evcc ?? {};
      group.vehicleType = ["bev","phev","hev"].includes(attr.ev_analytics_vehicle_type)?attr.ev_analytics_vehicle_type:group.vehicleType??"bev";
      group.name = attr.ev_analytics_name || attr.friendly_name?.replace(/ Battery level$/i,"") || id;
      group.sources = Object.fromEntries(Object.entries(attr.ev_analytics_sources ?? {}).filter(([k,v])=>ULTRA_KEYS.includes(k)&&typeof v==="string"&&(k==="location"?locationPattern:ultraPattern).test(v)));
      for(const field of ["image","interior_image"]){const path=imagePath(attr.ev_analytics_images?.[field]);if(path)group.sources[field]=path;}
    }
  }
  let result = [...groups.values()].filter(g=>g.entities.vehicle||g.entities.soc);
  for(const g of result)g.anchor=g.vehicleType==="bev"?(g.vehicleKey??g.entities.soc??g.entities.vehicle):(g.entities.vehicle??g.entities.soc);
  if (config.vehicle) result = result.filter(g=>g.anchor===config.vehicle||g.entities.soc===config.vehicle||g.entities.vehicle===config.vehicle);
  return result.map(g=>{
    const settings = { ...g.sources, ...(result.length===1 ? Object.fromEntries(Object.entries(config).filter(([k])=>k!=="vehicles"&&k!=="vehicle"&&k!=="type")) : {}),
      ...(config.vehicles?.[g.anchor]??config.vehicles?.[g.entities.soc]) };
    for(const field of ["image","interior_image"]){
      // A per-vehicle picture or upload takes precedence over a legacy top-level
      // picture, and an explicitly cleared value disables the inherited image.
      const nested=config.vehicles?.[g.anchor]??config.vehicles?.[g.entities.soc]??{};
      const scope=[nested,...(result.length===1?[config]:[]),g.sources].find(v=>v&&
        (Object.hasOwn(v,field)||Object.hasOwn(v,field+"_upload")));
      if(scope){settings[field]=imagePath(scope[field])??imagePath(scope[field+"_upload"]);settings[field+"_upload"]=scope[field+"_upload"];}
    }
    return {...g,settings,name:settings.name||g.name};
  }).sort((a,b)=>a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}


export function locationAvailable(hass,entity){
  if(typeof entity!=="string"||!locationPattern.test(entity))return false;
  const state=hass?.states?.[entity];
  if(!state||["unknown","unavailable",""].includes(state.state))return false;
  const lat=numberOf(state.attributes?.latitude), lon=numberOf(state.attributes?.longitude);
  return lat!==null&&lon!==null&&Math.abs(lat)<=90&&Math.abs(lon)<=180;
}
export const DEFAULT_MAP_HOURS=8;
export function validateMapHours(hours=DEFAULT_MAP_HOURS){
  if(!Number.isInteger(hours)||hours<0||hours>168)throw new Error("Map history must be a whole number from 0 to 168 hours");
  return hours;
}
// Native HA default marker mode uses the entity's picture when available; icon mode
// explicitly overrides it with the generic domain/entity icon. Consult only
// the selected GPS entity, never other people or their trackers/profiles.
export function locationHasPicture(hass,entity){
  const picture=hass?.states?.[entity]?.attributes?.entity_picture;
  return typeof picture==="string"&&picture.trim().length>0;
}
export function locationMapConfig(entity,hours=DEFAULT_MAP_HOURS,hasPicture=false){
  if(typeof entity!=="string"||!locationPattern.test(entity))throw new Error("Select a vehicle GPS tracker, person or sensor with coordinates");
  return {type:"map",entities:[hasPicture?{entity}:{entity,label_mode:"icon"}],aspect_ratio:"4:3",default_zoom:15,
    theme_mode:"auto",map_style:"muted",hours_to_show:validateMapHours(hours),show_all:false,fit_zones:false,auto_fit:true};
}

// A single native HA map, with per-vehicle in-memory period selection. No extra
// GPS requests, service calls, or copy of coordinates in the integration store.
export const LOCATION_CSS=`
.location-block{display:grid;gap:10px;min-width:0}.location-block[hidden]{display:none!important}
.location-head{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;min-width:0}
.location-title{display:flex;align-items:center;gap:8px;font-size:1.04rem;font-weight:690;letter-spacing:-.02em;min-width:0}
.location-title ha-icon{color:var(--accent);--mdc-icon-size:20px;flex:none}
.location-period{display:flex;align-items:center;gap:5px;font-size:.73rem;color:var(--secondary-text-color);white-space:nowrap}
.location-period select{font:inherit;font-weight:650;font-size:.83rem;color:var(--primary-text-color);background:var(--secondary-background-color,var(--card-background-color));border:1px solid var(--divider-color,rgba(127,127,127,.25));border-radius:999px;min-height:44px;padding:4px 10px;cursor:pointer;color-scheme:light dark}
.location-period select:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.location-map{min-width:0;overflow:hidden;border-radius:14px;isolation:isolate;--ha-card-border-width:0px;--ha-card-border-radius:14px;--ha-card-box-shadow:none;--ha-card-background:transparent;touch-action:auto}
.location-map[data-reserved=true]{aspect-ratio:4/3;width:100%;overflow-anchor:none}.location-map:empty:not([data-reserved=true]){display:none}.location-map>*{display:block;width:100%;margin:0}
.location-note{font-size:.72rem;line-height:1.45;color:var(--secondary-text-color);margin:0;overflow-wrap:anywhere}
`;
export class LocationMapView{
  constructor(periods=new Map()){
    this.periods=periods;this.root=elem("section",undefined,"location-block");
    this.root.setAttribute("data-no-swipe","true");
    const head=elem("div",undefined,"location-head"),title=elem("div",undefined,"location-title");
    this.title=elem("span");title.append(icon("mdi:map-marker-outline"),this.title);
    const label=elem("label",undefined,"location-period");this.label=elem("span");this.select=elem("select");
    label.append(this.label,this.select);head.append(title,label);
    this.slot=elem("div",undefined,"location-map");this.note=elem("p",undefined,"location-note");this.note.setAttribute("aria-live","polite");
    this.root.append(head,this.slot,this.note);
    this.select.addEventListener("change",event=>{
      // This is a local view preference, not a Lovelace configuration change.
      event?.stopPropagation?.();
      const hours=Number(this.select.value);if(!this.identity||!this.options.includes(hours)||hours===this.hours)return;
      this.periods.set(this.identity,hours);this.hours=hours;
      if(this.mapCard&&typeof this.mapCard.setConfig==="function"){
        try{
          this.mapCard.setConfig(locationMapConfig(this.entity,hours,this.hasPicture));
          this.mapCard.hass=this.hass;this.mountedHours=hours;this.status();return;
        }catch{/* Old/custom native map implementations can be replaced in place. */}
      }
      // Preserve the footprint and existing map until the replacement is ready.
      this.token=null;this.mounting=false;this.failed=false;
      this.slot.setAttribute("data-reserved","true");
      this.mounting=true;this.token={};this.note.textContent=this.t("Loading map…","Karte wird geladen…");this.mount(this.token,this.entity,hours,this.hasPicture);
    });
    this.visible=true;
  }
  t(en,de){return String(this.hass?.locale?.language||this.hass?.language||"en").startsWith("de")?de:en;}
  update(hass,vehicle,entity,configured=DEFAULT_MAP_HOURS){
    this.hass=hass;this.entity=entity;
    const identity=JSON.stringify([vehicle,entity]),lang=this.t("en","de"),hours=validateMapHours(configured);
    const hasPicture=locationHasPicture(hass,entity);
    const key=JSON.stringify([identity,lang,hours,hasPicture]);
    if(this.key!==key){
      this.key=key;this.identity=identity;this.hasPicture=hasPicture;this.hours=this.periods.get(identity)??hours;
      this.options=[...new Set([0,1,2,4,8,12,24,48,72,168,hours,this.hours])].sort((a,b)=>a-b);
      this.title.textContent=this.t("Location","Standort");this.label.textContent=this.t("History","Verlauf");
      this.select.setAttribute("aria-label",this.t("Location history","Standortverlauf"));
      this.select.replaceChildren(...this.options.map(n=>{const option=elem("option",n?`${n} h`:this.t("Now","Aktuell"));option.value=String(n);return option;}));
      this.select.value=String(this.hours);this.resetMap();
    }
    this.refresh();
  }
  setVisible(visible){this.visible=visible;this.root.hidden=!visible;if(!visible)this.resetMap();else this.refresh();}
  resetMap(){this.token=null;this.mapCard=null;this.mountedHours=null;this.mounting=false;this.failed=false;this.slot.removeAttribute("data-reserved");this.slot.replaceChildren();}
  dispose(){this.visible=false;this.resetMap();}
  status(){
    const date=dateText(this.hass?.states?.[this.entity]?.last_updated,this.hass?.locale?.language||this.hass?.language,this.hass?.config?.time_zone);
    const prefix=date?this.t("GPS entity updated: ","GPS-Entität aktualisiert: ")+date+" · ":"";
    const note=this.hours?this.t("Recorded positions only; history may contain gaps.","Nur aufgezeichnete Positionen; der Verlauf kann Lücken enthalten."):this.t("Last reported position, not live GPS.","Zuletzt gemeldete Position, kein Live-GPS.");
    const message=prefix+note;if(this.note.textContent!==message)this.note.textContent=message;
  }
  refresh(){
    if(!this.visible||!this.key)return;
    if(!this.entity||!locationAvailable(this.hass,this.entity)){
      if(this.mapCard||this.mounting||this.failed)this.resetMap();this.select.disabled=true;
      this.note.textContent=this.entity?this.t("No valid reported GPS position.","Keine gültige gemeldete GPS-Position."):this.t("Select a GPS entity in EV Analytics setup or the card editor.","GPS-Entität in EV Analytics oder im Karteneditor auswählen.");return;
    }
    this.select.disabled=false;
    if(this.mapCard){this.mapCard.hass=this.hass;if(!this.mounting)this.status();return;}
    if(this.mounting||this.failed)return;
    this.slot.setAttribute("data-reserved","true");this.mounting=true;this.token={};this.note.textContent=this.t("Loading map…","Karte wird geladen…");
    this.mount(this.token,this.entity,this.hours,this.hasPicture);
  }
  async mount(token,entity,hours,hasPicture){
    try{
      if(typeof window.loadCardHelpers!=="function")throw Error("Map helper unavailable");
      const helper=await window.loadCardHelpers();if(token!==this.token)return;
      const map=helper.createCardElement(locationMapConfig(entity,hours,hasPicture));
      map.hass=this.hass;this.mapCard=map;this.mountedHours=hours;this.slot.replaceChildren(map);this.mounting=false;this.status();
    }catch{if(token===this.token){
      this.mounting=false;this.failed=true;
      if(this.mapCard&&this.mountedHours!=null){
        this.hours=this.mountedHours;this.periods.set(this.identity,this.hours);this.select.value=String(this.hours);
      }
      this.note.textContent=this.t("Could not load the native Home Assistant map.","Home-Assistant-Karte konnte nicht geladen werden.");
    }}
  }
}


export function swipeDirection(dx,dy) {
  return Math.abs(dx)>=45 && Math.abs(dx)>Math.abs(dy)*1.5 ? (dx<0?1:-1) : 0;
}

// TouchEvents handle Safari/iOS and embedded browsers independently of their
// pointercancel/implicit pointer capture behavior. Mouse and pen use PointerEvents.
// Never hijack vertical scrolling, pinch gestures, map panning, or editing controls.
export function bindSwipe(surface, {onSwipe, onDrag=()=>{}, onReset=()=>{}, onSettled=()=>{}}) {
  let drag=null, suppressUntil=0;
  const path=e=>e.composedPath?.()??[e.target];
  const excluded=e=>path(e).some(n=>["INPUT","SELECT","TEXTAREA","SUMMARY","A","TABLE"].includes(n?.tagName)||n?.isContentEditable||n?.hasAttribute?.("data-no-swipe"));
  const button=e=>path(e).some(n=>n?.tagName==="BUTTON"||n?.getAttribute?.("role")==="button");
  const begin=(e,kind,id,x,y)=>{
    if(excluded(e))return;
    if(drag){reset();return;}
    suppressUntil=0;
    drag={kind,id,x,y,axis:null,button:button(e)};
  };
  const reset=()=>{const was=drag;drag=null;if(was?.axis==="x"){suppressUntil=Date.now()+500;onReset();}if(was)onSettled();};
  const claim=e=>{if(e.cancelable!==false)e.preventDefault?.();e.stopPropagation?.();};
  const motion=(e,x,y)=>{
    if(!drag)return;
    const dx=x-drag.x,dy=y-drag.y;
    if(!drag.axis&&Math.max(Math.abs(dx),Math.abs(dy))>=10){
      if(Math.abs(dx)>Math.abs(dy)*1.35)drag.axis="x";
      else if(Math.abs(dy)>Math.abs(dx)*1.15)drag.axis="y";
    }
    if(drag.axis==="x"){claim(e);onDrag(dx);}
  };
  const finish=(e,x,y,cancel=false)=>{
    if(!drag)return;
    const d=drag;drag=null;
    const dx=x-d.x,dy=y-d.y;
    const step=!cancel&&d.axis!=="y"?swipeDirection(dx,dy):0;
    if(d.axis==="x"||step){claim(e);suppressUntil=Date.now()+500;onSwipe(step);}
    else if(d.button&&Math.hypot(dx,dy)>12)suppressUntil=Date.now()+500;
    if(cancel&&d.axis==="x")onReset();
    onSettled();
  };
  const touchById=(list,id)=>Array.from(list??[]).find(t=>t.identifier===id);
  surface.addEventListener("touchstart",e=>{
    if(e.touches.length!==1){reset();return;}
    const t=e.changedTouches[0];begin(e,"touch",t.identifier,t.clientX,t.clientY);
  },{passive:true});
  surface.addEventListener("touchmove",e=>{
    if(drag?.kind!=="touch")return;
    if(e.touches.length!==1){reset();return;}
    const t=touchById(e.touches,drag.id);if(t)motion(e,t.clientX,t.clientY);
  },{passive:false});
  surface.addEventListener("touchend",e=>{
    if(drag?.kind!=="touch")return;
    const t=touchById(e.changedTouches,drag.id);if(t)finish(e,t.clientX,t.clientY);
  },{passive:false});
  surface.addEventListener("touchcancel",()=>{if(drag?.kind==="touch")reset();});
  surface.addEventListener("pointerdown",e=>{
    if(e.pointerType==="touch"||e.sourceCapabilities?.firesTouchEvents||e.isPrimary===false||e.button!==0)return;
    begin(e,"pointer",e.pointerId,e.clientX,e.clientY);
    // Capture only plain surfaces, so an ordinary tap/click keeps its button target.
    if(drag?.kind==="pointer"&&!drag.button)surface.setPointerCapture?.(e.pointerId);
  });
  surface.addEventListener("pointermove",e=>{
    if(drag?.kind!=="pointer"||drag.id!==e.pointerId)return;
    motion(e,e.clientX,e.clientY);
    if(drag?.axis==="x"&&!surface.hasPointerCapture?.(e.pointerId))surface.setPointerCapture?.(e.pointerId);
  });
  surface.addEventListener("pointerup",e=>{
    if(drag?.kind==="pointer"&&drag.id===e.pointerId)finish(e,e.clientX,e.clientY);
  });
  for(const name of ["pointercancel","lostpointercapture"])surface.addEventListener(name,e=>{
    if(drag?.kind==="pointer"&&drag.id===e.pointerId)reset();
  });
  surface.addEventListener("pointerleave",e=>{
    if(drag?.kind==="pointer"&&drag.id===e.pointerId&&!surface.hasPointerCapture?.(e.pointerId))reset();
  });
  surface.addEventListener("dragstart",e=>e.preventDefault());
  surface.addEventListener("click",e=>{
    if(Date.now()<suppressUntil){e.preventDefault();e.stopImmediatePropagation();}
  },true);
  return {isActive:()=>drag!==null};
}


const ultraCSS = [
  ":host{display:block;min-width:0;color:var(--primary-text-color,#202124);--accent:var(--primary-color,#1689b9)}",
  "*{box-sizing:border-box}ha-card{overflow:hidden;background:var(--ha-card-background,var(--card-background-color,#fff))}",
  ".shell{padding:16px;display:grid;gap:12px;min-width:0}.section-label{font-size:.67rem;letter-spacing:.14em;text-transform:uppercase;color:var(--secondary-text-color,#777);font-weight:650}",
  ".head{display:flex;align-items:center;justify-content:space-between;gap:8px}.head h2{margin:4px 0 0;font-size:1.55rem;font-weight:650;line-height:1.2;overflow-wrap:anywhere}",
  ".badge{font-size:.72rem;border-radius:20px;padding:5px 9px;border:1px solid var(--divider-color,#aaa);white-space:nowrap;color:var(--secondary-text-color,#777)}",
  ".cars,.tabs{display:flex;gap:6px;overflow-x:auto;scrollbar-width:thin;padding:2px}.cars:empty{display:none}.tabs{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));border-radius:14px;background:var(--secondary-background-color,rgba(127,127,127,.09));padding:4px}",
  "button{font:inherit;color:inherit;cursor:pointer;background:transparent;border:1px solid transparent;border-radius:10px;padding:8px;min-height:44px;min-width:0}button:focus-visible{outline:2px solid var(--accent);outline-offset:1px}.cars button{white-space:nowrap;border-color:var(--divider-color,#aaa);flex:none}.cars button[aria-pressed=true],.tabs button[aria-selected=true]{background:var(--card-background-color,rgba(127,127,127,.16));color:var(--accent);border-color:var(--accent)}",
  ".tabs button{display:grid;justify-items:center;align-content:center;font-size:.73rem;gap:3px;padding:6px 2px}.tabs ha-icon{--mdc-icon-size:20px}.page{min-height:260px;touch-action:pan-y pinch-zoom;display:grid;gap:12px;align-content:start;min-width:0}",
  ".hero{border-radius:16px;background:radial-gradient(ellipse at 50% 70%,rgba(127,127,127,.18),transparent 68%),var(--secondary-background-color,rgba(127,127,127,.06));padding:8px;display:grid;place-items:center;min-height:160px}.hero img{width:100%;height:auto;max-height:250px;object-fit:contain;display:block;pointer-events:none;-webkit-user-drag:none}.hero ha-icon{--mdc-icon-size:106px;opacity:.5;margin:22px}",
  ".chips{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(88px,100%),1fr));gap:7px}.chip{text-align:start;border:1px solid var(--divider-color,#aaa);border-radius:12px;padding:7px;display:grid;gap:3px;min-width:0;align-content:start}.chip ha-icon{color:var(--accent);--mdc-icon-size:18px}.small{color:var(--secondary-text-color,#777);font-size:.75rem;line-height:1.3}.state{font-size:.88rem;font-weight:600;overflow-wrap:anywhere}",
  ".battery{display:grid;gap:9px;border:1px solid var(--divider-color,#aaa);border-radius:16px;padding:13px}.battery-head{display:flex;justify-content:space-between;align-items:end;gap:8px}.big{font-size:2rem;font-weight:680;line-height:1.2;font-variant-numeric:tabular-nums}.right{text-align:right}.bar{height:10px;border-radius:100px;background:var(--divider-color,#ddd);overflow:hidden}.fill{height:100%;background:linear-gradient(90deg,#1689b9,#39b78b);border-radius:100px}.metrics{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(120px,100%),1fr));gap:8px}.metric{text-align:start;border:1px solid var(--divider-color,#aaa);padding:11px;border-radius:12px;display:grid;gap:6px}.metric-value{font-size:1.1rem;font-weight:650;overflow-wrap:anywhere}",
  ".price-editor{display:grid;grid-template-columns:1fr auto;gap:6px;align-items:center;margin-top:8px}.price-editor .hint{grid-column:1/-1}.price-editor input,.price-editor button{font:inherit;color:inherit;background:var(--card-background-color,#fff);border:1px solid var(--divider-color,#999);border-radius:8px;padding:8px;min-width:0}.price-editor button{color:var(--accent)}",
  ".page.map-page{touch-action:auto}.map-slot{min-width:0;overflow:hidden;border-radius:14px}.map-slot:empty{display:none}",
  ".overview-page .hero{background:radial-gradient(ellipse at 50% 70%,rgba(127,127,127,.10),transparent 72%)}.overview-page .chip{border-color:transparent;text-align:center;justify-items:center}.overview-page .battery{border:0;padding:4px 3px 8px}.overview-page .metric{border:0;padding:8px 3px;border-top:1px solid var(--divider-color,#aaa);border-radius:0}",
  ".dots{display:flex;align-items:center;justify-content:center;gap:5px}.dot{width:44px;min-height:44px;display:grid;place-items:center}.dot span{width:8px;height:8px;border-radius:10px;background:var(--divider-color,#999)}.dot[aria-current=true] span{width:20px;background:var(--accent)}.dots .arrow{font-size:1.3rem}.dots button:disabled{opacity:.35;cursor:default}",
  ".interior{position:relative;margin:0 auto;width:min(100%,360px);border-radius:18px;overflow:hidden;background:var(--secondary-background-color,rgba(127,127,127,.07))}.interior img{width:100%;display:block;height:auto}.marker{position:absolute;transform:translate(-50%,-50%);background:var(--card-background-color,#fff);border:1px solid var(--divider-color,#aaa);box-shadow:0 2px 6px #0003;border-radius:16px;padding:4px 7px;min-width:42px;max-width:42%;text-align:center;overflow-wrap:anywhere;line-height:1.15;display:grid;gap:3px;font-size:.7rem;min-height:44px}.inside-list{display:grid;gap:8px}.hint{font-size:.83rem;color:var(--secondary-text-color,#777);line-height:1.4;margin:0}",
  "details{border:1px solid var(--divider-color,#aaa);border-radius:12px;padding:10px}summary{cursor:pointer;font-size:.88rem;font-weight:600}details p{margin:8px 0 0}ev-trip-analytics,ev-energy-statistics{display:block;min-width:0}ev-trip-analytics::part(card){box-shadow:none}",
  ".metrics:empty,.chips:empty{display:none}[hidden]{display:none!important}@media(max-width:350px){.shell{padding:10px}.tabs button{font-size:.67rem}.big{font-size:1.65rem}}"
].join("\n");

const carIllustration = "data:image/svg+xml,"+encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="640" height="270" viewBox="0 0 640 270"><defs><linearGradient id="body" x1="0" x2="0.8" y1="0" y2="1"><stop stop-color="#b2c2d2"/><stop offset=".46" stop-color="#718ba4"/><stop offset="1" stop-color="#314960"/></linearGradient><linearGradient id="glass" x2="1" y2="1"><stop stop-color="#8da7bd"/><stop offset="1" stop-color="#182e40"/></linearGradient></defs><ellipse cx="320" cy="229" rx="270" ry="17" fill="#192b3a" opacity=".17"/><path d="M56 185q-6-35 22-53l83-14 54-57q18-17 57-21l135-3q32 2 61 19l69 60 41 13q20 16 21 51l-9 24H50z" fill="url(#body)" stroke="#314960" stroke-width="2"/><path d="M183 115l49-48q17-13 47-15h54l-15 63zm154 0 12-64h58q25 4 48 19l54 45z" fill="url(#glass)" stroke="#526e86" stroke-width="2"/><path d="M321 123v66m167-64-10 48M63 155l57-8m422 1 36 4" stroke="#263b50" stroke-opacity=".65" stroke-width="3" fill="none"/><path d="M66 141l47-10-2 12-43 11z" fill="#d9f9ff"/><path d="M551 132l28 8 6 13-34-5z" fill="#f57b81"/><path d="M77 193h487" stroke="#273d50" stroke-width="10" stroke-linecap="round"/><g fill="#203040" stroke="#314960" stroke-width="4"><circle cx="158" cy="197" r="44"/><circle cx="492" cy="197" r="44"/></g><g fill="#8195a9" stroke="#c5cfd7" stroke-width="4"><circle cx="158" cy="197" r="26"/><circle cx="492" cy="197" r="26"/></g><g fill="#415b72"><circle cx="158" cy="197" r="10"/><circle cx="492" cy="197" r="10"/></g><path d="M262 134h24m103 0h24" stroke="#c5d5e0" stroke-width="4" stroke-linecap="round"/></svg>`);
function fallbackCar(){const image=elem("img");image.src=carIllustration;image.alt="Generic vehicle illustration";return image;}
function chargeSource(source){return ({evcc:"EVCC matched vehicle",vehicle:"Vehicle charging signal",soc_inferred:"Stationary SOC increase",manual:"Manual correction",legacy:"Previous integration reference"})[source]??"Unknown";}

function icon(name){const node=elem("ha-icon");node.setAttribute("icon",name);node.setAttribute("aria-hidden","true");return node;}
function action(label,cls,click){const b=elem("button",undefined,cls);b.type="button";b.setAttribute("aria-label",label);b.addEventListener("click",click);return b;}
function formatUltra(hass,entity) {
  const state=hass?.states?.[entity];
  if (!state || ["unknown","unavailable",""].includes(state.state)) return "—";
  if (typeof hass.formatEntityState==="function") {
    try { return hass.formatEntityState(state); } catch { /* use fallback */ }
  }
  const device=state.attributes?.device_class;
  if (["on","off"].includes(state.state)) {
    const on=state.state==="on", names={lock:["Unlocked","Locked"],door:["Open","Closed"],window:["Open","Closed"],garage_door:["Open","Closed"],plug:["Connected","Disconnected"],battery_charging:["Charging","Not charging"]};
    return names[device]?.[on?0:1] ?? (on?"On":"Off");
  }
  let value=state.state;
  const n=numberOf(value);
  if(n!==null) {
    try{value=new Intl.NumberFormat(hass?.locale?.language||hass?.language,{maximumFractionDigits:1}).format(n);}catch{value=String(n);}
  }
  return [value,state.attributes?.unit_of_measurement].filter(Boolean).join(" ");
}

class UltraCard extends HTMLElement {
  constructor(){
    super();this.pageIndex=0;
    const root=this.attachShadow({mode:"open"}), shell=elem("ha-card"), body=elem("div",undefined,"shell");
    this.header=elem("div",undefined,"head");this.cars=elem("div",undefined,"cars");this.tabs=elem("div",undefined,"tabs");this.tabs.setAttribute("role","tablist");
    this.panel=elem("div",undefined,"page");this.panel.setAttribute("role","tabpanel");
    this.dots=elem("div",undefined,"dots");body.append(this.header,this.cars,this.tabs,this.panel,this.dots);shell.append(body);root.append(elem("style",ultraCSS+LOCATION_CSS),shell);this.mapPeriods=new Map();
    this.swipe=bindSwipe(this.panel,{onSwipe:step=>{if(step)this.go(this.pageIndex+step);},onSettled:()=>this.update()});
    this.tabs.addEventListener("keydown",e=>{if(!["ArrowLeft","ArrowRight","Home","End"].includes(e.key))return;e.preventDefault();this.go(e.key==="Home"?0:e.key==="End"?ULTRA_PAGES.length-1:this.pageIndex+(e.key==="ArrowRight"?1:-1));this.tabs.children[this.pageIndex]?.focus();});
  }
  static getStubConfig(){return {};}
  static getConfigForm(){
    const schema=[{name:"name",selector:{text:{}}},{name:"image_upload",selector:{media:{accept:["image/*"],image_upload:true}}},{name:"interior_image_upload",selector:{media:{accept:["image/*"],image_upload:true}}},{name:"image",selector:{text:{}}},{name:"interior_image",selector:{text:{}}}];
    schema.push({name:"hide_range_explanation",selector:{boolean:{}}},{name:"map_history_hours",selector:{number:{min:0,max:168,step:1,mode:"box",unit_of_measurement:"h"}}});
    for(const [name] of Object.entries(ULTRA_FIELDS))schema.push({name,selector:{entity:{filter:[{domain:name==="vehicle"?["sensor"]:name==="location"?["device_tracker","sensor","person"]:["sensor","binary_sensor","lock","cover","switch","number","input_number","input_boolean","climate","select","device_tracker","light","button"]}]}}});
    return {schema,computeLabel:({name})=>ULTRA_FIELDS[name]??({hide_range_explanation:"Hide range explanation",map_history_hours:"Default location history (hours; 0 = current only, default 8)",name:"Vehicle name (single car)",image_upload:"Upload exterior image",interior_image_upload:"Upload top-view image",image:"Existing exterior image (/local/…)",interior_image:"Existing top-view image (/local/…)"}[name]??name)};
  }
  getCardSize(){return 7;}
  setConfig(config){this.config=validateUltra(config);this.mapPeriods.clear();this.clearLocation();this.navKey=null;this.contentKey=null;this.update();}
  set hass(hass){this._hass=hass;this.update();}
  go(index){
    const next=Math.max(0,Math.min(ULTRA_PAGES.length-1,index));
    if(next===this.pageIndex)return;
    const direction=next>this.pageIndex?1:-1;this.pageIndex=next;this.update();
    if(this.panel.animate&&!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches){
      this.transition?.cancel();
      this.transition=this.panel.animate([{transform:"translateX("+(direction*18)+"px)",opacity:.65},{transform:"translateX(0)",opacity:1}],{duration:180,easing:"ease-out"});
    }
  }

  moreInfo(entity){
    if(this._hass?.states?.[entity])this.dispatchEvent(new CustomEvent("hass-more-info",{detail:{entityId:entity},bubbles:true,composed:true}));
  }
  clearLocation(){this.locationView?.dispose();this.locationView=null;}
  updateLocation(group){
    if(!this.locationView){this.contentKey=null;this.childrenCards=[];this.locationView=new LocationMapView(this.mapPeriods);this.panel.replaceChildren(this.locationView.root);}
    this.locationView.update(this._hass,group.id,group.settings.location,group.settings.map_history_hours??this.config.map_history_hours??DEFAULT_MAP_HOURS);
  }

  updateRangeDetails(attrs){
    const key=JSON.stringify([attrs.range_basis,attrs.full_range,attrs.factory_range,attrs.learned_ranges,attrs.comparable_temperature_samples,attrs.outside_temperature_c,attrs.charge_reference_source]);
    if(key===this.rangeDetailsKey)return;
    this.rangeDetailsKey=key;
    this.rangeDetails.replaceChildren();
    const details=elem("summary","Why this range?");this.rangeDetails.append(details,elem("p",RANGE_BASIS[attrs.range_basis]??"Uses the EV Analytics range sensor.","hint"));
    if(numberOf(attrs.full_range)!==null)this.rangeDetails.append(elem("p","Equivalent at 100%: "+Math.round(attrs.full_range)+" km","hint"));
    if(numberOf(attrs.factory_range)!==null)this.rangeDetails.append(elem("p","Vehicle-reported range: "+Math.round(attrs.factory_range)+" km","hint"));
    if(numberOf(attrs.learned_ranges)!==null)this.rangeDetails.append(elem("p","Learning samples: "+attrs.learned_ranges,"hint"));
    if(attrs.range_basis==="learned_temperature"&&numberOf(attrs.comparable_temperature_samples)!==null)this.rangeDetails.append(elem("p","Similar-temperature samples: "+attrs.comparable_temperature_samples,"hint"));
    if(numberOf(attrs.outside_temperature_c)!==null)this.rangeDetails.append(elem("p","Outdoor temperature: "+attrs.outside_temperature_c+" °C","hint"));
    if(attrs.charge_reference_source)this.rangeDetails.append(elem("p","Charge reference: "+chargeSource(attrs.charge_reference_source),"hint"));
  }

  update(){
    // HA may publish a state while the finger is on a child. Do not remove
    // that touch target until the gesture settles. The newest hass is kept.
    if(!this.config||this.swipe?.isActive())return;
    const vehicles=ultraVehicles(this._hass,this.config);
    const group=vehicles.find(g=>g.id===this.selected)??vehicles[0];this.selected=group?.id;
    const key=JSON.stringify([vehicles.map(g=>[g.id,g.name]),this.selected,this.pageIndex]);
    if(key!==this.navKey){
      this.navKey=key;
      const title=elem("div");title.append(elem("div","EV Analytics / Garage","section-label"),elem("h2",group?.name??"Vehicle Ultra"));
      this.header.replaceChildren(title,elem("span","EV","badge"));
      this.cars.replaceChildren(...(vehicles.length>1?vehicles.map(g=>{const b=action(g.name,"",()=>{this.selected=g.id;this.update();});b.textContent=g.name;b.setAttribute("aria-pressed",String(g.id===this.selected));return b;}):[]));
      this.tabs.replaceChildren(...ULTRA_PAGES.map(([id,label,ico],i)=>{const b=action(label,"",()=>this.go(i));b.append(icon(ico),elem("span",label));b.setAttribute("role","tab");b.setAttribute("aria-selected",String(i===this.pageIndex));b.tabIndex=i===this.pageIndex?0:-1;return b;}));
      const prev=action("Previous page","arrow",()=>this.go(this.pageIndex-1));prev.textContent="‹";prev.disabled=this.pageIndex===0;
      const next=action("Next page","arrow",()=>this.go(this.pageIndex+1));next.textContent="›";next.disabled=this.pageIndex===ULTRA_PAGES.length-1;
      this.dots.replaceChildren(prev,...ULTRA_PAGES.map(([,label],i)=>{const b=action(label,"dot",()=>this.go(i));b.append(elem("span"));b.setAttribute("aria-current",String(i===this.pageIndex));return b;}),next);
      this.panel.setAttribute("aria-label",ULTRA_PAGES[this.pageIndex][1]);
    }
    this.panel.setAttribute("class",this.pageIndex===4?"page map-page":this.pageIndex===0?"page overview-page":"page");
    if(this.pageIndex!==4||!group)this.clearLocation();
    if(!group){this.contentKey=null;this.childrenCards=[];this.panel.replaceChildren(elem("p","Set up EV Analytics for at least one vehicle. If a vehicle battery sensor is selected, it must come from EV Analytics.","hint"));return;}
    if(this.pageIndex===4){this.updateLocation(group);return;}
    const settings=group.settings, ids=group.entities,hass=this._hass;
    const panelKey=JSON.stringify([group.id,this.pageIndex,settings,ids,this.config.hide_range_explanation]);
    if(this.pageIndex===2){
      if(this.contentKey!==panelKey){this.contentKey=panelKey;this.childrenCards=[];
        for(const [tag,cfg] of [["ev-trip-analytics",{distance:ids.trip_distance,energy:ids.trip_energy,consumption:ids.trip_consumption,duration:ids.trip_duration,cost:ids.trip_cost,allocated_cost:ids.ledger_last_trip_cost,allocated_cost_per_km:ids.ledger_last_trip_cost_per_km,ledger_avg_cost:ids.ledger_avg_cost_per_100km,ledger_price:ids.ledger_price_per_kwh,ledger_value:ids.ledger_battery_value,ledger_price_coverage:ids.ledger_price_coverage,ledger_distance_coverage:ids.ledger_trip_coverage,trip_history:ids.trip_history}],
          ["ev-energy-statistics",{driving_energy_total:ids.driving_energy,trip_history:ids.trip_history}]]) {
          const card=document.createElement(tag);card.setConfig(cfg);this.childrenCards.push(card);
        }
        this.rangeDetails=elem("details");this.rangeDetailsKey=null;
        this.panel.replaceChildren(...this.childrenCards);
        if(!(settings.hide_range_explanation??this.config.hide_range_explanation)&&ids.range)this.panel.append(this.rangeDetails);
      }
      for(const card of this.childrenCards)card.hass=hass;
      if(!(settings.hide_range_explanation??this.config.hide_range_explanation)&&ids.range)this.updateRangeDetails(hass?.states?.[ids.range]?.attributes??{});
      return;
    }
    this.childrenCards=[];
    const values=Object.fromEntries([...new Set([...Object.values(ids),...ULTRA_KEYS.map(k=>settings[k]),...(settings.markers??[]).map(m=>m.entity)].filter(Boolean))].map(id=>[id,formatUltra(hass,id)]));
    const attrs=hass?.states?.[ids.range]?.attributes??{};
    const charges=hass?.states?.[ids.charge_history]?.attributes?.charges;
    const dataKey=JSON.stringify([panelKey,values,attrs.range_basis,attrs.full_range,attrs.factory_range,attrs.learned_ranges,attrs.comparable_temperature_samples,attrs.outside_temperature_c,attrs.charge_reference_source,attrs.charge_reference_at,charges]);
    if(this.contentKey===dataKey)return;
    const chargeWasOpen=this.lastPanel===panelKey&&this.chargeDetails?.open;
    this.contentKey=dataKey;this.lastPanel=panelKey;this.panel.replaceChildren();
    const chips=(items)=>{const row=elem("div",undefined,"chips");for(const [field,label,ico] of items){
      if(!settings[field])continue;const chip=action(label+" details","chip",()=>this.moreInfo(settings[field]));chip.append(icon(ico),elem("div",label,"small"),elem("div",values[settings[field]],"state"));row.append(chip);
    }return row;};
    const metrics=(items)=>{const row=elem("div",undefined,"metrics");for(const [label,id] of items){if(!id)continue;const box=elem("div",undefined,"metric");box.append(elem("div",label,"small"),elem("div",values[id],"metric-value"));row.append(box);}return row;};
    const battery=()=>{
      const b=elem("div",undefined,"battery"),heading=elem("div",undefined,"battery-head");
      const soc=read(hass,ids.soc),valid=soc.value!==null&&soc.value<=100&&(!soc.unit||soc.unit==="%");
      const left=elem("div"),right=elem("div",undefined,"right");left.append(elem("div","Battery","small"),elem("div",valid?values[ids.soc]:"—","big"));right.append(elem("div","Realistic range","small"),elem("div",values[ids.range]??"—","big"));
      heading.append(left,right);b.append(heading);if(valid){const track=elem("div",undefined,"bar"),fill=elem("div",undefined,"fill");fill.setAttribute("style","width:"+soc.value+"%");track.setAttribute("role","progressbar");track.setAttribute("aria-label","Battery");track.setAttribute("aria-valuenow",soc.value);track.setAttribute("aria-valuemin","0");track.setAttribute("aria-valuemax","100");track.append(fill);b.append(track);}return b;
    };
    if(this.pageIndex===0){
      const statuses=chips([["lock","Lock","mdi:lock-outline"],["doors","Doors","mdi:car-door"],["ignition","Ready","mdi:power"],["plug","Cable","mdi:power-plug"],["charging","Charging","mdi:lightning-bolt"]]);if(statuses.children.length)this.panel.append(statuses);
      const hero=elem("div",undefined,"hero");if(settings.image){const img=elem("img");img.src=settings.image;img.alt=group.name;img.addEventListener("error",()=>hero.replaceChildren(fallbackCar()));hero.append(img);}else hero.append(fallbackCar());
      this.panel.append(hero,battery(),metrics([["Odometer",ids.odometer],["Since last charge",ids.since_charge],["Predicted consumption",ids.expected_consumption]]));
    }else if(this.pageIndex===1){
      const markers=[...INTERIOR_MARKERS.filter(([k])=>settings[k]).map(([k,x,y,label])=>({label,entity:settings[k],x,y})),...(settings.markers??[])];
      if(settings.interior_image){const frame=elem("div",undefined,"interior"),img=elem("img");img.src=settings.interior_image;img.alt=group.name+" interior";frame.append(img);
        for(const m of markers){const badge=action(m.label+" details","marker",()=>this.moreInfo(m.control??m.entity));badge.setAttribute("style","left:"+m.x+"%;top:"+m.y+"%");badge.append(elem("span",m.label,"small"),elem("strong",values[m.entity]??"—"));frame.append(badge);}
        img.addEventListener("error",()=>{frame.hidden=true;});this.panel.append(frame);
      }
      if(markers.length){
        const tiles=elem("div",undefined,"metrics");
        for(const m of markers){const tile=action(m.label+" details","metric",()=>this.moreInfo(m.control??m.entity));tile.append(elem("div",m.label,"small"),elem("div",values[m.entity]??"—","metric-value"));tiles.append(tile);}
        this.panel.append(tiles,elem("p","Tap a marker to open its Home Assistant detail or control dialog.","hint"));
      }
      else this.panel.append(elem("p","Add interior entities in the card editor. An optional top-view image displays their live status as overlays.","hint"));
    }else{
      this.panel.append(battery(),chips([["charging","Charging","mdi:lightning-bolt"],["plug","Cable","mdi:power-plug"]]),metrics([["Charging power",settings.charge_power],["Target",settings.charge_target],["Time remaining",settings.charge_time],["Outdoor temperature",settings.outdoor_temperature]]));
      if(!settings.charge_power&&!settings.charge_time&&!settings.charge_target)this.panel.append(elem("p","Map optional charging sensors in the card editor for live power, target and remaining time.","hint"));
      if(ids.charge_history){
        this.panel.append(metrics([["Last observed battery gain (est.)",ids.last_charge_stored],["Observed EVCC grid energy",ids.last_charge_grid],["Last observed charge cost (est.)",ids.last_charge_cost],["Observed EVCC cost",ids.last_charge_observed_cost],["EVCC reported session cost",ids.last_charge_evcc_reported_cost],["EVCC reported average rate",ids.last_charge_evcc_reported_rate]]));
        const journal=elem("details");journal.open=!!chargeWasOpen;
        this.chargeDetails=journal;journal.append(elem("summary","Charging history"));
        const list=Array.isArray(charges)?charges.slice(-12).reverse():[];
        for(const entry of list){
          const line=elem("div",undefined,"metric"),source=chargeSource(entry.source);
          const formatValue=(n,unit)=>numberOf(n)===null?"—":Number(n).toFixed(2)+" "+unit;
          const timestamp=dateText(entry.end,hass?.locale?.language||hass?.language,hass?.config?.time_zone)??"";
          line.append(elem("div",source+" · "+timestamp,"small"),
            elem("div",formatValue(entry.start_soc,"%")+" → "+formatValue(entry.end_soc,"%"),"metric-value"),
            elem("div","Battery gain: "+formatValue(entry.stored_kwh,"kWh")+" · Observed grid: "+formatValue(entry.observed_grid_kwh,"kWh"),"small"),
            elem("div","Estimated grid: "+formatValue(entry.estimated_grid_kwh,"kWh")+" · Estimated cost: "+formatValue(entry.estimated_cost,entry.currency??""),"small"),
            elem("div","Cost of observed EVCC energy: "+formatValue(entry.observed_cost,entry.currency??""),"small"));
          if(numberOf(entry.evcc_reported_cost)!==null||numberOf(entry.evcc_reported_rate)!==null)
            line.append(elem("div","EVCC reported: "+formatValue(entry.evcc_reported_cost,entry.currency??"")+" · "+formatValue(entry.evcc_reported_rate,(entry.currency??"")+"/kWh"),"small"));
          if(entry.price_source==="manual")line.append(elem("div","Manual tariff: "+formatValue(entry.price_per_kwh,(entry.currency??"")+"/kWh"),"small"));
          if(entry.source!=="evcc"&&numberOf(entry.estimated_grid_kwh)!==null){
            const editor=priceEditor(this,hass,group.id,"charge",entry.record_id,entry.price_per_kwh,entry.currency);
            if(editor)line.append(editor);
          }
          journal.append(line);
        }
        if(!list.length)journal.append(elem("p","No qualified charging event has been observed yet.","hint"));
        journal.append(elem("p","SOC-inferred charges are not necessarily public charges. EVCC meter readings cover only observed charging intervals. EVCC reported costs are the latest matched session values; manual and configured tariffs remain estimates.","hint"));
        this.panel.append(journal);
      }
      this.panel.append(elem("p","Displays vehicle data only. No charging or vehicle commands are sent automatically.","hint"));
    }
  }
}

export function registerCards(registry = window.customElements) {
  const ultraTag = "ev-vehicle-ultra";
  const legacyTags = new Set([ultraTag, ...Object.values(DEFINITIONS).map(({tag}) => tag)]);
  window.customCards ??= [];
  // Hide old types only from the picker. Saved cards still resolve and can be edited.
  // Remove our stale descriptors if an earlier module registered them first.
  for (let i=window.customCards.length-1;i>=0;i--) {
    if (legacyTags.has(window.customCards[i]?.type)) window.customCards.splice(i,1);
  }
  for (const [kind, {tag}] of Object.entries(DEFINITIONS)) {
    if (!registry.get(tag)) registry.define(tag, class extends AnalyticsCard { static kind = kind; });
  }
  if (!registry.get(ultraTag)) registry.define(ultraTag, UltraCard);
  const wallboxTag="ev-wallbox-studio";
  if(!registry.get(wallboxTag))registry.define(wallboxTag,createWallboxCard({imagePath,ultraVehicles}));
  if(!window.customCards.some(card=>card.type===wallboxTag))window.customCards.push({type:wallboxTag,name:"EV Analytics: Wallbox Live Studio",description:"EVCC charging session, charge mode and departure plan",preview:true});
  const studioTag="ev-vehicle-studio";
  const studioDeps={elem,icon,action,numberOf,read,formatUltra,ultraVehicles,validateUltra,imagePath,fallbackCar,LocationMapView,LOCATION_CSS,priceEditor,chargeSource,dateText,readTripHistory,compareTemperatures,RANGE_BASIS,ULTRA_FIELDS,bindSwipe};
  if(!registry.get(studioTag))registry.define(studioTag,createStudioCard(studioDeps));
  for (const [mode,title,description] of [
    ["controls","Studio Vehicle Controls","Standalone top-view vehicle controls"],
    ["statistics","Studio Statistics","Standalone trip, consumption and charging analysis"],
  ]){
    const type="ev-studio-"+mode;
    if(!registry.get(type)){
      const Card=createStudioCard(studioDeps,mode);
      if(mode==="statistics")delete Card.getConfigElement;
      registry.define(type,Card);
    }
    if(!window.customCards.some(card=>card.type===type))window.customCards.push({type,name:"EV Analytics: "+title,description,preview:true});
  }
  if(!window.customCards.some(card=>card.type===studioTag))window.customCards.push({type:studioTag,name:"EV Analytics: Studio Dashboard",description:"Premium two-page vehicle overview and controls, charging animation, insights and location",preview:true});

}
if (typeof window !== "undefined" && window.customElements) registerCards();
