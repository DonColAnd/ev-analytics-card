import test from "node:test";
import assert from "node:assert/strict";

class Element {
  constructor() { this.children = []; this.attributes = {}; this.textContent = ""; }
  attachShadow() { return this.shadowRoot = new Element(); }
  setAttribute(name, value) { this.attributes[name] = value; }
  removeAttribute(name) { delete this.attributes[name]; }
  append(...children) { this.children.push(...children); }
  replaceChildren(...children) { this.children = children; }
}
const registry = new Map();
globalThis.HTMLElement = Element;
globalThis.document = { createElement: () => new Element() };
globalThis.window = { customElements: { get: k => registry.get(k), define: (k,v) => registry.set(k,v) } };
const { numberOf, readTrip, validateConfig, statisticsConfig, registerCards, autoEntities, readTripHistory, compareTemperatures } = await import("../custom_components/ev_analytics/ev-analytics-card.js");
const state = (state, unit_of_measurement, state_class) => ({state, attributes:{unit_of_measurement,state_class}});
const trip = { distance: "sensor.distance", energy: "sensor.energy", price_per_kwh: .30 };
const hass = { language:"en", states: {"sensor.distance":state("20","km"),"sensor.energy":state("3600","Wh"),"sensor.soc":state("78","%")} };
const text = el => [el.textContent, ...(el.children ?? []).map(text)].join(" ");
const tick = () => new Promise(resolve => setImmediate(resolve));

test("strict state number parsing preserves zero and rejects missing states", () => {
  for (const value of ["unavailable", "unknown", "", "  ", null, true, Infinity, []]) assert.equal(numberOf(value), null);
  assert.equal(numberOf("0"), 0);
});
test("trip consumption and cost normalize energy and distance units", () => {
  const values = readTrip(trip, hass);
  assert.equal(values.consumption.value, 18);
  assert.equal(values.cost.value, 1.08);
  assert.equal(values.cost.unit, "EUR");
  const imperial = { states: { ...hass.states, "sensor.distance":state("10","mi") } };
  assert.ok(Math.abs(readTrip(trip,imperial).consumption.value - (3.6/16.09344)*100) < 1e-8);
});
test("missing units, unavailable readings, and zero distance don't fabricate results", () => {
  const values = readTrip(trip, {states:{"sensor.distance":state("0","km"),"sensor.energy":state("3.6","") } });
  assert.equal(values.consumption.value,null);
  assert.equal(values.cost.value,null);
  const zero = readTrip(trip,{states:{"sensor.distance":state("0","km"),"sensor.energy":state("0","kWh")}});
  assert.equal(zero.consumption.value,null);
  assert.equal(zero.cost.value,0);
});
test("direct consumption sensor takes precedence", () => {
  const values=readTrip({...trip,consumption:"sensor.efficiency"},{states:{...hass.states,"sensor.efficiency":state("16","kWh/100 km")}});
  assert.equal(values.consumption.value,16);
  assert.equal(values.consumption.estimated,undefined);
});
test("configuration rejects invalid domains, units are left to data, and chart uses recorder changes", () => {
  assert.throws(() => validateConfig({soc:"switch.car"},"vehicle"));
  assert.throws(() => validateConfig({soc:["sensor.car"]},"vehicle"));
  assert.throws(() => validateConfig({image:"https://example.com/image.jpg"},"vehicle"));
  assert.throws(() => validateConfig({price_per_kwh:-1},"trip"));
  assert.throws(() => validateConfig({days_to_show:9999},"energy"));
  const c=validateConfig({driving_energy_total:"sensor.driving_energy",period:"week"},"energy");
  assert.deepEqual(statisticsConfig(c),{type:"statistics-graph",chart_type:"bar",stat_types:["change"],
    entities:[{entity:"sensor.driving_energy"}],period:"week",days_to_show:56,hide_legend:true});
});
test("all cards register once and can be created through the HA card interface", () => {
  registerCards();
  assert.equal(window.customCards.length,3);
  assert.equal(registry.size,3);
  for (const C of registry.values()) {
    assert.ok(C.getConfigForm().schema.length > 1);
    const card = new C();
    card.hass = hass;
    card.setConfig(C.getStubConfig());
    assert.match(text(card.shadowRoot), /EV Analytics/);
  }
});
test("vehicle and trip render values and react to changed Home Assistant states", () => {
  const Vehicle=registry.get("ev-vehicle-overview");
  const card=new Vehicle();
  card.setConfig({soc:"sensor.soc", name:"<b>BYD</b>"});
  card.hass=hass;
  assert.equal(card.header.children[1].textContent,"<b>BYD</b>");
  assert.match(text(card.list),/78 %/);
  assert.equal(card.meter.value,78);
  card.hass={...hass,states:{"sensor.soc":state("unavailable","%")}};
  assert.match(text(card.list),/—/);
  assert.equal(card.meter.hidden,true);
  const Trip=registry.get("ev-trip-analytics");
  const t=new Trip(); t.setConfig(trip); t.hass=hass;
  assert.match(text(t.list),/18 kWh\/100 km/);
  assert.match(text(t.list),/1.08 EUR/);
});
test("energy card mounts native graph and passes live HA object", async () => {
  let received;
  window.loadCardHelpers = async () => ({createCardElement: c => { received=c; return new Element(); }});
  const Energy=registry.get("ev-energy-statistics");
  const card=new Energy(); card.setConfig({driving_energy_total:"sensor.counter",period:"month"});
  card.hass={...hass,states:{"sensor.counter":state("20","kWh","total_increasing")}};
  await tick();
  assert.equal(card.graphSlot.children.length,1);
  assert.equal(card.graph.hass,card._hass);
  assert.equal(received.period,"month");
  assert.equal(card.hint.hidden,true);
});
test("pending graph can't attach after its configuration is replaced", async () => {
  let resolve;
  window.loadCardHelpers = () => new Promise(r=>{resolve=r;});
  const Energy=registry.get("ev-energy-statistics");
  const card=new Energy(); card.setConfig({driving_energy_total:"sensor.old"}); card.setConfig({});
  resolve({createCardElement: () => { throw Error("Stale graph must not be used"); }});
  await tick();
  assert.equal(card.graphSlot.children.length,0);
  assert.match(card.hint.textContent,/Select a cumulative/);
});

test("cards bind automatically for one integration vehicle; two vehicles require selection", () => {
  const one={state:"78",attributes:{unit_of_measurement:"%",ev_analytics_key:"soc",ev_analytics_vehicle:"car1"}};
  const source={states:{"sensor.ev_battery":one}};
  assert.deepEqual(autoEntities(source,"vehicle"),{soc:"sensor.ev_battery"});
  const card=new (registry.get("ev-vehicle-overview"))();
  card.setConfig({}); card.hass=source;
  assert.match(text(card.list),/78 %/);
  const two={states:{...source.states,"sensor.ev_battery_other":{...one,attributes:{...one.attributes,ev_analytics_vehicle:"car2"}}}};
  assert.deepEqual(autoEntities(two,"vehicle"),{});
});

test("range explanation is collapsed by default and stays open across state updates", () => {
  const Vehicle=registry.get("ev-vehicle-overview");
  const card=new Vehicle();
  card.setConfig({range:"sensor.range"});
  const src={state:"120",attributes:{unit_of_measurement:"km",range_basis:"learned_temperature",
    full_range:300,learned_ranges:8,comparable_temperature_samples:3,outside_temperature_c:0,
    factory_range:145,soc_updated:"2026-12-17T17:00:00Z"}};
  card.hass={...hass, states:{"sensor.range":src}};
  assert.equal(card.detailTitle.textContent,"Why this range?");
  assert.notEqual(card.details.open,true);
  assert.match(text(card.detailContent),/similar temperatures/);
  assert.match(text(card.detailContent),/145 km/);
  assert.match(text(card.detailContent),/0 °C/);
  card.details.open=true;
  card.hass={...hass, states:{"sensor.range":{...src,state:"121"}}};
  assert.equal(card.details.open,true);
});
test("temperature comparison needs three trips of each temperature in the same distance band", () => {
  const cold={km:22,kwh:5,temp:3};
  const warm={km:24,kwh:4,temp:18};
  assert.deepEqual(compareTemperatures([cold,cold,cold,warm,warm,{...warm,km:55}]),[]);
  const result=compareTemperatures([cold,{...cold,km:29},cold,warm,warm,warm,{...warm,temp:null}]);
  assert.equal(result.length,1);
  assert.equal(result[0].coldCount,3);
  assert.equal(result[0].warmCount,3);
  assert.ok(Math.abs(result[0].cold-100*15/73)<1e-10);
  assert.ok(Math.abs(result[0].warm-100*12/72)<1e-10);
});
test("trip log shows missing energy as missing, not zero consumption", () => {
  const journal={state:"2",attributes:{trips:[{end:1797526800,km:14,min:25,temp_c:0,kwh:null},{end:1797526801,km:20,min:30,temp_c:18,kwh:4}]}};
  const source={...hass,states:{...hass.states,"sensor.trips":journal}};
  const trips=readTripHistory(source,"sensor.trips");
  assert.equal(trips[0].km,20);
  assert.equal(trips[1].temp,0);
  assert.equal(trips[1].kwh,null);
  const card=new (registry.get("ev-trip-analytics"))();
  card.setConfig({trip_history:"sensor.trips"});
  card.hass=source;
  assert.equal(card.detailTitle.textContent,"Trip log");
  assert.match(text(card.detailContent),/0 °C/);
  assert.match(text(card.detailContent),/—/);
  assert.match(text(card.detailContent),/Est. kWh\/100 km/);
});
