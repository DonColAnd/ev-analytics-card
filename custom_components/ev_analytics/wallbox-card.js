/* EV Analytics — local EVCC wallbox dashboard. No polling, requests or commands on render.
   All actions target the selected EVCC loadpoint and require an explicit user interaction. */
const FIELDS={
  mode:["select","mode","Charging mode (EVCC)"],
  vehicle:["select","vehicle_name","Selected vehicle (EVCC)"],
  always_charge:["select","always_charge","Always charge (optional)"],
  connected:["binary_sensor","connected","Cable connected"],
  charging:["binary_sensor","charging","Actively charging"],
  power:["sensor","charge_power","Charging power"],
  soc:["sensor","vehicle_soc","Vehicle battery level"],
  target:["number","limit_soc","Charge limit"],
  energy:["sensor","session_energy","Session energy"],
  cost:["sensor","session_price","Session cost"],
  pv:["sensor","session_solar_percentage","Session solar share"],
  duration:["sensor","charge_duration","Active charging duration"],
  remaining:["sensor","charge_remaining_duration","Remaining charging duration"],
  plan_time:["sensor","vehicle_plans_time","Vehicle departure plan time"],
  plan_soc:["sensor","vehicle_plans_soc","Vehicle departure plan target"],
  effective_plan_time:["sensor","effective_plan_time","Effective plan time (optional)"]
};
const MODE_OPTIONS=["off","smart","now"];
const entityId=/^[a-z_]+\.[a-z0-9_]+$/;
const valid=s=>typeof s==="string"&&s.trim()&&!["unknown","unavailable","null"].includes(s);
const numeric=(s,units,min=0,max=Infinity)=>{
  if(!valid(s?.state)||!Object.hasOwn(units,s.attributes?.unit_of_measurement??""))return null;
  const n=Number(s.state)*units[s.attributes?.unit_of_measurement??""];
  return Number.isFinite(n)&&n>=min&&n<=max?n:null;
};
const powerUnits={W:.001,kW:1,MW:1000},energyUnits={Wh:.001,kWh:1,MWh:1000},percentUnits={"%":1,"":1},durationUnits={s:1,sec:1,min:60,h:3600,ms:.001};
const options=s=>Array.isArray(s?.attributes?.options)?s.attributes.options.filter(x=>typeof x==="string"):[];
const isModernMode=s=>MODE_OPTIONS.every(m=>options(s).includes(m));
const state=(h,id)=>id?h?.states?.[id]:undefined;
const when=s=>valid(s)&&Number.isFinite(Date.parse(s))?Date.parse(s):null;
const clamp=n=>Math.min(100,Math.max(0,n));
const safeVehicleId=id=>typeof id==="string"&&id.length>0&&id.length<=128&&!["null","unknown","unavailable"].includes(id)&&/^[A-Za-z0-9_:.~-]+$/.test(id);
export function wallboxMapping(hass, config={}){
  const candidates=Object.entries(hass?.states??{}).filter(([id,s])=>/^select\.evcc_[a-z0-9_]+_mode$/.test(id)&&isModernMode(s)).map(([id])=>id);
  const mode=config.mode_entity|| (candidates.length===1?candidates[0]:null);
  const prefix=mode?.match(/^select\.(evcc_[a-z0-9_]+_)mode$/)?.[1];
  return Object.fromEntries(Object.entries(FIELDS).map(([key,[domain,suffix]])=>[key,key==="mode"?mode:config[key+"_entity"]||(prefix?domain+"."+prefix+suffix:null)]));
}
export function normalizeWallboxConfig(config={}){
  if(!config||typeof config!=="object"||Array.isArray(config))throw Error("Invalid wallbox configuration");
  for(const [key,[domain]] of Object.entries(FIELDS)){
    const id=config[key+"_entity"];
    if(id&&(!entityId.test(id)||!id.startsWith(domain+".")))throw Error(key+" requires a "+domain+" entity");
  }
  if(config.vehicles!=null&&(!config.vehicles||typeof config.vehicles!=="object"||Array.isArray(config.vehicles)))throw Error("vehicles must be keyed by the exact EVCC vehicle ID");
  for(const [id,value] of Object.entries(config.vehicles??{}))if(!safeVehicleId(id)||!value||typeof value!=="object"||Array.isArray(value))throw Error("Invalid EVCC vehicle mapping");
  for(let i=1;i<=2;i++){const id=config["vehicle_"+i+"_id"];if(id&&!safeVehicleId(id))throw Error("Invalid EVCC vehicle ID");}
  return {...config};
}
export function wallboxVehicles(hass,config,ids,groups=[],imagePath=()=>null){
  const out=new Map();
  for(const g of groups){
    if(g.evcc?.vehicle!==ids.vehicle||!safeVehicleId(g.evcc?.value))continue;
    out.set(g.evcc.value,{name:g.name,image:imagePath(g.sources?.image)});
  }
  const add=(id,v)=>{if(!safeVehicleId(id))return;const old=out.get(id)||{};out.set(id,{name:typeof v.name==="string"&&v.name.trim()?v.name:old.name||id,image:imagePath(v.image_upload)||imagePath(v.image)||old.image||null});};
  for(let i=1;i<=2;i++)add(config["vehicle_"+i+"_id"],{name:config["vehicle_"+i+"_name"],image_upload:config["vehicle_"+i+"_image_upload"],image:config["vehicle_"+i+"_image"]});
  Object.entries(config.vehicles??{}).forEach(([id,v])=>add(id,v));
  return out;
}
export function readWallbox(hass,ids,vehicles){
  const s=k=>state(hass,ids[k]),value=k=>s(k)?.state;
  const connected=value("connected")==="on",charging=value("charging")==="on",live=connected||charging;
  const vehicle=value("vehicle"),matched=safeVehicleId(vehicle)&&options(s("vehicle")).includes(vehicle);
  const model=matched?vehicles.get(vehicle):null;
  const soc=matched?numeric(s("soc"),percentUnits,0,100):null;
  const target=numeric(s("target"),percentUnits,0,100),limit=target>0?target:null;
  // 0 is a possible state of charge. An unavailable or unselected vehicle never becomes 0%.
  const complete=live&&!charging&&soc!==null&&limit!==null&&soc>=limit;
  const started=when(s("connected")?.last_changed);
  const session=k=>live&&(started!==null?(when(s(k)?.last_updated)!==null&&when(s(k)?.last_updated)>=started):charging);
  const price=s("cost"),currency=price?.attributes?.unit_of_measurement;
  const expectedCurrency=hass?.config?.currency;const acceptedCurrency=expectedCurrency?[expectedCurrency,({EUR:"€",USD:"$",GBP:"£",JPY:"¥",CHF:"CHF"})[expectedCurrency]]:null;
  const cost=session("cost")&&valid(price?.state)&&typeof currency==="string"&&currency.trim()&&(!acceptedCurrency||acceptedCurrency.includes(currency))&&Number.isFinite(Number(price.state))?Number(price.state):null;
  const mode=value("mode"),modern=isModernMode(s("mode"))&&MODE_OPTIONS.includes(mode);
  return {connected,charging,live,complete,vehicle,matched,model,soc,limit,modern,mode,always:value("always_charge"),
    power:numeric(s("power"),powerUnits),energy:session("energy")?numeric(s("energy"),energyUnits):null,
    pv:session("pv")?numeric(s("pv"),percentUnits,0,100):null,cost,currency,duration:session("duration")?numeric(s("duration"),durationUnits):null,
    remaining:charging?numeric(s("remaining"),durationUnits):null,planTime:when(value("plan_time")),planSoc:numeric(s("plan_soc"),percentUnits,0,100),
    effectivePlanTime:when(value("effective_plan_time")),vehicleOptions:options(s("vehicle")),alwaysOptions:options(s("always_charge"))};
}
export function wallboxSelectAction(hass,ids,model,key,option){
  if(!model.live||model.complete||!["mode","vehicle","always_charge"].includes(key))return null;
  const id=ids[key],s=state(hass,id);
  if(!id?.startsWith("select.")||!options(s).includes(option))return null;
  if(key==="mode"&&(!model.modern||!MODE_OPTIONS.includes(option)))return null;
  if(key==="always_charge"&&(!model.modern||model.mode!=="smart"||!["off","on","once"].includes(option)||!valid(s?.state)))return null;
  if(key==="vehicle"&&(!safeVehicleId(option)&&option!=="null"||(!valid(s?.state)&&s?.state!=="null")))return null;
  return {domain:"select",service:"select_option",data:{entity_id:id,option}};
}
export function localDateTime(ms,zone){
  try{const p=Object.fromEntries(new Intl.DateTimeFormat("en-CA",{timeZone:zone,year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",hourCycle:"h23"}).formatToParts(new Date(ms)).map(x=>[x.type,x.value]));return p.year+"-"+p.month+"-"+p.day+"T"+p.hour+":"+p.minute;}
  catch{return null;}
}
export function wallboxPlanAction(hass,config,model,{time,target,remove=false,now=Date.now()}){
  const service=remove?"del_vehicle_plan":"set_vehicle_plan";
  if(!model.live||model.complete||!model.matched||!model.model||!hass?.services?.evcc_intg?.[service])return null;
  const data={vehicle:model.vehicle};if(config.config_entry_id)data.config_entry_id=config.config_entry_id;
  if(remove){if(model.planTime===null)return null;}
  else{
    const localNow=localDateTime(now,hass.config?.time_zone);
    if(!model.modern||model.mode!=="smart"||!localNow||typeof time!=="string"||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(time)||time<=localNow||!Number.isInteger(target)||target<5||target>100||target%5||model.limit!==null&&target>model.limit)return null;
    data.startdate=time.replace("T"," ")+":00";data.soc=target;
  }
  return {domain:"evcc_intg",service,data};
}
const CSS=":host{display:block;color:#edf4f9;font-family:var(--primary-font-family,-apple-system,BlinkMacSystemFont,Arial,sans-serif);--panel:#131e2c;--muted:#9baec0;--accent:#56d9c3;--line:#2b3c4d;--fg:#edf4f9;--status:#7395bb;box-sizing:border-box}*{box-sizing:border-box}ha-card{background:transparent;box-shadow:none;border:0;border-radius:0;overflow:visible}.stack{display:grid;gap:12px}.panel{padding:18px;border:1px solid var(--line);border-radius:19px;background:var(--panel);overflow:hidden}.hero{background:radial-gradient(ellipse at 68% 32%,#16313d 0%,#121e2c 46%,#101924 100%)}.row{display:flex;align-items:center;justify-content:space-between;gap:9px;flex-wrap:wrap}.label{font-size:10px;font-weight:650;letter-spacing:1.55px;color:#a8b8c6}h3{margin:0;font-size:19px;letter-spacing:-.3px}.muted{color:var(--muted);font-size:12px}.power{font-size:clamp(44px,13cqi,64px);font-weight:550;letter-spacing:-2.6px;line-height:1;margin:20px 0 9px}.power small{font-size:22px;font-weight:400;letter-spacing:0;color:var(--muted)}.status{color:var(--status);font-size:13px;display:flex;align-items:center;gap:9px}.status i{width:7px;height:7px;border-radius:100%;background:currentColor}.active{--status:#56d9c3}.scene{display:grid;grid-template-columns:22% 78%;position:relative;align-items:center;margin:12px -4px 8px;min-height:110px;aspect-ratio:2.05}.charger{width:100%;height:auto;max-height:132px;z-index:2;filter:drop-shadow(0 6px 6px #0005)}.vehicle{width:100%;height:100%;object-fit:contain;filter:drop-shadow(0 8px 8px #0005);transform:translateY(4%);z-index:3;min-width:0}.fallback{display:grid;place-items:center;color:#7895ad;z-index:3;min-height:95px}.fallback ha-icon{--mdc-icon-size:75px}.connection{position:absolute;inset:0;width:100%;height:100%;z-index:1;pointer-events:none}.cable{stroke:#42586b;stroke-width:3;fill:none;stroke-linecap:round}.flow{stroke:transparent;stroke-width:2;fill:none;stroke-dasharray:6 8;stroke-linecap:round}.active .flow{stroke:var(--accent);animation:move 2s linear infinite}.led{fill:#637485}.active .led{fill:var(--accent);filter:drop-shadow(0 0 4px var(--accent))}.soc{font-size:27px;font-weight:600;letter-spacing:-.5px}.track{height:13px;background:#283a4b;border-radius:7px;position:relative;margin:10px 0 8px}.fill{height:100%;border-radius:7px;background:#7199c2;position:relative;overflow:hidden;transition:width .3s}.active .fill{background:var(--accent)}.active .fill:after{content:'';position:absolute;inset:0;background:linear-gradient(110deg,transparent 25%,#ffffff50 48%,transparent 72%);animation:shine 3.2s linear infinite}.limit{position:absolute;top:-4px;height:21px;width:2px;background:#dfedf6;transform:translateX(-1px)}.metrics{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:8px;margin-top:16px}.metric{border:1px solid #2e4255;border-radius:12px;padding:12px;min-width:0}.metric small{font-size:11px;color:var(--muted);display:block}.metric strong{display:block;font-size:20px;font-weight:550;margin-top:6px;letter-spacing:-.4px;font-variant-numeric:tabular-nums;overflow-wrap:anywhere}.solar{color:var(--accent)}button,select,input{font:inherit;color:var(--fg);background:#101a27;border:1px solid var(--line);border-radius:10px;min-height:42px;padding:10px;box-sizing:border-box}select{max-width:100%;font-size:12px}button{cursor:pointer}button:disabled,select:disabled,input:disabled{opacity:.48;cursor:default}button:focus-visible,select:focus-visible,input:focus-visible{outline:2px solid var(--accent)}.mode{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:7px;margin:14px 0 8px}.mode button{display:grid;justify-items:center;align-content:center;gap:7px;padding:12px 4px;font-size:12px;min-height:68px}.mode button[aria-pressed=true]{color:var(--accent);background:#193a3e;border-color:#56d9c388}.option{border-top:1px solid var(--line);margin-top:12px;padding-top:12px}.option label{display:block;margin-bottom:8px}.option select{width:100%}.planInputs{display:grid;gap:10px;margin-top:12px}.planInputs label{display:grid;gap:6px;min-width:0;color:var(--muted);font-size:12px}.planInputs input{width:100%;min-width:0;color-scheme:dark;font-size:14px}.actions{display:flex;gap:8px}.actions button{flex:1;font-size:12px}.primary{background:#193a3e;border-color:#56d9c388;color:var(--accent);font-weight:650}.note{font-size:12px;line-height:1.5;margin:8px 0 0;color:var(--muted)}.error{color:#ffb4a8}[hidden]{display:none!important}.planSummary{margin-top:12px;color:var(--muted);font-size:13px}@keyframes move{to{stroke-dashoffset:-28}}@keyframes shine{from{transform:translateX(-100%)}to{transform:translateX(100%)}}@media(prefers-reduced-motion:reduce){*{animation:none!important;transition:none!important}}@media(max-width:350px){.panel{padding:14px}.metric{padding:10px}.metric strong{font-size:18px}}";
const CHARGER='<svg class="charger" viewBox="0 0 80 125" role="img" aria-label="Wallbox"><defs><linearGradient id="box" x1="0" y1="0" x2="1" y2="1"><stop stop-color="#f4f6f7"/><stop offset="1" stop-color="#a8bac8"/></linearGradient></defs><rect x="9" y="4" width="62" height="101" rx="15" fill="url(#box)"/><rect x="16" y="11" width="48" height="87" rx="11" fill="#192735"/><text id="chargerLabel" x="40" y="28" fill="#b9c9d5" font-size="10" text-anchor="middle" font-weight="700">EVSE</text><circle cx="40" cy="58" r="18" stroke="#6b8497" stroke-width="2" fill="#0c141e"/><circle cx="40" cy="58" r="13" fill="#1e2d3b"/><g fill="#8099ab"><circle cx="35" cy="52" r="2.5"/><circle cx="45" cy="52" r="2.5"/><circle cx="40" cy="59" r="2.5"/><circle cx="33" cy="65" r="2"/><circle cx="47" cy="65" r="2"/></g><rect class="led" x="27" y="84" width="26" height="4" rx="2"/></svg>';
const MARKUP='<ha-card><div class="stack"><article class="panel hero" id="hero"><div class="row"><span class="label" id="title"></span><select id="vehicle" aria-label="EVCC vehicle"></select></div><div class="power"><span id="power">—</span> <small>kW</small></div><div class="status"><i></i><span id="status">—</span></div><div class="scene"><svg class="connection" viewBox="0 0 400 180" preserveAspectRatio="none" aria-hidden="true"><path class="cable" d="M44 108 V141 Q44 159 65 159 H107 Q126 159 126 143 V129 Q126 115 148 115 H174"/><path class="flow" d="M44 108 V141 Q44 159 65 159 H107 Q126 159 126 143 V129 Q126 115 148 115 H174"/></svg>'+CHARGER+'<img class="vehicle" id="car" alt="Vehicle" hidden><div class="fallback" id="fallback"><ha-icon icon="mdi:car-electric-outline"></ha-icon></div></div><div class="row"><span><strong id="soc" class="soc">—</strong> <span class="muted" id="socLabel"></span></span><span class="muted"><span id="targetLabel"></span> <strong id="target" style="color:var(--fg)">—</strong></span></div><div class="track" id="track" role="progressbar" aria-label="SOC" aria-valuemin="0" aria-valuemax="100"><div id="fill" class="fill" style="width:0%"></div><div id="limit" class="limit" hidden></div></div><div class="row muted"><span id="remaining">—</span><span id="eta">—</span></div><div class="metrics">'+["energy","cost","pv","duration"].map(k=>'<div class="metric"><small id="'+k+'Label"></small><strong id="'+k+'" '+(k==="pv"?'class="solar"':'')+'>—</strong></div>').join("")+'</div></article><article class="panel"><div class="row"><h3 id="modeTitle"></h3><span class="muted">EVCC</span></div><div class="mode">'+MODE_OPTIONS.map((m,i)=>'<button type="button" id="mode'+m+'" aria-pressed="false"><ha-icon icon="mdi:'+["power","weather-sunny","lightning-bolt"][i]+'"></ha-icon><span id="label'+m+'"></span></button>').join("")+'</div><div class="note" id="modeDesc"></div><div class="option" id="alwaysBox" hidden><label class="muted" for="always" id="alwaysLabel"></label><select id="always"></select></div><div class="note error" id="modeError" role="status" hidden></div></article><article class="panel"><div class="row"><h3 id="planTitle"></h3><ha-icon icon="mdi:clock-outline" style="color:var(--muted)"></ha-icon></div><div class="planSummary" id="planSummary"></div><div class="planInputs"><label><span id="departureLabel"></span><input id="departure" type="datetime-local"></label><label><span id="goalLabel"></span><input id="goal" type="number" min="5" max="100" step="5" value="80"></label><div class="actions"><button type="button" class="primary" id="savePlan"></button><button type="button" id="deletePlan" hidden></button></div></div><div class="note" id="planNote"></div><div class="note error" id="planError" role="status" hidden></div></article></div></ha-card>';
const DE={Charging:"Ladevorgang","Battery level":"Akkustand",Target:"Ziel",Energy:"Geladen",Cost:"Ladekosten","Session solar share":"PV-Anteil · Sitzung","Charging duration":"Aktive Ladedauer","Charging mode":"Lademodus",Off:"Aus",Smart:"Smart",Fast:"Schnell","Always charge":"Dauerhaft laden","Only this session":"Nur diese Sitzung","On · minimum current":"Ein · Mindestladestrom","Departure plan":"Ladeplanung","Ready by":"Geladen bis","Target battery (%)":"Gewünschter Akkustand (%)","Save plan":"Plan speichern","Remove plan":"Plan entfernen","Not connected":"Nicht angeschlossen","Charging paused":"Angeschlossen · Laden pausiert","Waiting to charge":"Angeschlossen · wartet auf Ladestart","Target reached":"Ladeziel erreicht","Vehicle charging":"Fahrzeug lädt","Select vehicle":"Fahrzeug wählen","Remaining time unavailable":"Restzeit nicht verfügbar","Wait for charging":"Wartet auf Ladestart","Mode unavailable":"Lademodus nicht verfügbar","Charge paused.":"Laden pausiert.","EVCC optimizes solar, tariffs and departure.":"EVCC optimiert Solarüberschuss, Tarife und Abfahrt.","Charge at available vehicle power.":"Laden mit verfügbarer Fahrzeugleistung.","No active departure plan":"Kein aktiver Ladeplan","Select the connected vehicle first.":"Wähle zuerst das angeschlossene Fahrzeug.","Available in Smart mode.":"Ladeplanung verfügbar im Smart-Modus.","EVCC planning action unavailable.":"EVCC-Planungsaktion nicht verfügbar.","Choose date, time and target, then save.":"Uhrzeit und Ladeziel wählen, dann Plan speichern.","Check future date, target (5% steps), charge limit and Smart mode.":"Bitte zukünftige Abfahrtszeit, Ladeziel in 5-%-Schritten, Ladelimit und Smart-Modus prüfen.","Remove the current EVCC departure plan?":"Aktuellen EVCC-Abfahrtsplan entfernen?","Change not confirmed by EVCC.":"EVCC konnte die Änderung nicht übernehmen.","Plan submitted; waiting for EVCC.":"Plan an EVCC gesendet; warte auf Bestätigung.","Configure one EVCC loadpoint or select its mode entity.":"Wähle einen EVCC-Ladepunkt bzw. seine Modus-Entität."};
export function createWallboxCard({imagePath,ultraVehicles}){
return class WallboxCard extends HTMLElement {
  constructor(){super();this.attachShadow({mode:"open"});this.pending=false;this.lastImage="";this.planDirty=false;}
  static getStubConfig(hass){const ids=wallboxMapping(hass);return ids.mode?{mode_entity:ids.mode,hide_when_idle:false}:{};}
  static getConfigForm(){
    const schema=[{name:"hide_when_idle",selector:{boolean:{}}},{name:"charger_label",selector:{text:{}}},...Object.entries(FIELDS).map(([k,[d]])=>({name:k+"_entity",selector:{entity:{filter:[{domain:d}]}}})),{name:"config_entry_id",selector:{text:{}}}];
    for(let i=1;i<=2;i++)schema.push({name:"vehicle_"+i+"_id",selector:{text:{}}},{name:"vehicle_"+i+"_name",selector:{text:{}}},{name:"vehicle_"+i+"_image_upload",selector:{media:{accept:["image/*"],image_upload:true}}});
    const labels={charger_label:"Wallbox display label (optional)",hide_when_idle:"Hide when disconnected or charge target reached",config_entry_id:"EVCC configuration entry ID (only for multiple instances)"};
    for(let i=1;i<=2;i++){labels["vehicle_"+i+"_id"]="Vehicle "+i+" exact EVCC ID";labels["vehicle_"+i+"_name"]="Vehicle "+i+" display name";labels["vehicle_"+i+"_image_upload"]="Vehicle "+i+" private image";}
    for(const [k,[,,label]] of Object.entries(FIELDS))labels[k+"_entity"]=label;
    return {schema,computeLabel:({name})=>labels[name]??name};
  }
  getCardSize(){return this.hiddenComplete?0:8;} getGridOptions(){return {columns:12,rows:"auto",min_columns:6,min_rows:3};}
  setConfig(config){this.config=normalizeWallboxConfig(config);this.build();this.update();}
  set hass(hass){this._hass=hass;this.update();}
  $(id){return this.shadowRoot.getElementById?.(id);}
  t(v){return (this._hass?.locale?.language||this._hass?.language||"en").startsWith("de")?DE[v]??v:v;}
  text(id,v){const n=this.$(id);if(n&&n.textContent!==String(v))n.textContent=v;}
  fmt(n,d=1,unit=""){if(n==null)return "—";return new Intl.NumberFormat(this._hass?.locale?.language||this._hass?.language||"en",{minimumFractionDigits:d,maximumFractionDigits:d}).format(n)+(unit?" "+unit:"");}
  date(ms){return ms===null?"—":new Intl.DateTimeFormat(this._hass?.locale?.language||this._hass?.language||"en",{timeZone:this._hass?.config?.time_zone,day:"2-digit",month:"2-digit",hour:"2-digit",minute:"2-digit"}).format(new Date(ms));}
  secs(n){return n===null?"—":Math.floor(n/3600)+" h "+Math.floor(n%3600/60)+" min";}
  build(){
    if(this.ready)return;this.ready=true;const style=document.createElement("style");style.textContent=CSS;
    const root=document.createElement("div");root.innerHTML=MARKUP;
    this.shadowRoot.append(style,root);
    // Keep a text-only configuration hint when rendered by a minimal card registry.
    if(!this.$("hero")){const p=document.createElement("p");p.textContent="EV Analytics: Wallbox Live Studio";this.shadowRoot.append(p);return;}
    for(const m of MODE_OPTIONS)this.$("mode"+m).addEventListener("click",()=>this.select("mode",m));
    this.$("vehicle").addEventListener("change",()=>this.select("vehicle",this.$("vehicle").value));
    this.$("always").addEventListener("change",()=>this.select("always_charge",this.$("always").value));
    for(const id of ["departure","goal"])this.$(id).addEventListener("input",()=>{this.planDirty=true;});
    this.$("savePlan").addEventListener("click",()=>this.plan(false));this.$("deletePlan").addEventListener("click",()=>{if(window.confirm(this.t("Remove the current EVCC departure plan?")))this.plan(true);});
    this.$("car").addEventListener("error",()=>{this.$("car").hidden=true;this.$("fallback").hidden=false;});
  }
  model(){const ids=wallboxMapping(this._hass,this.config);const groups=ultraVehicles(this._hass);const vehicles=wallboxVehicles(this._hass,this.config,ids,groups,imagePath);return {ids,vehicles,view:readWallbox(this._hass,ids,vehicles)};}
  async run(action,errorId){if(!action||this.pending||!this._hass)return;this.pending=true;this.$(errorId).hidden=true;this.update();try{await this._hass.callService(action.domain,action.service,action.data);if(errorId==="planError"){this.text(errorId,this.t("Plan submitted; waiting for EVCC."));this.$(errorId).hidden=false;this.planDirty=false;}}catch(e){this.text(errorId,this.t("Change not confirmed by EVCC.")+" "+(e?.message||""));this.$(errorId).hidden=false;}finally{this.pending=false;this.update();}}
  select(key,option){const {ids,view}=this.model();return this.run(wallboxSelectAction(this._hass,ids,view,key,option),"modeError");}
  plan(remove){const {view}=this.model();const action=wallboxPlanAction(this._hass,this.config,view,{time:this.$("departure").value,target:Number(this.$("goal").value),remove});if(!action){this.text("planError",this.t("Check future date, target (5% steps), charge limit and Smart mode."));this.$("planError").hidden=false;return;}return this.run(action,"planError");}
  update(){
    if(!this._hass||!this.config||!this.$("hero"))return;
    const {ids,vehicles,view:v}=this.model(),d=this.pending||!v.live||v.complete;
    this.hiddenComplete=Boolean(this.config.hide_when_idle)&&(!v.live||v.complete)&&!!ids.mode;
    this.style.display=this.hiddenComplete?"none":"block";this.$("hero").classList.toggle("active",v.charging);this.text("chargerLabel",typeof this.config.charger_label==="string"?this.config.charger_label.slice(0,10):"EVSE");
    const labels={title:"Charging",socLabel:"Battery level",targetLabel:"Target",energyLabel:"Energy",costLabel:"Cost",pvLabel:"Session solar share",durationLabel:"Charging duration",modeTitle:"Charging mode",labeloff:"Off",labelsmart:"Smart",labelnow:"Fast",alwaysLabel:"Always charge",planTitle:"Departure plan",departureLabel:"Ready by",goalLabel:"Target battery (%)",savePlan:"Save plan",deletePlan:"Remove plan"};
    for(const [id,label] of Object.entries(labels))this.text(id,id==="title"?this.t(label).toUpperCase():this.t(label));
    const sel=this.$("vehicle"),key=JSON.stringify(v.vehicleOptions.map(id=>[id,vehicles.get(id)?.name]));
    if(this.selKey!==key){this.selKey=key;sel.replaceChildren(...v.vehicleOptions.map(id=>{const o=document.createElement("option");o.value=id;o.textContent=vehicles.get(id)?.name??(id==="null"?this.t("Select vehicle"):id);return o;}));}
    if(v.vehicleOptions.includes(v.vehicle))sel.value=v.vehicle;sel.disabled=d||!ids.vehicle;
    const image=v.model?.image||"";if(this.lastImage!==image){this.lastImage=image;const car=this.$("car");car.hidden=!image;this.$("fallback").hidden=!!image;if(image){car.src=image;car.alt=v.model?.name||"Vehicle";}else car.removeAttribute("src");}
    this.text("power",this.fmt(v.power));this.text("status",this.t(v.charging?"Vehicle charging":v.complete?"Target reached":!v.live?"Not connected":v.mode==="off"?"Charging paused":"Waiting to charge"));
    this.text("soc",v.soc===null?"—":this.fmt(clamp(v.soc),0)+"%");this.text("target",v.limit===null?"—":this.fmt(v.limit,0)+"%");this.$("fill").style.width=(v.soc===null?0:clamp(v.soc))+"%";if(v.soc===null)this.$("track").removeAttribute("aria-valuenow");else this.$("track").setAttribute("aria-valuenow",v.soc);
    this.$("limit").hidden=v.limit===null;if(v.limit!==null)this.$("limit").style.left=clamp(v.limit)+"%";
    this.text("remaining",v.charging?(v.remaining>0?this.secs(v.remaining):this.t("Remaining time unavailable")):v.live&&!v.complete?this.t("Wait for charging"):"—");
    this.text("eta",v.charging&&v.remaining>0?"≈ "+this.date(Date.now()+v.remaining*1000):"—");
    this.text("energy",this.fmt(v.energy,1,"kWh"));this.text("cost",this.fmt(v.cost,2,v.currency));this.text("pv",this.fmt(v.pv,0,"%"));this.text("duration",this.secs(v.duration));
    for(const m of MODE_OPTIONS){const b=this.$("mode"+m);b.disabled=d||!v.modern;b.setAttribute("aria-pressed",String(v.mode===m));}
    this.text("modeDesc",this.t(!ids.mode?"Configure one EVCC loadpoint or select its mode entity.":v.modern?({off:"Charge paused.",smart:"EVCC optimizes solar, tariffs and departure.",now:"Charge at available vehicle power."})[v.mode]:"Mode unavailable"));
    const always=this.$("always");this.$("alwaysBox").hidden=v.mode!=="smart"||!ids.always_charge;
    const alwaysKey=JSON.stringify(v.alwaysOptions);if(this.alwaysKey!==alwaysKey){this.alwaysKey=alwaysKey;always.replaceChildren(...v.alwaysOptions.filter(x=>["off","on","once"].includes(x)).map(x=>{const o=document.createElement("option");o.value=x;o.textContent=this.t(({off:"Off",on:"On · minimum current",once:"Only this session"})[x]);return o;}));}
    if(v.alwaysOptions.includes(v.always))always.value=v.always;always.disabled=d||!valid(v.always)||!v.modern;
    this.text("planSummary",v.planTime!==null?this.date(v.planTime)+(v.planSoc!==null?" · "+this.fmt(v.planSoc,0)+"%":""):v.effectivePlanTime!==null?this.date(v.effectivePlanTime):this.t("No active departure plan"));
    if(this.lastVehicle!==v.vehicle){this.lastVehicle=v.vehicle;this.planDirty=false;this.lastPlan="";this.$("departure").value="";}
    const fp=String(v.planTime)+"|"+String(v.planSoc);if(!this.planDirty&&this.lastPlan!==fp){this.lastPlan=fp;this.$("departure").value=v.planTime!==null?localDateTime(v.planTime,this._hass.config?.time_zone)||"":"";this.$("goal").value=v.planSoc>0?v.planSoc:v.limit!==null?Math.max(5,Math.min(100,Math.floor(v.limit/5)*5)):80;}
    const planning=!!v.model&&v.matched&&v.modern&&v.mode==="smart"&&!!this._hass.services?.evcc_intg?.set_vehicle_plan;
    for(const id of ["departure","goal","savePlan"])this.$(id).disabled=d||!planning;
    this.$("deletePlan").hidden=v.planTime===null;this.$("deletePlan").disabled=d||!v.model||!this._hass.services?.evcc_intg?.del_vehicle_plan;
    this.text("planNote",this.t(!v.model?"Select the connected vehicle first.":v.mode!=="smart"?"Available in Smart mode.":!this._hass.services?.evcc_intg?.set_vehicle_plan?"EVCC planning action unavailable.":"Choose date, time and target, then save."));
  }
};}
