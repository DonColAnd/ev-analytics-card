/* Image-relative control layout. This module only edits Lovelace configuration;
 * editor markers never dispatch Home Assistant control or more-info events. */
const position=(value,fallback)=>{
  if(value===null||value===undefined||value===""||!Number.isFinite(Number(value)))return fallback;
  return Math.min(95,Math.max(5,Number(value)));
};
const safeEntity=v=>typeof v==="string"&&/^(sensor|binary_sensor|switch|lock|cover|button|climate|select|number|light|input_boolean|input_number|input_select)\.[a-z0-9_]+$/.test(v);
const safeIcon=v=>typeof v==="string"&&/^mdi:[a-z0-9-]+$/.test(v)?v:"mdi:information-outline";

export const GLOBAL_STUDIO_FIELDS=["vehicle","image_scale","image_offset","interior_scale","interior_offset","animation_speed","normal_color","active_color","pv_color","accent_color","hide_temperatures","hide_location","map_history_hours","hide_odometer","hide_analytics","hide_controls","hide_charging_info","hide_range_explanation"];
export function studioSettings(config,group){
  // Top-level entity/image/marker settings belong only to a single vehicle.
  // Never reuse another vehicle's control when this group has no mapped entity.
  return {...Object.fromEntries(GLOBAL_STUDIO_FIELDS.filter(k=>k!=="vehicle"&&config[k]!==undefined).map(k=>[k,config[k]])),...group.settings};
}

export function markerLayout(settings,defaults){
  const c=settings??{}, out=[];
  for(const [id,control,label,icon,x,y,secure,type] of defaults){
    if(c["hide_marker_"+id])continue;
    if(id==="windows_all"){
      const entries=[["windows_open_all","Open all windows","mdi:window-open"],["windows_close_all","Close all windows","mdi:window-closed"]].filter(([key])=>typeof c[key]==="string"&&c[key].startsWith("button.")).map(([key,label,icon])=>({entity:c[key],label,icon,hideValue:true}));
      // Do not guess which direction a duplicated button represents.
      const windowControls=entries.length>1&&entries[0].entity===entries[1].entity?[]:entries;
      const cover=typeof c.windows_control==="string"&&c.windows_control.startsWith("cover.")?c.windows_control:null;
      if(windowControls.length||cover)out.push({key:id,id,entity:windowControls[0]?.entity??cover,display:c.windows??(windowControls.length?null:cover),label,icon,secure,type,
        x:position(c["marker_"+id+"_x"],x),y:position(c["marker_"+id+"_y"],y),xKey:"marker_"+id+"_x",yKey:"marker_"+id+"_y",...(windowControls.length?{windowControls}: {})});
      continue;
    }
    const entity=c[control]??c[id],display=id==="lock"?(c[id]??entity):entity?.startsWith("button.")?(c[id]??entity):entity;
    if(!entity)continue;
    out.push({key:id,id,entity,display,label,icon,secure,type,
      x:position(c["marker_"+id+"_x"],x),y:position(c["marker_"+id+"_y"],y),
      xKey:"marker_"+id+"_x",yKey:"marker_"+id+"_y"});
  }
  // One handle per physical seat when both independent comfort entities are mapped.
  // Keep the heating position as the anchor; individual hide settings still apply.
  for(const [heatId,ventId,label] of [["front_left_seat","front_left_vent","Driver seat"],["front_right_seat","front_right_vent","Passenger seat"]]){
    const heat=out.find(m=>m.id===heatId),vent=out.find(m=>m.id===ventId);
    if(!heat||!vent)continue;
    // A previous ventilation-only marker may already have a custom position.
    // Keep it when heating is added later, unless a heating position was set.
    heat.x=position(c[heat.xKey],position(c[vent.xKey],heat.x));
    heat.y=position(c[heat.yKey],position(c[vent.yKey],heat.y));
    if(heat.entity!==vent.entity)Object.assign(heat,{label,icon:"mdi:car-seat",seatControls:[heat,vent].map(({entity,display,label,icon,id})=>({entity,display,label,icon,id}))});
    out.splice(out.indexOf(vent),1);
  }
  for(const [index,m] of (c.markers??[]).entries()){
    out.push({key:"custom_"+index,id:"custom",entity:m.control??m.entity,display:m.entity,label:m.label,icon:safeIcon(m.icon),secure:true,type:"",
      x:position(m.x,50),y:position(m.y,50),customIndex:index});
  }
  for(let i=1;i<=3;i++){
    const prefix="extra_"+i+"_",entity=c[prefix+"entity"],control=c[prefix+"control"];
    if(!safeEntity(entity)||control&&!safeEntity(control))continue;
    out.push({key:"extra_"+i,id:"custom",entity:control??entity,display:entity,
      label:typeof c[prefix+"label"]==="string"&&c[prefix+"label"].trim()?c[prefix+"label"]:"Custom "+i,
      icon:safeIcon(c[prefix+"icon"]),secure:true,type:"",
      x:position(c[prefix+"x"],20*i),y:position(c[prefix+"y"],85),xKey:prefix+"x",yKey:prefix+"y"});
  }
  return out;
}

export function canvasPoint(rect,x,y){
  if(!(rect?.width>0&&rect?.height>0)||![x,y,rect.left,rect.top].every(Number.isFinite))return null;
  return {x:Math.round(position(100*(x-rect.left)/rect.width,50)*10)/10,y:Math.round(position(100*(y-rect.top)/rect.height,50)*10)/10};
}
export function vehicleFields(config,soc,fields){
  if(!soc)return config;
  return {...config,vehicles:{...(config.vehicles??{}),[soc]:{...(config.vehicles?.[soc]??{}),...fields}}};
}
export function placeMarker(config,group,marker,x,y){
  const next={x:position(x,marker.x),y:position(y,marker.y)};
  const patch=marker.customIndex!==undefined?{markers:(group.settings.markers??[]).map((m,i)=>i===marker.customIndex?{...m,...next}:m)}:
    {[marker.xKey]:next.x,[marker.yKey]:next.y};
  return vehicleFields(config,(group.anchor??group.entities.soc),patch);
}

/* Both the dashboard and the layout editor use the same picture frame.
 * Its dimensions follow the image, rather than a fixed-ratio object-fit box.
 * Markers use percentages of that frame, including transparent image padding. */
export const FRAME_CSS=`
.image-bound{position:relative;display:grid;place-items:center;min-width:0;width:fit-content;max-width:100%;margin:auto}
.image-bound:not([data-generic="true"]){width:min(100%,calc(var(--frame-height,430px) * var(--frame-ratio,.5) * var(--top-scale,1)))}
.image-bound>img{display:block;width:100%;height:auto;max-width:100%;grid-area:1/1;border-radius:0;pointer-events:none;-webkit-user-drag:none}
.image-bound[data-cutout="true"]>img{opacity:0}
.image-bound>canvas{display:block;width:100%;height:auto;grid-area:1/1;pointer-events:none}
.image-bound[data-generic="true"]{width:min(78%,calc(var(--frame-height,430px) * .5 * var(--top-scale,1)));aspect-ratio:1/2}
.image-bound[data-generic="true"]>img{display:none}
.generic-top{position:absolute;inset:2% 5%;border:2px solid var(--divider-color,#999);border-radius:32% 32% 25% 25%;background:var(--secondary-background-color,rgba(127,127,127,.09));display:grid;place-items:center;overflow:hidden}
.generic-top:before{content:"";position:absolute;inset:19% 14% 18%;border:2px solid var(--divider-color,#999);border-radius:24% 24% 18% 18%;background:linear-gradient(to bottom,transparent 9%,rgba(127,127,127,.17) 10%,rgba(127,127,127,.17) 26%,transparent 27%,transparent 76%,rgba(127,127,127,.17) 77%,rgba(127,127,127,.17) 91%,transparent 92%)}
.generic-top:after{content:"";position:absolute;inset:40% 15% 23%;background:linear-gradient(to right,rgba(127,127,127,.22) 46%,transparent 46%,transparent 54%,rgba(127,127,127,.22) 54%);border-radius:12%}
.image-bound:not([data-generic="true"])>.generic-top{display:none}
`;
// Only remove light, low-chroma pixels connected to the outside of an opaque
// studio background. Never touch isolated highlights, the interior or existing
// alpha. Preserve the full canvas (and thus every saved marker coordinate).
export function clearLightBackground(pixels,w,h){
  if(w<8||h<8||pixels.length!==w*h*4)return false;
  const neutral=(i,minimum)=>Math.min(pixels[i],pixels[i+1],pixels[i+2])>=minimum&&Math.max(pixels[i],pixels[i+1],pixels[i+2])-Math.min(pixels[i],pixels[i+1],pixels[i+2])<=32;
  // Require a uniformly light opaque background at all four corners.
  const pad=Math.max(1,Math.floor(Math.min(w,h)*.014));
  let light=0,count=0;
  for(const x0 of [0,w-pad])for(const y0 of [0,h-pad])for(let y=y0;y<y0+pad;y++)for(let x=x0;x<x0+pad;x++){
    const i=(y*w+x)*4;count++;if(pixels[i+3]<250)return false;if(neutral(i,170))light++;
  }
  if(light/count<.94)return false;
  const size=w*h,seen=new Uint8Array(size),queue=new Int32Array(size);
  let head=0,tail=0;
  const add=idx=>{
    if(seen[idx])return;seen[idx]=1;
    const i=idx*4;if(pixels[i+3]<250||!neutral(i,158))return;
    queue[tail++]=idx;
  };
  for(let x=0;x<w;x++){add(x);add((h-1)*w+x);}
  for(let y=1;y<h-1;y++){add(y*w);add(y*w+w-1);}
  while(head<tail){
    const idx=queue[head++],x=idx%w;
    if(x>0)add(idx-1);if(x<w-1)add(idx+1);if(idx>=w)add(idx-w);if(idx<size-w)add(idx+w);
  }
  // Reject implausibly tiny or nearly full-image masks before changing pixels.
  if(tail<size*.025||tail>size*.82)return false;
  for(let j=0;j<tail;j++){const i=queue[j]*4;pixels[i+3]=0;}
  return true;
}
function renderCutout(elem,frame,img){
  try{
    const factor=Math.min(1,1400/Math.max(img.naturalWidth,img.naturalHeight));
    const canvas=elem("canvas");canvas.width=Math.max(1,Math.round(img.naturalWidth*factor));canvas.height=Math.max(1,Math.round(img.naturalHeight*factor));
    const ctx=canvas.getContext?.("2d",{willReadFrequently:true});if(!ctx)return;
    ctx.drawImage(img,0,0,canvas.width,canvas.height);const data=ctx.getImageData(0,0,canvas.width,canvas.height);
    if(!clearLightBackground(data.data,canvas.width,canvas.height))return;
    ctx.putImageData(data,0,0);canvas.setAttribute("aria-hidden","true");frame.append(canvas);frame.setAttribute("data-cutout","true");
  }catch{ /* restricted/unsupported canvas: retain original, never break controls */ }
}
export function makeImageFrame(elem,path,alt,keepBackground=false){
  const frame=elem("div",undefined,"image-bound");
  frame.setAttribute("data-generic","true");
  const placeholder=elem("div",undefined,"generic-top");
  placeholder.setAttribute("aria-label","Generic vehicle top view");
  frame.append(placeholder);
  if(path){
    const img=elem("img");img.alt=alt;img.draggable=false;
    img.addEventListener("load",()=>{
      const ratio=img.naturalWidth/img.naturalHeight;
      if(Number.isFinite(ratio)&&ratio>0){
        frame.setAttribute("style","--frame-ratio:"+ratio);
        frame.setAttribute("data-generic","false");
        if(!keepBackground)renderCutout(elem,frame,img);
      }
    });
    img.addEventListener("error",()=>{frame.removeAttribute("style");frame.setAttribute("data-generic","true");});
    frame.append(img);img.src=path;
  }
  return frame;
}

const EDITOR_CSS=FRAME_CSS+`
:host{display:block;color:var(--primary-text-color);font:inherit}*{box-sizing:border-box}
.panel{display:grid;gap:12px;padding:12px;border:1px solid var(--divider-color,#8886);border-radius:12px;margin:12px 0}
h3,p{margin:0}p{font-size:.88rem;line-height:1.4;color:var(--secondary-text-color,#777)}
label{display:grid;gap:4px;font-size:.86rem}select,input,button{font:inherit;color:inherit;background:var(--card-background-color,#fff);border:1px solid var(--divider-color,#aaa);border-radius:6px;min-height:44px;padding:6px;min-width:0}
select,input{width:100%}button:focus-visible,select:focus-visible,input:focus-visible{outline:2px solid var(--primary-color,#168bd0);outline-offset:2px}
.preview{display:grid;place-items:center;padding:20px;min-width:0;background:var(--secondary-background-color,rgba(127,127,127,.06));border-radius:12px;min-height:125px}
.preview .image-bound{max-width:100%}.handle{position:absolute;left:var(--x);top:var(--y);transform:translate(-50%,-50%);width:44px;height:44px;padding:7px;display:grid;place-items:center;border-radius:50%;background:#162431e8;color:white;border:2px solid #fff9;box-shadow:0 2px 6px #0005;touch-action:none;cursor:grab;user-select:none;-webkit-user-select:none}
.handle[aria-pressed=true]{background:var(--primary-color,#1976d2);z-index:3;box-shadow:0 0 0 2px #fff,0 0 0 5px #1688cc88}.handle ha-icon{--mdc-icon-size:20px;pointer-events:none}.handle:active{cursor:grabbing}
.axes{display:grid;grid-template-columns:1fr 1fr;gap:9px}
details{border-top:1px solid var(--divider-color,#9996);padding-top:10px}summary{cursor:pointer;font-weight:600;min-height:38px;line-height:1.4}ha-form{display:block;padding:8px 0}
`;
const copy=v=>JSON.parse(JSON.stringify(v));
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
export function createMarkerEditor({elem,icon,ultraVehicles,validateUltra,defaults,form}){
  return class MarkerEditor extends HTMLElement {
    constructor(){
      super();const root=this.attachShadow({mode:"open"});this.config={};this.formInfo=form();
      this.panel=elem("section",undefined,"panel");
      this.car=elem("select");this.car.addEventListener("change",()=>{this.vehicle=this.car.value;this.marker=null;this.refresh(true);});
      this.choice=elem("select");this.choice.addEventListener("change",()=>{this.marker=this.choice.value;this.selectMarker();});
      this.preview=elem("div",undefined,"preview");this.hint=elem("p");
      this.x=elem("input");this.y=elem("input");
      for(const field of [this.x,this.y]){field.type="number";field.min="5";field.max="95";field.step="0.1";field.addEventListener("change",()=>this.commitNumeric());}
      const label=(title,field)=>{const l=elem("label");l.append(elem("span",title),field);return l;};
      const axes=elem("div",undefined,"axes");axes.append(label("Horizontal from left (%)",this.x),label("Vertical from top (%)",this.y));
      this.panel.append(elem("h3","Place controls on your top-view image"),elem("p","Choose a vehicle. Drag a marker onto the image or enter precise percentages below. This editor only changes dashboard layout; it cannot operate a vehicle."),label("Layout vehicle (not the display filter)",this.car),this.preview,label("Control",this.choice),axes,this.hint);
      this.general=elem("ha-form");this.vehicleForm=elem("ha-form");
      this.general.addEventListener("value-changed",e=>this.changeForm(e,false));
      this.vehicleForm.addEventListener("value-changed",e=>this.changeForm(e,true));
      const globalSection=elem("details");globalSection.append(elem("summary","Dashboard settings (including vehicle filter)"),this.general);
      const carSection=elem("details");carSection.append(elem("summary","Selected vehicle: images, entities and markers"),this.vehicleForm);
      this.nativeHint=elem("p","If Home Assistant's settings form does not load, use the YAML editor or re-open this card. The layout editor above works without it.");
      root.append(elem("style",EDITOR_CSS),this.panel,this.nativeHint,globalSection,carSection);
    }
    connectedCallback(){this.ensureForm();this.refresh(true);}
    async ensureForm(){
      if(window.customElements.get("ha-form")){this.nativeHint.hidden=true;return;}
      try{
        // HA's native tile editor loads the ha-form/selector bundles.
        if(!window.customElements.get("hui-tile-card")&&typeof window.loadCardHelpers==="function"){
          const helpers=await window.loadCardHelpers();helpers.createCardElement({type:"tile",entity:"sensor.ev_analytics_editor_preview"});
          if(window.customElements.whenDefined)await Promise.race([window.customElements.whenDefined("hui-tile-card"),new Promise(r=>setTimeout(r,1500))]);
        }
        await window.customElements.get("hui-tile-card")?.getConfigElement?.();
        if(window.customElements.whenDefined&&!window.customElements.get("ha-form"))await Promise.race([window.customElements.whenDefined("ha-form"),new Promise(r=>setTimeout(r,1500))]);
      }catch{ /* drag editor and YAML remain usable */ }
      this.nativeHint.hidden=!!window.customElements.get("ha-form");
      this.refresh(true);
    }
    setConfig(config){
      const checked=validateUltra(config);if(same(checked,this.config))return;
      this.config=copy(checked);this.refresh(true);
    }
    set hass(value){this._hass=value;this.general.hass=value;this.vehicleForm.hass=value;this.refresh(false);}
    emit(config){
      this.config=validateUltra(config);this.refresh(true);
      this.dispatchEvent(new CustomEvent("config-changed",{detail:{config:copy(this.config)},bubbles:true,composed:true}));
    }
    refresh(force=false){
      if(this.drag)return;
      const groups=ultraVehicles(this._hass,this.config);
      const group=groups.find(g=>(g.anchor??g.entities.soc)===this.vehicle)??groups[0];
      this.vehicle=group?.anchor??group?.entities.soc;this.group=group;
      const key=JSON.stringify([this.config,groups.map(g=>[g.anchor??g.entities.soc,g.name,g.settings]),this.vehicle]);
      if(!force&&key===this.key)return;this.key=key;
      this.car.replaceChildren(...groups.map(g=>{const o=elem("option",g.name);o.value=g.anchor??g.entities.soc;return o;}));this.car.value=this.vehicle??"";this.car.disabled=!groups.length;
      this.markers=group?markerLayout(studioSettings(this.config,group),defaults):[];
      this.marker=this.markers.some(m=>m.key===this.marker)?this.marker:this.markers[0]?.key;
      this.frame=makeImageFrame(elem,group?.settings.interior_image,group?group.name+" top-view":"Generic vehicle top-view",group?.settings.keep_topview_background===true);
      this.buttons=new Map();
      for(const m of this.markers){
        const b=elem("button",undefined,"handle");b.type="button";b.title=m.label;b.setAttribute("aria-label",m.label+" – select or drag to position");b.append(icon(m.icon));this.moveVisual(b,m);
        b.addEventListener("click",()=>{this.marker=m.key;this.selectMarker();});
        b.addEventListener("pointerdown",e=>this.beginDrag(e,b,m));
        b.addEventListener("pointermove",e=>this.moveDrag(e));
        b.addEventListener("pointerup",e=>this.finishDrag(e,false));
        b.addEventListener("pointercancel",e=>this.finishDrag(e,true));
        b.addEventListener("lostpointercapture",e=>this.finishDrag(e,true));
        b.addEventListener("keydown",e=>{
          const move={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]}[e.key];if(!move)return;e.preventDefault();e.stopPropagation();
          const step=e.shiftKey?5:1;this.marker=m.key;this.emit(placeMarker(this.config,this.group,m,m.x+move[0]*step,m.y+move[1]*step));
          this.buttons.get(m.key)?.focus?.();
        });
        this.buttons.set(m.key,b);this.frame.append(b);
      }
      this.choice.replaceChildren(...this.markers.map(m=>{const o=elem("option",m.label);o.value=m.key;return o;}));
      this.preview.replaceChildren(this.frame);
      this.hint.textContent=!group?"Set up at least one EV Analytics vehicle first.":!this.markers.length?"Assign a control entity in Selected vehicle settings below.":group.settings.interior_image?"Coordinates are relative to the complete image, including transparent padding.":"No top-view image selected; the generic schematic shows your marker layout.";
      const duplicateSeats=[["front_left_seat","front_left_vent","Driver seat"],["front_right_seat","front_right_vent","Passenger seat"]].filter(([heat,vent])=>group?.settings[heat]&&group.settings[heat]===group.settings[vent]).map(([, , name])=>name);
      if(duplicateSeats.length)this.hint.textContent+=" "+duplicateSeats.join(" / ")+": the same entity is selected for heating and ventilation. Choose the separate heating and ventilation entities to get the combined seat menu.";
      if(group?.settings.windows_open_all&&group.settings.windows_open_all===group.settings.windows_close_all)this.hint.textContent+=" Use distinct open-all and close-all window buttons; the same entity cannot represent both directions.";
      this.selectMarker();
      this.syncForms();
    }
    selectMarker(){
      const m=this.markers.find(m=>m.key===this.marker);this.choice.value=m?.key??"";
      this.choice.disabled=this.x.disabled=this.y.disabled=!m;this.x.value=m?.x??"";this.y.value=m?.y??"";
      for(const [key,b] of this.buttons)b.setAttribute("aria-pressed",String(key===m?.key));
    }
    moveVisual(button,m){button.setAttribute("style","--x:"+m.x+"%;--y:"+m.y+"%");}
    beginDrag(e,button,m){
      if(this.drag||e.isPrimary===false||e.button!==0)return;
      const rect=this.frame.getBoundingClientRect();
      if(!(rect.width>0&&rect.height>0))return;
      e.stopPropagation();e.preventDefault();this.marker=m.key;this.selectMarker();
      this.drag={pointer:e.pointerId,button,marker:m,x:m.x,y:m.y,dx:e.clientX-(rect.left+m.x*rect.width/100),dy:e.clientY-(rect.top+m.y*rect.height/100)};
      button.setPointerCapture?.(e.pointerId);
    }
    moveDrag(e){
      const d=this.drag;if(!d||e.pointerId!==d.pointer)return;
      e.stopPropagation();e.preventDefault();
      const p=canvasPoint(this.frame.getBoundingClientRect(),e.clientX-d.dx,e.clientY-d.dy);if(!p)return;
      d.x=p.x;d.y=p.y;this.moveVisual(d.button,p);this.x.value=p.x;this.y.value=p.y;
    }
    finishDrag(e,cancel){
      const d=this.drag;if(!d||e.pointerId!==d.pointer)return;
      e.stopPropagation();e.preventDefault();
      if(!cancel)this.moveDrag(e);this.drag=null;
      if(cancel){this.moveVisual(d.button,d.marker);this.selectMarker();this.refresh(false);return;}
      if(d.x!==d.marker.x||d.y!==d.marker.y)this.emit(placeMarker(this.config,this.group,d.marker,d.x,d.y));
      else this.refresh(false);
    }
    commitNumeric(){
      const m=this.markers.find(m=>m.key===this.marker);
      if(!m)return;
      if(!String(this.x.value).trim()||!String(this.y.value).trim()||![this.x.value,this.y.value].every(v=>Number.isFinite(Number(v)))){this.selectMarker();return;}
      this.emit(placeMarker(this.config,this.group,m,this.x.value,this.y.value));
    }
    syncForms(){
      const g=this.group;
      const global=this.formInfo.schema.filter(f=>GLOBAL_STUDIO_FIELDS.includes(f.name));
      // Coordinates have a single editor: drag handles and the precise X/Y fields.
      // Native HA forms can emit a delayed or partial data snapshot while mappings
      // change; never let those snapshots overwrite the saved marker layout.
      const perCar=this.formInfo.schema.filter(f=>!GLOBAL_STUDIO_FIELDS.includes(f.name)&&!(/^(marker_.+|extra_[1-3])_[xy]$/.test(f.name)));
      const assign=(el,schema,source)=>{el.schema=schema;el.computeLabel=this.formInfo.computeLabel;el.data=Object.fromEntries(schema.filter(f=>source[f.name]!==undefined).map(f=>[f.name,source[f.name]]));el.hass=this._hass;};
      assign(this.general,global,this.config);this.vehicleForm.hidden=!g;
      if(g)assign(this.vehicleForm,perCar,g.settings);
      this.globalData=copy(this.general.data??{});this.carData=copy(this.vehicleForm.data??{});
    }
    changeForm(e,perCar){
      e.stopPropagation();if(perCar&&!this.group)return;
      const previous=perCar?this.carData:this.globalData;
      const value=e.detail?.value;if(!value||typeof value!=="object")return;
      const patch={};
      for(const field of (perCar?this.vehicleForm:this.general).schema){
        const k=field.name;if(!Object.hasOwn(value,k)||same(value[k],previous[k]))continue;
        patch[k]=value[k]??"";
      }
      // A replacement upload and explicit path are mutually exclusive.
      for(const k of ["image","interior_image"]){
        if(patch[k+"_upload"])patch[k]="";
        else if(patch[k])patch[k+"_upload"]="";
      }
      if(!Object.keys(patch).length)return;
      this.emit(perCar?vehicleFields(this.config,(this.group.anchor??this.group.entities.soc),patch):{...this.config,...patch});
    }
  };
}
