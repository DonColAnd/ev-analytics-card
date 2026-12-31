import test from "node:test";
import assert from "node:assert/strict";

class Element {
  constructor() { this.children = []; this.attributes = {}; this.textContent = ""; this.listeners = {}; this.style={}; }
  attachShadow() { return this.shadowRoot = new Element(); }
  addEventListener(name, callback) { this.listeners[name] = callback; }
  setAttribute(name, value) { this.attributes[name] = value; }
  removeAttribute(name) { delete this.attributes[name]; }
  append(...children) { this.children.push(...children); }
  replaceChildren(...children) { this.children = children; }
}
const registry = new Map();
globalThis.HTMLElement = Element;
globalThis.document = { createElement: tag => registry.has(tag) ? new (registry.get(tag))() : new Element() };
globalThis.window = { customElements: { get: k => registry.get(k), define: (k,v) => registry.set(k,v) } };
const { numberOf, readTrip, validateConfig, statisticsConfig, registerCards, autoEntities, readTripHistory, compareTemperatures, validateUltra, ultraVehicles, swipeDirection, bindSwipe } = await import("../custom_components/ev_analytics/ev-analytics-card.js");
const state = (state, unit_of_measurement, state_class) => ({state, attributes:{unit_of_measurement,state_class}});
const trip = { distance: "sensor.distance", energy: "sensor.energy", price_per_kwh: .30 };
const hass = { language:"en", states: {"sensor.distance":state("20","km"),"sensor.energy":state("3600","Wh"),"sensor.soc":state("78","%")} };
const text = el => [el.textContent, ...(el.children ?? []).map(text)].join(" ");
const tick = () => new Promise(resolve => setImmediate(resolve));

const {vehicleFreshness}=await import("../custom_components/ev_analytics/studio-card.js");
test("vehicle data age uses configured provider rather than HA last_updated",()=>{
 const ids={polling_profile:"sensor.poll"}, timestamp="2026-12-30T16:41:08+00:00";
 const h={states:{"sensor.poll":{state:"control_parked_push",last_updated:"2026-12-30T22:11:47Z",attributes:{poll_vehicle_timestamp_configured:true,poll_vehicle_timestamp:timestamp,poll_vehicle_data_age:19800}}}};
 assert.deepEqual(vehicleFreshness(h,ids),{timestamp,minutes:330});
 h.states["sensor.poll"].attributes.poll_vehicle_timestamp=null;
 assert.deepEqual(vehicleFreshness(h,ids),{timestamp:null,minutes:null});
 h.states["sensor.poll"].attributes.poll_vehicle_timestamp_configured=false;
 assert.equal(vehicleFreshness(h,ids),null);
});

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
test("the picker lists only Studio cards while all existing card types still render", () => {
  const unrelated={type:"example-custom-card"};
  window.customCards.push(unrelated,{type:"ev-vehicle-ultra"},{type:"ev-vehicle-overview"},{type:"ev-trip-analytics"},{type:"ev-energy-statistics"});
  registerCards();
  registerCards();
  assert.deepEqual(window.customCards.filter(c=>c!==unrelated).map(c=>c.type).sort(),
    ["ev-studio-controls","ev-studio-statistics","ev-vehicle-studio","ev-wallbox-studio"]);
  assert.ok(window.customCards.includes(unrelated));
  assert.equal(registry.size,8);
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

test("Ultra groups vehicles and never mixes per-vehicle sources", () => {
  const battery=(group,name,source)=>({state:"77",attributes:{ev_analytics_key:"soc",ev_analytics_vehicle:group,ev_analytics_name:name,ev_analytics_sources:{ignition:source},unit_of_measurement:"%"}});
  const data={states:{"sensor.a":battery("a","BYD","binary_sensor.byd_ready"),"sensor.b":battery("b","Ford","binary_sensor.ford_ready")}};
  const cfg=validateUltra({image:"/local/single.webp",vehicles:{"sensor.b":{image:"/local/ford.webp",lock:"binary_sensor.ford_lock"}}});
  const cars=ultraVehicles(data,cfg);
  assert.equal(cars.length,2);
  assert.equal(cars[0].settings.ignition,"binary_sensor.byd_ready");
  assert.equal(cars[0].settings.image,undefined);
  assert.equal(cars[1].settings.image,"/local/ford.webp");
  assert.equal(cars[1].settings.lock,"binary_sensor.ford_lock");
  assert.equal(cars[0].settings.lock,undefined);
  assert.equal(ultraVehicles(data,{vehicle:"sensor.b",image:"/local/ford.webp"})[0].settings.image,"/local/ford.webp");
  assert.equal(ultraVehicles(data,{vehicle:"sensor.missing"}).length,0);
});
test("Ultra rejects unsafe image URLs and invalid marker positions",()=>{
  assert.throws(()=>validateUltra({image:"https://evil.example/a"}));
  assert.throws(()=>validateUltra({markers:[{entity:"sensor.x",label:"Door",x:101,y:50}]}));
  assert.throws(()=>validateUltra({vehicles:{"sensor.x":{charging:"script.x"}}}));
  assert.equal(validateUltra({markers:[{entity:"sensor.x",label:"Door",x:20,y:80}]}).markers[0].x,20);
});
test("Ultra swipe distinguishes horizontal travel from vertical scroll",()=>{
  assert.equal(swipeDirection(-60,10),1);
  assert.equal(swipeDirection(90,20),-1);
  assert.equal(swipeDirection(30,2),0);
  assert.equal(swipeDirection(90,120),0);
});
test("Ultra card switches live vehicles, swipes and retains the selected page on HA updates",()=>{
  const make=(key,group,name,n,unit)=>({state:String(n),attributes:{ev_analytics_key:key,ev_analytics_vehicle:group,ev_analytics_name:name,unit_of_measurement:unit}});
  const source={...hass,states:{"sensor.a":make("soc","a","BYD",77,"%"),"sensor.b":make("soc","b","Ford",32,"%"),
    "sensor.ar":make("range","a","BYD",231,"km"),"sensor.br":make("range","b","Ford",99,"km"),
    "sensor.ad":make("trip_distance","a","BYD",12,"km"),"sensor.bd":make("trip_distance","b","Ford",29,"km"),
    "binary_sensor.door":{state:"off",attributes:{device_class:"door"}}}};
  const card=new (registry.get("ev-vehicle-ultra"))();card.setConfig({vehicles:{"sensor.a":{front_left:"binary_sensor.door"}}});card.hass=source;
  assert.match(text(card.panel),/77 %/);assert.match(text(card.panel),/231 km/);
  card.panel.listeners.pointerdown({button:0,pointerId:1,clientX:200,clientY:100});
  card.panel.listeners.pointerup({pointerId:1,clientX:100,clientY:110});
  assert.equal(card.pageIndex,1);assert.match(text(card.panel),/Closed/);
  card.go(2);assert.match(text(card.childrenCards[0].shadowRoot),/12 km/);
  card.cars.children[1].listeners.click();assert.match(text(card.childrenCards[0].shadowRoot),/29 km/);
  card.hass={...source,states:{...source.states,"sensor.bd":make("trip_distance","b","Ford",30,"km")}};
  assert.equal(card.pageIndex,2);assert.match(text(card.childrenCards[0].shadowRoot),/30 km/);
  card.go(3);assert.match(text(card.panel),/32 %/);assert.match(text(card.panel),/99 km/);
  card.go(99);assert.equal(card.pageIndex,4);
});

test("Location history uses only the chosen vehicle tracker and defaults to 8 hours",async()=>{
  const {locationAvailable,locationMapConfig}=await import("../custom_components/ev_analytics/ev-analytics-card.js");
  const tracker={state:"not_home",attributes:{latitude:0,longitude:10},last_updated:"2026-12-17T17:00:00Z"};
  const a={state:"77",attributes:{ev_analytics_key:"soc",ev_analytics_vehicle:"a",ev_analytics_name:"BYD",ev_analytics_sources:{location:"device_tracker.car_a"},unit_of_measurement:"%"}};
  const b={state:"30",attributes:{...a.attributes,ev_analytics_vehicle:"b",ev_analytics_name:"Ford",ev_analytics_sources:{location:"device_tracker.car_b"}}};
  const data={...hass,states:{"sensor.a":a,"sensor.b":b,"device_tracker.car_a":tracker,"device_tracker.car_b":{...tracker,attributes:{latitude:20,longitude:40}}}};
  assert.equal(locationAvailable(data,"device_tracker.car_a"),true);
  assert.equal(locationAvailable({states:{"device_tracker.bad":{...tracker,attributes:{latitude:95,longitude:1}}}},"device_tracker.bad"),false);
  assert.equal(locationAvailable({states:{"device_tracker.bad":{...tracker,state:"unavailable"}}},"device_tracker.bad"),false);
  assert.throws(()=>locationMapConfig("binary_sensor.someone"));
  assert.equal(locationMapConfig("person.example_vehicle").entities[0].entity,"person.example_vehicle");
  assert.equal(locationMapConfig("device_tracker.car_a").hours_to_show,8);
  assert.equal(locationMapConfig("device_tracker.car_a",0).hours_to_show,0);
  assert.equal(locationMapConfig("device_tracker.car_a",17).hours_to_show,17);
  for(const hours of [-1,169,1.5,"8",null,NaN])assert.throws(()=>validateUltra({map_history_hours:hours}));
  assert.throws(()=>validateUltra({vehicles:{"sensor.a":{map_history_hours:200}}}));
  assert.equal(locationMapConfig("device_tracker.car_a").show_all,false);
  const selected=[];
  window.loadCardHelpers=async()=>({createCardElement:config=>{selected.push(config);return new Element();}});
  const card=new (registry.get("ev-vehicle-ultra"))();card.setConfig({});card.hass=data;card.go(4);await tick();
  assert.equal(selected[0].entities[0].entity,"device_tracker.car_a");
  assert.equal(selected[0].hours_to_show,8);assert.match(card.locationView.note.textContent,/Recorded positions/);
  const first=card.locationView.mapCard;card.hass={...data,states:{...data.states,"device_tracker.car_a":{...tracker,attributes:{latitude:1,longitude:10}}}};
  assert.equal(card.locationView.mapCard,first);
  card.locationView.select.value="24";card.locationView.select.listeners.change();await tick();
  assert.equal(selected[1].hours_to_show,24);assert.equal(selected[1].entities[0].entity,"device_tracker.car_a");
  card.cars.children[1].listeners.click();await tick();
  assert.equal(selected[2].entities[0].entity,"device_tracker.car_b");assert.equal(selected[2].hours_to_show,8);
  card.hass={...data,states:{...data.states,"device_tracker.car_b":{...tracker,state:"unavailable"}}};
  assert.equal(card.locationView.mapCard,null);assert.match(card.locationView.note.textContent,/No valid reported GPS position/);
  card.cars.children[0].listeners.click();await tick();assert.equal(selected[3].hours_to_show,24);
});
test("Uploaded HA images remain same-origin and isolated per vehicle; markers open the selected native dialog",()=>{
  const media={media_content_id:"media-source://image_upload/abc123",media_content_type:"image/png"};
  assert.throws(()=>validateUltra({image_upload:{media_content_id:"https://bad.example/photo"}}));
  const source={...hass,states:{
    "sensor.a":{state:"77",attributes:{ev_analytics_key:"soc",ev_analytics_vehicle:"a",ev_analytics_name:"BYD",ev_analytics_images:{image:"/api/image/serve/abc123/original"},ev_analytics_sources:{front_left:"binary_sensor.door"},unit_of_measurement:"%"}},
    "binary_sensor.door":{state:"off",attributes:{device_class:"door"}},"cover.window":{state:"closed",attributes:{}}
  }};
  const c=validateUltra({interior_image_upload:media,markers:[{entity:"binary_sensor.door",control:"cover.window",label:"Window",x:30,y:30}]});
  const group=ultraVehicles(source,c)[0];
  assert.equal(group.settings.image,"/api/image/serve/abc123/original");
  assert.equal(group.settings.interior_image,"/api/image/serve/abc123/original");
  const card=new (registry.get("ev-vehicle-ultra"))();let event;card.dispatchEvent=(e)=>{event=e;};card.setConfig(c);card.hass=source;card.go(1);
  const frame=card.panel.children[0];assert.equal(frame.children.length,3);
  frame.children[2].listeners.click();
  assert.equal(event.type,"hass-more-info");assert.equal(event.detail.entityId,"cover.window");
});
test("Leaving Location before native map helpers resolve does not mount a stale map",async()=>{
  const tracker={state:"not_home",attributes:{latitude:45,longitude:10}};
  const source={states:{"sensor.ev":{state:"80",attributes:{ev_analytics_key:"soc",ev_analytics_vehicle:"test",ev_analytics_sources:{location:"device_tracker.ev"},unit_of_measurement:"%"}},"device_tracker.ev":tracker}};
  let resolve;window.loadCardHelpers=()=>new Promise(r=>resolve=r);
  const card=new(registry.get("ev-vehicle-ultra"))();card.setConfig({});card.hass=source;card.go(4);card.go(0);
  resolve({createCardElement(){throw Error("Stale map must not be created");}});
  await tick();assert.equal(card.locationView,null);assert.match(text(card.panel),/80 %/);
});

test("Vehicle Ultra shows separate observed grid and estimated charging cost for the selected vehicle",()=>{
  const mk=(key,s,unit,attrs={})=>({state:String(s),attributes:{unit_of_measurement:unit,ev_analytics_key:key,ev_analytics_vehicle:"a",...attrs}});
  const source={...hass,states:{"sensor.a":mk("soc",80,"%"),"sensor.r":mk("range",230,"km"),
    "sensor.charge_history":mk("charge_history",1,"",{charges:[{end:1797500000,source:"soc_inferred",start_soc:70,end_soc:80,stored_kwh:7.48,observed_grid_kwh:null,estimated_grid_kwh:8.31,estimated_cost:4.57,currency:"EUR"}]}),
    "sensor.chcost":mk("last_charge_cost",4.57,"EUR")}};
  const card=new (registry.get("ev-vehicle-ultra"))();card.setConfig({});card.hass=source;card.go(3);
  assert.match(text(card.panel),/Stationary SOC increase/);
  assert.match(text(card.panel),/4.57 EUR/);
  assert.match(text(card.panel),/Observed grid: —/);
  assert.match(text(card.panel),/not necessarily public/);
});

test("Charge and trip price editors save the exact selected vehicle and record",async()=>{
  const mk=(key,s,unit,attrs={})=>({state:String(s),attributes:{unit_of_measurement:unit,ev_analytics_key:key,ev_analytics_vehicle:"vehicle-a",...attrs}});
  const calls=[];
  const h={...hass,config:{currency:"EUR"},callService:async(...args)=>calls.push(args),states:{
    "sensor.a":mk("soc",80,"%"),"sensor.r":mk("range",200,"km"),
    "sensor.ch":mk("charge_history",1,"",{charges:[{record_id:1797500000000,start:1797500000,end:1797500010,source:"soc_inferred",start_soc:70,end_soc:80,stored_kwh:7.48,estimated_grid_kwh:8.31,currency:"EUR"}]}),
    "sensor.trip":mk("trip_history",1,"",{trips:[{record_id:1797500020000,end:1797500020,km:20,kwh:4,currency:"EUR"}]})}};
  const find=(node,cls)=>node.className===cls?node:(node.children??[]).map(c=>find(c,cls)).find(Boolean);
  const card=new (registry.get("ev-vehicle-ultra"))();card.setConfig({});card.hass=h;card.go(3);
  const editor=find(card.panel,"price-editor");assert.ok(editor);
  editor.children[1].value="0.59";await editor.children[2].listeners.click();
  assert.deepEqual(calls[0],["ev_analytics","set_record_price",{entry_id:"vehicle-a",record_type:"charge",record_id:1797500000000,price_per_kwh:.59}]);
  card.go(2);const tripEditor=find(card.childrenCards[0].shadowRoot,"price-editor");assert.ok(tripEditor);
  tripEditor.children[1].value="0.49";await tripEditor.children[2].listeners.click();
  assert.deepEqual(calls[1],["ev_analytics","set_record_price",{entry_id:"vehicle-a",record_type:"trip",record_id:1797500020000,price_per_kwh:.49}]);
});

test("Studio animation is driven by actual active charge, never cable or selected other EV",async()=>{
  const {resolveChargeDisplay}=await import("../custom_components/ev_analytics/studio-card.js");
  const base={config:{currency:"EUR"},states:{"binary_sensor.vehicle":state("off"),"binary_sensor.plug":state("on"),
   "binary_sensor.evcc":state("on"),"binary_sensor.evcc_plug":state("on"),"select.car":state("other"),
   "sensor.wall_power":state("7400","W"),"sensor.wall_mode":state("pv"),"sensor.wall_cost":state("2.50","EUR"),
   "sensor.target":state("80","%"),"binary_sensor.fault":state("off"),"sensor.wall_pv":state("100","%")}};
  const group={settings:{charging:"binary_sensor.vehicle",plug:"binary_sensor.plug",charge_target:"sensor.target",charge_error:"binary_sensor.fault"},
    evcc:{vehicle:"select.car",value:"mine",charging:"binary_sensor.evcc",connected:"binary_sensor.evcc_plug",power:"sensor.wall_power",cost:"sensor.wall_cost",mode:"sensor.wall_mode",pv:"sensor.wall_pv"}};
  assert.equal(resolveChargeDisplay(base,group,62).kind,"waiting");
  assert.equal(resolveChargeDisplay(base,group,62).fields.power,null);
  base.states["select.car"]=state("mine");
  let model=resolveChargeDisplay(base,group,62);
  assert.equal(model.kind,"pv");assert.equal(model.fields.power,7.4);assert.equal(model.fields.cost,2.5);
  base.states["sensor.wall_mode"]=state("minpv");
  assert.equal(resolveChargeDisplay(base,group,62).kind,"active");
  base.states["binary_sensor.fault"]=state("on");
  assert.equal(resolveChargeDisplay(base,group,62).kind,"error");
  assert.equal(resolveChargeDisplay(base,group,62).active,false);
  base.states["binary_sensor.fault"]=state("off");
  base.states["binary_sensor.evcc"]=state("off");
  assert.equal(resolveChargeDisplay(base,group,80).kind,"done");
  base.states["binary_sensor.evcc_plug"]=state("off");
  base.states["binary_sensor.vehicle"]=state("on");
  model=resolveChargeDisplay(base,group,62);
  assert.equal(model.kind,"active");assert.equal(model.fields.power,null);assert.equal(model.fields.mode,null);
  base.states["binary_sensor.vehicle"]=state("off");base.states["binary_sensor.plug"]=state("off");
  assert.equal(resolveChargeDisplay(base,group,62).kind,"idle");
});
test("Studio respects unit conversions, actual end time and unavailable readings",async()=>{
 const {resolveChargeDisplay}=await import("../custom_components/ev_analytics/studio-card.js");
 const group={settings:{charging:"binary_sensor.charge",charge_power:"sensor.power",charge_energy:"sensor.energy",
   charge_time:"sensor.duration",charge_target:"sensor.target",charge_cost:"sensor.cost"}};
 const h={config:{currency:"EUR"},states:{"binary_sensor.charge":state("on"),"sensor.power":state("7000","W"),
   "sensor.energy":state("14800","Wh"),"sensor.duration":{...state("109","min"),last_updated:"2026-12-17T18:25:00Z"},
   "sensor.target":state("80","%"),"sensor.cost":state("unknown","EUR")}};
 const m=resolveChargeDisplay(h,group,62);
 assert.equal(m.kind,"active");assert.equal(m.fields.power,7);assert.equal(m.fields.energy,14.8);
 assert.equal(m.fields.remaining,6540);assert.equal(m.fields.eta,Date.parse("2026-12-17T20:14:00Z"));assert.equal(m.fields.cost,null);
});
test("Studio renders two pages, preserves selectors on SOC update, and confirms safety controls",()=>{
 const mk=(key,s,unit,attrs={})=>({state:String(s),attributes:{unit_of_measurement:unit,ev_analytics_key:key,ev_analytics_vehicle:"studio-a",...attrs}});
 const h={...hass,states:{"sensor.a":mk("soc",62,"%",{ev_analytics_name:"BYD",ev_analytics_sources:{charging:"binary_sensor.charge",plug:"binary_sensor.plug",lock:"lock.byd",charge_target:"sensor.target",charge_power:"sensor.power"}}),
   "sensor.r":mk("range",170,"km"),"sensor.target":state("80","%"),"sensor.power":state("7.4","kW"),
   "binary_sensor.charge":state("off"),"binary_sensor.plug":state("on"),"lock.byd":state("locked")}};
 const card=new (registry.get("ev-vehicle-studio"))();card.setConfig({hide_analytics:true});card.hass=h;
 assert.equal(card.central.attributes["data-state"],"waiting");
 assert.equal(card.track.children.length,2);
 const fill=card.fill,old=card.overview.children.length;
 card.hass={...h,states:{...h.states,"sensor.a":{...h.states["sensor.a"],state:"64"},"binary_sensor.charge":state("on")}};
 assert.equal(card.central.attributes["data-state"],"active");assert.equal(card.fill,fill);assert.equal(card.overview.children.length,old);
 assert.equal(card.bar.attributes["aria-valuenow"],"64");
 card.track.listeners.pointerdown({button:0,pointerId:1,clientX:200,clientY:100});
 card.track.listeners.pointerup({pointerId:1,clientX:90,clientY:101});
 assert.equal(card.pageIndex,1);
 let event;card.dispatchEvent=e=>event=e;const marker=card.markerNodes.find(m=>m.id==="lock");marker.button.listeners.click();
 assert.equal(card.overlay.hidden,false);assert.equal(event,undefined);
 const box=card.overlay.children[0],actions=box.children[2];actions.children[0].listeners.click();assert.equal(event,undefined);
 marker.button.listeners.click();card.overlay.children[0].children[2].children[1].listeners.click();
 assert.equal(event.detail.entityId,"lock.byd");assert.equal(event.type,"hass-more-info");
 assert.equal(card.pageIndex,1);
});
test("Studio never sends a direct vehicle service and maps only this vehicle's selected controls",()=>{
 const mk=(key,group,name,source)=>({state:"62",attributes:{ev_analytics_key:key,ev_analytics_vehicle:group,ev_analytics_name:name,ev_analytics_sources:{climate_control:source},unit_of_measurement:"%"}});
 const h={...hass,callService:()=>{throw Error("No service call expected");},states:{"sensor.a":mk("soc","a","BYD","climate.a"),"sensor.b":mk("soc","b","Ford","climate.b"),"climate.a":state("off"),"climate.b":state("heat")}};
 const card=new(registry.get("ev-vehicle-studio"))();card.setConfig({hide_analytics:true});card.hass=h;let event;card.dispatchEvent=e=>event=e;
 card.markerNodes.find(m=>m.id==="climate_control").button.listeners.click();assert.equal(event.detail.entityId,"climate.a");
 card.cars.children[1].listeners.click();card.markerNodes.find(m=>m.id==="climate_control").button.listeners.click();assert.equal(event.detail.entityId,"climate.b");
});

test("Ultra moves the range explanation to Insights and updates it only for the selected vehicle",()=>{
  const mk=(key,id,value,unit,attrs={})=>({state:String(value),attributes:{ev_analytics_key:key,ev_analytics_vehicle:id,ev_analytics_name:id,unit_of_measurement:unit,...attrs}});
  const h={...hass,states:{"sensor.a":mk("soc","A",75,"%"),"sensor.b":mk("soc","B",40,"%"),
    "sensor.ra":mk("range","A",200,"km",{range_basis:"learned",full_range:267}),
    "sensor.rb":mk("range","B",120,"km",{range_basis:"starting_value",full_range:300})}};
  const C=registry.get("ev-vehicle-ultra"),card=new C();card.setConfig({});card.hass=h;
  assert.doesNotMatch(text(card.panel),/Why this range/);assert.match(text(card.panel),/200 km/);
  card.go(2);assert.match(text(card.panel),/Why this range/);assert.match(text(card.rangeDetails),/267 km/);
  card.rangeDetails.open=true;const original=card.rangeDetails;
  card.hass={...h,states:{...h.states,"sensor.ra":mk("range","A",201,"km",{range_basis:"learned",full_range:268})}};
  assert.equal(card.rangeDetails,original);assert.equal(card.rangeDetails.open,true);assert.match(text(card.rangeDetails),/268 km/);
  card.cars.children[1].listeners.click();assert.match(text(card.rangeDetails),/300 km/);assert.doesNotMatch(text(card.rangeDetails),/268 km/);
  card.setConfig({hide_range_explanation:true});assert.doesNotMatch(text(card.panel),/Why this range/);assert.equal(card.childrenCards.length,2);
  card.go(0);assert.match(text(card.panel),/120 km/);
  card.setConfig({hide_range_explanation:false});card.go(2);assert.match(text(card.panel),/Why this range/);
  assert.ok(C.getConfigForm().schema.some(x=>x.name==="hide_range_explanation"&&x.selector.boolean));
});

test("Studio hides only its range explanation, not forecast, battery, controls, or analytics",()=>{
  const mk=(key,id,value,unit,attrs={})=>({state:String(value),attributes:{ev_analytics_key:key,ev_analytics_vehicle:id,ev_analytics_name:id,unit_of_measurement:unit,...attrs}});
  const h={...hass,states:{"sensor.a":mk("soc","A",75,"%"),"sensor.b":mk("soc","B",40,"%"),"sensor.ra":mk("range","A",200,"km",{range_basis:"learned",full_range:267}),"sensor.rb":mk("range","B",120,"km",{range_basis:"starting_value",full_range:300})}};
  const C=registry.get("ev-vehicle-studio"),card=new C();card.setConfig({});card.hass=h;
  assert.doesNotMatch(text(card.overview),/Why this range/);assert.match(text(card.overview),/200 km/);assert.match(text(card.details.panel),/Why this range/);
  card.setConfig({hide_range_explanation:true});assert.doesNotMatch(text(card.details.panel),/Why this range/);assert.match(text(card.details.panel),/267 km/);
  assert.equal(card.track.children.length,2);assert.equal(card.extras.children.length,1);
  card.cars.children[1].listeners.click();assert.doesNotMatch(text(card.details.panel),/Why this range/);assert.match(text(card.details.panel),/300 km/);
  card.setConfig({hide_range_explanation:false});assert.match(text(card.details.panel),/Why this range/);
  assert.ok(C.getConfigForm().schema.some(x=>x.name==="hide_range_explanation"&&x.selector.boolean));
});

test("Standalone Vehicle Overview can independently hide and restore its range details",()=>{
  const C=registry.get("ev-vehicle-overview"),card=new C();
  card.setConfig({range:"sensor.range"});card.hass={...hass,states:{"sensor.range":state("180","km")}};
  assert.equal(card.details.hidden,false);
  card.setConfig({range:"sensor.range",hide_range_explanation:true});assert.equal(card.details.hidden,true);assert.match(text(card.list),/180 km/);
  card.setConfig({range:"sensor.range",hide_range_explanation:false});assert.equal(card.details.hidden,false);
  assert.ok(C.getConfigForm().schema.some(x=>x.name==="hide_range_explanation"&&x.selector.boolean));
});

test("Swipe touch path survives pointercancel and claims horizontal gestures exactly once",()=>{
  const surface=new Element(),steps=[],previews=[],reset=[];
  const ctl=bindSwipe(surface,{onSwipe:v=>steps.push(v),onDrag:v=>previews.push(v),onReset:()=>reset.push(true)});
  const touch=(x,y,n=1)=>({identifier:n,clientX:x,clientY:y});
  const event=(p,path=[])=>({changedTouches:[p],touches:[p],composedPath:()=>path,cancelable:true,preventDefault(){this.prevented=true;},stopPropagation(){this.stopped=true;}});
  const a=event(touch(220,100));surface.listeners.touchstart(a);
  assert.ok(ctl.isActive());
  surface.listeners.pointercancel({pointerType:"touch",pointerId:1});
  const b=event(touch(145,102));surface.listeners.touchmove(b);
  assert.ok(b.prevented&&b.stopped);assert.deepEqual(previews,[-75]);
  surface.listeners.touchend(event(touch(90,103)));
  assert.deepEqual(steps,[1]);assert.equal(ctl.isActive(),false);
  surface.listeners.pointerup({pointerType:"touch",pointerId:1,clientX:90,clientY:103});
  assert.deepEqual(steps,[1]);
  surface.listeners.touchstart(event(touch(90,100)));
  surface.listeners.touchmove(event(touch(160,101)));
  surface.listeners.touchend(event(touch(200,100)));
  assert.deepEqual(steps,[1,-1]);
  surface.listeners.touchstart(event(touch(220,100)));
  surface.listeners.touchmove(event(touch(160,100)));
  surface.listeners.touchcancel({});
  assert.equal(ctl.isActive(),false);assert.equal(reset.length,1);assert.deepEqual(steps,[1,-1]);
});

test("Swipe preserves vertical scroll, pinches, form fields and native maps, and blocks drag clicks",()=>{
  const surface=new Element(),steps=[];
  bindSwipe(surface,{onSwipe:v=>steps.push(v)});
  const t=(x,y,id=1)=>({identifier:id,clientX:x,clientY:y});
  const e=(p,path=[])=>({changedTouches:[p],touches:[p],composedPath:()=>path,cancelable:true,preventDefault(){this.prevented=true;},stopPropagation(){this.stopped=true;},stopImmediatePropagation(){this.stopped=true;}});
  surface.listeners.touchstart(e(t(200,100)));
  const vertical=e(t(196,170));surface.listeners.touchmove(vertical);surface.listeners.touchend(e(t(100,190)));
  assert.equal(vertical.prevented,undefined);assert.deepEqual(steps,[]);
  for(const node of [{tagName:"INPUT"},{tagName:"SUMMARY"},{hasAttribute:n=>n==="data-no-swipe"}]){
    surface.listeners.touchstart(e(t(200,100),[node]));const move=e(t(100,100));surface.listeners.touchmove(move);
    surface.listeners.touchend(e(t(80,100)));assert.equal(move.prevented,undefined);
  }
  surface.listeners.touchstart(e(t(220,100)));const pinch=e(t(200,100));pinch.touches.push(t(180,100,2));surface.listeners.touchmove(pinch);
  surface.listeners.touchend(e(t(80,100)));assert.deepEqual(steps,[]);
  surface.listeners.touchstart(e(t(220,100),[{tagName:"BUTTON"}]));
  surface.listeners.touchmove(e(t(170,100)));surface.listeners.touchend(e(t(90,100)));
  const click=e(t(90,100));surface.listeners.click(click);assert.ok(click.prevented&&click.stopped);
  assert.deepEqual(steps,[1]);
  surface.listeners.touchstart(e(t(90,100),[{tagName:"BUTTON"}]));surface.listeners.touchend(e(t(90,100)));
  const tap=e(t(90,100));surface.listeners.click(tap);assert.equal(tap.prevented,undefined);
});

test("Ultra does not replace a touch target during a live HA refresh",()=>{
  const mk=(key,s,unit)=>({state:String(s),attributes:{unit_of_measurement:unit,ev_analytics_key:key,ev_analytics_vehicle:"a",ev_analytics_name:"BYD"}});
  const h={...hass,states:{"sensor.a":mk("soc",62,"%"),"sensor.r":mk("range",170,"km")}};
  const card=new (registry.get("ev-vehicle-ultra"))();card.setConfig({});card.hass=h;
  const e=(x,y)=>({touches:[{identifier:1,clientX:x,clientY:y}],changedTouches:[{identifier:1,clientX:x,clientY:y}],preventDefault(){},stopPropagation(){}});
  card.panel.listeners.touchstart(e(220,100));const original=card.panel.children;
  card.hass={...h,states:{...h.states,"sensor.a":mk("soc",65,"%")}};
  assert.equal(card.panel.children,original);assert.match(text(card.panel),/62 %/);
  card.panel.listeners.touchmove(e(155,102));card.panel.listeners.touchend(e(90,103));
  assert.equal(card.pageIndex,1);card.go(0);assert.match(text(card.panel),/65 %/);
});

test("Trip card distinguishes historical allocated cost from replacement estimate and preserves unknown coverage",()=>{
  const C=registry.get("ev-trip-analytics"),card=new C();
  const data={...hass,states:{...hass.states,"sensor.alloc":state("7.6","EUR"),"sensor.perkm":state("0.076","EUR/km"),
    "sensor.estimated":state("10","EUR"),"sensor.coverage":state("70","%"),
    "sensor.log":{state:"2",attributes:{trips:[{record_id:1,end:1797500000,km:100,kwh:20,cost:10,currency:"EUR",allocated_cost:7.6,allocated_cost_per_km:.076,allocated_currency:"EUR",allocated_coverage:100},{record_id:2,end:1797490000,km:30,kwh:8,allocated_cost:null,allocated_coverage:70,allocated_currency:"EUR"}]}}}};
  card.setConfig({cost:"sensor.estimated",allocated_cost:"sensor.alloc",allocated_cost_per_km:"sensor.perkm",ledger_price_coverage:"sensor.coverage",trip_history:"sensor.log"});card.hass=data;
  assert.match(text(card.list),/7.6 EUR/);assert.match(text(card.list),/0.076 EUR\/km/);assert.match(text(card.list),/10 EUR/);assert.match(text(card.list),/70 %/);
  assert.match(text(card.detailContent),/Allocated cost/);assert.match(text(card.detailContent),/70% priced/);
});

test("Studio frame follows the real image aspect and handles unavailable images",async()=>{
 const {makeImageFrame,canvasPoint,FRAME_CSS}=await import("../custom_components/ev_analytics/marker-editor.js");
 const elem=(tag,txt,cls)=>{const a=document.createElement(tag);a.textContent=txt??"";a.className=cls??"";return a;};
 const f=makeImageFrame(elem,"/local/wide.png","Wide car");
 assert.equal(f.attributes["data-generic"],"true");
 const img=f.children[1];img.naturalWidth=2400;img.naturalHeight=1200;img.listeners.load();
 assert.equal(f.attributes["data-generic"],"false");assert.equal(f.attributes.style,"--frame-ratio:2");
 assert.match(FRAME_CSS,/width:100%;height:auto/);assert.doesNotMatch(FRAME_CSS,/object-fit:contain/);
 assert.deepEqual(canvasPoint({left:50,top:25,width:300,height:150},125,100),{x:25,y:50});
 assert.deepEqual(canvasPoint({left:0,top:0,width:300,height:150},-10,250),{x:5,y:95});
 assert.equal(canvasPoint({left:0,top:0,width:0,height:80},10,12),null);
 img.listeners.error();assert.equal(f.attributes["data-generic"],"true");
});
test("Studio layout never borrows a top-level vehicle control in a garage",()=>{
 const mk=(key,group,source)=>({state:"62",attributes:{ev_analytics_key:key,ev_analytics_vehicle:group,ev_analytics_name:group,ev_analytics_sources:source,unit_of_measurement:"%"}});
 const h={...hass,states:{"sensor.a":mk("soc","A",{climate_control:"climate.a"}),"sensor.b":mk("soc","B",{}),"climate.a":state("off")}};
 const card=new (registry.get("ev-vehicle-studio"))();card.setConfig({hide_analytics:true,climate_control:"climate.a",interior_image:"/local/a.png"});card.hass=h;
 assert.equal(card.markerNodes[0].entity,"climate.a");card.cars.children[1].listeners.click();
 assert.equal(card.markerNodes.length,0);assert.equal(card.top.attributes["data-generic"],"true");
});
test("Studio per-car native uploads override older generic image settings and can be reset",()=>{
 const h={states:{"sensor.a":{state:"60",attributes:{ev_analytics_key:"soc",ev_analytics_vehicle:"a",ev_analytics_images:{interior_image:"/local/integration.png"}}}}};
 const config={interior_image:"/local/old.png",vehicles:{"sensor.a":{interior_image_upload:{media_content_id:"media-source://image_upload/abc"}}}};
 assert.equal(ultraVehicles(h,config)[0].settings.interior_image,"/api/image/serve/abc/original");
 config.vehicles["sensor.a"].interior_image_upload="";config.vehicles["sensor.a"].interior_image="";
 assert.equal(ultraVehicles(h,config)[0].settings.interior_image,null);
});
test("Studio custom editor entry point drags, cancels and positions a single car without sending commands",()=>{
 const mk=(group,source,image)=>({state:"62",attributes:{ev_analytics_key:"soc",ev_analytics_vehicle:group,ev_analytics_name:group,ev_analytics_sources:source,ev_analytics_images:{interior_image:image},unit_of_measurement:"%"}});
 const h={...hass,callService:()=>{throw Error("Editor cannot operate the vehicle");},states:{"sensor.a":mk("A",{climate_control:"climate.a"},"/local/a.png"),"sensor.b":mk("B",{lock:"lock.b"},"/local/b.png")}};
 const C=registry.get("ev-vehicle-studio"),ed=C.getConfigElement();
 const events=[];ed.dispatchEvent=e=>{events.push(e);return true;};
 ed.setConfig({type:"custom:ev-vehicle-studio",vehicles:{"sensor.b":{marker_lock_x:32,marker_lock_y:63}}});ed.hass=h;
 assert.equal(ed.vehicle,"sensor.a");assert.equal(ed.marker,"climate_control");assert.equal(ed.x.value,50);
 const rect={left:10,top:20,width:200,height:400};
 ed.frame.getBoundingClientRect=()=>rect;
 const m=ed.markers[0],button=ed.buttons.get(m.key);
 const e=(x,y)=>({clientX:x,clientY:y,pointerId:1,isPrimary:true,button:0,preventDefault(){},stopPropagation(){}});
 button.listeners.pointerdown(e(110,172));button.listeners.pointermove(e(150,260));
 assert.equal(ed.x.value,70);assert.equal(ed.y.value,60);assert.equal(events.length,0);
 button.listeners.pointerup(e(150,260));assert.equal(events.length,1);assert.equal(events[0].type,"config-changed");
 const saved=events[0].detail.config;assert.equal(saved.vehicles["sensor.a"].marker_climate_control_x,70);assert.equal(saved.vehicles["sensor.a"].marker_climate_control_y,60);assert.equal(saved.vehicles["sensor.b"].marker_lock_x,32);
 ed.car.value="sensor.b";ed.car.listeners.change();assert.equal(ed.x.value,32);assert.equal(ed.y.value,63);
 ed.frame.getBoundingClientRect=()=>rect;const other=ed.buttons.get("lock");
 other.listeners.pointerdown(e(74,272));other.listeners.pointermove(e(120,320));other.listeners.pointercancel(e(120,320));
 assert.equal(ed.x.value,32);assert.equal(events.length,1);
 ed.x.value="96";ed.y.value="22.5";ed.x.listeners.change();
 assert.equal(events.at(-1).detail.config.vehicles["sensor.b"].marker_lock_x,95);
 assert.equal(events.at(-1).detail.config.vehicles["sensor.b"].marker_lock_y,22.5);
 assert.equal(events.at(-1).detail.config.vehicles["sensor.a"].marker_climate_control_x,70);
 assert.ok(events.every(e=>e.type==="config-changed"));
});
test("Studio custom marker movement preserves YAML marker labels, mappings and the rest of the car",async()=>{
 const {placeMarker,markerLayout}=await import("../custom_components/ev_analytics/marker-editor.js");
 const settings={markers:[{entity:"sensor.temp",control:"climate.b",label:"Temperature",x:20,y:25},{entity:"sensor.foo",label:"Other",x:30,y:31}],extra_1_entity:"switch.seat",extra_1_x:50};
 const group={entities:{soc:"sensor.b"},settings},markers=markerLayout(settings,[]);
 const moved=placeMarker({type:"custom:ev-vehicle-studio",vehicles:{"sensor.a":{foo:"keep"},"sensor.b":{image:"/local/side.png"}}},group,markers[0],67,88);
 assert.deepEqual(moved.vehicles["sensor.b"].markers[0],{...settings.markers[0],x:67,y:88});
 assert.deepEqual(moved.vehicles["sensor.b"].markers[1],settings.markers[1]);assert.equal(moved.vehicles["sensor.b"].image,"/local/side.png");
 assert.equal(moved.vehicles["sensor.a"].foo,"keep");
 const extra=placeMarker(moved,group,markers[2],13,27);assert.equal(extra.vehicles["sensor.b"].extra_1_x,13);assert.equal(extra.vehicles["sensor.b"].extra_1_y,27);
});
test("Studio HA native settings form edits the selected car and keeps upload/path mutually exclusive",()=>{
 const mk=(group,source,image)=>({state:"62",attributes:{ev_analytics_key:"soc",ev_analytics_vehicle:group,ev_analytics_name:group,ev_analytics_sources:source,ev_analytics_images:{interior_image:image},unit_of_measurement:"%"}});
 const h={...hass,states:{"sensor.a":mk("A",{climate_control:"climate.a"},"/local/a.png"),"sensor.b":mk("B",{lock:"lock.b"},"/local/b.png")}};
 const ed=registry.get("ev-vehicle-studio").getConfigElement(),events=[];ed.dispatchEvent=e=>{events.push(e);return true;};
 ed.setConfig({type:"custom:ev-vehicle-studio",hide_analytics:true});ed.hass=h;ed.car.value="sensor.b";ed.car.listeners.change();
 const upload={media_content_id:"media-source://image_upload/top_b"};
 ed.vehicleForm.listeners["value-changed"]({stopPropagation(){},detail:{value:{...ed.vehicleForm.data,interior_image_upload:upload}}});
 const cfg=events.at(-1).detail.config;assert.equal(cfg.vehicles["sensor.b"].interior_image,"");assert.deepEqual(cfg.vehicles["sensor.b"].interior_image_upload,upload);
 assert.equal(ultraVehicles(h,cfg).find(g=>g.id==="B").settings.interior_image,"/api/image/serve/top_b/original");
 assert.equal(ultraVehicles(h,cfg).find(g=>g.id==="A").settings.interior_image,"/local/a.png");
 assert.equal(cfg.hide_analytics,true);
 ed.buttons.get("lock").listeners.keydown({key:"ArrowRight",shiftKey:true,preventDefault(){},stopPropagation(){}});
 assert.equal(events.at(-1).detail.config.vehicles["sensor.b"].marker_lock_x,55);
 assert.equal(events.at(-1).detail.config.vehicles["sensor.b"].interior_image_upload.media_content_id,upload.media_content_id);
});

test("Studio pairs heat and ventilation for the same seat without merging HA controls",()=>{
  const mk=(group,name)=>({state:"62",attributes:{ev_analytics_key:"soc",ev_analytics_vehicle:group,ev_analytics_name:name,unit_of_measurement:"%"}});
  const h={...hass,states:{"sensor.a":mk("a","BYD"),"sensor.b":mk("b","Other"),"select.heat":state("off"),"select.vent":state("2"),"switch.right_heat":state("on")},callService:()=>{throw Error("No vehicle service");}};
  const C=registry.get("ev-vehicle-studio"), card=new C(),events=[];
  card.dispatchEvent=e=>{events.push(e);return true;};
  card.setConfig({hide_analytics:true,vehicles:{"sensor.a":{front_left_seat:"select.heat",front_left_vent:"select.vent",front_right_seat:"switch.right_heat",marker_front_left_seat_x:30,marker_front_left_seat_y:45}}});card.hass=h;card.go(1);
  assert.equal(card.markerNodes.length,2);
  const marker=card.markerNodes.find(m=>m.id==="front_left_seat");assert.equal(marker.label,"Driver seat");assert.equal(marker.x,30);assert.equal(marker.y,45);assert.deepEqual(marker.seatControls.map(c=>c.entity),["select.heat","select.vent"]);assert.match(text(marker.button),/Ventilation/);assert.match(marker.button.attributes.class,/on/);
  marker.button.listeners.click();assert.equal(card.overlay.hidden,false);assert.equal(card.seatMenu.rows.length,2);
  const options=card.seatMenu.rows;assert.match(text(options[0].button),/Heating/);assert.match(text(options[1].button),/Ventilation/);
  card.hass={...h,states:{...h.states,"select.heat":state("unavailable")}};
  assert.equal(options[0].button.disabled,true);assert.equal(options[1].button.disabled,false);
  options[1].button.listeners.click();assert.equal(events.length,1);assert.equal(events[0].type,"hass-more-info");assert.equal(events[0].detail.entityId,"select.vent");assert.equal(card.overlay.hidden,true);
  card.hass=h;marker.button.listeners.click();card.seatMenu.rows[0].button.listeners.click();assert.equal(events.at(-1).detail.entityId,"select.heat");
  marker.button.listeners.click();card.cars.children[1].listeners.click();assert.equal(card.overlay.hidden,true);assert.equal(card.markerNodes.length,0);
});
test("Editor uses one seat marker, and respects a hidden or unconfigured function",()=>{
  const h={...hass,states:{"sensor.a":{state:"60",attributes:{ev_analytics_key:"soc",ev_analytics_vehicle:"a",unit_of_measurement:"%"}}, "switch.heat":state("on"),"switch.vent":state("off")}};
  const C=registry.get("ev-vehicle-studio"), ed=C.getConfigElement();
  const cfg={type:"custom:ev-vehicle-studio",vehicles:{"sensor.a":{front_left_seat:"switch.heat",front_left_vent:"switch.vent"}}};
  ed.setConfig(cfg);ed.hass=h;assert.equal(ed.markers.length,1);assert.equal(ed.marker,"front_left_seat");assert.equal(ed.markers[0].seatControls.length,2);
  ed.setConfig({...cfg,vehicles:{"sensor.a":{...cfg.vehicles["sensor.a"],hide_marker_front_left_seat:true}}});assert.equal(ed.markers.length,1);assert.equal(ed.marker,"front_left_vent");assert.equal(ed.markers[0].seatControls,undefined);
});

test("Studio vehicle toggle follows selected vehicle, retains page and respects the pin filter",()=>{
 const mk=(group,name,soc,lock)=>({state:String(soc),attributes:{unit_of_measurement:"%",ev_analytics_key:"soc",ev_analytics_vehicle:group,ev_analytics_name:name,ev_analytics_sources:{lock_control:lock}}});
 const h={...hass,states:{"sensor.a":mk("a","BYD",60,"lock.a"),"sensor.b":mk("b","Ford",45,"lock.b"),"lock.a":state("locked"),"lock.b":state("unlocked")}};
 const card=new (registry.get("ev-vehicle-studio"))();card.setConfig({hide_analytics:true});card.hass=h;
 assert.equal(card.cars.children.length,2);assert.match(text(card.cars.children[0]),/BYD/);assert.match(text(card.cars.children[1]),/Ford/);
 assert.equal(card.cars.children[0].attributes["aria-pressed"],"true");card.go(1);card.cars.children[1].listeners.click();
 assert.equal(card.pageIndex,1);assert.equal(card.selected,"b");assert.equal(card.markerNodes[0].entity,"lock.b");assert.equal(card.cars.children[1].attributes["aria-pressed"],"true");
 card.setConfig({vehicle:"sensor.a",hide_analytics:true});assert.equal(card.cars.children.length,0);assert.equal(card.selected,"a");
});
test("Studio overview locking visibility and top-view marker are independent per vehicle",()=>{
 const mk=(g,name,lock)=>({state:"62",attributes:{unit_of_measurement:"%",ev_analytics_key:"soc",ev_analytics_vehicle:g,ev_analytics_name:name,ev_analytics_sources:{lock,lock_control:lock}}});
 const h={...hass,states:{"sensor.a":mk("a","BYD","lock.a"),"sensor.b":mk("b","Ford","lock.b"),"lock.a":state("locked"),"lock.b":state("unlocked")}};
 const C=registry.get("ev-vehicle-studio"), card=new C();card.setConfig({hide_analytics:true,vehicles:{"sensor.a":{hide_overview_lock:true},"sensor.b":{hide_marker_lock:true}}});card.hass=h;
 assert.doesNotMatch(text(card.status),/Lock/);assert.equal(card.markerNodes[0].entity,"lock.a");card.cars.children[1].listeners.click();
 assert.match(text(card.status),/Lock/);assert.equal(card.markerNodes.length,0);
 const ed=C.getConfigElement();ed.setConfig(card.config);ed.hass=h;
 assert.ok(ed.vehicleForm.schema.some(f=>f.name==="hide_overview_lock"));assert.equal(ed.vehicleForm.data.hide_overview_lock,true);
 ed.car.value="sensor.b";ed.car.listeners.change();assert.equal(ed.vehicleForm.data.hide_overview_lock,undefined);
});

test("Seat configuration labels are explicit and duplicate mapping produces a useful warning",()=>{
 const C=registry.get("ev-vehicle-studio"), labels=C.getConfigForm().computeLabel;
 assert.equal(labels({name:"front_left_seat"}),"Driver seat heating");assert.equal(labels({name:"front_left_vent"}),"Driver seat ventilation");
 const h={...hass,states:{"sensor.a":{state:"60",attributes:{ev_analytics_key:"soc",ev_analytics_vehicle:"a",unit_of_measurement:"%"}}, "switch.vent":state("off"),"switch.heat":state("on")}};
 const ed=C.getConfigElement();ed.setConfig({type:"custom:ev-vehicle-studio",vehicles:{"sensor.a":{front_left_seat:"switch.vent",front_left_vent:"switch.vent"}}});ed.hass=h;
 assert.match(ed.hint.textContent,/same entity is selected/);assert.equal(ed.markers.length,1);assert.equal(ed.markers[0].seatControls,undefined);
 ed.setConfig({type:"custom:ev-vehicle-studio",vehicles:{"sensor.a":{front_left_seat:"switch.heat",front_left_vent:"switch.vent"}}});
 assert.doesNotMatch(ed.hint.textContent,/same entity is selected/);assert.equal(ed.markers[0].seatControls.length,2);
});

test("Entity form changes cannot clear saved marker positions even with partial or stale data",()=>{
  const h={...hass,states:{"sensor.a":{state:"60",attributes:{ev_analytics_key:"soc",ev_analytics_vehicle:"a",unit_of_measurement:"%"}}, "switch.heat":state("off"),"switch.vent":state("off"),"climate.a":state("off"),"climate.b":state("off")}};
  const ed=registry.get("ev-vehicle-studio").getConfigElement(),events=[];ed.dispatchEvent=e=>{events.push(e);return true;};
  ed.setConfig({type:"custom:ev-vehicle-studio",vehicles:{"sensor.a":{front_left_vent:"switch.vent",marker_front_left_vent_x:31,marker_front_left_vent_y:47,climate_control:"climate.a",marker_climate_control_x:58,marker_climate_control_y:26,extra_1_entity:"climate.a",extra_1_x:21,extra_1_y:79}}});ed.hass=h;
  assert.ok(!ed.vehicleForm.schema.some(f=>/^marker_.+_[xy]$/.test(f.name)));
  ed.vehicleForm.listeners["value-changed"]({stopPropagation(){},detail:{value:{front_left_seat:"switch.heat",climate_control:"climate.b",marker_climate_control_x:"",marker_front_left_vent_x:28}}});
  const cfg=events.at(-1).detail.config.vehicles["sensor.a"];
  assert.equal(cfg.climate_control,"climate.b");assert.equal(cfg.front_left_vent,"switch.vent");assert.equal(cfg.marker_climate_control_x,58);assert.equal(cfg.marker_front_left_vent_x,31);assert.equal(cfg.extra_1_x,21);assert.equal(cfg.extra_1_y,79);
  const marker=ed.markers.find(m=>m.id==="front_left_seat");assert.equal(marker.x,31);assert.equal(marker.y,47);
  ed.marker=marker.key;ed.selectMarker();ed.x.value="34";ed.y.value="49";ed.commitNumeric();
  const next=events.at(-1).detail.config.vehicles["sensor.a"];assert.equal(next.marker_front_left_seat_x,34);assert.equal(next.marker_front_left_seat_y,49);
  ed.vehicleForm.listeners["value-changed"]({stopPropagation(){},detail:{value:{...ed.vehicleForm.data,front_left_seat:"",marker_front_left_seat_x:""}}});
  assert.equal(events.at(-1).detail.config.vehicles["sensor.a"].marker_front_left_seat_x,34);
});

test("Light and momentary control markers never display a last-pressed timestamp",()=>{
 const h={...hass,states:{"sensor.a":{state:"60",attributes:{ev_analytics_key:"soc",ev_analytics_vehicle:"a",unit_of_measurement:"%"}}, "button.flash":state("2026-11-15T16:00:00Z"),"light.headlights":state("on")}};
 const C=registry.get("ev-vehicle-studio"), card=new C();card.setConfig({hide_analytics:true,headlights:"button.flash",extra_1_entity:"button.flash",extra_1_label:"Flash"});card.hass=h;
 assert.equal(card.markerNodes.length,2);
 for(const m of card.markerNodes){assert.equal(m.value.hidden,true);assert.equal(m.value.textContent,"");assert.doesNotMatch(m.button.title,/2026|16:00/);}
 const events=[];card.dispatchEvent=e=>{events.push(e);return true;};card.markerNodes[0].button.listeners.click();assert.equal(events[0].detail.entityId,"button.flash");
 card.setConfig({hide_analytics:true,headlights:"light.headlights"});assert.equal(card.markerNodes[0].value.hidden,true);assert.match(card.markerNodes[0].button.attributes.class,/on/);
});

test("One movable window marker selects separate open-all and close-all buttons without sending commands",()=>{
 const mk=(g,name,src)=>({state:"60",attributes:{unit_of_measurement:"%",ev_analytics_key:"soc",ev_analytics_vehicle:g,ev_analytics_name:name,ev_analytics_sources:src}});
 const h={...hass,states:{"sensor.a":mk("a","BYD",{windows_open_all:"button.open_all",windows_close_all:"button.close_all",windows:"binary_sensor.window"}),"sensor.b":mk("b","Other",{windows_control:"cover.windows"}),"button.open_all":state("unknown"),"button.close_all":state("2026-12-18T12:00:00Z"),"binary_sensor.window":state("on"),"cover.windows":state("closed")},callService:()=>{throw Error("No vehicle service");}};
 const C=registry.get("ev-vehicle-studio"), card=new C(), events=[];card.dispatchEvent=e=>{events.push(e);return true;};card.setConfig({hide_analytics:true});card.hass=h;card.go(1);
 assert.equal(card.markerNodes.length,1);const m=card.markerNodes[0];assert.equal(m.id,"windows_all");assert.equal(m.windowControls.length,2);assert.equal(m.button.disabled,false);assert.doesNotMatch(text(m.button),/2026/);
 m.button.listeners.click();assert.equal(card.overlay.hidden,false);assert.match(text(card.seatMenu.rows[0].button),/Open all windows/);assert.match(text(card.seatMenu.rows[1].button),/Close all windows/);
 assert.equal(card.seatMenu.rows[0].button.disabled,false);assert.doesNotMatch(text(card.overlay),/2026/);
 card.seatMenu.rows[0].button.listeners.click();assert.equal(events.at(-1).detail.entityId,"button.open_all");
 m.button.listeners.click();card.seatMenu.rows[1].button.listeners.click();assert.equal(events.at(-1).detail.entityId,"button.close_all");
 card.hass={...h,states:{...h.states,"button.open_all":state("unavailable"),"button.close_all":state("unavailable")}};
 assert.equal(m.button.disabled,true);
 card.hass=h;card.cars.children[1].listeners.click();assert.equal(card.markerNodes[0].entity,"cover.windows");assert.equal(card.markerNodes[0].windowControls,undefined);
 const ed=C.getConfigElement();ed.setConfig({type:"custom:ev-vehicle-studio"});ed.hass=h;assert.equal(ed.markers[0].key,"windows_all");assert.equal(ed.markers[0].windowControls.length,2);
});
test("Window controls require correct domains and duplicate button mapping cannot create opposite actions",()=>{
 assert.throws(()=>validateUltra({windows_open_all:"cover.windows"}));assert.throws(()=>validateUltra({windows_control:"button.open"}));
 const h={...hass,states:{"sensor.a":{state:"60",attributes:{ev_analytics_key:"soc",ev_analytics_vehicle:"a",unit_of_measurement:"%"}}}};
 const ed=registry.get("ev-vehicle-studio").getConfigElement();ed.setConfig({type:"custom:ev-vehicle-studio",vehicles:{"sensor.a":{windows_open_all:"button.same",windows_close_all:"button.same"}}});ed.hass=h;
 assert.equal(ed.markers.length,0);assert.match(ed.hint.textContent,/distinct open-all and close-all/);
});

test("Studio places the persistent SOC label inside the track and rounded range just beside it",()=>{
 const mk=(key,s,unit,attrs={})=>({state:String(s),attributes:{unit_of_measurement:unit,ev_analytics_key:key,ev_analytics_vehicle:"studio-battery",...attrs}});
 const h={language:"de",formatEntityState:s=>s.state==="307.8"?"307,80 km":s.state,states:{
   "sensor.a":mk("soc",73,"%",{ev_analytics_sources:{charging:"binary_sensor.charge",charge_target:"sensor.target"}}),
   "sensor.r":mk("range",307.8,"km"),"sensor.target":state("80","%"),"binary_sensor.charge":state("off")}};
 const card=new (registry.get("ev-vehicle-studio"))();card.setConfig({hide_analytics:true});card.hass=h;
 const summary=card.overview.children[2],row=summary.children[1];
 assert.equal(card.overview.children[1],card.hero);
 assert.equal(row.children[0],card.socHistory);assert.equal(card.socHistory.children[0],card.bar);assert.equal(row.children[1].children[1],card.rangeText);
 assert.ok(card.bar.children.includes(card.socText));assert.ok(!card.fill.children.includes(card.socText));
 assert.equal(card.socText.textContent,"73 %");assert.equal(card.rangeText.textContent,"308 km");
 assert.equal(card.bar.attributes["aria-label"],"Akkustand");
 assert.equal(card.target.hidden,false);assert.equal(card.limitText.textContent,"Ladeziel 80 %");
 card.hass={...h,states:{...h.states,"sensor.a":{...h.states["sensor.a"],state:"0"},"sensor.r":mk("range",0,"mi"),"binary_sensor.charge":state("on")}};
 assert.equal(card.socText.textContent,"0 %");assert.equal(card.rangeText.textContent,"0 mi");
 assert.equal(card.bar.attributes["aria-valuenow"],"0");assert.equal(card.central.attributes["data-state"],"active");
 card.hass={...h,states:{...h.states,"sensor.a":mk("soc","unavailable","%"),"sensor.r":mk("range","unavailable","km")}};
 assert.equal(card.socText.textContent,"—");assert.equal(card.rangeText.textContent,"—");assert.equal(card.bar.attributes["aria-valuenow"],undefined);
});

test("Studio periods exclude future and old records, weight by distance, and omit unknown or mixed-currency costs",async()=>{
  const {detailSummary}=await import("../custom_components/ev_analytics/studio-details.js");
  const now=1800000000,day=86400,p=(age,km,kwh,cost,coverage=100,currency="EUR")=>({end:now-age*day,km,kwh,allocatedCost:cost,allocatedCoverage:coverage,allocatedCurrency:currency});
  const kept=[p(1,60,18,0),p(4,40,4,8),p(5,20,2,null),p(6,25,null,5,50),p(7,10,2,2,100,"USD")];
  const ts=[...kept,p(9,50,5,4),p(60,200,30,7),p(-1,200,20,5),p(0,0,20,5)];
  const cs=[{end:now},{end:now-12*day},{end:now+1},{end:null}];
  const s=detailSummary(ts,cs,7,now,"EUR");
  assert.deepEqual(s.trips,kept);assert.equal(s.km,155);assert.equal(s.energyKm,130);assert.equal(s.avg,20);
  assert.equal(s.coveredKm,100);assert.equal(s.avgCost,8);assert.equal(s.charges.length,1);
  assert.equal(detailSummary(ts,cs,30,now,"EUR").trips.length,6);
  assert.equal(detailSummary(ts,cs,90,now,"EUR").trips.length,7);
  const none=detailSummary([p(1,50,null,null)],[],7,now,"EUR");assert.equal(none.avg,null);assert.equal(none.avgCost,null);
  assert.equal(detailSummary([p(1,50,8,0)],[],7,now,"EUR").avgCost,0);
});
test("Studio details keeps periods, taps, ownership and price edits on the selected car",async()=>{
  const now=Math.floor(Date.now()/1000),mk=(key,id,s,attrs={})=>({state:String(s),attributes:{ev_analytics_key:key,ev_analytics_vehicle:id,ev_analytics_name:id,...attrs}});
  const id=now*1000;let sent;
  const h={...hass,language:"de",config:{currency:"EUR"},callService:(domain,service,data)=>{sent={domain,service,data};return Promise.resolve();},states:{
   "sensor.a":mk("soc","A",75),"sensor.b":mk("soc","B",40),
   "sensor.la":mk("trip_history","A",2,{trips:[{record_id:id-1,end:now-8*86400,km:48,kwh:9},{record_id:id,end:now-1,km:32,kwh:7,start_soc:84,end_soc:74,allocated_cost:3,allocated_coverage:100,allocated_currency:"EUR"}]}),
   "sensor.lb":mk("trip_history","B",1,{trips:[{end:now-1,km:111,kwh:25}]}),
   "sensor.ca":mk("charge_history","A",1,{charges:[{end:now-2,record_id:id+1,source:"soc_inferred",status:"closed",start_soc:30,end_soc:60,stored_kwh:20,estimated_grid_kwh:22,analytics_cost:null,currency:"EUR"}]})
  }};
  const flatten=n=>[n,...n.children.flatMap(flatten)];
  const card=new (registry.get("ev-vehicle-studio"))();card.setConfig({});card.hass=h;
  const detail=card.details;
  assert.match(text(detail.card),/80\s+km/);assert.match(text(detail.panel),/Verbrauch je Fahrt/);
  const seven=flatten(detail.card).find(n=>n.textContent==="7 Tage");seven.listeners.click();
  assert.match(text(detail.card),/32\s+km/);assert.doesNotMatch(text(detail.card),/80\s+km/);
  flatten(detail.panel).find(n=>n.attributes["aria-label"]==="Letzte Fahrt").listeners.click();
  assert.match(text(detail.panel),/84 % → 74 %/);assert.match(text(detail.panel),/Energiemix/);
  detail.show("charges");assert.match(text(detail.panel),/Geschätzte Ladeverluste/);
  const input=flatten(detail.panel).find(n=>n.type==="number");input.value="0.5";input.listeners.input();
  await flatten(detail.panel).find(n=>n.textContent==="Preis speichern").listeners.click();
  assert.equal(sent.domain,"ev_analytics");assert.equal(sent.service,"set_record_price");assert.deepEqual(sent.data,{entry_id:"A",record_type:"charge",record_id:id+1,price_per_kwh:.5});
  const changed=structuredClone(h.states);changed["sensor.ca"].attributes.charges[0].analytics_cost=11;
  card.hass={...h,states:changed};
  assert.match(text(detail.panel),/11,00/);assert.equal(card.details,detail);
  card.cars.children[1].listeners.click();assert.match(text(card.details.card),/111\s+km/);assert.doesNotMatch(text(card.details.card),/32 km|11,00/);
  assert.equal(card.track.children.length,2);
});

test("Standalone Studio cards render independently and combined cards can hide either section",()=>{
 const now=Math.floor(Date.now()/1000);
 const m=(key,value,sources={})=>({state:String(value),attributes:{ev_analytics_key:key,ev_analytics_vehicle:"A",ev_analytics_name:"Demo",ev_analytics_sources:sources}});
 const h={...hass,states:{"sensor.a":m("soc",73,{climate_control:"climate.car"}),"sensor.range":m("range",225),"sensor.log":{...m("trip_history",1),attributes:{...m("trip_history",1).attributes,trips:[{end:now-1,km:32,kwh:6}]}},"climate.car":state("off")}};
 const Controls=registry.get("ev-studio-controls"),Stats=registry.get("ev-studio-statistics"),Dashboard=registry.get("ev-vehicle-studio");
 const controls=new Controls();controls.setConfig({vehicle:"sensor.a"});controls.hass=h;
 assert.match(text(controls.shadowRoot),/Vehicle controls/);assert.doesNotMatch(text(controls.shadowRoot),/Analysis|225 km/);
 assert.equal(controls.controls.inert,false);assert.equal(controls.track.listeners.pointerdown,undefined);
 let event;controls.dispatchEvent=e=>{event=e};controls.markerNodes.find(m=>m.id==="climate_control").button.listeners.click();
 assert.equal(event.detail.entityId,"climate.car");assert.equal(event.type,"hass-more-info");
 const stats=new Stats();stats.setConfig({vehicle:"sensor.a"});stats.hass=h;
 assert.match(text(stats.shadowRoot),/Analysis/);assert.match(text(stats.details.panel),/32\.0 km/);assert.doesNotMatch(text(stats.shadowRoot),/Vehicle controls/);
 const combined=new Dashboard();combined.setConfig({hide_analytics:true,hide_controls:true});combined.hass=h;
 assert.equal(combined.pager.hidden,true);assert.equal(combined.controls.hidden,true);assert.equal(combined.details,null);combined.go(1);assert.equal(combined.pageIndex,0);
});
test("Hybrid shows two vehicle ranges including zero, omits unsupported EV estimates, and hides HEV charging tab",()=>{
 const m=(key,s,u,attrs={})=>({state:String(s),attributes:{unit_of_measurement:u,ev_analytics_key:key,ev_analytics_vehicle:"A",ev_analytics_name:"Hybrid",...attrs}});
 const h={...hass,language:"de",states:{"sensor.profile":m("vehicle","hev","",{ev_analytics_vehicle_type:"hev"}),"sensor.er":m("electric_range",0,"km"),"sensor.fr":m("fuel_range",510,"km"),"sensor.tank":m("fuel_level",70,"%"),"sensor.f":m("fuel_consumption",5.2,"L/100 km"),"sensor.range":m("range",999,"km")}};
 const D=registry.get("ev-vehicle-studio"),S=registry.get("ev-studio-statistics");
 const card=new D();card.setConfig({});card.hass=h;
 assert.equal(card.electricRange.textContent,"0 km");assert.equal(card.fuelRange.textContent,"510 km");assert.doesNotMatch(text(card.overview),/999 km|510 \+ 0/);
 const stats=new S();stats.setConfig({});stats.hass=h;
 assert.match(text(stats.details.card),/Elektrische Reichweite/);assert.match(text(stats.details.panel),/5,2 L\/100 km/);
 const flat=n=>[n,...n.children.flatMap(flat)];
 assert.equal(flat(stats.details.card).find(n=>n.attributes.role==="tab"&&n.textContent==="Laden").hidden,true);
 stats.hass={...h,states:{...h.states,"sensor.profile":m("vehicle","phev","",{ev_analytics_vehicle_type:"phev"}),"sensor.a":m("soc",44,"%",{ev_analytics_vehicle_type:"phev"}),"sensor.er":m("electric_range","unavailable","km")}};
 assert.equal(flat(stats.details.card).find(n=>n.attributes.role==="tab"&&n.textContent==="Laden").hidden,false);
 assert.match(text(stats.details.card),/Elektrische Reichweite —/);assert.match(text(stats.details.card),/Verbrennerreichweite 510 km/);
});

test("Studio two-row navigation preserves section, Insights tab and car swipe across vehicles",()=>{
 const now=Math.floor(Date.now()/1000);
 const m=(key,id,value,attrs={})=>({state:String(value),attributes:{ev_analytics_key:key,ev_analytics_vehicle:id,ev_analytics_name:id,...attrs}});
 const h={...hass,language:"de",states:{"sensor.a":m("soc","BYD",73),"sensor.b":m("vehicle","Ford",0,{ev_analytics_vehicle_type:"phev"}),
   "sensor.c":m("vehicle","Hybrid",0,{ev_analytics_vehicle_type:"hev"}),
   "sensor.a_trip":m("trip_history","BYD",1,{trips:[{end:now-1,km:32,kwh:7}]}),
   "sensor.b_trip":m("trip_history","Ford",1,{trips:[{end:now-1,km:41}]}),
   "sensor.charge":m("charge_history","BYD",1,{charges:[{end:now-1,record_id:90,source:"evcc",status:"closed",evcc_reported_cost:4.15,estimated_grid_kwh:20,currency:"EUR"}]})}};
 const card=new (registry.get("ev-vehicle-studio"))();card.setConfig({});card.hass=h;
 const btn=key=>card.sectionButtons.find(x=>x.key===key).b;
 const findCar=name=>card.cars.children.find(x=>text(x).includes(name));
 assert.equal(card.sections.hidden,false);assert.equal(btn("auto").attributes["aria-pressed"],"true");
 assert.equal(card.details.card.hidden,true);assert.equal(card.viewport.hidden,false);
 card.go(1);
 btn("insights").listeners.click();assert.equal(card.viewport.hidden,true);assert.equal(card.details.card.hidden,false);
 assert.match(text(card.details.panel),/Verbrauch je Fahrt/);assert.doesNotMatch(text(card.details.panel),/4,15/);
 card.details.show("trips");assert.match(text(card.details.panel),/Fahrtenbuch/);
 findCar("Ford").listeners.click();
 assert.equal(card.section,"insights");assert.match(text(card.details.panel),/Fahrtenbuch/);assert.match(text(card.details.panel),/41,0 km/);
 btn("charging").listeners.click();
 assert.match(text(card.details.panel),/Keine Ladevorgänge/);
 findCar("Hybrid").listeners.click();assert.equal(card.section,"charging");assert.match(text(card.details.panel),/keinen Ladeanschluss/);
 findCar("BYD").listeners.click();assert.equal(card.section,"charging");assert.match(text(card.details.panel),/4,15/);
 btn("auto").listeners.click();assert.equal(card.pageIndex,1);assert.equal(card.viewport.hidden,false);assert.equal(card.details.card.hidden,true);
 card.setConfig({hide_analytics:true});assert.equal(card.sections.hidden,true);assert.equal(card.section,"auto");assert.equal(card.details,null);
 const standalone=new (registry.get("ev-studio-statistics"))();standalone.setConfig({vehicle:"sensor.a"});standalone.hass=h;
 assert.equal(standalone.sections,undefined);standalone.details.show("charges");assert.match(text(standalone.details.panel),/4,15/);
});


test("Studio light background removal is edge-connected and preserves interior highlights and alpha",async()=>{
 const {clearLightBackground}=await import("../custom_components/ev_analytics/marker-editor.js");
 const w=30,h=30,pixels=new Uint8ClampedArray(w*h*4);
 const write=(x,y,n,a=255)=>pixels.set([n,n,n,a],(y*w+x)*4);
 for(let y=0;y<h;y++)for(let x=0;x<w;x++)write(x,y,x>=7&&x<=22&&y>=4&&y<=25?30:223);
 write(15,15,245);assert.equal(clearLightBackground(pixels,w,h),true);
 assert.equal(pixels[3],0);assert.equal(pixels[(15*w+15)*4+3],255);assert.equal(pixels[(10*w+10)*4+3],255);
 const transparent=Uint8ClampedArray.from(pixels);assert.equal(clearLightBackground(transparent,w,h),false);
 const dark=new Uint8ClampedArray(w*h*4);for(let i=0;i<dark.length;i+=4)dark.set([25,25,25,255],i);
 assert.equal(clearLightBackground(dark,w,h),false);
});

test("Studio compact individual window markers preserve live status and confirmed native control",()=>{
 const h={...hass,states:{"sensor.a":{state:"60",attributes:{ev_analytics_key:"soc",ev_analytics_vehicle:"a",unit_of_measurement:"%"}},"binary_sensor.window":{state:"on",attributes:{device_class:"window"}}},callService:()=>{throw Error("No direct vehicle service");}};
 const C=registry.get("ev-vehicle-studio"),card=new C();card.setConfig({hide_analytics:true,front_left:"binary_sensor.window",marker_front_left_x:18,marker_front_left_y:32});card.hass=h;
 const m=card.markerNodes.find(m=>m.id==="front_left");
 assert.equal(m.button.attributes["data-compact"],"true");assert.equal(m.value.hidden,true);
 assert.match(m.button.attributes.class,/ on/);assert.match(m.button.attributes["aria-label"],/Front left window/);
 assert.equal(m.x,18);assert.equal(m.y,32);
 card.hass={...h,states:{...h.states,"binary_sensor.window":{state:"off",attributes:{device_class:"window"}}}};
 assert.doesNotMatch(m.button.attributes.class,/ on/);assert.equal(m.value.hidden,true);
});

test("Studio overview shows one live or completed trip, not the period totals, and handles unknown costs",()=>{
 const mk=(key,s,u,attrs={})=>({state:String(s),attributes:{unit_of_measurement:u,ev_analytics_key:key,ev_analytics_vehicle:"A",ev_analytics_name:"BYD",...attrs}});
 const now=Math.floor(Date.now()/1000);
 const trip={phase:"active",km:12,min:15,consumption:18.5,allocated_cost:null,cost_per_100km:null,currency:null};
 const h={...hass,language:"de",config:{currency:"EUR"},states:{"sensor.a":mk("soc",55,"%"),"sensor.log":mk("trip_history",2,"",{trips:[{end:now-1,km:100,kwh:19}],display_trip:trip})}};
 const D=registry.get("ev-vehicle-studio"),S=registry.get("ev-studio-statistics"),card=new D();card.setConfig({});card.hass=h;
 assert.match(text(card.idleInfo),/Aktuelle Fahrt/);assert.match(text(card.idleInfo),/12.*km/);
 assert.match(text(card.idleInfo),/18,5/);assert.match(text(card.idleInfo),/Ø Fahrtkosten —/);assert.doesNotMatch(text(card.idleInfo),/100 km.*100 km.*100 km/);
 const counts=card.details.card.children[0].children[1];card.showSection("insights");assert.equal(counts.hidden,true);
 const stats=new S();stats.setConfig({});stats.hass=h;assert.equal(stats.details.card.children[0].children[1].hidden,false);
 const updated=structuredClone(h.states);
 updated["sensor.log"].attributes.display_trip={...trip,phase:"complete",km:15,allocated_cost:1.2,cost_per_100km:8,currency:"EUR"};
 card.hass={...h,states:updated};card.showSection("auto");
 assert.match(text(card.idleInfo),/Letzte Fahrt/);assert.match(text(card.idleInfo),/15.*km/);assert.match(text(card.idleInfo),/8.*EUR\/100 km/);assert.doesNotMatch(text(card.idleInfo),/1,2 EUR|Fahrtkosten gesamt/);
});

test("Studio shows manual and partial mix estimates distinctly, preserving actual-only averages",async()=>{
 const mk=(key,s,u,attrs={})=>({state:String(s),attributes:{unit_of_measurement:u,ev_analytics_key:key,ev_analytics_vehicle:"A",ev_analytics_name:"EV",...attrs}});
 const now=Math.floor(Date.now()/1000);
 const estimate={estimated_trip_cost:.8,estimated_trip_cost_per_100km:8,estimated_trip_currency:"EUR",estimated_trip_cost_basis:"manual_tariff"};
 const h={...hass,language:"de",config:{currency:"EUR"},states:{
 "sensor.a":mk("soc",99,"%"),"sensor.log":mk("trip_history",2,"",{trips:[{end:now-1,km:10,kwh:2,...estimate},{end:now-50,km:10,kwh:2,allocated_cost:1,allocated_coverage:100,allocated_currency:"EUR"}],display_trip:{phase:"complete",km:10,min:25,consumption:20,...estimate}})}};
 const card=new (registry.get("ev-vehicle-studio"))();card.setConfig({});card.hass=h;
 assert.match(text(card.idleInfo),/Geschätzte Fahrtkosten/);assert.doesNotMatch(text(card.idleInfo),/Eingetragener Fahrtpreis/);
 card.showSection("insights");card.details.show("trips",true);
 assert.match(text(card.details.panel),/≈ 0,80/);assert.match(text(card.details.panel),/Eingetragener Fahrtpreis/);assert.match(text(card.details.panel),/Geschätzte Durchschnittskosten/);
 const {detailSummary}=await import("../custom_components/ev_analytics/studio-details.js");
 const s=detailSummary([{end:now,km:10,kwh:2,allocatedCost:1,allocatedCurrency:"EUR",allocatedCoverage:100},{end:now-10,km:10,kwh:2,estimatedCost:.8,estimatedCurrency:"EUR"},{end:now-20,km:10,kwh:2}],[],7,now,"EUR");
 assert.equal(s.avgCost,10);assert.equal(s.approximateAvg,9);assert.equal(s.coveredKm,10);assert.equal(s.approximateKm,20);
});

test("Studio displays previous consumption separately from the short-trip observation and cost",()=>{
 const mk=(key,s,u,attrs={})=>({state:String(s),attributes:{unit_of_measurement:u,ev_analytics_key:key,ev_analytics_vehicle:"A",ev_analytics_name:"EV",...attrs}});
 const now=Math.floor(Date.now()/1000);
 const ref={reference_consumption:17.5,reference_km:51,reference_trips:6};
 const h={...hass,language:"de",config:{currency:"EUR"},states:{
 "sensor.a":mk("soc",99,"%"),"sensor.log":mk("trip_history",1,"",{trips:[{end:now-1,km:9,kwh:.748,...ref}],display_trip:{phase:"complete",km:9,min:25,consumption:8.31,low_soc_resolution:true,...ref}})}};
 const card=new (registry.get("ev-vehicle-studio"))();card.setConfig({});card.hass=h;
 assert.match(text(card.idleInfo),/8,3/);assert.doesNotMatch(text(card.idleInfo),/Ø vorherige Fahrten/);
 assert.match(text(card.idleInfo),/Ø Fahrtkosten —/);
 card.showSection("insights");card.details.show("trips",true);
 assert.match(text(card.details.panel),/17,5 kWh\/100 km/);
 assert.match(text(card.details.panel),/keine Messung dieser Fahrt/);
});

test("Studio marks small SOC changes and provisional range without inventing measured consumption",()=>{
 const mk=(key,s,u,attrs={})=>({state:String(s),attributes:{unit_of_measurement:u,ev_analytics_key:key,ev_analytics_vehicle:"A",ev_analytics_name:"BYD",...attrs}});
 const now=Math.floor(Date.now()/1000);
 const h={...hass,language:"de",config:{currency:"EUR"},states:{
 "sensor.a":mk("soc",99,"%"),"sensor.r":mk("range",370,"km",{range_basis:"learning_provisional",full_range:374}),
 "sensor.log":mk("trip_history",1,"",{trips:[{end:now-1,km:9,kwh:.748,start_soc:100,end_soc:99}],display_trip:{phase:"complete",km:9,min:25,consumption:8.31,low_soc_resolution:true}})}};
 const card=new (registry.get("ev-vehicle-studio"))();card.setConfig({});card.hass=h;
 assert.match(text(card.idleInfo),/8,3/);assert.match(text(card.idleInfo),/Grobe Schätzung/);
 card.showSection("insights");
 assert.match(text(card.details.panel),/Vorläufige Reichweite/);
 card.details.show("trips",true);
 const row=card.details.panel.children[1];assert.match(text(row),/Verbrauch ist ungenau/);
});

test("Studio hybrid independently fills SOC and tank bars and keeps zero distinct from unknown",()=>{
 const mk=(key,s,u,attrs={})=>({state:String(s),attributes:{unit_of_measurement:u,ev_analytics_key:key,ev_analytics_vehicle:"A",ev_analytics_name:"Ford",...attrs}});
 const h={...hass,language:"de",states:{"sensor.profile":mk("vehicle","phev","",{ev_analytics_vehicle_type:"phev"}),"sensor.soc":mk("soc",40,"%"),"sensor.er":mk("electric_range",21,"km"),"sensor.fr":mk("fuel_range",380,"km"),"sensor.tank":mk("fuel_level",70,"%")}};
 const card=new (registry.get("ev-vehicle-studio"))();card.setConfig({});card.hass=h;
 assert.equal(card.socText.textContent,"40 %");assert.equal(card.electricRange.textContent,"21 km");assert.equal(card.fuelPct.textContent,"70 %");assert.equal(card.fuelRange.textContent,"380 km");
 assert.match(card.bar.attributes.style,/--soc:40%/);assert.match(card.fuelBar.attributes.style,/--soc:70%/);
 card.hass={...h,states:{...h.states,"sensor.tank":mk("fuel_level",104,"%")}};
 assert.equal(card.fuelPct.textContent,"104 %");assert.match(card.fuelBar.attributes.style,/--soc:100%/);assert.equal(card.fuelBar.attributes["aria-valuenow"],"100");assert.equal(card.fuelBar.attributes["aria-valuetext"],"104 %");
 card.hass={...h,states:{...h.states,"sensor.tank":mk("fuel_level","unavailable","%"),"sensor.soc":mk("soc",0,"%")}};
 assert.equal(card.socText.textContent,"0 %");assert.equal(card.fuelPct.textContent,"—");assert.equal(card.fuelBar.attributes["aria-valuenow"],undefined);
 assert.equal(card.fuelRange.textContent,"380 km");assert.doesNotMatch(text(card.overview),/401 km/);
});

test("Studio prompts before repairing the latest same-session EVCC records and labels partial meter intervals",async()=>{
 const now=Math.floor(Date.now()/1000),mk=(key,s,attr={})=>({state:String(s),attributes:{ev_analytics_key:key,ev_analytics_vehicle:"A",ev_analytics_name:"BYD",...attr}});
 let request;
 const shared={source:"evcc",currency:"EUR",km:947,capacity_kwh:74.8,efficiency:.9,start_soc:55};
 const earlier={...shared,record_id:100,start:now-3600,end:now-300,status:"closed",end_soc:85,stored_kwh:22.44,estimated_grid_kwh:24.9};
 const latest={...shared,record_id:200,start:now-200,end:now-1,status:"observed",end_soc:86,stored_kwh:23.188,observed_grid_kwh:1.3,estimated_grid_kwh:25.8,evcc_reported_cost:10};
 const h={...hass,states:{"sensor.a":mk("soc",86,{}),"sensor.c":mk("charge_history",2,{charges:[earlier,latest]})},callService:async(domain,service,data)=>{request={domain,service,data};}};
 const card=new (registry.get("ev-vehicle-studio"))();card.setConfig({});card.hass=h;card.showSection("charging");
 const flatten=n=>[n,...n.children.flatMap(flatten)];
 assert.match(text(card.details.panel),/≈ 25.8 kWh/);
 const button=flatten(card.details.panel).find(n=>n.textContent==="Merge with previous EVCC record");
 assert.ok(button);button.listeners.click();assert.equal(request,undefined);
 const confirm=flatten(card.details.panel).find(n=>n.textContent==="Confirm same physical charge");assert.ok(confirm);
 await confirm.listeners.click();assert.deepEqual(request,{domain:"ev_analytics",service:"merge_evcc_charge",data:{entry_id:"A",older_record_id:100,newer_record_id:200,confirmed_same_session:true}});
});

test("Studio shows adaptive consumption as modeled, raw SOC remains visible",()=>{
 const mk=(key,s,u,attrs={})=>({state:String(s),attributes:{unit_of_measurement:u,ev_analytics_key:key,ev_analytics_vehicle:"A",ev_analytics_name:"BYD",...attrs}});
 const now=Math.floor(Date.now()/1000);
 const ref={reference_consumption:16.46,reference_km:50,reference_trips:6,estimated_consumption:16.46,low_soc_resolution:true};
 const h={...hass,language:"de",config:{currency:"EUR"},states:{
 "sensor.a":mk("soc",95,"%"),"sensor.r":mk("range",420,"km",{range_basis:"coarse_aggregate",full_range:442}),
 "sensor.log":mk("trip_history",1,"",{trips:[{end:now-1,km:9,kwh:.748,...ref}],display_trip:{phase:"complete",km:9,min:17,consumption:8.31,estimated_trip_cost:.32,estimated_trip_cost_per_100km:3.56,estimated_trip_currency:"EUR",estimated_trip_cost_basis:"partial_mix",...ref}})}};
 const card=new (registry.get("ev-vehicle-studio"))();card.setConfig({});card.hass=h;
 assert.match(text(card.idleInfo),/Verbrauch geschätzt.*16,5/);
 assert.doesNotMatch(text(card.idleInfo),/SOC-Rohschätzung/);
 assert.match(text(card.idleInfo),/7,05/);assert.doesNotMatch(text(card.idleInfo),/Rohkosten|Akkumix|Gesamt geschätzt/);
 card.showSection("insights");
 assert.match(text(card.details.panel),/Vorläufige Reichweite/);
 card.details.show("trips",true);assert.match(text(card.details.panel),/SOC-Rohschätzung.*8,3/);assert.match(text(card.details.panel),/Modellierter Verbrauch.*16,5/);
});


test("Studio location stays inside the vehicle card even with analytics hidden and uses configured duration",async()=>{
 const states={"sensor.a":{state:"75",attributes:{ev_analytics_vehicle:"a",ev_analytics_name:"BYD",ev_analytics_key:"soc",ev_analytics_sources:{location:"device_tracker.a"}}},
   "sensor.b":{state:"35",attributes:{ev_analytics_vehicle:"b",ev_analytics_name:"Ford",ev_analytics_key:"soc",ev_analytics_sources:{location:"device_tracker.b"}}},
   "device_tracker.a":{state:"home",attributes:{latitude:0,longitude:10}},"device_tracker.b":{state:"not_home",attributes:{latitude:50,longitude:20}}};
 const h={...hass,states,language:"de"}, calls=[];
 window.loadCardHelpers=async()=>({createCardElement:config=>{calls.push(config);return new Element();}});
 const card=new (registry.get("ev-vehicle-studio"))();
 card.setConfig({hide_analytics:true,map_history_hours:12,vehicles:{"sensor.b":{map_history_hours:3}}});card.hass=h;await tick();
 assert.ok(card.central.children.includes(card.mapArea));assert.equal(card.mapArea.hidden,false);assert.equal(card.extras.hidden,true);
 assert.equal(calls[0].hours_to_show,12);assert.equal(calls[0].entities[0].entity,"device_tracker.a");
 assert.equal(card.locationView.title.textContent,"Standort");assert.equal(card.locationView.label.textContent,"Verlauf");
 card.locationView.select.value="0";card.locationView.select.listeners.change();await tick();assert.equal(calls[1].hours_to_show,0);assert.match(card.locationView.note.textContent,/kein Live-GPS/);
 card.cars.children[1].listeners.click();await tick();assert.equal(calls[2].hours_to_show,3);assert.equal(calls[2].entities[0].entity,"device_tracker.b");
 card.cars.children[0].listeners.click();await tick();assert.equal(calls[3].hours_to_show,0);
 card.setConfig({hide_location:true});await tick();assert.equal(card.mapArea.hidden,true);assert.equal(card.locationView,null);assert.equal(calls.length,4);
 const schema=card.constructor.getConfigForm().schema;assert.ok(schema.some(f=>f.name==="map_history_hours"));
});
test("Location cancels stale native map creation after changing history or hiding the section",async()=>{
 const {LocationMapView}=await import("../custom_components/ev_analytics/ev-analytics-card.js");
 const pending=[],calls=[];window.loadCardHelpers=()=>new Promise(r=>pending.push(r));
 const view=new LocationMapView();view.update({states:{"device_tracker.a":{state:"home",attributes:{latitude:0,longitude:0}}}},"a","device_tracker.a");
 view.select.value="48";view.select.listeners.change();
 const helper={createCardElement:config=>{calls.push(config);return new Element();}};
 pending[0](helper);pending[1](helper);await tick();assert.deepEqual(calls.map(x=>x.hours_to_show),[48]);
 view.setVisible(false);assert.equal(view.mapCard,null);view.setVisible(true);assert.equal(pending.length,3);view.dispose();pending[2](helper);await tick();assert.equal(calls.length,1);
});


test("Explicit person location supports auto-discovery, both card editors and Recorder history without borrowing any other person's GPS",async()=>{
 const {locationAvailable,locationMapConfig}=await import("../custom_components/ev_analytics/ev-analytics-card.js");
 const selected="person.demo_vehicle",other="person.not_selected",tracker="device_tracker.example_tracker";
 const gps={state:"home",attributes:{latitude:0,longitude:10,source:tracker,entity_picture:"/api/image/serve/test/256x256"}};
 const data={...hass,states:{"sensor.ev":{state:"75",attributes:{ev_analytics_vehicle:"ev",ev_analytics_name:"Example",ev_analytics_key:"soc",ev_analytics_sources:{location:selected}}},[selected]:gps,[other]:gps,[tracker]:gps}};
 assert.equal(locationAvailable(data,selected),true);
 assert.equal(locationAvailable({states:{[selected]:{state:"home",attributes:{}}}},selected),false);
 assert.equal(locationAvailable({states:{[selected]:{...gps,state:"unknown"}}},selected),false);
 assert.equal(locationMapConfig(selected,8).entities[0].entity,selected);
 assert.equal(ultraVehicles(data,{})[0].settings.location,selected);
 assert.equal(validateUltra({location:selected}).location,selected);
 assert.equal(validateUltra({vehicles:{"sensor.ev":{location:selected}}}).vehicles["sensor.ev"].location,selected);
 assert.throws(()=>validateUltra({lock_control:selected}));assert.throws(()=>validateUltra({location:"light.demo"}));
 const calls=[];window.loadCardHelpers=async()=>({createCardElement:config=>{calls.push(config);return new Element();}});
 for(const tag of ["ev-vehicle-studio","ev-vehicle-ultra"]){
  const C=registry.get(tag),field=C.getConfigForm().schema.find(f=>f.name==="location");assert.deepEqual(field.selector.entity.filter[0].domain,["device_tracker","sensor","person"]);
  const card=new C();card.setConfig({});card.hass=data;if(tag==="ev-vehicle-ultra")card.go(4);await tick();
  assert.equal(calls.at(-1).entities.length,1);assert.equal(calls.at(-1).entities[0].entity,selected);assert.equal(Object.hasOwn(calls.at(-1).entities[0],"label_mode"),false);assert.equal(calls.at(-1).hours_to_show,8);
  card.locationView.select.value="24";card.locationView.select.listeners.change();await tick();assert.equal(calls.at(-1).entities[0].entity,selected);assert.equal(calls.at(-1).hours_to_show,24);
 }
 assert.equal(calls.length,4);assert.ok(calls.every(c=>c.entities[0].entity===selected));
});

test("Location uses the chosen GPS profile picture and preserves history with safe icon fallback",async()=>{
 const {LocationMapView,locationMapConfig,locationHasPicture}=await import("../custom_components/ev_analytics/ev-analytics-card.js");
 const a="person.vehicle_a",b="person.vehicle_b",unrelated="person.unrelated";
 const base={state:"home",attributes:{latitude:0,longitude:10}};
 const profile={...base,attributes:{...base.attributes,entity_picture:"/api/image/serve/demo/256x256"}};
 const data={...hass,states:{[a]:profile,[b]:base,[unrelated]:profile}};
 assert.equal(locationHasPicture(data,a),true);assert.equal(locationHasPicture(data,b),false);
 assert.equal(locationHasPicture({states:{[a]:{...profile,attributes:{...profile.attributes,entity_picture:" "}}}},a),false);
 assert.deepEqual(locationMapConfig(a,8,true).entities,[{entity:a}]);
 assert.deepEqual(locationMapConfig(b,8,false).entities,[{entity:b,label_mode:"icon"}]);
 const calls=[];window.loadCardHelpers=async()=>({createCardElement:config=>{calls.push(config);return new Element();}});
 const view=new LocationMapView();view.update(data,"a",a,8);await tick();
 assert.deepEqual(calls.at(-1).entities,[{entity:a}]);assert.equal(calls.at(-1).hours_to_show,8);
 view.select.value="24";view.select.listeners.change();await tick();assert.equal(calls.at(-1).hours_to_show,24);
 const first=view.mapCard;
 const changedUrl={...data,states:{...data.states,[a]:{...profile,attributes:{...profile.attributes,entity_picture:"/api/image/serve/updated/256x256"}}}};
 view.update(changedUrl,"a",a,8);assert.equal(view.mapCard,first);assert.equal(view.mapCard.hass,changedUrl);
 view.update({...data,states:{...data.states,[a]:base}},"a",a,8);await tick();
 assert.equal(calls.at(-1).entities[0].label_mode,"icon");assert.equal(calls.at(-1).hours_to_show,24);
 view.update(data,"b",b,8);await tick();assert.deepEqual(calls.at(-1).entities,[{entity:b,label_mode:"icon"}]);assert.equal(calls.at(-1).hours_to_show,8);
 view.update(data,"a",a,8);await tick();assert.deepEqual(calls.at(-1).entities,[{entity:a}]);assert.equal(calls.at(-1).hours_to_show,24);
});

test("changing the native map period does not replace the map or emit a dashboard change",async()=>{
 const {LocationMapView}=await import("../custom_components/ev_analytics/ev-analytics-card.js");
 const calls=[],updates=[],data={states:{"person.car":{state:"home",attributes:{latitude:0,longitude:10,entity_picture:"/api/image/serve/a/256x256"}}}};
 window.loadCardHelpers=async()=>({createCardElement:config=>{calls.push(config);const node=new Element();node.setConfig=c=>updates.push(c);return node;}});
 const view=new LocationMapView();view.update(data,"car","person.car",8);await tick();
 const map=view.mapCard,children=view.slot.children;
 let stopped=0;
 for(const n of [24,0,8,8,168]){
  view.select.value=String(n);view.select.listeners.change({stopPropagation:()=>stopped++});
  assert.equal(view.mapCard,map);assert.equal(view.slot.children,children);
 }
 assert.equal(stopped,5);assert.equal(calls.length,1);assert.deepEqual(updates.map(c=>c.hours_to_show),[24,0,8,168]);
 assert.ok(updates.every(c=>c.entities[0].entity==="person.car"&&!Object.hasOwn(c.entities[0],"label_mode")));
 const newer={...data,language:"en"};view.update(newer,"car","person.car",8);assert.equal(view.mapCard,map);assert.equal(map.hass,newer);
 assert.equal(view.slot.attributes["data-reserved"],"true");
});
test("fallback map replacement holds the existing map and footprint while loading",async()=>{
 const {LocationMapView}=await import("../custom_components/ev_analytics/ev-analytics-card.js");
 const data={states:{"device_tracker.a":{state:"home",attributes:{latitude:0,longitude:10}}}};
 const helper={createCardElement:()=>new Element()};window.loadCardHelpers=async()=>helper;
 const view=new LocationMapView();view.update(data,"a","device_tracker.a",8);await tick();
 const old=view.mapCard;let resolve;window.loadCardHelpers=()=>new Promise(r=>resolve=r);
 view.select.value="24";view.select.listeners.change();
 assert.equal(view.mapCard,old);assert.equal(view.slot.children[0],old);assert.equal(view.slot.attributes["data-reserved"],"true");
 resolve(helper);await tick();assert.notEqual(view.mapCard,old);assert.equal(view.slot.children[0],view.mapCard);
});
test("overview KPI history opens exact scoped numeric sensors and never calls a service",()=>{
 const mk=(key,s,u,attrs={})=>({state:String(s),attributes:{unit_of_measurement:u,ev_analytics_key:key,ev_analytics_vehicle:"A",ev_analytics_name:"EV",...attrs}});
 const display={phase:"active",km:8,min:17,consumption:18.7,estimated_consumption:20.9,estimated_trip_cost:.64,estimated_trip_cost_per_100km:8.01,estimated_trip_currency:"EUR",estimated_trip_cost_basis:"partial_mix",estimated_trip_price_coverage:45,reference_consumption:20.9,reference_km:75};
 const h={...hass,language:"de",config:{currency:"EUR"},states:{"sensor.a":mk("soc",95,"%"),"sensor.d":mk("display_trip_distance",8,"km"),"sensor.c":mk("display_trip_consumption",20.9,"kWh/100 km"),"sensor.rate":mk("display_trip_cost_rate",8.95,"EUR/100 km"),"sensor.old":mk("trip_distance",99,"km"),"sensor.log":mk("trip_history",1,"",{display_trip:display}),"sensor.other":{state:"20",attributes:{ev_analytics_vehicle:"B",ev_analytics_key:"display_trip_distance"}}},callService:()=>{throw Error("Read-only");}};
 const card=new (registry.get("ev-vehicle-studio"))();card.setConfig({});card.hass=h;
 const events=[];card.dispatchEvent=e=>events.push(e);
 const kpis=card.idleInfo.children[1].children;
 for(const b of kpis){assert.match(b.attributes["aria-label"],/Verlauf anzeigen/);b.listeners.click();}
 assert.deepEqual(events.map(e=>e.detail.entityId),["sensor.d","sensor.c","sensor.rate"]);assert.ok(events.every(e=>e.type==="hass-more-info"));
 assert.doesNotMatch(text(card.idleInfo),/SOC-Rohschätzung|vorherige Fahrten|Rohkosten|Akkumix/);
 assert.match(text(card.idleInfo),/Verbrauch geschätzt/);assert.match(text(card.idleInfo),/Geschätzte Fahrtkosten/);
 card.showSection("insights");card.details.show("trips",true);
 assert.match(text(card.details.panel),/Aktuelle Fahrt/);
 assert.match(text(card.details.panel),/SOC-Rohschätzung.*18,7/);
 assert.match(text(card.details.panel),/Teilweise bekannter Akkumix.*45 %/);
 assert.match(text(card.details.panel),/Modellierte Kosten pro 100 km/);
});

test("overview battery, ranges and status open only selected entities, preserving hybrid separation",()=>{
 const mk=(key,s,u,vehicle,attrs={})=>({state:String(s),attributes:{unit_of_measurement:u,ev_analytics_key:key,ev_analytics_vehicle:vehicle,ev_analytics_name:vehicle,...attrs}});
 const sources={lock:"binary_sensor.locked",doors:"binary_sensor.doors",windows:"binary_sensor.windows",plug:"binary_sensor.plug",lock_control:"lock.command"};
 const h={...hass,states:{
  "sensor.bat":mk("soc",64,"%","BYD",{ev_analytics_sources:sources}),
  "sensor.range":mk("range",252,"km","BYD"),
  "binary_sensor.locked":state("off",""),"binary_sensor.doors":state("off",""),"binary_sensor.windows":state("off",""),"binary_sensor.plug":state("on",""),"lock.command":state("locked",""),
  "sensor.ford_profile":mk("vehicle","phev","","Ford",{ev_analytics_vehicle_type:"phev",ev_analytics_evcc:{vehicle:"select.car",value:"Ford",connected:"binary_sensor.wall"}}),
  "sensor.ford_soc":mk("soc",40,"%","Ford",{ev_analytics_evcc:{vehicle:"select.car",value:"Ford",connected:"binary_sensor.wall"}}),"sensor.ford_er":mk("electric_range",21,"km","Ford"),"sensor.ford_fr":mk("fuel_range",380,"km","Ford"),"sensor.ford_tank":mk("fuel_level",104,"%","Ford"),
  "select.car":state("BYD",""),"binary_sensor.wall":state("on","")
 },callService:()=>{throw Error("No service calls");}};
 const card=new (registry.get("ev-vehicle-studio"))();card.setConfig({});card.hass=h;
 const events=[];card.dispatchEvent=e=>events.push(e.detail.entityId);
 card.socHistory.listeners.click();card.rangeHistory.listeners.click();
 for(const button of card.status.children)button.listeners.click();
 assert.deepEqual(events,["sensor.bat","sensor.range","binary_sensor.locked","binary_sensor.doors","binary_sensor.windows","binary_sensor.plug"]);
 assert.equal(card.bar.attributes.role,"progressbar");
 assert.ok(!events.includes("lock.command"));
 card.cars.children[1].listeners.click();
 for(const button of [card.socHistory,card.rangeHistory,card.fuelHistory,card.fuelRangeHistory])button.listeners.click();
 assert.deepEqual(events.slice(-4),["sensor.ford_soc","sensor.ford_er","sensor.ford_tank","sensor.ford_fr"]);
 assert.ok(!card.status.children[0].listeners.click,"Unmatched shared wallbox must not be opened");
 card.hass={...h,states:{...h.states,"select.car":state("Ford","")}};
 card.status.children[0].listeners.click();assert.equal(events.at(-1),"binary_sensor.wall");
 assert.equal(card.fuelPct.textContent,"104 %");
});


test("coarse zero-drop cost and distance since charge appear as clickable sensor values",()=>{
 const mk=(key,s,u,attrs={})=>({state:String(s),attributes:{unit_of_measurement:u,ev_analytics_key:key,ev_analytics_vehicle:"A",ev_analytics_name:"EV",...attrs}});
 const display={phase:"complete",km:2,min:8,consumption:null,estimated_consumption:22.58,estimated_trip_cost:.19,estimated_trip_cost_per_100km:9.68,estimated_trip_currency:"EUR",estimated_trip_cost_basis:"partial_mix",estimated_trip_price_coverage:45};
 const h={...hass,language:"de",config:{currency:"EUR"},states:{"sensor.a":mk("soc",58,"%"),"sensor.since":mk("since_charge",160,"km"),"sensor.rate":mk("display_trip_cost_rate",9.68,"EUR/100 km"),"sensor.log":mk("trip_history",1,"",{display_trip:display})}};
 const card=new (registry.get("ev-vehicle-studio"))();card.setConfig({});card.hass=h;
 assert.match(text(card.idleInfo),/Geschätzte Fahrtkosten/);assert.match(text(card.idleInfo),/9,68/);
 assert.match(text(card.telemetry),/Seit letzter Ladung.*160/);
 const events=[];card.dispatchEvent=e=>events.push(e);card.telemetry.children[0].listeners.click();assert.equal(events[0].detail.entityId,"sensor.since");
});
