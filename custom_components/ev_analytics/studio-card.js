import {studioDetails, DETAIL_CSS} from "./studio-details.js?v=0.8.2-alpha.27";
import {markerLayout,studioSettings,makeImageFrame,FRAME_CSS,createMarkerEditor} from "./marker-editor.js?v=8";
/* EV Analytics Studio. Presentation only: all data is read from HA entities
 * and all vehicle actions open native HA dialogs. No polling or car commands. */
const N=v=>typeof v==="number"&&Number.isFinite(v)?v:typeof v==="string"&&v.trim()&&Number.isFinite(Number(v))?Number(v):null;
const state=(h,id)=>id&&h?.states?.[id];
const available=s=>s&&!["unknown","unavailable",""].includes(s.state);
const controlAvailable=(s,id)=>!!s&&(id?.startsWith("button.")?s.state!=="unavailable":available(s));
const bool=s=>available(s)&&s.state==="on"?true:available(s)&&s.state==="off"?false:null;
const numeric=(s,units,min=0,max=Infinity)=>{
  if(!available(s))return null;
  const n=N(s.state),factor=units[s.attributes?.unit_of_measurement??""];
  return n===null||factor===undefined||n*factor<min||n*factor>max?null:n*factor;
};
const power=s=>numeric(s,{"W":.001,"kW":1,"MW":1000});
const energy=s=>numeric(s,{"Wh":.001,"kWh":1,"MWh":1000});
const percent=s=>numeric(s,{"%":1,"":1},0,100);
const duration=s=>numeric(s,{"s":1,"sec":1,"min":60,"h":3600,"hours":3600,"ms":.001,"ns":1e-9});
const currencyValue=(s,currency)=>{
  if(!available(s))return null;
  const symbol={EUR:"€",USD:"$",GBP:"£"}[currency];
  const unit=s.attributes?.unit_of_measurement;
  return unit===currency||symbol&&unit===symbol?N(s.state):null;
};
const matching=(h,evcc)=>!!(evcc?.vehicle&&typeof evcc.value==="string"&&available(state(h,evcc.vehicle))&&state(h,evcc.vehicle).state===evcc.value);
const validTime=s=>{
  if(!available(s))return null;
  const t=Date.parse(s.state);
  return Number.isFinite(t)?t:null;
};
// A provider timestamp is distinct from Home Assistant's cache-update time.
export function vehicleFreshness(hass, ids) {
 const source=state(hass,ids.polling_profile),a=source?.attributes??{};
 if(!available(source)||a.poll_vehicle_timestamp_configured!==true)return null;
 const timestamp=typeof a.poll_vehicle_timestamp==="string"?Date.parse(a.poll_vehicle_timestamp):NaN;
 const age=N(a.poll_vehicle_data_age);
 return Number.isFinite(timestamp)&&age!==null&&age>=0?{timestamp:a.poll_vehicle_timestamp,minutes:Math.floor(age/60)}:{timestamp:null,minutes:null};
}
const stateText=s=>available(s)?String(s.state):null;
const modeText=(raw,lang="en")=>({pv:"PV",minpv:"Min+PV",now:lang==="de"?"Sofortladen":"Fast",off:lang==="de"?"Aus":"Off",smart:"Smart"}[String(raw).toLowerCase()]??raw);
const solarMode=raw=>["pv","solar","pv-überschuss","solar charging"].includes(String(raw).trim().toLowerCase());

/** Strictly vehicle-scoped, deterministic charging presentation. Cable alone never animates. */
export function resolveChargeDisplay(hass, group, soc) {
  const c=group.settings??{}, e=group.evcc??{}, matched=matching(hass,e);
  const own=k=>state(hass,c[k]);
  const wallConnected=matched?bool(state(hass,e.connected)):null;
  const reportedWallActive=matched?bool(state(hass,e.charging)):null;
  const wallContext=matched&&wallConnected!==false&&(wallConnected===true||reportedWallActive===true);
  const wall=k=>wallContext?state(hass,e[k]):null;
  const ownActive=bool(own("charging")), wallActive=wallContext?reportedWallActive:null;
  const active=ownActive===true||wallActive===true;
  const ownConnected=bool(own("plug"));
  // A disconnected home wallbox is not proof the car is unplugged elsewhere.
  const connected=ownConnected===true||wallConnected===true?true:ownConnected===false?false:null;
  // A shared loadpoint's fields are read only when the exact selected vehicle
  // is matched. Vehicle-specific inputs remain independent of that loadpoint.
  const pick=(k,w,fn)=>fn(wall(w))??fn(own(k));
  const target=pick("charge_target","target",percent);
  const rawMode=pick("charge_mode","mode",stateText);
  const fault=bool(own("charge_error"))===true||bool(wall("error"))===true;
  const complete=bool(own("charge_complete"))===true||bool(wall("complete"))===true;
  const knownNotActive=ownActive===false||wallActive===false;
  let kind="unknown";
  if(fault)kind="error";
  else if(active)kind=solarMode(rawMode)?"pv":"active";
  else if(connected!==false&&complete)kind="done";
  else if(connected===true&&(knownNotActive&&N(soc)!==null&&target!==null&&soc>=target))kind="done";
  else if(connected===true)kind="waiting";
  else if(connected===false)kind="idle";
  const remaining=pick("charge_time","time",duration);
  let eta=pick("charge_end","end",validTime),etaDerived=false;
  if(eta===null&&remaining!==null){
    const src=duration(wall("time"))!==null?wall("time"):own("charge_time");
    const updated=Date.parse(src?.last_updated);
    if(Number.isFinite(updated)){eta=updated+remaining*1000;etaDerived=true;}
  }
  const curr=hass?.config?.currency??"EUR";
  const fields={
    power:pick("charge_power","power",power),energy:pick("charge_energy","energy",energy),
    remaining,eta,target,cost:pick("charge_cost","cost",s=>currencyValue(s,curr)),
    pv:pick("charge_pv","pv",percent),mode:rawMode,
  };
  return {kind,ready:bool(own("ignition"))===true,active:kind==="active"||kind==="pv",matched:wallContext,connected,fields,etaDerived,currency:curr,
    configured:{
      power:!!(c.charge_power||e.power),energy:!!(c.charge_energy||e.energy),
      remaining:!!(c.charge_time||e.time),eta:!!(c.charge_end||e.end||c.charge_time||e.time),
      target:!!(c.charge_target||e.target),cost:!!(c.charge_cost||e.cost),
      pv:!!(c.charge_pv||e.pv),mode:!!(c.charge_mode||e.mode)
    }};
}

const MARKERS=[
 ["front_defrost","front_defrost","Front defrost","mdi:car-defrost-front",50,15,false,"heat"],
 ["lock","lock_control","Central locking","mdi:lock",50,28,true,"security"],
 ["climate_control","climate_control","Climate","mdi:air-conditioner",50,38,false,""],
 ["front_left_seat","front_left_seat","Driver seat heat","mdi:car-seat-heater",28,43,false,"heat"],
 ["front_right_seat","front_right_seat","Passenger seat heat","mdi:car-seat-heater",72,43,false,"heat"],
 ["front_left_vent","front_left_vent","Driver seat ventilation","mdi:fan",28,53,false,""],
 ["front_right_vent","front_right_vent","Passenger seat ventilation","mdi:fan",72,53,false,""],
 ["windows_all","windows_control","All windows","mdi:car-door",50,64,true,"security"],
 ["front_left","window_front_left","Front left window","mdi:car-door",8,41,true,""],
 ["front_right","window_front_right","Front right window","mdi:car-door",92,41,true,""],
 ["rear_left","window_rear_left","Rear left window","mdi:car-door",8,64,true,""],
 ["rear_right","window_rear_right","Rear right window","mdi:car-door",92,64,true,""],
 ["rear_left_seat","rear_left_seat","Rear left seat heat","mdi:car-seat-heater",30,65,false,"heat"],
 ["rear_right_seat","rear_right_seat","Rear right seat heat","mdi:car-seat-heater",70,65,false,"heat"],
 ["rear_defrost","rear_defrost","Rear defrost","mdi:car-defrost-rear",50,80,false,"heat"],
 ["trunk","trunk_control","Trunk","mdi:car-back",50,90,true,"security"],
 ["headlights","headlights","Lights","mdi:car-light-high",78,13,false,""],
 ["hood","hood","Hood","mdi:car",23,13,true,""],
];
export function overviewTrip(hass,ids,hybrid,readTripHistory){
 const history=state(hass,ids.trip_history);
 const t=available(history)?history.attributes?.display_trip:null;
 const clean=(v)=>N(v)!==null&&N(v)>=0?N(v):null;
 if(t&&["active","finishing","complete"].includes(t.phase))return {phase:t.phase,km:clean(t.km),min:clean(t.min),
   consumption:hybrid?null:clean(t.estimated_consumption??t.consumption),rawConsumption:hybrid?null:clean(t.consumption),modelEstimate:!hybrid&&clean(t.estimated_consumption)!==null,lowResolution:!hybrid&&t.low_soc_resolution===true,cost:hybrid?null:N(t.allocated_cost),rate:hybrid?null:N(t.cost_per_100km),
   currency:typeof t.currency==="string"?t.currency:null,
   estimatedCost:hybrid?null:N(t.estimated_trip_cost),estimatedRate:hybrid?null:N(t.estimated_trip_cost_per_100km),
   estimatedCurrency:typeof t.estimated_trip_currency==="string"?t.estimated_trip_currency:null,
   estimatedBasis:t.estimated_trip_cost_basis,estimatedCoverage:N(t.estimated_trip_price_coverage),
   referenceConsumption:hybrid?null:clean(t.reference_consumption),referenceKm:clean(t.reference_km),referenceTrips:clean(t.reference_trips)};
 // Compatibility with a briefly cached older backend: use one complete row only.
 if(available(history)&&Object.hasOwn(history.attributes??{},"display_trip"))return null;
 const last=available(history)?readTripHistory(hass,ids.trip_history)[0]:null;
 if(!last)return null;
 const priced=last.allocatedCoverage===100&&N(last.allocatedCost)!==null&&typeof last.allocatedCurrency==="string";
 return {phase:"complete",km:clean(last.km),min:clean(last.min),
   consumption:!hybrid&&last.kwh>0&&last.km>0?100*last.kwh/last.km:null,
   cost:!hybrid&&priced?last.allocatedCost:null,rate:!hybrid&&priced&&last.km>0?100*last.allocatedCost/last.km:null,
   currency:!hybrid&&priced?last.allocatedCurrency:null,
   estimatedCost:hybrid?null:N(last.estimatedCost),estimatedRate:hybrid?null:N(last.estimatedRate),
   estimatedCurrency:last.estimatedCurrency,estimatedBasis:last.estimatedBasis,estimatedCoverage:last.estimatedCoverage,
   referenceConsumption:hybrid?null:clean(last.referenceConsumption),referenceKm:clean(last.referenceKm),referenceTrips:clean(last.referenceTrips)};
}

const DE={
 "Select vehicle":"Fahrzeug auswählen","Overview":"Übersicht","Controls":"Steuerung","Vehicle controls":"Fahrzeugsteuerung","My vehicle":"Mein Fahrzeug",
 "Reported electric range":"Elektrische Reichweite","Reported combustion range":"Verbrennerreichweite","Fuel level":"Tankfüllstand","Reported fuel consumption":"Gemeldeter Kraftstoffverbrauch",
 "Vehicle sections":"Fahrzeugbereiche","Car":"Auto","Charge history":"Laden",
 "Battery level":"Akkustand","Realistic range":"Reale Reichweite","Target":"Ladeziel","Parked":"Geparkt",
 "Connected · waiting":"Verbunden · wartet","Charging":"Lädt","Solar charging":"PV-Laden","Charge complete":"Ladung abgeschlossen",
 "Charging error":"Ladefehler","Ready to drive":"Fahrbereit","Battery updated":"Akku aktualisiert","Vehicle data":"Fahrzeugdaten","Vehicle data age unknown":"Alter der Fahrzeugdaten unbekannt","Status unknown":"Status unbekannt","Lock":"Verriegelung","Doors":"Türen","Windows":"Fenster","All windows":"Alle Fenster","Open all windows":"Alle Fenster öffnen","Close all windows":"Alle Fenster schließen","Cable":"Ladekabel","Connected":"Verbunden","Disconnected":"Getrennt",
 "Show history":"Verlauf anzeigen","Estimated":"Geschätzt","Low resolution":"Grobe Schätzung","Current trip":"Aktuelle Fahrt","Finishing trip":"Fahrt wird abgeschlossen","Distance":"Strecke","Avg. use":"Ø Verbrauch","Avg. driving cost":"Ø Fahrtkosten","Duration":"Fahrzeit","Total cost":"Fahrtkosten gesamt","Cost not available":"Kosten nicht verfügbar","No trip recorded":"Noch keine Fahrt erfasst","Electric":"Elektro","Fuel":"Kraftstoff","Since last charge":"Seit letzter Ladung","Range at 100%":"Reichweite bei 100%","Last trip":"Letzte Fahrt","Predicted use":"Verbrauchsprognose",
 "Odometer":"Kilometerstand","Cabin":"Innen","Outside":"Außen","Updated":"Aktualisiert","Location":"Standort","Energy added":"Geladene Energie",
 "Remaining":"Restzeit","Finish":"Ladeende","Cost so far":"Bisherige Kosten","PV share":"PV-Anteil","Swipe for overview":"Zur Übersicht wischen",
 "Tap a control to open its Home Assistant dialog":"Antippen öffnet die HA-Steuerung","Range forecast":"Reichweitenprognose","Why this range?":"Warum diese Reichweite?",
 "Charging analytics":"Ladeanalyse","Charging history":"Ladehistorie","No charging event recorded yet.":"Noch kein Ladevorgang erfasst.",
 "Estimated cost":"Geschätzte Kosten","Cost used for allocation":"Für Zuordnung verwendete Kosten","EVCC reported cost":"EVCC gemeldete Kosten","Observed grid energy":"Beobachtete Ladeenergie",
 "Battery gain":"Akku-Energiezuwachs","Estimated grid energy":"Geschätzte Ladeenergie","Confirm control":"Steuerung bestätigen",
 "Open control":"Steuerung öffnen","Cancel":"Abbrechen","Unavailable":"Nicht verfügbar","Set up EV Analytics for at least one vehicle.":"Richte EV Analytics für mindestens ein Fahrzeug ein.",
 "Estimated consumption":"Verbrauch geschätzt","Estimated from earlier trips":"Aus früheren Fahrten geschätzt","Raw SOC estimate":"SOC-Rohschätzung","Model estimate; raw cost":"Modellschätzung; Rohkosten","Provisional range from aggregated trips":"Vorläufige Reichweite aus zusammengefassten Fahrten",
 "Estimated driving cost":"Geschätzte Fahrtkosten","Estimated total":"Gesamt geschätzt","Manual trip price":"Eingetragener Fahrtpreis","Replacement tariff":"Hinterlegter Tarif","Partial battery mix":"Teilweise bekannter Akkumix","Low SOC resolution":"Grobe SOC-Schätzung","Previous driving average":"Ø vorherige Fahrten","Provisional estimate from two learning samples and the previous baseline":"Vorläufig: zwei Lernstichproben und bisheriger Ausgangswert",
 "Your driving history at similar temperatures":"Deine Fahrthistorie bei ähnlichen Temperaturen","Your driving history":"Deine Fahrthistorie","Consumption since the last recognised charge":"Verbrauch seit der letzten erkannten Ladung","Configured starting value (not learned yet)":"Konfigurierter Startwert (noch nicht gelernt)",
 "The selected control opens in Home Assistant. No command is sent by this card.":"Die verknüpfte HA-Steuerung wird geöffnet. Die Karte sendet keinen Fahrzeugbefehl.",
 "No controls configured.":"Keine Bedienelemente konfiguriert.","No location entity configured.":"Keine GPS-Entität konfiguriert.",
 "No valid reported position.":"Keine gültige Position verfügbar.","Could not load native map.":"HA-Karte konnte nicht geladen werden.",
 "Front defrost":"Frontscheibe","Central locking":"Verriegelung","Climate":"Klima","Driver seat":"Fahrersitz","Passenger seat":"Beifahrersitz","Heating":"Heizung","Ventilation":"Belüftung","Off":"Aus","Driver seat heat":"Sitzheizung L","Passenger seat heat":"Sitzheizung R",
 "Driver seat ventilation":"Sitzlüftung L","Passenger seat ventilation":"Sitzlüftung R","Front left window":"Fenster VL","Front right window":"Fenster VR",
 "Rear left window":"Fenster HL","Rear right window":"Fenster HR","Rear left seat heat":"Sitzheizung HL","Rear right seat heat":"Sitzheizung HR",
 "Rear defrost":"Heckscheibe","Trunk":"Kofferraum","Lights":"Licht","Hood":"Motorhaube","View only":"Nur Anzeige",
 "Cost estimates are not billing records.":"Kostenschätzungen sind keine Abrechnungsdaten.","EVCC matched vehicle":"EVCC zugeordnetes Fahrzeug","Vehicle charging signal":"Fahrzeug-Ladesignal","Stationary SOC increase":"SOC-Anstieg im Stand","Manual correction":"Manuelle Korrektur","Previous integration reference":"Bisherige Ladereferenz"
};
const LABELS={idle:"Parked",waiting:"Connected · waiting",active:"Charging",pv:"Solar charging",done:"Charge complete",error:"Charging error",unknown:"Status unknown"};
const ICONS={idle:"mdi:car",waiting:"mdi:power-plug",active:"mdi:lightning-bolt",pv:"mdi:solar-power",done:"mdi:check-circle-outline",error:"mdi:alert-circle-outline",unknown:"mdi:help-circle-outline"};
const clamp=(v,l,h,d)=>N(v)===null?d:Math.max(l,Math.min(h,Number(v)));
const color=(v,d)=>Array.isArray(v)&&v.length===3&&v.every(n=>Number.isInteger(n)&&n>=0&&n<=255)?"rgb("+v.join(",")+")":typeof v==="string"&&/^#[0-9a-f]{6}$/i.test(v)?v:d;
const css=`
:host{display:block;min-width:0;color:var(--primary-text-color,#202124);--accent:var(--primary-color,#63afe8);--panel:var(--secondary-background-color,rgba(127,127,127,.09));--muted:var(--secondary-text-color,#8190a1);--line:var(--divider-color,rgba(127,127,127,.25))}
*{box-sizing:border-box}ha-card{overflow:hidden;background:var(--ha-card-background,var(--card-background-color,#fff));border-radius:var(--ha-card-border-radius,22px)}
.stack{display:grid;gap:12px;min-width:0}.section{padding:16px;display:grid;gap:10px}.section h3{margin:0;font-size:1.13rem;letter-spacing:-.025em;font-weight:690}
.cars{display:flex;justify-content:center;flex-wrap:wrap;gap:8px;padding:12px 14px 0}.cars:empty{display:none}.cars button{display:inline-flex;align-items:center;justify-content:center;gap:7px;border:1px solid var(--line);border-radius:999px;min-height:44px;max-width:100%;padding:8px 13px;background:var(--panel);font-weight:620;line-height:1.2}.cars button span{min-width:0;overflow-wrap:anywhere}.cars button ha-icon{--mdc-icon-size:20px;flex:none;color:var(--muted)}.cars button[aria-pressed=true]{border-color:var(--accent)}.cars button[aria-pressed=true] ha-icon{color:var(--accent)}
button,input{font:inherit;color:inherit}button{border:0;background:transparent;cursor:pointer;min-height:44px;padding:8px;min-width:0}button:focus-visible,input:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.studio-nav{display:flex;flex-wrap:wrap;justify-content:center;gap:6px;padding:8px 10px 12px;border-bottom:1px solid var(--line)}.studio-nav button{display:inline-flex;align-items:center;justify-content:center;gap:6px;padding:7px clamp(8px,2.4cqw,14px);border:1px solid var(--line);border-radius:999px;background:var(--panel);font-weight:620;font-size:clamp(.72rem,3cqw,.9rem);line-height:1.15}.studio-nav button ha-icon{--mdc-icon-size:clamp(16px,4.7cqw,22px);flex:none}.studio-nav button[data-section=auto] ha-icon{color:var(--accent)}.studio-nav button[data-section=insights] ha-icon{color:var(--studio-insights-color,#a98cde)}.studio-nav button[data-section=charging] ha-icon{color:var(--active)}.studio-nav button[aria-pressed=true]{border-color:var(--accent);background:color-mix(in srgb,var(--accent) 10%,var(--panel))}
.viewport{overflow:hidden}.track{display:grid;grid-template-columns:100% 100%;width:100%;transition:transform .28s cubic-bezier(.22,.7,.2,1);touch-action:pan-y pinch-zoom;user-select:none;-webkit-user-select:none}.track[data-page="1"]{transform:translateX(-100%)}.page{display:flex;min-width:0;min-height:480px;flex-direction:column;gap:clamp(8px,2.7cqw,14px);padding:clamp(10px,4cqw,22px) clamp(10px,4cqw,22px) 12px}
.head{display:flex;align-items:flex-start;justify-content:space-between;gap:8px;min-height:48px}.head h2{margin:1px 0 0;font-size:1.48rem;line-height:1.16;font-weight:730;letter-spacing:-.035em;overflow-wrap:anywhere}.meta{font-size:.72rem;color:var(--muted);font-weight:550;letter-spacing:.045em}.badge{display:flex;align-items:center;gap:5px;border:1px solid transparent;border-radius:20px;padding:6px 0;max-width:45%;font-size:.72rem;color:var(--stateColor,var(--muted));font-weight:650;line-height:1.15}.badge ha-icon{--mdc-icon-size:16px;flex:none}
[data-state=idle]{--barColor:var(--rest);--stateColor:var(--muted)}[data-state=waiting]{--barColor:#56a5ea;--stateColor:#56a5ea}[data-state=active]{--barColor:var(--active);--stateColor:var(--active)}[data-state=pv]{--barColor:var(--pv);--stateColor:var(--pv)}[data-state=done]{--barColor:#46b977;--stateColor:#46b977}[data-state=error]{--barColor:#dc6168;--stateColor:#dc6168}[data-state=unknown]{--barColor:#8998a9;--stateColor:var(--muted)}
.statusline{display:flex;justify-content:space-around;gap:5px}.statusbit{display:grid;justify-items:center;gap:3px;min-width:0;text-align:center;color:var(--muted);font-size:.72rem;line-height:1.2}.statusbit ha-icon{color:var(--muted);--mdc-icon-size:19px}.statusbit b{font-weight:550;color:var(--primary-text-color);overflow-wrap:anywhere}
.hero{height:clamp(145px,49cqw,345px);min-height:145px;position:relative;display:grid;place-items:center;overflow:hidden;border-radius:0;background:transparent}.hero img{width:100%;height:100%;position:absolute;inset:0;object-fit:contain;transform:translateY(var(--image-offset)) scale(var(--image-scale));filter:none;-webkit-user-drag:none;pointer-events:none}
.battery-summary{display:grid;gap:4px}.battery-history{display:block;width:100%;padding:0;min-height:44px;text-align:start;border-radius:40px}.battery-history>.battery-track{width:100%}.battery-history:focus-visible{outline-offset:2px}.battery-range.history-value{padding:0;min-height:44px;text-align:start;border-radius:8px}.statusbit.history-value{padding:4px 5px;min-height:44px;border-radius:10px;font:inherit;font-size:.72rem;color:var(--muted);line-height:1.2}.statusbit.history-value:hover,.battery-range.history-value:hover,.battery-history.history-value:hover{background:color-mix(in srgb,var(--accent) 10%,transparent)}.battery-row{display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:center;gap:clamp(6px,2cqw,14px);min-width:0;font-variant-numeric:tabular-nums}.battery-percent{position:relative;z-index:1;margin-inline-start:5px;padding:2px 6px;border-radius:20px;background:#000a;color:#fff;white-space:nowrap;font-size:clamp(.74rem,3cqw,1rem);line-height:1.15;font-weight:700}.battery-range{display:flex;align-items:center;gap:4px;white-space:nowrap;font-size:clamp(.8rem,3.3cqw,1.08rem);font-weight:620}.battery-range ha-icon{--mdc-icon-size:clamp(15px,4cqw,21px);flex:none;color:var(--muted)}
.hybrid-ranges{display:grid;gap:7px}.hybrid-ranges .battery-row{grid-template-columns:minmax(0,1fr) clamp(79px,25cqw,105px)}.fuel-track{--barColor:#e8a34c}.hybrid-label{font-size:.72rem;color:var(--muted);display:flex;align-items:center;gap:5px}.hybrid-label ha-icon{--mdc-icon-size:16px}.trip-head{margin:0 0 2px;font-size:.86rem;color:var(--muted);font-weight:650}.trip-kpis{--stat-accent:var(--accent);--stat-muted:var(--muted);--stat-line:var(--line);--stat-tint:color-mix(in srgb,var(--accent) 9%,transparent);margin:0}.trip-kpis[data-hybrid=true]{grid-template-columns:repeat(2,minmax(0,1fr))}.trip-kpis .sd-kpi strong{white-space:normal}.trip-kpis .sd-caption{overflow-wrap:anywhere}.trip-kpis button.sd-kpi{text-align:start;display:flex;flex-direction:column;justify-content:flex-start;align-items:stretch;width:100%;font-weight:inherit;line-height:inherit}.trip-kpis button.sd-kpi:hover,.telemetry button:hover{background:color-mix(in srgb,var(--accent) 10%,transparent)}.trip-kpis button.sd-kpi:focus-visible{outline-offset:-3px}.telemetry button{display:inline-flex;align-items:center;gap:4px;padding:3px 4px;min-height:32px;text-align:start;font-size:inherit;color:inherit;border-radius:6px;overflow-wrap:anywhere}.control-only .controls-pane{min-height:0}.control-only .stage{min-height:0}.stats-car-picker:not(:has(.cars button)){display:none}.stats-car-picker .cars{padding-bottom:10px}
.label{color:var(--muted);font-size:.76rem;line-height:1.35}.bar-title{display:flex;justify-content:space-between;align-items:center;min-height:16px;gap:8px;color:var(--muted);font-size:.72rem}.charging-label{display:flex;align-items:center;gap:4px;color:var(--stateColor);font-weight:650}.charging-label ha-icon{--mdc-icon-size:16px}
.battery-track{min-width:0;height:clamp(24px,6cqw,32px);display:flex;align-items:center;position:relative;isolation:isolate;border-radius:40px;background:var(--panel);box-shadow:inset 0 0 0 1px var(--line)}.battery-fill{position:absolute;inset:0 auto 0 0;width:var(--soc,0%);border-radius:30px;background:var(--barColor);transition:width .7s ease,background .25s;overflow:hidden}.target{position:absolute;left:clamp(1px,var(--limit,80%),calc(100% - 1px));top:-3px;bottom:-3px;width:2px;transform:translateX(-50%);background:var(--primary-text-color);border-radius:2px;box-shadow:0 0 0 1px var(--ha-card-background,var(--card-background-color));transition:left .35s}.shimmer{display:none;position:absolute;inset:0;background:linear-gradient(90deg,transparent 12%,#ffffff66 48%,transparent 84%);transform:translateX(-100%);pointer-events:none}
.central[data-state="active"] .shimmer,.central[data-state="pv"] .shimmer{display:block;will-change:transform;animation:studio-charge var(--speed,1.7s) linear infinite}.central[data-state="active"] .battery-fill,.central[data-state="pv"] .battery-fill{box-shadow:0 0 11px color-mix(in srgb,var(--barColor) 45%,transparent)}@keyframes studio-charge{from{transform:translateX(-100%)}to{transform:translateX(100%)}}
.slot{display:grid;grid-template-columns:1fr;min-height:146px;border-top:1px solid var(--line);padding-top:10px}.slot>div{grid-area:1/1;align-content:start;display:grid;gap:8px;transition:opacity .2s}.charge-info{opacity:0;visibility:hidden;pointer-events:none}.idle-info{opacity:1;visibility:visible}.central[data-state="active"] .charge-info,.central[data-state="pv"] .charge-info{visibility:visible;opacity:1;pointer-events:auto}.central[data-state="active"] .idle-info,.central[data-state="pv"] .idle-info{visibility:hidden;opacity:0;pointer-events:none}.central[data-hide-charge="true"] .charge-info{visibility:hidden;opacity:0;pointer-events:none}.central[data-hide-charge="true"] .idle-info{visibility:visible;opacity:1;pointer-events:auto}
.info-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:7px}.charge-info .info-grid{grid-template-columns:repeat(3,minmax(0,1fr));gap:5px}.tile{background:var(--panel);border-radius:11px;font-size:.83rem;padding:9px;min-width:0;display:grid;gap:3px}.tile b{font-size:1rem;font-weight:680;line-height:1.2;font-variant-numeric:tabular-nums;overflow-wrap:anywhere}.tile span{color:var(--muted);font-size:.72rem}.idle-info .tile{background:transparent;border-radius:0;padding:6px 4px;border-bottom:1px solid var(--line)}.charge-info .tile{padding:7px 6px;min-height:50px}.charge-info .tile b{font-size:.88rem}.charge-head{display:flex;align-items:center;justify-content:space-between;gap:6px}.charge-head b{font-size:1.35rem;font-weight:720;letter-spacing:-.035em;color:var(--stateColor)}.mode{color:var(--stateColor);background:var(--panel);padding:5px 8px;border-radius:10px;font-size:.74rem;overflow-wrap:anywhere}
.telemetry,.foot{display:flex;flex-wrap:wrap;justify-content:space-between;gap:6px;color:var(--muted);font-size:.72rem}.telemetry{border-top:1px solid var(--line);padding-top:8px;margin-top:auto}.foot div,.telemetry div{display:flex;align-items:center;gap:4px;min-width:0;overflow-wrap:anywhere}.foot ha-icon,.telemetry ha-icon{--mdc-icon-size:14px;flex:none}.pager{height:44px;display:flex;align-items:center;justify-content:center;gap:5px}.pager button{width:44px;min-height:44px;display:grid;place-items:center;border-radius:12px}.pager button span{width:8px;height:8px;border-radius:12px;background:var(--line);transition:width .2s,background .2s}.pager button[aria-current=true] span{width:22px;background:var(--accent)}
.stage{flex:0 0 auto;min-height:0;display:grid;place-items:center;min-width:0;width:100%;padding:calc(10px + max(0px,var(--top-offset,0px))) clamp(24px,6cqw,38px) calc(10px + max(0px,calc(-1 * var(--top-offset,0px))));--frame-height:clamp(340px,120cqw,570px)}.stage>.image-bound{max-width:100%}
.marker{position:absolute;left:var(--x);top:var(--y);transform:translate(-50%,-50%);min-width:44px;min-height:44px;max-width:min(48%,84px);border-radius:14px;background:#1a222be8;color:#f1f5fb;border:1px solid #ffffff44;box-shadow:0 2px 6px #0004;display:grid;justify-items:center;align-content:center;gap:2px;padding:4px 6px;font-size:.68rem;line-height:1.1;overflow-wrap:anywhere;text-align:center}.marker ha-icon{--mdc-icon-size:19px}.marker span{max-width:100%;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.marker[data-compact="true"]{width:44px;height:44px;padding:4px}.marker.on{background:#21647de8;color:#b8efff;box-shadow:0 0 0 2px #52b7dc55}.marker.heat.on{background:#8c4d2de8;color:#ffe0b9}.marker.security.on{background:#185843e8;color:#c1ffe4}.marker.unavailable{opacity:.65}.marker[disabled]{cursor:default}
.control-foot{display:flex;align-items:center;justify-content:center;gap:5px;text-align:center;color:var(--muted);font-size:.73rem}.control-foot ha-icon{--mdc-icon-size:15px}.hint{font-size:.8rem;color:var(--muted);line-height:1.4;margin:0}
details{border-top:1px solid var(--line);padding-top:9px}summary{cursor:pointer;font-size:.88rem;font-weight:650;line-height:1.4}details p{margin:7px 0 0}.journal{display:grid;gap:8px}.journal>div{background:var(--panel);border-radius:13px;padding:10px;display:grid;gap:5px}.price-editor{display:grid;grid-template-columns:1fr auto;align-items:center;gap:5px}.price-editor .hint{grid-column:1/-1}.price-editor input,.price-editor button{min-width:0;padding:8px;border:1px solid var(--line);border-radius:8px;background:var(--ha-card-background,var(--card-background-color,#fff))}.price-editor button{color:var(--accent)}
.confirm-overlay{position:fixed;inset:0;background:#0008;z-index:10000;display:grid;place-items:center;padding:20px}.confirm-box{background:var(--ha-card-background,var(--card-background-color,#fff));color:var(--primary-text-color);box-shadow:0 15px 50px #0005;border-radius:20px;padding:20px;width:min(100%,360px);display:grid;gap:12px}.confirm-box h3{margin:0}.seat-choice{display:flex;align-items:center;gap:12px;padding:12px;border-radius:12px;background:var(--panel);text-align:left}.seat-choice span{flex:1}.seat-choice b{font-size:.85rem}.seat-choice:disabled{opacity:.55}.seat-choice ha-icon{--mdc-icon-size:24px}.confirm-actions{display:flex;justify-content:flex-end;gap:8px}.confirm-actions button{background:var(--panel);border-radius:10px}.confirm-actions .go{color:var(--accent);font-weight:700}
.studio-location{border-top:1px solid var(--line);margin:0 clamp(10px,4cqw,22px);padding:14px 0 16px;min-width:0}[hidden]{display:none!important}.info-grid:empty,.statusline:empty,.telemetry:empty,.foot:empty{display:none}ha-card{container-type:inline-size;container-name:ev-studio}
/* Size by the card container rather than the whole dashboard or screen. */
@container ev-studio (max-width:359px){
 .page{padding:12px 10px 10px;gap:8px;min-height:440px}.head h2{font-size:1.28rem}.head{min-height:38px}.badge{padding:5px;font-size:.68rem}
 .label{font-size:.72rem}.hero{height:clamp(145px,52cqw,185px)}
 .stage{padding-inline:24px;--frame-height:clamp(300px,120cqw,430px)}.marker{padding:3px 4px;font-size:.61rem;border-radius:11px}
 .charge-info .info-grid{grid-template-columns:repeat(2,minmax(0,1fr))}.charge-info .tile{padding:6px 4px}.charge-info .tile b{font-size:.83rem}.slot{min-height:146px}
 .cars{gap:5px;padding:10px 8px 0}.cars button{padding:7px 10px;font-size:.82rem}.statusline{gap:3px;flex-wrap:wrap}.statusbit{min-width:58px}.telemetry,.foot{gap:4px}
}
@container ev-studio (min-width:500px){
 .page{min-height:550px}.hero{height:clamp(240px,45cqw,345px)}.stage{--frame-height:clamp(460px,114cqw,570px)}.marker{font-size:.72rem;padding:5px 8px}
 .charge-info .tile{padding:9px 10px}.head h2{font-size:1.65rem}
}
@container ev-studio (min-width:740px){
 .page{min-height:620px}.stage{--frame-height:570px}.hero{height:345px}.statusline{justify-content:space-evenly}
}
@media(prefers-reduced-motion:reduce){.track,.battery-fill,.target,.slot>div,.pager button span{transition:none!important}.central .shimmer{animation:none!important;display:none!important}}
`;

export function createStudioCard(d,mode="dashboard"){
 const {elem,icon,action,numberOf,read,formatUltra,ultraVehicles,validateUltra,fallbackCar,LocationMapView,LOCATION_CSS,priceEditor,chargeSource,dateText,readTripHistory,compareTemperatures,RANGE_BASIS,ULTRA_FIELDS,bindSwipe}=d;
 const mk=(tag,cls,text)=>elem(tag,text,cls);
 const text=(node,value)=>{const s=String(value??"—");if(node.textContent!==s)node.textContent=s;};
 const flag=(node,n,v)=>node.setAttribute(n,String(v));
 const format=(h,n,unit="",digits=1)=>n===null||n===undefined||!Number.isFinite(n)?"—":new Intl.NumberFormat(h?.locale?.language||h?.language||"en",{maximumFractionDigits:digits}).format(n)+(unit?" "+unit:"");
 const fmtTime=(h,ms)=>{
   if(ms===null)return "—";
   const options={hour:"2-digit",minute:"2-digit",timeZone:h?.config?.time_zone};
   try{return new Intl.DateTimeFormat(h?.locale?.language||h?.language||"en",options).format(ms);}
   catch{return new Intl.DateTimeFormat("en",{hour:"2-digit",minute:"2-digit"}).format(ms);}
 };
 const timeDuration=seconds=>{if(seconds===null)return "—";const mins=Math.round(seconds/60);return Math.floor(mins/60)+" h "+String(mins%60).padStart(2,"0")+" m";};
 const markerActive=(s,id)=>{
   if(!available(s))return false;
   if(id==="lock")return s.state==="locked"||s.attributes?.device_class==="lock"&&s.state==="off";
   if(["on","open","opening","heat","cool","heat_cool","fan_only","auto","low","medium","high","unlocked"].includes(s.state))return true;
   return ["number","select"].includes(String(s.entity_id??"").split(".")[0])&&N(s.state)>0;
 };
 return class StudioCard extends HTMLElement{
  constructor(){
    super();this.pageIndex=0;this.section="auto";this.mapPeriods=new Map();
    const root=this.attachShadow({mode:"open"});this.stack=mk("div","stack");this.central=mk("ha-card","central");
    this.cars=mk("div","cars");this.cars.setAttribute("role","group");this.viewport=mk("div","viewport");this.track=mk("div","track");this.track.setAttribute("data-page","0");
    this.overview=mk("section","page");this.controls=mk("section","page controls-pane");
    this.track.append(this.overview,this.controls);this.viewport.append(this.track);
    this.pager=mk("nav","pager");this.dots=[0,1].map((i)=>{const b=action(i?"Controls":"Overview","",()=>this.go(i));b.append(mk("span"));return b;});this.pager.append(...this.dots);
    this.extras=mk("div","stack");
    if(mode==="controls"){
      this.central.setAttribute("class","central control-only");this.central.append(this.cars,this.controls);this.stack.append(this.central);
    }else if(mode==="statistics"){
      this.central.setAttribute("class","central stats-car-picker");this.central.append(this.cars);this.stack.append(this.central,this.extras);
    }else{
      this.sections=mk("nav","studio-nav");this.sections.hidden=true;
      this.sectionOptions=[["auto","Car","mdi:car"],["insights","Insights","mdi:chart-line"],["charging","Charge history","mdi:ev-station"]];
      this.sectionButtons=this.sectionOptions.map(([key,label,ico])=>{
        const textLabel=mk("span"),b=action(label,"",()=>this.showSection(key));
        b.setAttribute("data-section",key);b.append(icon(ico),textLabel);return {key,label,b,textLabel};
      });
      this.sections.append(...this.sectionButtons.map(x=>x.b));
      this.mapArea=mk("div","studio-location");this.mapArea.hidden=true;this.central.append(this.cars,this.sections,this.viewport,this.pager,this.mapArea);this.stack.append(this.central,this.extras);
    }
    this.overlay=mk("div","confirm-overlay");this.overlay.hidden=true;
    root.append(mk("style",undefined,css+FRAME_CSS+DETAIL_CSS+LOCATION_CSS),this.stack,this.overlay);
    if(mode==="dashboard")bindSwipe(this.track,{
      onDrag:dx=>{
        if(this.controlsHidden)return;
        const w=this.track.clientWidth||1,shift=this.pageIndex?Math.max(0,Math.min(w,dx)):Math.min(0,Math.max(-w,dx));
        this.track.setAttribute("class","track dragging");this.track.style.transition="none";
        this.track.style.transform="translateX(calc("+(-this.pageIndex*100)+"% + "+shift+"px))";
      },
      onSwipe:step=>this.go(this.pageIndex+step),
      onReset:()=>this.go(this.pageIndex),
    });
    this.pager.addEventListener("keydown",e=>{if(e.key==="ArrowLeft"||e.key==="ArrowRight"){e.preventDefault();this.go(e.key==="ArrowLeft"?0:1);this.dots[this.pageIndex].focus?.();}});
  }
  t(s){return String(this._hass?.locale?.language||this._hass?.language||"en").startsWith("de")?DE[s]??s:s;}
  static getStubConfig(){return {};}
  static getConfigElement(){
    const tag="ev-analytics-marker-editor";
    if(!window.customElements.get(tag))window.customElements.define(tag,createMarkerEditor({elem,icon,ultraVehicles,validateUltra,defaults:MARKERS,form:()=>this.getConfigForm()}));
    return document.createElement(tag);
  }
  static getConfigForm(){
    const schema=[{name:"vehicle",selector:{entity:{filter:[{domain:["sensor"]}]}}},{name:"name",selector:{text:{}}},
      {name:"image_upload",selector:{media:{accept:["image/*"],image_upload:true}}},{name:"interior_image_upload",selector:{media:{accept:["image/*"],image_upload:true}}},
      {name:"image",selector:{text:{}}},{name:"interior_image",selector:{text:{}}}];
    const numbers={image_scale:[.6,1.3,.05],image_offset:[-50,50,1],interior_scale:[.7,1.15,.05],interior_offset:[-35,35,1],animation_speed:[.7,4,.1]};
    for(const [name,[min,max,step]] of Object.entries(numbers))schema.push({name,selector:{number:{min,max,step,mode:"slider"}}});
    schema.push({name:"map_history_hours",selector:{number:{min:0,max:168,step:1,mode:"box",unit_of_measurement:"h"}}});
    for(const name of ["normal_color","active_color","pv_color","accent_color"])schema.push({name,selector:{rgb_color:{}}});
    for(const name of ["hide_temperatures","hide_location","hide_odometer","hide_analytics","hide_controls","hide_charging_info","hide_range_explanation","hide_overview_lock","keep_topview_background"])schema.push({name,selector:{boolean:{}}});
    for(const [name] of Object.entries(ULTRA_FIELDS))if(name!=="vehicle")schema.push({name,selector:{entity:{filter:[{domain:name==="location"?["device_tracker","sensor","person"]:name==="windows_control"?["cover"]:["windows_open_all","windows_close_all"].includes(name)?["button"]:["sensor","binary_sensor","input_boolean","lock","cover","switch","number","input_number","climate","select","input_select","device_tracker","light","button"]}]}}});
    for(const [id,,label] of MARKERS){
      for(const axis of ["x","y"])schema.push({name:"marker_"+id+"_"+axis,selector:{number:{min:5,max:95,step:0.1,mode:"slider"}}});
      schema.push({name:"hide_marker_"+id,selector:{boolean:{}}});
    }
    for(let i=1;i<=3;i++){
      schema.push({name:"extra_"+i+"_entity",selector:{entity:{filter:[{domain:["sensor","binary_sensor","switch","lock","cover","button","climate","select","number","light","input_boolean","input_number","input_select"]}]}}},
        {name:"extra_"+i+"_control",selector:{entity:{filter:[{domain:["switch","lock","cover","button","climate","select","number","light","input_boolean","input_number","input_select"]}]}}},
        {name:"extra_"+i+"_label",selector:{text:{}}},{name:"extra_"+i+"_icon",selector:{icon:{}}},
        {name:"extra_"+i+"_x",selector:{number:{min:5,max:95,step:0.1,mode:"slider"}}},
        {name:"extra_"+i+"_y",selector:{number:{min:5,max:95,step:0.1,mode:"slider"}}});
    }
    const labels={vehicle:"Pin one EV Analytics vehicle (optional)",name:"Vehicle display name",image_upload:"Upload exterior image",interior_image_upload:"Upload top-view image",image:"Existing exterior /local/ path",interior_image:"Existing top-view /local/ path",image_scale:"Exterior image scale",image_offset:"Exterior vertical offset (px)",interior_scale:"Top-view image scale",interior_offset:"Top-view vertical offset (px)",animation_speed:"Charging animation duration (seconds)",normal_color:"Normal battery color",active_color:"Active charging color",pv_color:"Solar charging color",accent_color:"Accent color",hide_analytics:"Hide integrated analytics card",hide_controls:"Hide controls page (use the separate controls card)",hide_temperatures:"Hide temperatures",hide_location:"Hide location",map_history_hours:"Default location history (hours; 0 = current only, default 8)",hide_odometer:"Hide odometer",hide_charging_info:"Hide expanded charging information",hide_range_explanation:"Hide range explanation",hide_overview_lock:"Hide locking status on overview (keep top-view lock control)",keep_topview_background:"Keep original top-view background (disable automatic light-background removal)",...ULTRA_FIELDS};
    for(const [id,,label] of MARKERS){labels["marker_"+id+"_x"]=label+" horizontal position (%)";labels["marker_"+id+"_y"]=label+" vertical position (%)";labels["hide_marker_"+id]="Hide "+label;}
    for(let i=1;i<=3;i++)for(const [field,label] of [["entity","status or control entity"],["control","separate control (optional)"],["label","label"],["icon","icon"],["x","horizontal position (%)"],["y","vertical position (%)"]])labels["extra_"+i+"_"+field]="Custom control "+i+" "+label;
    const visible=mode==="statistics"?schema.filter(x=>["vehicle","hide_range_explanation"].includes(x.name)):schema;
    return {schema:visible,computeLabel:({name})=>labels[name]??name};
  }
  getCardSize(){return mode==="statistics"?12:mode==="controls"?9:this.config?.hide_analytics?10:22;}
  setConfig(config){
    this.config=validateUltra(config);this.mapPeriods.clear();this.buildKey=null;this.update();
  }
  set hass(v){this._hass=v;this.update();}
  showSection(section,openRecord,focus=false){
    if(mode!=="dashboard")return;
    if(!this.details||!this.sectionOptions.some(([key])=>key===section))section="auto";
    if(this.section!==section)this.closeSeat();
    this.section=section;
    const auto=section==="auto";
    this.sections.hidden=!this.details;this.sections.setAttribute("aria-label",this.t("Vehicle sections"));
    for(const {key,label,b,textLabel} of this.sectionButtons){
      text(textLabel,this.t(label));b.setAttribute("aria-label",this.t(label));flag(b,"aria-pressed",key===section);
      if(focus&&key===section)b.focus?.();
    }
    this.viewport.hidden=!auto;this.pager.hidden=!auto||this.controlsHidden;
    if(this.details){
      this.details.card.hidden=auto;
      if(!auto)this.details.setScope(section,openRecord);
    }
    if(this.mapArea){this.mapArea.hidden=!auto||!this.locationView;this.locationView?.setVisible(auto);}
    this.extras.hidden=auto;
  }
  go(page){
    if(mode==="controls"){this.pageIndex=1;this.controls.inert=false;flag(this.controls,"aria-hidden",false);return;}
    if(mode==="statistics")return;
    if(this.controlsHidden)page=0;
    if(this.pageIndex!==Math.max(0,Math.min(1,page)))this.closeSeat();
    this.pageIndex=Math.max(0,Math.min(1,page));this.track.setAttribute("class","track");this.track.setAttribute("data-page",String(this.pageIndex));
    if(this.track.style){this.track.style.transform="";this.track.style.transition="";}
    flag(this.overview,"aria-hidden",this.pageIndex!==0);flag(this.controls,"aria-hidden",this.pageIndex!==1);
    // Inert prevents tabbing into off-screen controls, but preserves equal-height layout.
    this.overview.inert=this.pageIndex!==0;this.controls.inert=this.pageIndex!==1||this.controlsHidden;
    this.dots.forEach((b,i)=>{flag(b,"aria-current",i===this.pageIndex);b.setAttribute("aria-label",this.t(i?"Controls":"Overview"));});
  }
  closeSeat(){if(!this.seatMenu)return;this.seatMenu=null;this.overlay.hidden=true;this.overlay.replaceChildren();this.confirmReturn?.focus?.();}
  refreshSeat(){
    if(!this.seatMenu)return;
    for(const {control,button,value} of this.seatMenu.rows){
      button.disabled=!controlAvailable(state(this._hass,control.entity),control.entity);
      value.hidden=!!control.hideValue;text(value,control.hideValue?"":formatUltra(this._hass,control.display)??"—");
    }
  }
  chooseSeat(marker){
    this.closeSeat();
    const box=mk("div","confirm-box");box.setAttribute("role","dialog");box.setAttribute("aria-modal","true");box.setAttribute("aria-label",this.t(marker.label));
    const rows=(marker.seatControls??marker.windowControls).map((control,i)=>{
      const label=marker.windowControls?control.label:i?"Ventilation":"Heating";
      const button=action(this.t(label),"seat-choice",()=>{const entity=control.entity;this.closeSeat();this.moreInfo(entity);});
      const value=mk("b");button.append(icon(control.icon),mk("span",undefined,this.t(label)),value);
      return {control,button,value};
    });
    const cancel=action(this.t("Cancel"),"",()=>this.closeSeat());cancel.textContent=this.t("Cancel");
    box.append(mk("h3",undefined,this.t(marker.label)),...rows.map(r=>r.button),cancel);
    box.addEventListener("keydown",e=>{
      if(e.key==="Escape"){e.preventDefault();this.closeSeat();}
      if(e.key==="Tab"){const list=[...rows.map(r=>r.button).filter(b=>!b.disabled),cancel],i=list.indexOf(this.shadowRoot.activeElement);e.preventDefault();list[(i+(e.shiftKey?-1:1)+list.length)%list.length]?.focus?.();}
    });
    this.seatMenu={rows};this.overlay.replaceChildren(box);this.overlay.hidden=false;this.refreshSeat();(rows.find(r=>!r.button.disabled)?.button??cancel).focus?.();
  }
  moreInfo(entity){if(entity&&controlAvailable(state(this._hass,entity),entity))this.dispatchEvent(new CustomEvent("hass-more-info",{detail:{entityId:entity},bubbles:true,composed:true}));}
  historyButton(label,cls,entity){
    if(!entity||!state(this._hass,entity))return mk("div",cls);
    const button=action(this.t("Show history")+": "+this.t(label),cls,()=>{
      if(state(this._hass,entity))this.dispatchEvent(new CustomEvent("hass-more-info",{detail:{entityId:entity},bubbles:true,composed:true}));
    });
    button.title=this.t("Show history")+": "+this.t(label);
    return button;
  }
  confirm(entity,label,secure){
    if(!controlAvailable(state(this._hass,entity),entity))return;
    if(!secure){this.moreInfo(entity);return;}
    const close=()=>{this.overlay.hidden=true;this.overlay.replaceChildren();this.confirmReturn?.focus?.();};
    const box=mk("div","confirm-box");box.setAttribute("role","dialog");box.setAttribute("aria-modal","true");box.setAttribute("aria-label",this.t("Confirm control"));
    const buttons=mk("div","confirm-actions"),cancel=action(this.t("Cancel"),"",close),ok=action(this.t("Open control"),"go",()=>{close();this.moreInfo(entity);});
    cancel.textContent=this.t("Cancel");ok.textContent=this.t("Open control");buttons.append(cancel,ok);
    box.append(mk("h3",undefined,this.t(label)),mk("p","hint",this.t("The selected control opens in Home Assistant. No command is sent by this card.")),buttons);
    box.addEventListener("keydown",e=>{if(e.key==="Escape"){e.preventDefault();close();}if(e.key==="Tab"){e.preventDefault();if(this.shadowRoot.activeElement===cancel)ok.focus?.();else cancel.focus?.();}});
    this.overlay.replaceChildren(box);this.overlay.hidden=false;cancel.focus?.();
  }
  styles(group){
    const c=studioSettings(this.config,group);
    this.central.setAttribute("style",[
      "--accent:"+color(c.accent_color,"var(--primary-color,#63afe8)"),"--rest:"+color(c.normal_color,"#6ca9d8"),
      "--active:"+color(c.active_color,"#35cb82"),"--pv:"+color(c.pv_color,"#20d6c6"),
      "--speed:"+clamp(c.animation_speed,.7,4,1.7)+"s",
      "--image-scale:"+clamp(c.image_scale,.6,1.3,1),"--image-offset:"+clamp(c.image_offset,-50,50,0)+"px",
      "--top-scale:"+clamp(c.interior_scale,.7,1.15,1),"--top-offset:"+clamp(c.interior_offset,-35,35,0)+"px"].join(";"));
    return c;
  }
  tile(label,value){
    const box=mk("div","tile");box.append(mk("span",undefined,this.t(label)),mk("b",undefined,value));return box;
  }
  build(group,groups){
    const c=this.styles(group),ids=group.entities;
    const hybrid=["phev","hev"].includes(group.vehicleType);
    this.controlsHidden=mode==="dashboard"&&!!c.hide_controls;
    this.pager.hidden=this.controlsHidden;
    if(mode==="dashboard")this.controls.hidden=this.controlsHidden;
    this.cars.setAttribute("aria-label",this.t("Select vehicle"));
    this.cars.replaceChildren(...(groups.length>1?groups.map(g=>{const b=action(g.name,"",()=>{if(this.selected===g.id)return;this.selected=g.id;this.buildKey=null;this.closeSeat();this.overlay.hidden=true;this.overlay.replaceChildren();this.update();this.cars.children[groups.findIndex(v=>v.id===g.id)]?.focus?.();});b.append(icon("mdi:car"),mk("span",undefined,g.name));flag(b,"aria-pressed",g.id===group.id);return b;}):[]));
    const header=mk("div","head"),title=mk("div");title.append(mk("div","meta",this.t("My vehicle")),mk("h2",undefined,group.name));
    this.badge=mk("div","badge");header.append(title,this.badge);
    this.status=mk("div","statusline");this.hero=mk("div","hero");
    if(c.image){const img=mk("img");img.src=c.image;img.alt=group.name;img.draggable=false;img.addEventListener("error",()=>this.hero.replaceChildren(fallbackCar()));this.hero.append(img);}else this.hero.append(fallbackCar());
    const summary=mk("div","battery-summary"),row=mk("div","battery-row");
    const rangeLabel=hybrid?"Reported electric range":"Realistic range";
    const range=this.historyButton(rangeLabel,"battery-range history-value",hybrid?ids.electric_range:ids.range);
    this.rangeHistory=range;
    this.socHistory=this.historyButton("Battery level","battery-history history-value",ids.soc);
    const barLabel=mk("div","bar-title");this.barLabel=barLabel;this.barState=mk("div","charging-label");this.limitText=mk("span");barLabel.append(this.barState,this.limitText);
    this.bar=mk("div","battery-track");this.bar.setAttribute("role","progressbar");this.bar.setAttribute("aria-label",this.t("Battery level"));flag(this.bar,"aria-valuemin",0);flag(this.bar,"aria-valuemax",100);
    this.socText=mk("span","battery-percent");this.socText.setAttribute("aria-hidden","true");
    this.fill=mk("div","battery-fill");this.fill.append(mk("div","shimmer"));this.target=mk("div","target");this.bar.append(this.fill,this.target,this.socText);
    this.rangeText=mk("span");
    range.append(icon("mdi:map-marker-distance"),this.rangeText);this.socHistory.append(this.bar);row.append(this.socHistory,range);
    this.fuelBar=this.fuelPct=this.fuelRange=this.electricRange=this.fuelHistory=this.fuelRangeHistory=null;
    if(hybrid){
      this.electricRange=this.rangeText;
      this.bar.setAttribute("aria-label",this.t("Battery level"));
      const electricLabel=mk("div","hybrid-label");electricLabel.append(icon("mdi:lightning-bolt"),mk("span",undefined,this.t("Electric")));
      const fuelLabel=mk("div","hybrid-label");fuelLabel.append(icon("mdi:gas-station"),mk("span",undefined,this.t("Fuel")));
      const fuelRow=mk("div","battery-row"),fuelR=this.historyButton("Reported combustion range","battery-range history-value",ids.fuel_range);
      this.fuelRangeHistory=fuelR;this.fuelHistory=this.historyButton("Fuel level","battery-history history-value",ids.fuel_level);
      this.fuelRange=mk("span");fuelR.append(icon("mdi:map-marker-distance"),this.fuelRange);
      this.fuelBar=mk("div","battery-track fuel-track");this.fuelBar.setAttribute("role","progressbar");this.fuelBar.setAttribute("aria-label",this.t("Fuel level"));flag(this.fuelBar,"aria-valuemin",0);flag(this.fuelBar,"aria-valuemax",100);
      this.fuelPct=mk("span","battery-percent");this.fuelPct.setAttribute("aria-hidden","true");this.fuelBar.append(mk("div","battery-fill"),this.fuelPct);
      this.fuelHistory.append(this.fuelBar);fuelRow.append(this.fuelHistory,fuelR);summary.setAttribute("class","battery-summary hybrid-ranges");summary.append(electricLabel,barLabel,row,fuelLabel,fuelRow);
    }else summary.append(barLabel,row);
    this.idleInfo=mk("div","idle-info");this.chargeInfo=mk("div","charge-info");this.infoSlot=mk("div","slot");this.infoSlot.append(this.idleInfo,this.chargeInfo);this.central.setAttribute("data-hide-charge",String(!!c.hide_charging_info));
    this.telemetry=mk("div","telemetry");this.foot=mk("div","foot");
    this.overview.replaceChildren(header,this.hero,summary,this.status,this.infoSlot,this.telemetry,this.foot);
    const h=mk("div","head"),title2=mk("div");title2.append(mk("div","meta",group.name),mk("h2",undefined,this.t("Vehicle controls")));h.append(title2);
    this.stage=mk("div","stage");this.top=makeImageFrame(elem,c.interior_image,group.name+" interior",c.keep_topview_background===true);
    this.markerNodes=[];
    for(const m of markerLayout(c,MARKERS)){
      const button=action(this.t(m.label),"marker",()=>{this.confirmReturn=button;if(m.seatControls||m.windowControls)this.chooseSeat(m);else this.confirm(m.entity,m.label,m.secure);});
      button.setAttribute("style","--x:"+m.x+"%;--y:"+m.y+"%");
      if(["front_left","front_right","rear_left","rear_right"].includes(m.id))button.setAttribute("data-compact","true");
      const value=mk("span");button.append(icon(m.icon),value);this.top.append(button);
      this.markerNodes.push({...m,button,value});
    }
    this.stage.append(this.top);
    const foot=mk("div","control-foot");foot.append(icon(mode==="controls"?"mdi:gesture-tap":"mdi:gesture-swipe-horizontal"),mk("span",undefined,this.markerNodes.length?this.t("Tap a control to open its Home Assistant dialog"):this.t("No controls configured.")));
    this.controls.replaceChildren(h,this.stage,foot);
    this.go(this.pageIndex);this.modelKey=null;this.locationView?.dispose();this.locationView=null;this.mapArea?.replaceChildren();
    const detailState=mode==="dashboard"?this.details?.getNavigation():null;
    this.extras.replaceChildren();
    this.details=null;
    if(mode==="statistics"||mode==="dashboard"&&!c.hide_analytics){
      this.details=studioDetails(this,{mk,action,numberOf,readTripHistory,compareTemperatures,dateText,priceEditor,chargeSource,RANGE_BASIS},mode==="dashboard"?record=>this.showSection("charging",record,true):null);
      if(detailState)this.details.restoreNavigation(detailState);
      this.extras.append(this.details.card);
    }
    if(mode==="dashboard"&&!c.hide_location&&c.location){this.locationView=new LocationMapView(this.mapPeriods);this.mapArea.append(this.locationView.root);}
    if(mode==="dashboard")this.showSection(this.section);
  }
  update(){
    if(!this.config)return;
    const hass=this._hass,groups=ultraVehicles(hass,this.config),group=groups.find(g=>g.id===this.selected)??groups[0];
    if(!group){this.closeSeat();this.details=null;this.locationView?.dispose();this.locationView=null;this.mapArea?.replaceChildren();this.buildKey=null;this.cars.replaceChildren();this.controls.replaceChildren();this.extras.replaceChildren();if(mode==="dashboard")this.showSection("auto");const placeholder=mk("p","hint",this.t("Set up EV Analytics for at least one vehicle."));
      if(mode==="controls")this.controls.append(placeholder);else if(mode==="statistics"){const a=mk("ha-card","section");a.append(placeholder);this.extras.append(a);}else this.overview.replaceChildren(placeholder);
      return;}
    this.selected=group.id;
    const c=studioSettings(this.config,group),ids=group.entities;
    const lang=hass?.locale?.language||hass?.language||"en";
    const key=JSON.stringify([group.id,group.name,group.vehicleType,group.settings,group.evcc,ids,groups.map(g=>[g.id,g.name]),lang]);
    if(key!==this.buildKey){this.closeSeat();this.overlay.hidden=true;this.overlay.replaceChildren();this.buildKey=key;this.build(group,groups);}
    const soc=percent(state(hass,ids.soc)),charge=resolveChargeDisplay(hass,group.vehicleType==="hev"?{...group,evcc:{},settings:{...group.settings,charging:undefined,plug:undefined}}:group,soc);
    const rangeState=state(hass,ids.range),attrs=rangeState?.attributes??{};
    const rangeText=format(hass,available(rangeState)?N(rangeState.state):null,attrs.unit_of_measurement||"km",0);
    const values=Object.fromEntries([...new Set([...Object.values(ids),...Object.values(group.settings).filter(v=>typeof v==="string"),...(group.settings.markers??[]).flatMap(m=>[m.entity,m.control])].filter(Boolean))].map(id=>[id,formatUltra(hass,id)]));
    const stateModel=JSON.stringify([vehicleFreshness(hass,ids),soc,rangeText,charge,matching(hass,group.evcc),values,state(hass,ids.trip_history)?.attributes?.display_trip,state(hass,ids.trip_history)?.attributes?.trips,this.markerNodes.map(m=>[controlAvailable(state(hass,m.entity),m.entity),...(m.windowControls??[]).map(control=>controlAvailable(state(hass,control.entity),control.entity))]),attrs.full_range,attrs.soc_updated,attrs.odometer_updated,attrs.charge_reference_source,attrs.range_basis,attrs.outside_temperature_c,attrs.learned_ranges,attrs.comparable_temperature_samples]);
    if(stateModel!==this.modelKey){this.modelKey=stateModel;this.updateOverview(group,c,ids,values,attrs,soc,charge,rangeText);
      for(const m of this.markerNodes){
        if(m.windowControls){
          const disabled=m.windowControls.every(control=>!controlAvailable(state(hass,control.entity),control.entity)),status=state(hass,m.display);
          m.button.setAttribute("class","marker security"+(markerActive(status,m.id)?" on":"")+(disabled?" unavailable":""));m.button.disabled=disabled;
          m.value.hidden=!m.display;text(m.value,m.display?values[m.display]??"—":"");
          m.button.title=this.t(m.label)+(m.display?": "+(values[m.display]??"—"):"");
          continue;
        }
        if(m.seatControls){
          const [heat,vent]=m.seatControls,hs=state(hass,heat.entity),vs=state(hass,vent.entity);
          const isOn=(s,id)=>markerActive(s&&{...s,entity_id:id},id);
          const heating=isOn(hs,heat.entity),venting=isOn(vs,vent.entity),disabled=!available(hs)&&!available(vs);
          m.button.setAttribute("class","marker"+(heating?" heat":"")+(heating||venting?" on":"")+(disabled?" unavailable":""));m.button.disabled=disabled;
          m.button.title=this.t(m.label)+": "+this.t("Heating")+" "+(values[heat.display]??"—")+" · "+this.t("Ventilation")+" "+(values[vent.display]??"—");
          text(m.value,disabled?"—":heating&&venting?this.t("Heating")+" / "+this.t("Ventilation"):heating?this.t("Heating"):venting?this.t("Ventilation"):available(hs)&&available(vs)?this.t("Off"):"—");
          continue;
        }
        const a=state(hass,m.entity),b=state(hass,m.display),on=markerActive(m.id==="lock"&&available(b)?b:available(a)?a:b,m.id);
        m.button.setAttribute("class","marker "+m.type+(on?" on":"")+(!controlAvailable(a,m.entity)?" unavailable":""));m.button.disabled=!controlAvailable(a,m.entity);
        // HA momentary buttons expose the last-pressed timestamp, not a live
        // on/off state. Never show that timestamp over the vehicle picture.
        const momentary=m.display?.startsWith("button."),iconOnly=m.id==="headlights"||momentary||["front_left","front_right","rear_left","rear_right"].includes(m.id);
        m.value.hidden=iconOnly;text(m.value,iconOnly?"":values[m.display]??"—");
        m.button.title=this.t(m.label)+(momentary?"":": "+(values[m.display]??"—"));m.button.setAttribute("aria-label",m.button.title);
      }
    }
    this.refreshSeat();
    this.updateAnalytics(group,c,ids,values,attrs);
  }
  updateOverview(group,c,ids,v,attrs,soc,charge,rangeText){
    const h=this._hass,label=this.t(charge.ready&&["idle","unknown"].includes(charge.kind)?"Ready to drive":LABELS[charge.kind]);
    this.central.setAttribute("data-state",charge.kind);this.badge.replaceChildren(icon(ICONS[charge.kind]),mk("span",undefined,label));
    this.status.replaceChildren(...[["lock","Lock","mdi:lock-outline"],["doors","Doors","mdi:car-door"],["windows","Windows","mdi:car-door-lock"],["plug","Cable","mdi:power-plug"]].filter(([field])=>(field!=="lock"||!c.hide_overview_lock)&&(!!c[field]||field==="plug"&&group.evcc?.connected)).map(([field,name,ico])=>{
      // Open the configured status, never substitute a vehicle command or another car's shared wallbox.
      const id=c[field]||(field==="plug"&&matching(h,group.evcc)?group.evcc?.connected:null);
      const bit=this.historyButton(name,"statusbit history-value",id);
      const value=field==="plug"&&!c[field]?(charge.connected===true?this.t("Connected"):charge.connected===false?this.t("Disconnected"):"—"):v[c[field]]??"—";
      if(id&&state(h,id))bit.setAttribute("aria-label",this.t("Show history")+": "+this.t(name)+", "+value);
      bit.append(icon(ico),mk("span",undefined,this.t(name)),mk("b",undefined,value));return bit;
    }));
    const labelHistory=(button,name,value,id)=>{if(id&&state(h,id))button.setAttribute("aria-label",this.t("Show history")+": "+this.t(name)+", "+value);};
    text(this.socText,format(h,soc,"%",0));text(this.rangeText,rangeText);
    labelHistory(this.socHistory,"Battery level",format(h,soc,"%",0),ids.soc);
    labelHistory(this.rangeHistory,"Realistic range",rangeText,ids.range);
    if(this.electricRange){
      text(this.electricRange,format(h,numeric(state(h,ids.electric_range),{"km":1}),"km",0));
      text(this.fuelRange,format(h,numeric(state(h,ids.fuel_range),{"km":1}),"km",0));
      labelHistory(this.rangeHistory,"Reported electric range",this.electricRange.textContent,ids.electric_range);
      labelHistory(this.fuelRangeHistory,"Reported combustion range",this.fuelRange.textContent,ids.fuel_range);
      const fuel=numeric(state(h,ids.fuel_level),{"%":1,"":1});const fill=Math.min(100,fuel??0);text(this.fuelPct,format(h,fuel,"%",0));this.fuelBar.setAttribute("style","--soc:"+fill+"%");this.fuelBar.title=fuel===null?this.t("Unavailable"):this.t("Fuel level")+": "+format(h,fuel,"%",1);
      labelHistory(this.fuelHistory,"Fuel level",this.fuelPct.textContent,ids.fuel_level);
      if(fuel===null){this.fuelBar.removeAttribute("aria-valuenow");this.fuelBar.setAttribute("aria-valuetext",this.t("Unavailable"));}
      else {flag(this.fuelBar,"aria-valuenow",fill);this.fuelBar.setAttribute("aria-valuetext",format(h,fuel,"%",1));}
    }
    this.bar.setAttribute("style","--soc:"+(soc??0)+"%;--limit:"+(charge.fields.target??0)+"%");
    if(soc===null){this.bar.removeAttribute("aria-valuenow");this.bar.setAttribute("aria-valuetext",this.t("Unavailable"));}else{flag(this.bar,"aria-valuenow",soc);this.bar.removeAttribute("aria-valuetext");}
    this.target.hidden=charge.fields.target===null;text(this.limitText,charge.fields.target===null?"":this.t("Target")+" "+format(h,charge.fields.target,"%",0));
    this.barState.replaceChildren(...(charge.active?[icon(ICONS[charge.kind])]:[]));
    this.barLabel.hidden=!!this.electricRange&&!charge.active&&charge.fields.target===null;
    const hybrid=group.vehicleType==="phev"||group.vehicleType==="hev";
    const trip=overviewTrip(h,ids,hybrid,readTripHistory);
    const tripHead=mk("h3","trip-head",this.t(trip?.phase==="active"?"Current trip":trip?.phase==="finishing"?"Finishing trip":"Last trip"));
    const kpis=mk("div","sd-kpis trip-kpis");kpis.setAttribute("data-hybrid",String(hybrid));
    const history=(key,fallback)=>ids[key]??(trip?.phase==="complete"?ids[fallback]:null);
    const kpi=(title,n,unit,foot,digits=1,entity=null)=>{
      const box=this.historyButton(title,"sd-kpi",entity),value=mk("strong",undefined,format(h,n,"",digits));
      if(unit)value.append(mk("span","sd-unit"," "+unit));
      box.append(mk("span","sd-caption",this.t(title)),value);
      if(foot)box.append(mk("small",undefined,foot));return box;
    };
    kpis.append(kpi("Distance",trip?.km??null,"km",!hybrid&&trip?.min!=null?format(h,trip.min,"min",0):"",1,history("display_trip_distance","trip_distance")));
    if(hybrid)kpis.append(kpi("Duration",trip?.min??null,"min","",0,history("display_trip_duration","trip_duration")));
    else{
      const use=kpi(trip?.modelEstimate?"Estimated consumption":"Avg. use",trip?.consumption??null,"kWh/100 km",!trip?.modelEstimate&&trip?.lowResolution?this.t("Low resolution"):"",1,
        history("display_trip_consumption",trip?.modelEstimate?null:"trip_consumption"));
      kpis.append(use);
      const actual=trip?.rate!=null,rough=!actual&&trip?.estimatedRate!=null&&trip?.estimatedCurrency;
      const unit=actual?trip.currency:rough?trip.estimatedCurrency:h?.config?.currency??"";
      const rawRate=actual?trip.rate:rough?trip.estimatedRate:null;
      // Model display only: reuse the historical price per estimated energy,
      // never post a synthetic transaction to the battery cost ledger.
      const modelRate=trip?.modelEstimate&&trip.rawConsumption>0&&rawRate!=null?
        rawRate*trip.consumption/trip.rawConsumption:null;
      const modeledCost=modelRate!==null&&trip.km>0;
      const rate=modeledCost?modelRate:rawRate;
      kpis.append(kpi(rough||modeledCost?"Estimated driving cost":"Avg. driving cost",rate,unit?unit+"/100 km":"","",2,
        history("display_trip_cost_rate",actual&&!modeledCost?"ledger_last_trip_cost_per_100km":null)));
    }
    this.idleInfo.replaceChildren(tripHead,kpis);
    const f=charge.fields,configured=charge.configured,chargeHead=mk("div","charge-head");
    chargeHead.append(mk("b",undefined,configured.power?format(h,f.power,"kW",1):label),mk("div","mode",f.mode===null?label:modeText(f.mode,String(h?.language??"en"))));
    const grid=mk("div","info-grid");const rows=[
      ["energy","Energy added",format(h,f.energy,"kWh",2)],["remaining","Remaining",timeDuration(f.remaining)],["eta","Finish",(charge.etaDerived&&f.eta!==null?"≈ ":"")+fmtTime(h,f.eta)],
      ["target","Target",format(h,f.target,"%",0)],["cost","Cost so far",format(h,f.cost,charge.currency,2)],["pv","PV share",format(h,f.pv,"%",0)]];
    for(const [key,name,value] of rows)if(configured[key])grid.append(this.tile(name,value));
    this.chargeInfo.replaceChildren(chargeHead,grid);
    this.telemetry.replaceChildren(...[["Odometer",ids.odometer,"mdi:car",!c.hide_odometer],["Since last charge",ids.since_charge,"mdi:map-marker-distance",!c.hide_odometer],["Cabin",c.cabin_temperature,"mdi:thermometer",!c.hide_temperatures],["Outside",c.outdoor_temperature,"mdi:thermometer",!c.hide_temperatures]].filter(([,id,,show])=>id&&show).map(([name,id,ico])=>{const a=this.historyButton(name,"telemetry-value",id);a.append(icon(ico),mk("span",undefined,this.t(name)+": "+(v[id]??"—")));return a;}));
    this.foot.replaceChildren();const fresh=vehicleFreshness(h,ids);if(fresh){const a=mk("div");
    const age=fresh.minutes===null?null:fresh.minutes>=60?`${Math.floor(fresh.minutes/60)} h ${fresh.minutes%60} min`:`${fresh.minutes} min`;
    a.append(icon("mdi:clock-outline"),mk("span",undefined,age===null?this.t("Vehicle data age unknown"):this.t("Vehicle data")+": "+age));
    if(fresh.timestamp)a.title=dateText(fresh.timestamp,h?.locale?.language||h?.language,h?.config?.time_zone)??fresh.timestamp;
    this.foot.append(a);
    }else if(attrs.soc_updated){const a=mk("div");a.append(icon("mdi:clock-outline"),mk("span",undefined,this.t("Battery updated")+" "+(dateText(attrs.soc_updated,h?.locale?.language||h?.language,h?.config?.time_zone)??"—")));this.foot.append(a);}
  }
  updateAnalytics(group,c,ids,v,attrs){
    const h=this._hass;
    this.details?.update(group,c,ids,v,attrs);
    this.locationView?.update(h,group.id,c.location,c.map_history_hours);
  }
 };
}
