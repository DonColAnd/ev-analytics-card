/* Studio details: presentation of retained, vehicle-scoped Home Assistant records. */
const DAY=86400;
const positive=n=>typeof n==="number"&&Number.isFinite(n)&&n>0;
const valid=n=>typeof n==="number"&&Number.isFinite(n);
const roughCost=(r,currency)=>valid(r.estimatedCost)&&r.estimatedCurrency===currency?r.estimatedCost:null;
const byNewest=(a,b)=>b.end-a.end;
const isIn=(end,cutoff,now)=>positive(end)&&end>=cutoff&&end<=now;
const total=(xs,key)=>xs.reduce((n,x)=>n+x[key],0);

// Allocated driving cost and estimated charging cost are different measures.
// Do not mix currencies, assume missing prices are zero, or coerce missing kWh.
export function detailSummary(trips,charges,days,now,currency){
 const cutoff=now-days*DAY;
 const allTrips=trips.filter(t=>isIn(t.end,cutoff,now)&&positive(t.km)).sort(byNewest);
 const measured=allTrips.filter(t=>positive(t.kwh));
 const priced=allTrips.filter(t=>valid(t.allocatedCost)&&t.allocatedCurrency===currency&&t.allocatedCoverage===100);
 const km=total(allTrips,"km"),coveredKm=total(priced,"km"),energyKm=total(measured,"km");
 const estimates=allTrips.filter(t=>!priced.includes(t)&&roughCost(t,currency)!==null);
 const estimateKm=total(estimates,"km");
 const aggregateKm=coveredKm+estimateKm;
 const aggregateCost=total(priced,"allocatedCost")+total(estimates,"estimatedCost");
 return {trips:allTrips,charges:charges.filter(c=>c&&isIn(c.end,cutoff,now)).sort(byNewest),km,coveredKm,energyKm,
  avg:energyKm?100*total(measured,"kwh")/energyKm:null,
  avgCost:coveredKm?100*total(priced,"allocatedCost")/coveredKm:null,
  estimatedKm:estimateKm, approximateKm:aggregateKm, approximateAvg:aggregateKm?100*aggregateCost/aggregateKm:null, measured};
}

export const DETAIL_CSS=`
.studio-details{--stat-accent:var(--primary-color,#7ab7eb);--stat-muted:var(--secondary-text-color,#8492a2);--stat-line:var(--divider-color,#8492a24b);--stat-tint:color-mix(in srgb,var(--stat-accent) 9%,transparent);--stat-green:var(--success-color,#65b9a2);border:1px solid var(--stat-line)}
.sd-inner{padding:clamp(12px,4cqw,24px);min-width:0}.sd-head{display:flex;align-items:flex-end;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:16px}.sd-head h2{margin:2px 0 0;font-size:clamp(1.45rem,6cqw,2rem);line-height:1.04;letter-spacing:-.04em}.sd-eyebrow,.sd-caption{display:block;color:var(--stat-muted);font-size:.7rem;font-weight:650;letter-spacing:.065em;text-transform:uppercase;overflow-wrap:anywhere}
.sd-period{display:flex;gap:2px;padding:2px;border:1px solid var(--stat-line);border-radius:11px;background:var(--panel)}.sd-period button{border-radius:8px;white-space:nowrap;padding:4px 9px;font-size:.74rem;min-height:44px}.sd-period [aria-pressed=true]{background:var(--stat-tint);color:var(--primary-text-color);font-weight:690}
.sd-kpis{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));border:1px solid var(--stat-line);background:var(--stat-tint);border-radius:15px;margin-bottom:8px;overflow:hidden}.sd-kpi{padding:clamp(7px,2.4cqw,14px);min-width:0}.sd-kpi+.sd-kpi{border-left:1px solid var(--stat-line)}
.sd-kpi strong{display:block;font-size:clamp(1.1rem,5.5cqw,1.9rem);line-height:1.1;letter-spacing:-.04em;font-variant-numeric:tabular-nums;margin:5px 0;overflow-wrap:anywhere}.sd-kpi .sd-unit{font-size:.69rem;color:var(--stat-muted);letter-spacing:0;font-weight:600}.sd-kpi:last-child strong{color:var(--primary-text-color)}
.sd-muted,.sd-kpi small{display:block;color:var(--stat-muted);font-size:.76rem;line-height:1.35;overflow-wrap:anywhere}.sd-tabs{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));padding:0 10px;border-block:1px solid var(--stat-line);background:var(--stat-tint)}.sd-tabs button{font-weight:650;border-bottom:2px solid transparent;padding:8px 3px;overflow-wrap:anywhere}.sd-tabs [aria-selected=true]{border-bottom-color:var(--stat-accent)}
.sd-panel h3{margin:0 0 3px;font-size:1.06rem;line-height:1.2}.sd-section-head{display:flex;justify-content:space-between;align-items:flex-start;gap:8px;margin-bottom:10px}.sd-legend{display:flex;gap:5px;align-items:center;color:var(--stat-muted);font-size:.72rem;text-align:right}.sd-legend:before{content:"";width:13px;border-top:2px dashed var(--stat-accent);flex:none}
.sd-chart{display:grid;grid-template-columns:30px minmax(0,1fr);gap:4px;margin:6px 0}.sd-axis{display:flex;flex-direction:column;justify-content:space-between;text-align:right;padding-right:2px;font-size:.68rem;color:var(--stat-muted)}.sd-plot{isolation:isolate;position:relative;display:grid;grid-auto-flow:column;grid-auto-columns:minmax(24px,1fr);gap:3px;align-items:end;min-height:clamp(120px,28cqw,175px);height:clamp(120px,28cqw,175px);min-width:0;overflow-x:auto;background:repeating-linear-gradient(to top,var(--stat-line) 0 1px,transparent 1px 33.333%);padding-inline:1px}
.sd-bar{position:relative;border-radius:4px 4px 0 0;background:linear-gradient(180deg,var(--stat-accent),color-mix(in srgb,var(--stat-accent) 48%,transparent));height:var(--height);min-height:0;padding:0;opacity:.72}.sd-bar:hover,.sd-bar[aria-pressed=true]{opacity:1}.sd-bar[aria-pressed=true]{box-shadow:inset 0 0 0 1px var(--primary-text-color)}.sd-average{position:absolute;inset:auto 0 var(--y);border-top:2px dashed var(--stat-accent);pointer-events:none;z-index:1}.sd-dates{display:flex;justify-content:space-between;gap:5px;margin-left:34px}.sd-selection{background:var(--stat-tint);padding:7px 10px;border-radius:9px;margin:9px 0;color:var(--primary-text-color);font-size:.8rem}
.sd-mini{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:7px;margin:12px 0}.sd-mini button{display:grid;gap:2px;text-align:start;padding:8px 9px;border-radius:11px;background:var(--panel);border:1px solid var(--stat-line);font-weight:650;font-size:.83rem;overflow-wrap:anywhere}.sd-mini button:hover{border-color:var(--stat-accent)}
.sd-panel details{padding:9px 0;border-top:1px solid var(--stat-line)}.sd-panel summary{cursor:pointer;min-height:44px;align-content:center}.sd-row{display:flex;justify-content:space-between;align-items:center;gap:6px;padding:3px 1px 3px 13px;list-style:none;position:relative}.sd-row::-webkit-details-marker{display:none}.sd-row:before{content:"›";position:absolute;left:1px;color:var(--stat-accent)}details[open]>.sd-row:before{transform:rotate(90deg)}.sd-row .sd-muted{margin-top:2px}.sd-right{text-align:end;font-variant-numeric:tabular-nums;max-width:45%;overflow-wrap:anywhere}
.sd-data{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:7px;margin:7px 0;padding:10px;background:var(--panel);border-radius:11px}.sd-data>*{min-width:0;font-size:.78rem;overflow-wrap:anywhere}.sd-data b{display:block;color:var(--primary-text-color);font-size:.86rem}.sd-panel .price-editor{margin-top:8px}.sd-region-note{margin-top:10px}
@container ev-studio (max-width:410px){.sd-kpi .sd-unit{display:block;margin-top:3px}.sd-kpi .sd-caption{letter-spacing:0;font-size:.63rem}.sd-kpi strong{font-size:clamp(1.02rem,6.6cqw,1.35rem)}.sd-kpi{padding-inline:7px}.sd-period button{padding-inline:7px}}
`;

const DE={
 "Analysis":"Auswertung","7 days":"7 Tage","30 days":"30 Tage","90 days":"90 Tage","Period":"Zeitraum",
 "Recorded trips":"Erfasste Fahrten","Reported electric range":"Elektrische Reichweite","Reported combustion range":"Verbrennerreichweite","Fuel level":"Tankfüllstand","Reported fuel consumption":"Gemeldeter Kraftstoffverbrauch",
 "Hybrid ranges and fuel values are reported by the vehicle. They are not combined or inferred from battery changes.":"Reichweiten und Kraftstoffwerte kommen direkt vom Fahrzeug. Sie werden weder addiert noch aus Akkuänderungen abgeleitet.",
 "Electric driving consumption and costs are not estimated from mixed hybrid trips.":"Aus gemischten Hybridfahrten werden keine elektrischen Fahrverbräuche oder Fahrtkosten geschätzt.",
 "Distance":"Strecke","Avg. use":"Ø Verbrauch","Avg. driving cost":"Ø Fahrtkosten","Consumption":"Verbrauch",
 "Trips":"Fahrten","Charging":"Laden","Statistics":"Statistik","trips":"Fahrten","priced":"bepreist","with energy data":"mit Energiedaten",
 "Save price":"Preis speichern","Electricity price per grid kWh":"Strompreis pro bezogener kWh","Price / kWh":"Preis pro kWh","Enter a price from 0 to 10.":"Gib einen Preis von 0 bis 10 ein.","Saving…":"Wird gespeichert…","Saved":"Gespeichert","Could not save this price. Check that the record still exists and has an energy estimate.":"Preis konnte nicht gespeichert werden. Prüfe, ob der Eintrag noch existiert und eine Energieschätzung enthält.","Electricity price":"Strompreis",
 "of":"von","Distance weighted":"Nach Strecke gewichtet","Consumption by trip":"Verbrauch je Fahrt","Tap a bar for details":"Balken antippen für Details",
 "Only fully priced trips count toward driving costs. Missing prices are not zero.":"Nur vollständig bepreiste Fahrten zählen zu den Fahrtkosten. Fehlende Preise sind nicht 0 €.",
 "Limited to the last 40 retained trips and 40 charging records.":"Die Auswertung berücksichtigt bis zu 40 gespeicherte Fahrten und 40 Ladevorgänge.",
 "No recorded trips in this period.":"Keine Fahrten in diesem Zeitraum erfasst.",
 "No usable energy data in this period.":"Keine verwendbaren Verbrauchsdaten in diesem Zeitraum.",
 "No charging events in this period.":"Keine Ladevorgänge in diesem Zeitraum erfasst.",
 "Charging history is not available for a hybrid without a plug.":"Dieses Fahrzeug hat keinen Ladeanschluss und daher keinen Ladeverlauf.",
 "Last trip":"Letzte Fahrt","Last charge":"Letzte Ladung","Charge log":"Ladeverlauf","Trip log":"Fahrtenbuch","Newest first":"Neueste zuerst",
 "with calculated or estimated costs":"mit berechneten oder geschätzten Kosten","Estimated average cost":"Geschätzte Durchschnittskosten","Estimated driving cost":"Geschätzte Fahrtkosten","Estimated cost per 100 km":"Geschätzte Kosten pro 100 km","Estimated cost":"Geschätzte Kosten","Manual trip price":"Eingetragener Fahrtpreis","Replacement tariff":"Hinterlegter Tarif","Partial battery mix":"Teilweise bekannter Akkumix","Modelled battery mix":"Akkumix mit modelliertem Verbrauch","Recent average consumption":"Ø Verbrauch (letzte Fahrten)","Estimated and fully allocated trips are shown separately in the ledger. Approximate totals include priced and estimated trips only.":"Geschätzte und zugeordnete Fahrten bleiben im Kostenbuch getrennt. Näherungswerte berücksichtigen nur bepreiste oder geschätzte Fahrten.","Not priced":"Nicht bepreist","Duration":"Dauer","Outdoor temperature":"Außentemperatur","Battery energy":"Akkuenergie","Battery level":"Akkustand","Allocated cost per 100 km":"Zugerechnete Kosten pro 100 km",
 "Cost from the energy mix at the time of the trip.":"Kosten aus dem Energiemix zum Fahrtzeitpunkt.",
 "A reliable cost is missing for at least part of this trip.":"Für mindestens einen Teil dieser Fahrt fehlt ein belastbarer Preis.",
 "Replacement cost estimate":"Geschätzte Wiederbeschaffungskosten","Battery and driving totals":"Akku- und Fahrtsummen",
 "Battery energy price":"Akku-Mischpreis","Battery energy value":"Wert der Akkuenergie","Total driving energy":"Erfasste Fahrenergie gesamt",
 "Battery price coverage":"Bepreiste Akkuenergie","Lifetime allocated driving cost":"Zugerechnete Fahrtkosten gesamt",
 "Cold / warm comparison":"Kalt-/Warmvergleich","Cold":"Kalt","Warm":"Warm","Comparable trip distances only. Cold: up to 5 °C. Warm: 15 °C and above.":"Nur ähnliche Fahrtstrecken. Kalt: bis 5 °C. Warm: ab 15 °C.",
 "This period needs at least three cold and three warm trips of a similar distance.":"Für den Vergleich braucht es im Zeitraum mindestens drei kalte und drei warme Fahrten ähnlicher Länge.",
 "Range forecast":"Reichweitenprognose","Range at 100%":"Reichweite bei 100 %","Predicted use":"Verbrauchsprognose","Why this range?":"Warum diese Reichweite?",
 "SOC-based raw readings":"SOC-Rohwerte","Raw SOC estimate":"SOC-Rohschätzung","Model estimated consumption":"Modellierter Verbrauch","Raw cost per 100 km":"Rohkosten pro 100 km","Modeled total cost":"Modellierte Gesamtkosten","Total trip cost":"Fahrtkosten gesamt","Modeled cost per 100 km":"Modellierte Kosten pro 100 km","Provisional range from aggregated trips":"Vorläufige Reichweite aus zusammengefassten Fahrten",
 "Previous driving average":"Ø vorherige Fahrten","Reference is based on earlier completed trips, not a measurement of this trip.":"Vergleichswert aus früheren abgeschlossenen Fahrten, keine Messung dieser Fahrt.","Consumption is uncertain due to SOC resolution.":"Verbrauch ist ungenau: Die Akkustandsauflösung ist zu grob.","Provisional range":"Vorläufige Reichweite",
 "Learning samples":"Lernfahrten","Similar-temperature samples":"Fahrten bei ähnlicher Temperatur","Charge reference":"Ladereferenz",
 "EVCC session":"EVCC-Ladevorgang","Other charging":"Ladung ohne EVCC","In progress":"Läuft noch","Battery gain (estimated)":"Akku-Zuwachs (geschätzt)",
 "Verified EVCC session energy":"Bestätigte EVCC-Ladeenergie","Observed grid energy":"Gemessene Ladeenergie","Estimated grid energy":"Geschätzte Ladeenergie","Estimated losses":"Geschätzte Ladeverluste",
 "EVCC reported cost":"EVCC-Gesamtkosten","EVCC reported rate":"EVCC-Durchschnittspreis","PV share · EVCC":"PV-Anteil · EVCC",
 "Charging cost estimate":"Geschätzte Ladekosten","Merge with previous EVCC record":"Mit vorherigem EVCC-Eintrag zusammenführen","Confirm same physical charge":"Bestätigen: derselbe Ladevorgang","Merge failed":"Zusammenführung fehlgeschlagen","Merge saved":"Zusammenführung gespeichert","Only confirm if the vehicle remained connected for the same charging session. The latest whole EVCC bill is retained once.":"Nur bestätigen, wenn es wirklich derselbe physische Ladevorgang war. Die letzte EVCC-Gesamtabrechnung zählt einmal.","Cancel":"Abbrechen","Estimated cost, not a billing record.":"Geschätzte Kosten, kein Abrechnungsbeleg.",
 "Reported by EVCC. Charging losses are not added a second time.":"Von EVCC gemeldet. Ladeverluste werden nicht erneut aufgeschlagen.",
 "This value only covers the observed meter interval.":"Der Wert umfasst nur das beobachtete Messintervall.",
};
let uid=0;
export function studioDetails(owner,d,onCharging=null){
 const {mk,action,numberOf,readTripHistory,compareTemperatures,dateText,priceEditor,chargeSource,RANGE_BASIS}=d;
 const lang=()=>owner._hass?.locale?.language||owner._hass?.language||"en";
 const t=s=>String(lang()).startsWith("de")?DE[s]??owner.t(s):s;
 const nz=numberOf, f=(n,d=0)=>n===null?"—":new Intl.NumberFormat(lang(),{minimumFractionDigits:d,maximumFractionDigits:d}).format(n);
 const format=(n,u="",d=0)=>n===null?"—":f(n,d)+(u?" "+u:"");
 const money=(n,c,d=2)=>{if(n===null)return "—";try{return new Intl.NumberFormat(lang(),{style:"currency",currency:c,minimumFractionDigits:d,maximumFractionDigits:d}).format(n);}catch{return format(n,c,d);}};
 const stamp=end=>dateText(end,lang(),owner._hass?.config?.time_zone)??"—";
 const shortStamp=end=>{try{return new Intl.DateTimeFormat(lang(),{day:"numeric",month:"short",timeZone:owner._hass?.config?.time_zone}).format(end*1000);}catch{return stamp(end);}};
 const percent=n=>format(n,"%");
 const mark=(node,key,value)=>node.setAttribute(key,String(value));
 const card=mk("ha-card","studio-details"), head=mk("div","sd-head"), intro=mk("div"), name=mk("span","sd-eyebrow");
 const heading=mk("h2",undefined,t("Analysis"));
 const summary=mk("div","sd-inner"), kpis=mk("div","sd-kpis"), note=mk("p","sd-muted"), periods=mk("div","sd-period");
 periods.setAttribute("role","group");periods.setAttribute("aria-label",t("Period"));intro.append(name,heading);
 const tabs=mk("div","sd-tabs"), panel=mk("section","sd-inner sd-panel");const id="ev-details-"+ ++uid;
 panel.setAttribute("id",id);panel.setAttribute("role","tabpanel");tabs.setAttribute("role","tablist");tabs.setAttribute("aria-label",t("Statistics"));
 let current=null,currentKey="",days=30,tab="usage",picked=null,scope="all",lastInsightsTab="usage",mergePending=null,mergeBusy=false,mergeError="";
 const expanded=new Set();
 const tabOpts=[["usage","Consumption"],["trips","Trips"],["charges","Charging"]];
 const tabButtons=tabOpts.map(([key,label])=>{const b=action(t(label),"",()=>show(key,true));b.textContent=t(label);b.setAttribute("role","tab");b.setAttribute("id",id+"-"+key);b.setAttribute("aria-controls",id);return b;});
 tabs.append(...tabButtons);
 tabs.addEventListener("keydown",ev=>{
  if(scope==="charging")return;
  const n=current?.type==="hev"||scope==="insights"?2:3;
  let i=tabOpts.findIndex(([key])=>key===tab);
  if(ev.key==="ArrowRight")i=(i+1)%n;else if(ev.key==="ArrowLeft")i=(i+n-1)%n;else if(ev.key==="Home")i=0;else if(ev.key==="End")i=n-1;else return;
  ev.preventDefault();show(tabOpts[i][0],true);
 });
 const buttons=[7,30,90].map(n=>{const b=action(t(n+" days"),"",()=>{if(days===n)return;days=n;picked=null;draw();});b.textContent=t(n+" days");return b;});
 periods.append(...buttons);head.append(intro,periods);summary.append(head,kpis,note);card.append(summary,tabs,panel);
 const dataItem=(key,value)=>{const a=mk("div");a.append(mk("span","sd-muted",t(key)),mk("b",undefined,value));return a;};
 const hint=(str)=>mk("p","sd-muted sd-region-note",t(str));
 const grid=(items)=>{const a=mk("div","sd-data");a.append(...items.map(([l,v])=>dataItem(l,v)));return a;};
 const section=(title,sub,right)=>{const a=mk("div","sd-section-head"),left=mk("div");left.append(mk("h3",undefined,t(title)),mk("p","sd-muted",sub));a.append(left);if(right)a.append(right);return a;};
 const fold=(key,label,klass,sub,right)=>{
  const box=mk("details"),s=mk("summary",klass);
  if(klass){const a=mk("span",undefined,label);if(sub)a.append(mk("span","sd-muted",sub));s.append(a,mk("span","sd-right",right));}
  else s.textContent=t(label);
  box.open=expanded.has(key);box.addEventListener("toggle",()=>box.open?expanded.add(key):expanded.delete(key));box.append(s);
  box.setAttribute("data-record",key);return box;
 };
 const agg=(label,val,unit,foot)=>{const a=mk("div","sd-kpi"),v=mk("strong",undefined,val);
  if(unit)v.append(mk("span","sd-unit"," "+unit));
  a.append(mk("span","sd-caption",t(label)),v,mk("small",undefined,foot));return a;};
 const coverage=(n,km,label)=>f(n,1)+" "+t("of")+" "+f(km,1)+" km "+t(label);
 const stay=(next,focus=false)=>{tab=next; if(scope==="insights")lastInsightsTab=next;tabButtons.forEach((b,i)=>{const on=tabOpts[i][0]===tab;mark(b,"aria-selected",on);b.tabIndex=on?0:-1;if(on&&focus)b.focus?.();});panel.setAttribute("aria-labelledby",id+"-"+tab);};
 function show(next,focus=false,open){
  if(scope==="insights"&&next==="charges"){onCharging?.(open);return;}
  if(open)expanded.add(open);stay(next,focus);drawPanel();
 }
 function setScope(next,open){
  if(next!=="insights"&&next!=="charging")return;
  if(open)expanded.add(open);
  if(scope===next&&!open)return;
  scope=next;tab=scope==="charging"?"charges":lastInsightsTab;
  if(current)draw();
 }

 const tripKey=r=>"trip:"+(r.recordId??r.end);
 const chargeKey=r=>"charge:"+(r.record_id??r.end);
 const priced=r=>valid(r.allocatedCost)&&r.allocatedCoverage===100&&r.allocatedCurrency===current.currency;
 const rate=r=>positive(r.kwh)?100*r.kwh/r.km:null;
 function data(){
   const fresh=Date.now()/1000;
   return detailSummary(current.trips,current.charges,days,fresh,current.currency);
 }
 function draw(){
  if(!current)return;
  const s=data(),label=current.currency,hybrid=current.type!=="bev";
  const chargingOnly=scope==="charging";
  heading.textContent=chargingOnly?t("Charge log"):t("Analysis");
  kpis.hidden=note.hidden=chargingOnly||scope==="insights";tabs.hidden=chargingOnly;
  periods.hidden=chargingOnly&&current.type==="hev";
  tabButtons[2].hidden=current.type==="hev"||scope==="insights";
  tabs.style.gridTemplateColumns=tabButtons[2].hidden?"repeat(2,minmax(0,1fr))":"";
  if(!chargingOnly&&current.type==="hev"&&tab==="charges")tab="usage";
  name.textContent=current.name;
  buttons.forEach((b,i)=>mark(b,"aria-pressed",[7,30,90][i]===days));
  if(hybrid){
    const reading=(k)=>format(nz(owner._hass?.states?.[current.ids[k]]?.state),"km");
    kpis.replaceChildren(agg("Distance",s.trips.length?f(s.km):"—","km",s.trips.length+" "+t("trips")),
      agg("Reported electric range",reading("electric_range"),"",""),agg("Reported combustion range",reading("fuel_range"),"",""));
    note.textContent=t("Hybrid ranges and fuel values are reported by the vehicle. They are not combined or inferred from battery changes.");
  }else{
  kpis.replaceChildren(agg("Distance",s.trips.length?f(s.km):"—","km",s.trips.length+" "+t("trips")),
    agg("Avg. use",f(s.avg,1),"kWh/100 km",s.energyKm<s.km?coverage(s.energyKm,s.km,"with energy data"):t("Distance weighted")),
    agg(s.estimatedKm>0?"Estimated driving cost":"Avg. driving cost",f(s.estimatedKm>0?s.approximateAvg:s.avgCost,2),label+"/100 km",coverage(s.estimatedKm>0?s.approximateKm:s.coveredKm,s.km,s.estimatedKm>0?"with calculated or estimated costs":"priced")));
  note.textContent=t(s.estimatedKm>0?"Estimated and fully allocated trips are shown separately in the ledger. Approximate totals include priced and estimated trips only.":"Only fully priced trips count toward driving costs. Missing prices are not zero.");
  }
  stay(tab);
  if(chargingOnly){panel.removeAttribute("role");panel.removeAttribute("aria-labelledby");}
  else panel.setAttribute("role","tabpanel");
  drawPanel(s);
 }
 function drawPanel(s=data()){
  if(!current)return;
  if(tab==="usage")usage(s);
  if(tab==="trips")trips(s);
  if(tab==="charges"){
   if(current.type==="hev")panel.replaceChildren(hint("Charging history is not available for a hybrid without a plug."));
   else charges(s);
  }
 }
 function range(){
  const {attrs,hide,values,ids}=current;
  const a=mk("div");a.append(mk("h3",undefined,t("Range forecast")));
  const metrics=[["Range at 100%",format(nz(attrs.full_range),"km")]];
  if(ids.expected_consumption)metrics.push(["Predicted use",values[ids.expected_consumption]??"—"]);
  if(ids.average_consumption)metrics.push(["Recent average consumption",values[ids.average_consumption]??"—"]);
  a.append(grid(metrics));
  if(["learning_provisional","coarse_aggregate"].includes(attrs.range_basis))a.append(hint("Provisional range"));
  if(!hide){
   const b=fold("range","Why this range?");
   b.append(hint(t(RANGE_BASIS[attrs.range_basis]??"—")));
   for(const [key,value,unit] of [["Learning samples",attrs.learned_ranges,""],["Similar-temperature samples",attrs.comparable_temperature_samples,""],["Outdoor temperature",attrs.outside_temperature_c,"°C"]])
    if(nz(value)!==null)b.append(hint(t(key)+": "+format(nz(value),unit,unit?1:0)));
   if(attrs.charge_reference_source)b.append(hint(t("Charge reference")+": "+t(chargeSource(attrs.charge_reference_source))));
   a.append(b);
  }
  return a;
 }
 function usage(s){
  if(current.type!=="bev"){
    const metrics=[];
    for(const [label,k,u] of [["Fuel level","fuel_level","%"],["Reported fuel consumption","fuel_consumption","L/100 km"]]){
      const n=nz(owner._hass?.states?.[current.ids[k]]?.state);
      if(n!==null)metrics.push([label,format(n,u,1)]);
    }
    panel.replaceChildren(section("Consumption",""),...(metrics.length?[grid(metrics)]:[]),hint("Electric driving consumption and costs are not estimated from mixed hybrid trips."));
    return;
  }
  const graph=mk("div"), plots=[...s.measured].reverse();
  if(plots.length){
   const maximum=Math.max(15,Math.ceil(Math.max(...plots.map(rate))/15)*15);
   const desc=mk("div","sd-selection");desc.setAttribute("aria-live","polite");
   const chart=mk("div","sd-chart"),axis=mk("div","sd-axis"),plot=mk("div","sd-plot"), dates=mk("div","sd-dates sd-muted");
   axis.setAttribute("aria-hidden","true");axis.append(...[maximum,maximum*2/3,maximum/3,0].map(x=>mk("span",undefined,f(x))));
   const active=plots.find(r=>tripKey(r)===picked)??plots.at(-1),selected=r=>shortStamp(r.end)+" · "+format(r.km,"km",1)+" · "+format(rate(r),"kWh/100 km",1)+(r.temp===null?"":" · "+format(r.temp,"°C",1));
   const bars=plots.map(r=>{
    const b=action(selected(r),"sd-bar",()=>{picked=tripKey(r);desc.textContent=selected(r);bars.forEach(x=>mark(x,"aria-pressed",x===b));});
    b.setAttribute("style","--height:"+Math.max(3,100*rate(r)/maximum)+"%");b.title=selected(r);mark(b,"aria-pressed",r===active);return b;
   });
   // Inside the same scroll container, span all columns (including offscreen bars).
   const average=mk("span","sd-average");average.setAttribute("style","--y:"+(100*s.avg/maximum)+"%;width:max(100%,"+(plots.length*27-3)+"px)");average.setAttribute("aria-hidden","true");
   plot.append(...bars,average);chart.append(axis,plot);dates.append(mk("span",undefined,shortStamp(plots[0].end)),mk("span",undefined,shortStamp(plots.at(-1).end)));
   desc.textContent=selected(active);
   graph.append(section("Consumption by trip","kWh/100 km · "+t("SOC-based raw readings")+" · "+t("Tap a bar for details"),mk("span","sd-legend","Ø "+f(s.avg,1))),chart,dates,desc);
  }else graph.append(section("Consumption by trip","kWh/100 km"),hint(s.trips.length?"No usable energy data in this period.":"No recorded trips in this period."));
  const quick=mk("div","sd-mini");
  for(const [label,r,key,tabId,value] of [["Last trip",s.trips[0],tripKey,"trips",r=>format(r.km,"km",1)],["Last charge",s.charges[0],chargeKey,"charges",r=>format(nz(r.observed_grid_kwh)??nz(r.estimated_grid_kwh),"kWh",1)]]){
   if(!r)continue;
   const b=action(t(label),"",()=>show(tabId,true,key(r)));
   b.append(mk("span","sd-muted",t(label)),mk("span",undefined,value(r)+" · "+shortStamp(r.end)+" ›"));quick.append(b);
  }
  const compare=fold("temperatures","Cold / warm comparison"),bands=compareTemperatures(s.trips);
  compare.append(hint("Comparable trip distances only. Cold: up to 5 °C. Warm: 15 °C and above."));
  if(!bands.length)compare.append(hint("This period needs at least three cold and three warm trips of a similar distance."));
  for(const x of bands){compare.append(hint(f(x.low)+"–"+f(x.high)+" km"),grid([["Cold",format(x.cold,"kWh/100 km",1)+" · "+x.coldCount+" "+t("trips")],["Warm",format(x.warm,"kWh/100 km",1)+" · "+x.warmCount+" "+t("trips")]]));}
  panel.replaceChildren(graph,...(quick.children.length?[quick]:[]),compare,range(),hint("Limited to the last 40 retained trips and 40 charging records."));
 }
 function activeTrip(){
  const d=current.display;
  if(!d||!["active","finishing"].includes(d.phase))return null;
  const box=fold("active-trip",d.phase==="active"?"Current trip":"Finishing trip");
  const values=[["Distance",format(nz(d.km),"km",1)],["Duration",format(nz(d.min),"min",0)]];
  if(current.type==="bev"){
   const raw=nz(d.consumption),model=nz(d.estimated_consumption),ref=nz(d.reference_consumption),refKm=nz(d.reference_km);
   if(raw!==null)values.push(["Raw SOC estimate",format(raw,"kWh/100 km",1)]);
   if(model!==null)values.push(["Model estimated consumption",format(model,"kWh/100 km",1)]);
   if(ref!==null&&positive(refKm))values.push(["Previous driving average",format(ref,"kWh/100 km",1)+" · "+format(refKm,"km",0)]);
   const actual=nz(d.cost_per_100km),rough=nz(d.estimated_trip_cost_per_100km);
   const rawCost=actual??rough,currency=(actual!==null?d.currency:d.estimated_trip_currency)??current.currency;
   if(rawCost!==null){
     values.push([model!==null&&raw===null?"Modeled cost per 100 km":"Raw cost per 100 km",(model!==null&&raw===null?"≈ ":"")+money(rawCost,currency)]);
     if(model!==null&&positive(raw)){
       values.push(["Modeled cost per 100 km","≈ "+money(rawCost*model/raw,currency)]);
       if(positive(nz(d.km)))values.push(["Modeled total cost","≈ "+money(rawCost*model/raw*d.km/100,currency)]);
     }else{
       const total=nz(actual!==null?d.allocated_cost:d.estimated_trip_cost);
       if(total!==null)values.push(["Total trip cost",(actual===null?"≈ ":"")+money(total,currency)]);
     }
   }
   if(actual===null&&rough!==null)box.append(hint(t(d.estimated_trip_cost_basis==="manual_tariff"?"Manual trip price":d.estimated_trip_cost_basis==="partial_mix"?"Partial battery mix":d.estimated_trip_cost_basis==="modelled_mix"?"Modelled battery mix":"Replacement tariff")+(d.estimated_trip_cost_basis==="partial_mix"&&nz(d.estimated_trip_price_coverage)!==null?" ("+percent(nz(d.estimated_trip_price_coverage))+")":"")));
   if(d.low_soc_resolution===true)box.append(hint("Consumption is uncertain due to SOC resolution."));
  }
  box.append(grid(values));return box;
 }
 function trips(s){
  const active=activeTrip();
  const list=s.trips.map(r=>{
   const full=priced(r),rough=!full?roughCost(r,current.currency):null,cost=full?money(r.allocatedCost,current.currency):rough!==null?"≈ "+money(rough,current.currency):t("Not priced"),start=nz(r.startSoc),end=nz(r.endSoc);
   const mixed=current.type!=="bev";
   const b=fold(tripKey(r),stamp(r.end)+" · "+format(r.km,"km",1),"sd-row",mixed?"":(r.estimatedConsumption!==null?"≈ "+format(r.estimatedConsumption,"kWh/100 km",1):format(rate(r),"kWh/100 km",1)),mixed?"":cost);
   if(mixed){b.append(grid([["Duration",format(r.min,"min")],["Outdoor temperature",format(r.temp,"°C",1)]]));return b;}
   const metrics=[["Duration",format(r.min,"min")],["Outdoor temperature",format(r.temp,"°C",1)],["Battery energy",format(r.kwh,"kWh",2)],["Allocated cost per 100 km",full?money(100*r.allocatedCost/r.km,current.currency):"—"]];
   if(current.type==="bev"&&start!==null&&start>=0&&start<=100&&end!==null&&end>=0&&end<=100)metrics.push(["Battery level",percent(start)+" → "+percent(end)]);
   if(rough!==null)metrics.push(["Estimated cost per 100 km","≈ "+money(r.estimatedRate,current.currency)]);
   if(r.estimatedConsumption!==null){
     const raw=rate(r),rawCost=full&&positive(r.km)?100*r.allocatedCost/r.km:rough!==null?r.estimatedRate:null;
     metrics.push(["Model estimated consumption",format(r.estimatedConsumption,"kWh/100 km",1)],["Raw SOC estimate",format(raw,"kWh/100 km",1)]);
     if(positive(raw)&&rawCost!==null&&Number.isFinite(rawCost)){
       metrics.push(["Raw cost per 100 km",money(rawCost,current.currency)],["Modeled cost per 100 km","≈ "+money(rawCost*r.estimatedConsumption/raw,current.currency)],["Modeled total cost","≈ "+money(rawCost*r.estimatedConsumption/raw*r.km/100,current.currency)]);
     }
   }
   if(r.referenceConsumption!==null&&positive(r.referenceKm))metrics.push(["Previous driving average",format(r.referenceConsumption,"kWh/100 km",1)+" · "+format(r.referenceKm,"km",0)]);
   b.append(grid(metrics));
   if(rough!==null)b.append(hint(t(r.estimatedBasis==="manual_tariff"?"Manual trip price":r.estimatedBasis==="partial_mix"?"Partial battery mix":r.estimatedBasis==="modelled_mix"?"Modelled battery mix":"Replacement tariff")+(r.estimatedBasis==="partial_mix"&&r.estimatedCoverage!==null?" ("+percent(r.estimatedCoverage)+")":"")));
   if(r.referenceConsumption!==null&&positive(r.referenceKm))b.append(hint("Reference is based on earlier completed trips, not a measurement of this trip."));
   if(r.lowResolution===true||(r.lowResolution===null&&start!==null&&end!==null&&Number.isInteger(start)&&Number.isInteger(end)&&start-end>=0&&start-end<=2))b.append(hint("Consumption is uncertain due to SOC resolution."));
   b.append(hint(full?"Cost from the energy mix at the time of the trip.":"A reliable cost is missing for at least part of this trip."));
   const editor=current.type==="bev"&&r.kwh!==null?priceEditor(owner,owner._hass,current.id,"trip",r.recordId,r.price,r.currency,t):null;
   if(editor||r.cost!==null){const p=mk("div");p.append(hint(t("Replacement cost estimate")+": "+money(r.cost,r.currency??current.currency)));if(editor)p.append(editor);b.append(p);}
   return b;
  });
  const monthly=fold("totals","Battery and driving totals"),metrics=[];
  for(const [label,id] of [["Total driving energy",current.ids.driving_energy],["Battery energy price",current.ids.ledger_price_per_kwh],["Battery energy value",current.ids.ledger_battery_value],["Battery price coverage",current.ids.ledger_price_coverage],["Lifetime allocated driving cost",current.ids.ledger_total_cost]])if(id)metrics.push([label,current.values[id]??"—"]);
  if(metrics.length)monthly.append(grid(metrics));
  const roughSummary=current.type==="bev"&&s.estimatedKm>0?[grid([["Estimated average cost","≈ "+money(s.approximateAvg,current.currency)+"/100 km"],["Distance",coverage(s.approximateKm,s.km,"with calculated or estimated costs")]])]:[];
  panel.replaceChildren(section("Trip log",s.trips.length+" "+t("trips")+" · "+t("Newest first")),...(active?[active]:[]),...list,...roughSummary,...(!list.length?[hint("No recorded trips in this period.")]:[]),...(metrics.length?[monthly]:[]));
 }
 function mergeCandidate(newer,older){
   if(!newer||!older||[newer,older].some(r=>r.source!=="evcc"||!Number.isInteger(r.record_id)))return false;
   const a=nz(older.start_soc),b=nz(older.end_soc),c=nz(newer.start_soc),d=nz(newer.end_soc);
   return [a,b,c,d].every(n=>n!==null&&n>=0&&n<=100)&&a<=b&&b<=d&&c<=d&&(Math.abs(c-a)<=.1||Math.abs(c-b)<=1)&&
     valid(older.km)&&valid(newer.km)&&Math.abs(older.km-newer.km)<=.1&&valid(older.end)&&valid(newer.start)&&
     newer.start>=older.end&&newer.start-older.end<=1800&&older.capacity_kwh===newer.capacity_kwh&&older.efficiency===newer.efficiency&&older.currency===newer.currency;
 }
 function mergeControl(b,r,older){
   if(!mergeCandidate(r,older)||typeof owner._hass?.callService!=="function")return;
   const entry=current.id,key=entry+":"+older.record_id+":"+r.record_id;
   const box=mk("div","price-editor");
   if(mergePending!==key){
     const ask=action(t("Merge with previous EVCC record"),"",()=>{mergePending=key;mergeError="";expanded.add(chargeKey(r));drawPanel();});ask.textContent=t("Merge with previous EVCC record");ask.style.gridColumn="1/-1";box.append(ask);
   }else{
     box.append(hint("Only confirm if the vehicle remained connected for the same charging session. The latest whole EVCC bill is retained once."));
     const cancel=action(t("Cancel"),"",()=>{mergePending=null;mergeError="";drawPanel();});cancel.textContent=t("Cancel");
     const confirm=action(t("Confirm same physical charge"),"",async()=>{
       if(mergeBusy||current?.id!==entry||mergePending!==key)return;
       mergeBusy=true;confirm.disabled=true;cancel.disabled=true;
       try{
         await owner._hass.callService("ev_analytics","merge_evcc_charge",{entry_id:entry,older_record_id:older.record_id,newer_record_id:r.record_id,confirmed_same_session:true});
         mergePending=null;mergeError="";
       }catch(error){mergeError=t("Merge failed")+(error?.message?": "+error.message:"");}
       finally{mergeBusy=false;if(current?.id===entry)drawPanel();}
     });confirm.textContent=t("Confirm same physical charge");confirm.disabled=cancel.disabled=mergeBusy;box.append(cancel,confirm);
     if(mergeError)box.append(mk("p","sd-muted hint",mergeError));
   }
   b.append(box);
 }
 function charges(s){
  const list=s.charges.map((r,index)=>{
   const evcc=r.source==="evcc",currency=r.currency??current.currency,stored=nz(r.stored_kwh),gridEst=nz(r.estimated_grid_kwh),observed=nz(r.observed_grid_kwh);
   const reported=evcc?nz(r.evcc_reported_cost):null,numericCost=reported??nz(r.analytics_cost);
   const cost=numericCost===null?t("Not priced"):(reported===null?"≈ ":"")+money(numericCost,currency);
   const src=evcc?t("EVCC session"):t(chargeSource(r.source));
   const partial=r.meter_partial||(observed!==null&&stored!==null&&observed<stored);
   const verified=nz(r.verified_evcc_grid_kwh);
   const useEstimate=verified===null&&gridEst!==null&&(observed===null||partial);
   const title=stamp(r.end)+" · "+(useEstimate?"≈ ":"")+format(verified??(useEstimate?gridEst:observed??gridEst),"kWh",1);
   const b=fold(chargeKey(r),title,"sd-row",src+(r.status!=="closed"&&r.status?" · "+t("In progress"):""),cost);
   const metrics=[["Battery level",percent(nz(r.start_soc))+" → "+percent(nz(r.end_soc))],["Battery gain (estimated)",format(stored,"kWh",1)]];
   if(verified!==null)metrics.push(["Verified EVCC session energy",format(verified,"kWh",1)]);
   if(observed!==null)metrics.push(["Observed grid energy",format(observed,"kWh",1)]);
   if(gridEst!==null)metrics.push(["Estimated grid energy",format(gridEst,"kWh",1)]);
   if(!evcc&&gridEst!==null&&stored!==null&&gridEst>=stored)metrics.push(["Estimated losses",format(gridEst-stored,"kWh",1)]);
   if(reported!==null)metrics.push(["EVCC reported cost",money(reported,currency)]);
   else if(numericCost!==null)metrics.push(["Charging cost estimate",money(numericCost,currency)]);
   if(nz(r.evcc_reported_rate)!==null)metrics.push(["EVCC reported rate",format(nz(r.evcc_reported_rate),currency+"/kWh",3)]);
   if(evcc&&nz(r.evcc_pv_share)!==null)metrics.push(["PV share · EVCC",percent(nz(r.evcc_pv_share))]);
   b.append(grid(metrics));
   if(observed!==null)b.append(hint("This value only covers the observed meter interval."));
   if(reported!==null)b.append(hint("Reported by EVCC. Charging losses are not added a second time."));
   else if(numericCost!==null)b.append(hint("Estimated cost, not a billing record."));
   if(!evcc&&gridEst!==null){const e=priceEditor(owner,owner._hass,current.id,"charge",r.record_id,r.price_per_kwh,r.currency,t);if(e)b.append(e);}
   // Never automatically join separate plug-ins. Offer an explicit correction
   // only for the two newest candidate records of the selected vehicle.
   if(index===0&&Math.max(...current.charges.map(x=>x.record_id??0))===r.record_id&&s.charges[1])mergeControl(b,r,s.charges[1]);
   return b;
  });
  panel.replaceChildren(scope==="charging"?mk("p","sd-muted",s.charges.length+" · "+t("Newest first")):section("Charge log",s.charges.length+" · "+t("Newest first")),...list,...(!list.length?[hint("No charging events in this period.")]:[]));
 }
 return {card,panel,show,setScope,
  getNavigation(){return {days,lastInsightsTab};},
  restoreNavigation(nav){days=nav.days;lastInsightsTab=nav.lastInsightsTab;},
  update(group,c,ids,values,attrs){
  const h=owner._hass,chargeState=h?.states?.[ids.charge_history],tripState=h?.states?.[ids.trip_history];
  const charges=chargeState&&!["unknown","unavailable"].includes(chargeState.state)&&Array.isArray(chargeState.attributes?.charges)?chargeState.attributes.charges.slice(-40):[];
  const trips=tripState&&!["unknown","unavailable"].includes(tripState.state)?readTripHistory(h,ids.trip_history):[];
  const display=tripState&&!["unknown","unavailable"].includes(tripState.state)?tripState.attributes?.display_trip:null;
  const next={id:group.id,name:group.name,type:group.vehicleType??"bev",hide:!!c.hide_range_explanation,ids,values,attrs,trips,charges,display,currency:h?.config?.currency||"EUR"};
  const a={full_range:attrs.full_range,range_basis:attrs.range_basis,learned_ranges:attrs.learned_ranges,comparable_temperature_samples:attrs.comparable_temperature_samples,outside_temperature_c:attrs.outside_temperature_c,charge_reference_source:attrs.charge_reference_source};
  const shown=Object.fromEntries(["driving_energy","ledger_price_per_kwh","ledger_battery_value","ledger_price_coverage","ledger_total_cost","expected_consumption","average_consumption","electric_range","fuel_range","fuel_level","fuel_consumption"].map(k=>[k,values[ids[k]]]));
  const key=JSON.stringify([next.id,next.name,next.type,next.hide,trips,charges,display,next.currency,a,shown,Math.floor(Date.now()/86400000)]);
  if(currentKey!==key){
    const keep=owner.shadowRoot?.activeElement,selection=keep?.getAttribute("aria-label");
    const parent=keep?.closest?.("[data-record]"), record=parent?.getAttribute("data-record");
    if(record&&parent.open)expanded.add(record);
    current=next;currentKey=key;draw();
    if(record&&keep){
     const replacement=[...panel.querySelectorAll("[data-record]")].find(x=>x.getAttribute("data-record")===record);
     (selection?[...(replacement?.querySelectorAll("[aria-label]")??[])].find(el=>el.getAttribute("aria-label")===selection):replacement?.querySelector("summary"))?.focus?.({preventScroll:true});
    }
   }
 }};
}
