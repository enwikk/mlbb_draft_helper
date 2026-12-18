"use strict";
const LANES = ["EXP","Mid","Gold","Jungle","Roam"];
const $ = id => document.getElementById(id);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const normName = s => String(s ?? "").toLowerCase().replace(/[^a-z0-9]/g,"");
const tierPoints = {S:12,A:8,B:4,C:0,D:-4};
const STRATEGY_FIELDS = ["frontline","engage","cc","peel","sustain","burst","scaling","objective"];
let HEROES = [], HERO_BY_ID = new Map(), META_STATS = {}, META_INFO = {};
let loadState = "loading", metaError = false, draftSequence = [], historyStack = [], redoStack = [];
let selectedStepIndex = null, activeTab = "active", lastPhase = null, toastTimer;
const initialSettings = () => ({format:"ranked",rank:"4",side:"blue",lane:"all",role:"all",map:"revealing_wisps",metaProfile:"global"});
const freshDraft = (settings=initialSettings()) => ({
  allies:Array(5).fill(null),enemies:Array(5).fill(null),allyLanes:[...LANES],
  allyBans:Array(settings.format==="tournament"?5:Number(settings.rank)).fill(null),enemyBans:Array(settings.format==="tournament"?5:Number(settings.rank)).fill(null),
  skippedBans:[],youIndex:0,settings:{...settings}
});
let draft = freshDraft();
const freshFilters = () => ({role:"all",lane:"all",style:null,output:null,search:"",sort:"draft",showUnavailable:false});
let filterState = freshFilters();
const MAP_GUIDES = {
  revealing_wisps: {
    name: "Revealing Wisps",
    phases: ["Level 1–4: contest wisp information with your Roam, then use the reveal to choose safer gank routes.", "First Turtle: secure nearby vision before starting; use revealed approaches to punish a late enemy contest.", "Late game: use wisps to check objective entrances and deny surprise flanks before sieging."],
    tips: [
      "Use revealing wisps to check rotations and objective approaches before committing.",
      "Roam should collect or contest information first; do not waste the reveal after the fight has already started."
    ]
  },
  healing_turtle: {
    name: "Healing Turtle",
    phases: ["Level 1–4: trade around sustain windows and avoid giving the enemy a low-health skirmish they can reset from.", "First Turtle: prepare the area early and secure the healing zone only when your frontline can hold the entrance.", "Late game: use healing zones to reset between waves, but do not overstay and lose the next objective rotation."],
    tips: [
      "Play around the Healing Turtle area as a reset point, not as a reason to force every fight.",
      "Track who benefits most from the heal and punish enemies who enter the zone alone."
    ]
  },
  golden_turret: {
    name: "Golden Turret",
    phases: ["Level 1–4: protect the lane with the Golden Turret and convert early pressure into plates or safe wave priority.", "First Turtle: rotate only after securing the turret window; do not trade an objective for a greedy turret hit.", "Late game: use turret pressure to pull defenders away, then rotate to Lord or collapse on the isolated defender."],
    tips: [
      "Prioritize the Golden Turret when your lane has wave control and a safe numbers advantage.",
      "Do not overstay for turret gold; reset before the enemy can turn the pressure into a pick."
    ]
  },
  flying_cloud: {
    name: "Flying Cloud",
    phases: ["Level 1–4: clear Mid quickly and match the first side-lane rotation.", "First Turtle: group early; isolated side lanes are easy collapse targets.", "Late game: move as five around objectives and punish enemies who arrive late."],
    tips: [
      "Clear mid wave early; enemy roam collapses side lanes fast.",
      "Group before Turtle or Lord; isolated lanes get punished."
    ]
  }
};

const MAP_HERO_FIT = {
  golden_turret: {
    specialists: new Set(["Popol and Kupa", "Bane", "Sun", "Masha", "Zilong"]),
    score(hero) {
      const roles=new Set(hero.roleList||[]),lanes=new Set(hero.laneList||[]);
      let value=0;
      if(this.specialists.has(hero.name))value+=10;
      if(strategyValue(hero,"objective"))value+=4;
      if(roles.has("Marksman")&&lanes.has("Gold"))value+=4;
      if((roles.has("Fighter")||roles.has("Tank"))&&(lanes.has("EXP")||lanes.has("Jungle")))value+=2;
      return value;
    },
    reason(hero){return this.specialists.has(hero.name)?"Siege specialist":"Turret pressure";}
  },
  healing_turtle: {
    score(hero){let value=0;if(strategyValue(hero,"sustain"))value+=5;if(strategyValue(hero,"frontline"))value+=3;if(strategyValue(hero,"cc"))value+=2;return value;},
    reason(){return "Sustain and zone control";}
  },
  revealing_wisps: {
    score(hero){let value=0;if(strategyValue(hero,"cc"))value+=3;if(strategyValue(hero,"engage"))value+=3;if(strategyValue(hero,"burst"))value+=2;if((hero.roleList||[]).includes("Support")&&(hero.laneList||[]).includes("Roam"))value+=2;return value;},
    reason(){return "Scouting and pick pressure";}
  },
  flying_cloud: {
    score(hero){let value=0;if(strategyValue(hero,"engage"))value+=4;if(strategyValue(hero,"cc"))value+=2;if(strategyValue(hero,"burst"))value+=2;if((hero.laneList||[]).includes("Mid"))value+=2;return value;},
    reason(){return "Rotation and collapse fit";}
  }
};
function mapHeroFit(hero,mapKey){
  const fit=MAP_HERO_FIT[mapKey];
  if(!fit)return {score:0,label:""};
  const score=fit.score(hero);
  return {score,label:score>0?fit.reason(hero):""};
}

const ROLE_TIPS = {
  EXP: "Hold wave, crash then rotate Turtle or Lord; dive/zone backline in fights.",
  Jungle: "Clear fast, contest Turtle or Lord before enemy jungle; gank Gold/Mid early.",
  Mid: "Push mid first to rotate to river; stay behind frontline, AoE choke points.",
  Gold: "Farm safely until core items; stay behind frontline, focus nearest target.",
  Roam: "River vision before objectives; peel for Gold/Mid; build anti-heal as needed."
};

const LANE_MAP = { "Exp Lane": "EXP", "Mid Lane": "Mid", "Gold Lane": "Gold", "Jungle": "Jungle", "Roam": "Roam" };
const ROLE_MAP = { tank: "Tank", fighter: "Fighter", assassin: "Assassin", mage: "Mage", marksman: "Marksman", support: "Support" };


function showToast(message) {
  $("toastNotice").textContent=message; $("toastNotice").hidden=false;
  clearTimeout(toastTimer); toastTimer=setTimeout(()=>{$("toastNotice").hidden=true;},2600);
}
function safeURL(value) {
  if (typeof value !== "string" || !value.trim()) return "";
  try { const u=new URL(value,location.href); return ["http:","https:"].includes(u.protocol) ? u.href : ""; } catch { return ""; }
}
function avatarHtml(hero) {
  const name=hero?.name || "Unknown";
  const initial=esc(hero ? name.slice(0,2).toUpperCase() : "?");
  const src=safeURL(hero?.head);
  return `<span class="avatar-fallback"${src?' hidden':''}>${initial}</span>${src?`<img src="${esc(src)}" alt="" loading="lazy" decoding="async">`:""}`;
}
document.addEventListener("error", e=>{
  if(e.target instanceof HTMLImageElement && e.target.parentElement?.querySelector(".avatar-fallback")){
    e.target.hidden=true; e.target.parentElement.querySelector(".avatar-fallback").hidden=false;
  }
},true);
function parseRate(value) {
  if(value==null || typeof value==="boolean" || String(value).trim()==="") return null;
  const n=Number(String(value).trim().replace(/%$/,""));
  return Number.isFinite(n)&&n>=0&&n<=100?n:null;
}
const formatRate=value=>Number(value).toFixed(2);
function normalizeHero(record) {
  const d=record?.data||{}, h=d.hero?.data||d.hero||{};
  if(d.hero_id==null || typeof h.name!=="string" || !h.name.trim()) return null;
  const stats=META_STATS[normName(h.name)] || null;
  const list = x => Array.isArray(x)?x:[];
  const metaLanes=Array.isArray(stats?.lane)?stats.lane:String(stats?.lane||"").split(/[,/]/);
  const lanes=[...new Set([...list(h.roadsort).map(r=>LANE_MAP[r?.data?.road_sort_title]),...metaLanes.map(l=>LANE_MAP[String(l).trim()]||String(l).trim())].filter(l=>LANES.includes(l)))];
  const metaRoles=Array.isArray(stats?.role)?stats.role:String(stats?.role||"").split(/[,/]/);
  const roles=[...new Set([...list(h.sortid).map(s=>ROLE_MAP[String(s?.data?.sort_title||"").toLowerCase()]),...metaRoles.map(r=>ROLE_MAP[String(r).trim().toLowerCase()])].filter(Boolean))];
  const lane=lanes[0]||"Unassigned",role=roles[0]||"Unassigned";
  const rel=d.relation||{};
  const relation=key=>[...new Set(list(rel[key]?.target_hero_id).filter(v=>v!=null&&v!=="").map(String))];
  return { id:String(d.hero_id),name:h.name,head:h.head||h.smallmap||"",lane,laneList:lanes,role,roleList:roles,
    style:["Jungle","Gold","EXP"].includes(lane)?"aggressive":lane==="Unassigned"?null:"passive",
    output:["EXP","Roam"].includes(lane)?"sustain":lane==="Unassigned"?null:"damage",
    strong:relation("strong"),weak:relation("weak"),assist:relation("assist"),
    stats:stats?{...stats,winRate:parseRate(stats.winRate),banRate:parseRate(stats.banRate),pickRate:parseRate(stats.pickRate),tier:Object.hasOwn(tierPoints,String(stats.tier||"").toUpperCase())?String(stats.tier).toUpperCase():null}:null};
}
async function loadHeroes(){
  META_STATS={};META_INFO={};HERO_BY_ID=new Map();HEROES=[];metaError=false;
  const metaPath=draft.settings.metaProfile==="ph_pro"?"js/meta-ph-pro.json":"js/meta.json";
  const [meta,heroes]=await Promise.allSettled([metaPath,"js/heroes.json"].map(async url=>{
    const r=await fetch(`${url}?v=${Date.now()}`,{cache:"no-store"}); if(!r.ok)throw new Error(url+" HTTP "+r.status); return r.json();
  }));
  if(meta.status==="fulfilled" && meta.value?.heroes && typeof meta.value.heroes==="object"){
    for(const [name,stats] of Object.entries(meta.value.heroes)){if(stats && typeof stats==="object")META_STATS[normName(name)]=stats;}
    META_INFO=meta.value;
  } else metaError=true;
  try {
    if(heroes.status!=="fulfilled")throw heroes.reason;
    const records=heroes.value?.data?.records;
    if(!Array.isArray(records))throw new Error("Expected data.records");
    for(const r of records){const h=normalizeHero(r);if(h&&!HERO_BY_ID.has(h.id))HERO_BY_ID.set(h.id,h);}
    HEROES=[...HERO_BY_ID.values()];
    if(!HEROES.length)throw new Error("No valid heroes");
    loadState="ready";
  }catch(error){console.warn(error);loadState="error";}
  const date=new Date(META_INFO.updated||"");
  const patchLabel=META_INFO.patches?.[0]?.version?` · Patch ${META_INFO.patches[0].version}`:"";
  $("metaStatus").textContent=loadState==="error"?"Hero catalogue unavailable":`${HEROES.length} heroes · ${metaError?"Meta unavailable":META_INFO.scopeLabel||"Meta"} · ${Number.isNaN(date.valueOf())?"date unknown":date.toLocaleDateString()}${patchLabel}`;
  $("dataNotice").hidden=loadState==="ready"&&!metaError;
  $("dataNotice").textContent=loadState==="error"?"Cannot load js/heroes.json. Keep your original hero catalogue and serve the project over HTTP.":metaError?"Meta stats unavailable. Matchup and lane advice still works; win, pick and ban rates are omitted.":META_INFO.scopeNote||"";
  renderAll();
}
function buildDraftSequence(){
  const seq=[];
  const first=draft.settings.side==="blue"?"allies":"enemies",second=first==="allies"?"enemies":"allies";
  if(draft.settings.format==="tournament"){
    // Tournament order: 3 bans each, first pick, 2-2-1 picks, 2 bans each, then 1-2-1 picks.
    for(let i=0;i<3;i++)seq.push({type:"ban",side:"allies",index:i},{type:"ban",side:"enemies",index:i});
    [[first,0],[second,0],[second,1],[first,1],[first,2],[second,2]].forEach(([side,index])=>seq.push({type:"pick",side,index}));
    for(let i=3;i<5;i++)seq.push({type:"ban",side:"allies",index:i},{type:"ban",side:"enemies",index:i});
    [[second,3],[first,3],[first,4],[second,4]].forEach(([side,index])=>seq.push({type:"pick",side,index}));
  }else{
    // Ranked/custom format keeps the original all-bans-first order.
    for(let i=0;i<Number(draft.settings.rank);i++)seq.push({type:"ban",side:"allies",index:i},{type:"ban",side:"enemies",index:i});
    [[first,0],[second,0],[second,1],[first,1],[first,2],[second,2],[second,3],[first,3],[first,4],[second,4]].forEach(([side,index])=>seq.push({type:"pick",side,index}));
  }
  draftSequence=seq;
}
const banKey=step=>step.side+":"+step.index;
function slotArray(step){
  return step.type==="pick"?draft[step.side]:step.side==="allies"?draft.allyBans:draft.enemyBans;
}
function isLogged(step){return slotArray(step)[step.index]!=null || (step.type==="ban"&&draft.skippedBans.includes(banKey(step)));}
function nextIndex(){return draftSequence.findIndex(step=>!isLogged(step));}
function getCurrentStep(){return draftSequence[selectedStepIndex??nextIndex()]||null;}
function findStep(type,side,index){return draftSequence.findIndex(s=>s.type===type&&s.side===side&&s.index===index);}
function focusSlot(type,side,index){
  const idx=findStep(type,side,index); if(idx<0)return;
  selectedStepIndex=idx; activeTab="active";renderAll();
}
function snapshot(){return JSON.parse(JSON.stringify({draft,filterState,selectedStepIndex,activeTab}));}
function pushHistory(){historyStack.push(snapshot());if(historyStack.length>80)historyStack.shift();redoStack=[];}
function restore(s){({draft,filterState,selectedStepIndex,activeTab}=s);buildDraftSequence();lastPhase=null;renderAll();}
function undoDraft(){if(!historyStack.length)return;redoStack.push(snapshot());restore(historyStack.pop());}
function redoDraft(){if(!redoStack.length)return;historyStack.push(snapshot());restore(redoStack.pop());}
function setLane(index,lane){
  if(!LANES.includes(lane))return;
  const prev=draft.allyLanes[index],other=draft.allyLanes.indexOf(lane);
  if(other!==index&&other>=0)draft.allyLanes[other]=prev;
  draft.allyLanes[index]=lane;
  if(draft.settings.lane!=="all")draft.settings.lane=draft.allyLanes[draft.youIndex];
}
const heroAt=id=>HERO_BY_ID.get(id);
/* Screenshot importer removed. Legacy code retained below only as a migration note.
let screenshotMatches = [];
let importedImage = null;
let importedScreenshotHash = "", learnedImport = {};
let detectedBanCount = 5;
let offlineVisionSession = null, offlineVisionLabels = null;
const OFFLINE_MODEL_URL = "https://huggingface.co/sansaks/mlbb-hero-vision/resolve/main/hero_student_int8.onnx";
const OFFLINE_LABELS_URL = "https://huggingface.co/sansaks/mlbb-hero-vision/resolve/main/hero_student_labels.json";
const CROP_LAYOUTS = {
  wide: {
    allyBans: Array.from({length:5},(_,i)=>({x:.04+i*.035,y:.005,w:.03,h:.09})),
    enemyBans: Array.from({length:5},(_,i)=>({x:.76+i*.035,y:.005,w:.03,h:.09})),
    allies: Array.from({length:5},(_,i)=>({x:.052,y:.105+i*.145,w:.065,h:.12})),
    enemies: Array.from({length:5},(_,i)=>({x:.875,y:.105+i*.145,w:.065,h:.12}))
  },
  standard: {
    allyBans: Array.from({length:5},(_,i)=>({x:.04+i*.035,y:.005,w:.03,h:.09})),
    enemyBans: Array.from({length:5},(_,i)=>({x:.76+i*.035,y:.005,w:.03,h:.09})),
    allies: Array.from({length:5},(_,i)=>({x:.052,y:.105+i*.12,w:.065,h:.12})),
    enemies: Array.from({length:5},(_,i)=>({x:.875,y:.105+i*.12,w:.065,h:.12}))
  }
};
function importCrops(){return importedImage&&importedImage.naturalWidth/importedImage.naturalHeight>2.15?CROP_LAYOUTS.wide:CROP_LAYOUTS.standard;}
const IMPORT_CROPS = CROP_LAYOUTS.standard;
function renderManualCrops(){
  if(!importedImage?.naturalWidth)return;
  const canvas=document.createElement("canvas"),ctx=canvas.getContext("2d");
  document.querySelectorAll("[data-crop-side]").forEach(img=>{
    const spec=importCrops()[img.dataset.cropSide]?.[Number(img.dataset.cropIndex)];if(!spec)return;
    const sx=Math.round(spec.x*importedImage.naturalWidth),sy=Math.round(spec.y*importedImage.naturalHeight),sw=Math.round(spec.w*importedImage.naturalWidth),sh=Math.round(spec.h*importedImage.naturalHeight);
    canvas.width=Math.max(1,sw);canvas.height=Math.max(1,sh);ctx.clearRect(0,0,sw,sh);ctx.drawImage(importedImage,sx,sy,sw,sh,0,0,sw,sh);img.src=canvas.toDataURL("image/jpeg",.8);
  });
}
function inferBanCount(){
  if(!importedImage?.naturalWidth)return 5;
  const canvas=document.createElement("canvas"),ctx=canvas.getContext("2d"),w=500,h=50;canvas.width=w;canvas.height=h;
  const countClusters=(x0,x1)=>{ctx.clearRect(0,0,w,h);ctx.drawImage(importedImage,importedImage.naturalWidth*x0,0,importedImage.naturalWidth*(x1-x0),importedImage.naturalHeight*.09,0,0,w,h);const data=ctx.getImageData(0,0,w,h).data,signal=[];for(let x=0;x<w;x+=2){let hits=0,total=0;for(let y=4;y<42;y+=2){const i=(y*w+x)*4,r=data[i]/255,g=data[i+1]/255,b=data[i+2]/255,max=Math.max(r,g,b),min=Math.min(r,g,b);if(max-min>.25&&max>.28)hits++;total++;}signal.push(hits/Math.max(1,total));}let count=0,inRun=false,run=0,gap=0;for(const value of signal){if(value>.16){if(!inRun){inRun=true;run=0;count++;}run++;gap=0;}else if(inRun){gap++;if(gap>5){inRun=false;run=0;}}}return Math.max(0,Math.min(5,count));};
  const count=Math.round((countClusters(0,.34)+countClusters(.66,1))/2);return count>=3&&count<=5?count:4;
}
function tensorForCrop(spec){
  const source=document.createElement("canvas"),ctx=source.getContext("2d"),pixels=new Float32Array(1*3*224*224);
  source.width=224;source.height=224;const sx=Math.round(spec.x*importedImage.naturalWidth),sy=Math.round(spec.y*importedImage.naturalHeight),sw=Math.round(spec.w*importedImage.naturalWidth),sh=Math.round(spec.h*importedImage.naturalHeight);
  ctx.drawImage(importedImage,sx,sy,sw,sh,0,0,224,224);const data=ctx.getImageData(0,0,224,224).data;
  for(let i=0;i<224*224;i++){pixels[i]=(data[i*4]/255-.485)/.229;pixels[224*224+i]=(data[i*4+1]/255-.456)/.224;pixels[2*224*224+i]=(data[i*4+2]/255-.406)/.225;}
  return new ort.Tensor("float32",pixels,[1,3,224,224]);
}
async function loadOfflineVision(){
  if(offlineVisionSession)return;
  if(!window.ort)throw new Error("Offline model runtime did not load");
  offlineVisionSession=await ort.InferenceSession.create(OFFLINE_MODEL_URL,{executionProviders:["wasm"]});
  offlineVisionLabels=await fetch(OFFLINE_LABELS_URL).then(r=>r.json());
}
async function analyzeOfflineScreenshot(){
  const status=$("screenshotStatus"),button=$("analyzeScreenshotBtn");if(!importedImage?.naturalWidth)return;
  button.disabled=true;status.textContent="Loading offline recognition model (first use is about 47 MB)…";
  try{await loadOfflineVision();const selects=[...document.querySelectorAll("[data-manual-side]")];let done=0;
    for(const select of selects){const spec=importCrops()[select.dataset.manualSide]?.[Number(select.dataset.manualIndex)];if(!spec)continue;const result=await offlineVisionSession.run({pixel_values:tensorForCrop(spec)});const logits=result.logits.data;let best=0;for(let i=1;i<logits.length;i++)if(logits[i]>logits[best])best=i;const label=offlineVisionLabels[best];const hero=HEROES.find(h=>normName(h.name)===normName(label));if(hero&&label!=="EMPTY_OR_UNKNOWN")select.value=hero.id;done++;}
    status.textContent=`Offline analysis completed for ${done} portrait slots. Review the selections before applying.`;
  }catch(error){console.error(error);status.textContent=`Offline analysis failed: ${error.message}. Use the manual selections.`;}
  button.disabled=false;
}
async function screenshotHash(file){
  try{const bytes=await file.arrayBuffer(),digest=await crypto.subtle.digest("SHA-256",bytes);return [...new Uint8Array(digest)].map(v=>v.toString(16).padStart(2,"0")).join("");}catch{return "";}
}
function learnedKey(hash){return hash?`mlbb-draft-learning:${hash}`:"";}
function loadLearnedImport(hash){try{const raw=hash&&localStorage.getItem(learnedKey(hash));return raw?JSON.parse(raw):{};}catch{return {};}}
async function loadScreenshotOCR(){
  if(window.Tesseract)return window.Tesseract;
  await new Promise((resolve,reject)=>{const s=document.createElement("script");s.src="https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js";s.onload=resolve;s.onerror=reject;document.head.appendChild(s);});
  return window.Tesseract;
}
function matchHeroNames(text){
  const source=normName(text), found=[];
  for(const hero of HEROES){
    const key=normName(hero.name);
    if(key.length>=4&&source.includes(key))found.push(hero);
  }
  return [...new Map(found.map(h=>[h.id,h])).values()];
}
function renderScreenshotResults(){
  const box=$("screenshotResults");
  if(!screenshotMatches.length){
    const groups=[['allyBans',`Ally bans (${detectedBanCount} detected)`,detectedBanCount],['enemyBans',`Enemy bans (${detectedBanCount} detected)`,detectedBanCount],['allies','Ally picks',5],['enemies','Enemy picks',5]];
    const options='<option value="">— Empty / skip —</option>'+[...HEROES].sort((a,b)=>a.name.localeCompare(b.name)).map(h=>`<option value="${esc(h.id)}">${esc(h.name)} · ${esc(h.role)} · ${esc(h.lane)}</option>`).join('');
    box.innerHTML='<div class="import-empty"><strong>No hero names detected.</strong><p>Review the cropped portrait beside each slot, then choose the matching hero. Corrections for this exact screenshot are saved locally for the next upload.</p></div>'+groups.map(([key,label,count],groupIndex)=>`<details class="manual-import-group"${groupIndex===0?' open':''}><summary>${label}</summary>${Array.from({length:count},(_,i)=>{const selected=learnedImport[`${key}:${i}`]||"";return `<label><span class="manual-slot-label"><img data-crop-side="${key}" data-crop-index="${i}" alt="${label} ${i+1} portrait">${label} ${i+1}</span><select data-manual-side="${key}" data-manual-index="${i}">${options.replace(`value="${selected}"`,`value="${selected}" selected`)}</select></label>`}).join('')}</details>`).join('');
    renderManualCrops();
    $("applyScreenshotBtn").disabled=false;return;
  }
  box.innerHTML='<p class="import-help">Detected names are matched against the hero catalogue. Choose a destination for each match.</p>'+screenshotMatches.map((m,i)=>`<label class="import-match"><span>${esc(m.hero.name)} <small>${esc(m.hero.role)} · ${esc(m.hero.lane)}</small></span><select data-import-index="${i}"><option value="skip">Skip</option><option value="ally-${draft.allies.findIndex(x=>x==null)}">Ally next open slot</option><option value="enemy-${draft.enemies.findIndex(x=>x==null)}">Enemy next open slot</option></select></label>`).join('');
  $("applyScreenshotBtn").disabled=false;
}
async function importScreenshot(file){
  if(!file||loadState!=="ready")return;
  const dialog=$("screenshotDialog"), preview=$("screenshotPreview"), status=$("screenshotStatus");
  importedScreenshotHash=await screenshotHash(file);learnedImport=loadLearnedImport(importedScreenshotHash);importedImage=new Image();importedImage.onload=()=>{detectedBanCount=inferBanCount();renderManualCrops();renderScreenshotResults();};importedImage.src=URL.createObjectURL(file);preview.src=importedImage.src;screenshotMatches=[];renderScreenshotResults();dialog.showModal();status.textContent=Object.keys(learnedImport).length?"Previous corrections loaded. Review before applying.":"Reading visible text…";
  try{
    const T=await loadScreenshotOCR(), result=await T.recognize(file,"eng",{logger:m=>{if(m.status&&m.progress)status.textContent=`Reading screenshot… ${Math.round(m.progress*100)}%`;}});
    screenshotMatches=matchHeroNames(result.data.text).map(hero=>({hero}));renderScreenshotResults();status.textContent=screenshotMatches.length?"Review the detected heroes before applying.":"No hero names were readable.";
  }catch(error){console.warn(error);status.textContent="Screenshot reading failed. You can close this and enter picks manually.";renderScreenshotResults();}
}
async function pasteScreenshotFromClipboard(){
  try{
    if(!navigator.clipboard?.read)throw new Error("Clipboard image read is unavailable");
    const items=await navigator.clipboard.read();
    for(const item of items){
      const type=item.types.find(t=>t.startsWith("image/"));
      if(type){const blob=await item.getType(type);await importScreenshot(new File([blob],"clipboard-draft.png",{type}));return true;}
    }
  }catch(error){console.info("Clipboard image read unavailable; opening file picker.",error.message);}
  return false;
}
$("importScreenshotBtn").onclick=()=>$("screenshotInput").click();
$("pasteScreenshotBtn").onclick=async()=>{if(!(await pasteScreenshotFromClipboard()))showToast("No image found in the clipboard. Use Upload image instead.");};
$("analyzeScreenshotBtn").onclick=analyzeOfflineScreenshot;
$("screenshotInput").onchange=e=>{importScreenshot(e.target.files?.[0]);e.target.value="";};
document.addEventListener("paste",e=>{
  const item=[...(e.clipboardData?.items||[])].find(entry=>entry.type.startsWith("image/"));
  if(!item)return;
  const file=item.getAsFile();
  if(file){e.preventDefault();importScreenshot(new File([file],"clipboard-draft.png",{type:file.type||"image/png"}));}
});
$("applyScreenshotBtn").onclick=e=>{
  e.preventDefault();pushHistory();
  const corrections={};document.querySelectorAll("[data-manual-side]").forEach(select=>{const side=select.dataset.manualSide,index=Number(select.dataset.manualIndex);if(select.value){corrections[`${side}:${index}`]=select.value;if(draft[side])draft[side][index]=select.value;}});
  if(importedScreenshotHash)try{localStorage.setItem(learnedKey(importedScreenshotHash),JSON.stringify(corrections));}catch{}
  document.querySelectorAll("[data-import-index]").forEach(select=>{const [side,index]=select.value.split("-");const match=screenshotMatches[Number(select.dataset.importIndex)];const i=Number(index);if(match&&side&&Number.isInteger(i)&&i>=0){draft[side][i]=match.hero.id;}});
  renderAll();$("screenshotDialog").close();showToast("Detected heroes applied. Review the draft board.");
};
*/
const teamHeroes=side=>draft[side].map(heroAt).filter(Boolean);
const allBanned=()=>new Set([...draft.allyBans,...draft.enemyBans].filter(id=>id!=null));
function unavailableReason(hero,step){
  // The selected slot's existing hero may be reselected; other picks remain exclusive.
  const picked=["allies","enemies"].some(side=>draft[side].some((id,index)=>id===hero.id&&!(step?.type==="pick"&&step.side===side&&step.index===index)));
  if(picked)return "Picked";
  if(step?.type==="ban"){
    // Retain the original same-team exclusivity; opposing teams can log the same ban.
    if(slotArray(step).some((id,index)=>id===hero.id&&index!==step.index))return "Banned";
    return "";
  }
  if(allBanned().has(hero.id))return "Banned";
  return "";
}
function handleHeroClick(hero){
  const step=getCurrentStep();if(!step||loadState!=="ready"){showToast("Select an editable slot first.");return;}
  const reason=unavailableReason(hero,step);if(reason){showToast(hero.name+" is "+reason.toLowerCase()+".");return;}
  pushHistory();slotArray(step)[step.index]=hero.id;
  if(step.type==="ban")draft.skippedBans=draft.skippedBans.filter(x=>x!==banKey(step));
  // Auto-align an ally slot when its default lane is not supported by the pick;
  // users can still override the lane afterwards for pro-style flex reads.
  if(step.type==="pick"&&step.side==="allies"&&hero.laneList.length&&!hero.laneList.includes(draft.allyLanes[step.index]))setLane(step.index,hero.laneList[0]);
  suppressTooltips();
  selectedStepIndex=null;renderAll();
}
function clearSlot(step){pushHistory();slotArray(step)[step.index]=null;if(step.type==="ban")draft.skippedBans=draft.skippedBans.filter(k=>k!==banKey(step));selectedStepIndex=findStep(step.type,step.side,step.index);renderAll();}
function skipCurrentBan(){
  const s=getCurrentStep();if(s?.type!=="ban")return;
  pushHistory();slotArray(s)[s.index]=null; if(!draft.skippedBans.includes(banKey(s)))draft.skippedBans.push(banKey(s));selectedStepIndex=null;renderAll();
}
function renderPhase(){
  const s=getCurrentStep(), logged=draftSequence.filter(isLogged).length;
  $("phaseBanner").dataset.side=s?.side||"";
  $("phaseBadge").textContent=s?s.type==="ban"?"Ban phase":"Pick phase":"Draft complete";
  $("progressLabel").textContent=`${logged}/${draftSequence.length} logged`;
  $("phaseProgress").style.width=(100*logged/draftSequence.length)+"%";
  const side=s?.side==="allies"?"Ally":"Enemy";
  const lane=s?.type==="pick"&&s.side==="allies"?" · "+draft.allyLanes[s.index]:"";
  $("phaseDetail").textContent=s?`${side} ${s.type} ${s.index+1}${lane}${selectedStepIndex!=null?" (editing)":""}`:"All slots logged. Click a slot to review or edit.";
  const livePhase=$("livePhase"),liveActive=$("liveActive"),liveMap=$("liveMap"),liveMeta=$("liveMeta"),liveProgress=$("liveProgress");
  if(livePhase)livePhase.textContent=s?(s.type==="ban"?"Ban phase":"Pick phase"):"Draft complete";
  if(liveActive)liveActive.textContent=s?`${side} ${s.type} ${s.index+1}${lane}`:"Review the matchup and win conditions";
  if(liveMap)liveMap.textContent=MAP_GUIDES[draft.settings.map]?.name||draft.settings.map;
  if(liveMeta)liveMeta.textContent=META_INFO.scopeLabel||"Meta profile";
  if(liveProgress)liveProgress.textContent=`${logged}/${draftSequence.length}`;
  $("skipBanBtn").hidden=s?.type!=="ban";
  $("resumeBtn").hidden=selectedStepIndex==null;
  $("selectionTarget").textContent=s?`Select a hero to log ${side.toLowerCase()} ${s.type} ${s.index+1}${lane}.`:"Draft complete. Select a draft slot to edit it.";
  $("tab-active").textContent=s?.type==="ban"?"Priority bans":s?"Active pick":"Review";
  if(s?.type!==lastPhase){activeTab=s?"active":"dna";lastPhase=s?.type;}
}
function renderBoard(){
  renderPhase();
  const currentStep=getCurrentStep(),arena=$("draftArena");
  arena.classList.toggle("phase-ban",currentStep?.type==="ban");
  arena.classList.toggle("phase-pick",currentStep?.type==="pick");
  arena.classList.toggle("phase-done",!currentStep);
  for(const side of ["allies","enemies"]){
    const ally=side==="allies", box=$(ally?"allySlots":"enemySlots"),arr=draft[side],step=getCurrentStep();
    box.replaceChildren();
    arr.forEach((id,i)=>{
      const h=heroAt(id),active=step?.type==="pick"&&step.side===side&&step.index===i,me=ally&&draft.youIndex===i;
      const row=document.createElement("div");row.className="pick-box"+(active?" active-slot":"")+(me?" you-slot":"");
      row.innerHTML=`<div class="avatar-wrap">${avatarHtml(h)}</div><div class="slot-data"><button type="button" class="slot-pick-btn" aria-label="Edit ${side} pick ${i+1}" aria-pressed="${active}"><span class="slot-name">${esc(h?.name||(ally?"Ally ":"Enemy ")+(i+1))}</span><span class="slot-edit">${active?"Active":"Edit"}</span></button>
      <div class="slot-actions">${ally?`<select class="slot-lane-select" aria-label="Ally ${i+1} lane">${LANES.map(l=>`<option${l===draft.allyLanes[i]?" selected":""}>${l}</option>`).join("")}</select>${me?'<span class="you-badge">YOU</span>':'<button class="me-btn" type="button" aria-label="Mark ally '+(i+1)+' as yourself">Me</button>'}`:`<span class="enemy-lane-badge">${esc(h?.laneList.join(" / ")||"Lane unknown")}</span>`}${h?'<button type="button" class="clear-x" aria-label="Clear pick">×</button>':""}</div></div>`;
      row.querySelector(".slot-pick-btn").onclick=()=>focusSlot("pick",side,i);
      row.querySelector(".avatar-wrap").onclick=()=>focusSlot("pick",side,i);
      const select=row.querySelector("select");
      if(select)select.onchange=()=>{pushHistory();setLane(i,select.value);renderAll();};
      const meBtn=row.querySelector(".me-btn");
      if(meBtn)meBtn.onclick=()=>{pushHistory();draft.youIndex=i;draft.settings.lane=draft.allyLanes[i];renderAll();};
      const clear=row.querySelector(".clear-x");if(clear)clear.onclick=()=>clearSlot({type:"pick",side,index:i});
      box.append(row);
    });
    $(ally?"allyPickCount":"enemyPickCount").textContent=arr.filter(x=>x!=null).length+"/5";
    const bans=ally?draft.allyBans:draft.enemyBans,banBox=$(ally?"allyBanSlots":"enemyBanSlots");
    banBox.replaceChildren();
    bans.forEach((id,i)=>{
      const h=heroAt(id),s={type:"ban",side,index:i},skip=draft.skippedBans.includes(banKey(s)),active=step?.type==="ban"&&step.side===side&&step.index===i;
      const b=document.createElement("button");b.type="button";b.className="ban-slot"+(h?" filled":"")+(skip?" skipped":"")+(active?" active":"");b.innerHTML=h?avatarHtml(h):skip?"–":"⊘";
      b.title=(ally?"Ally":"Enemy")+` ban ${i+1}: ${h?.name||(skip?"Skipped":"Empty")}`;b.setAttribute("aria-label",b.title);b.setAttribute("aria-pressed",String(active));b.onclick=()=>focusSlot("ban",side,i);banBox.append(b);
    });
    $(ally?"allyBanCount":"enemyBanCount").textContent=bans.filter((_,i)=>isLogged({type:"ban",side,index:i})).length+"/"+bans.length;
  }
}
function strategyValue(hero,key){
  const v=hero.stats?.strategy?.[key]??hero.stats?.[key];
  if(v===true||v===1||v==="true")return true;
  if(v===false||v===0||v==="false")return false;
  const roles=new Set((hero.roleList||[hero.role]).map(r=>String(r).toLowerCase()));
  const lane=hero.laneList||[];
  const derived={
    frontline:roles.has("tank")||roles.has("fighter"),
    engage:roles.has("tank")||roles.has("fighter")||roles.has("support")&&lane.includes("Roam"),
    cc:roles.has("tank")||roles.has("support")||roles.has("mage"),
    peel:roles.has("tank")||roles.has("support"),
    sustain:roles.has("tank")||roles.has("fighter")||roles.has("support"),
    burst:roles.has("assassin")||roles.has("mage"),
    scaling:roles.has("marksman")||roles.has("mage")||roles.has("assassin"),
    objective:roles.has("marksman")||roles.has("fighter")||lane.includes("Jungle")
  };
  return Object.hasOwn(derived,key)?derived[key]:null;
}
function damageType(h){return String(h.stats?.strategy?.damageType??h.stats?.damageType??"").toLowerCase();}
function profile(team){
  return Object.fromEntries(STRATEGY_FIELDS.map(k=>[k,{yes:team.filter(h=>strategyValue(h,k)===true).length,known:team.filter(h=>strategyValue(h,k)!==null).length}]));
}
function candidateScore(hero,{side="allies",lane=null,replaceIndex=-1,step=null,personal=false,ban=false}={}){
  const opposite=side==="allies"?"enemies":"allies";
  const peers=draft[side].map((id,i)=>i===replaceIndex&&!ban?null:heroAt(id)).filter(Boolean),opponents=teamHeroes(opposite);
  let score=0,reasons=[];
  const add=(value,label,kind="")=>{score+=value;if(label)reasons.push({label,kind});};
  const patchInfo=hero.stats?.patch;
  if(patchInfo?.type){
    const impact=Number(patchInfo.impact)||0;
    if(impact)add(impact,`${patchInfo.patch||"Recent patch"} ${patchInfo.type}`,"patch");
  }
  if(ban){
    const br=hero.stats?.banRate,tr=hero.stats?.tier;
    if(br!=null)add(br*.6,`Ban ${formatRate(br)}%`,"stat");
    if(tr)add((tierPoints[tr]||0)*2,`Tier ${tr}`,"stat");
    const threats=peers.filter(h=>hero.strong.includes(h.id)||h.weak.includes(hero.id));
    if(threats.length)add(threats.length*12,"Threatens "+threats.map(h=>h.name).slice(0,2).join(", "),"risk");
    if(br==null&&!tr&&!threats.length)reasons.push({label:"No ban-priority data",kind:"stat"});
  }else{
    const mapFit=mapHeroFit(hero,draft.settings.map);
    if(mapFit.score)add(Math.min(10,mapFit.score),mapFit.label,"map");
    if(lane){if(hero.laneList.includes(lane))add(18,lane+" fit");else if(hero.laneList.length)add(-22,"Off-lane","risk");else add(-5,"Lane unknown","risk");}
    const counters=opponents.filter(h=>hero.strong.includes(h.id)||h.weak.includes(hero.id));
    const risks=opponents.filter(h=>hero.weak.includes(h.id)||h.strong.includes(hero.id));
    if(counters.length)add(counters.length*20,"Counters "+counters.map(h=>h.name).slice(0,2).join(", "));
    if(risks.length)add(-risks.length*12,"Risk: "+risks.map(h=>h.name).slice(0,2).join(", "),"risk");
    const allies=peers.filter(h=>hero.assist.includes(h.id)||h.assist.includes(hero.id));
    if(allies.length)add(allies.length*12,"Synergy: "+allies.map(h=>h.name).slice(0,2).join(", "));
    const missingCapabilities=["frontline","engage","cc","peel","sustain","burst","scaling","objective"].filter(field=>{
      const p=profile(peers);return p[field].known===peers.length&&p[field].yes===0&&strategyValue(hero,field)===true;
    });
    if(missingCapabilities.length)add(Math.min(18,missingCapabilities.length*4),"Fills "+missingCapabilities.slice(0,2).join(" + "));
    if(peers.length<2&&hero.laneList.length>1)add(Math.min(8,(hero.laneList.length-1)*4),"Flex pick");
    const p=profile(peers);
    const types=peers.map(damageType);
    if(types.length>=2&&types.every(x=>x==="physical")&&["magic","magical","mixed"].includes(damageType(hero)))add(6,"Adds magic damage");
    if(types.length>=2&&types.every(x=>["magic","magical"].includes(x))&&["physical","mixed"].includes(damageType(hero)))add(6,"Adds physical damage");
    if(hero.stats?.tier)add(tierPoints[hero.stats.tier]||0,"Tier "+hero.stats.tier,"stat");
    if(hero.stats?.winRate!=null)add((hero.stats.winRate-50)*.8,`WR ${formatRate(hero.stats.winRate)}%`,"stat");
    if(personal&&draft.settings.role!=="all"&&hero.roleList.includes(draft.settings.role))add(5,"Preferred role");
    if(!reasons.length)reasons.push({label:"Limited matchup data",kind:"stat"});
  }
  return {hero,score,reasons};
}
function ranked(step,strictLane=false){
  if(!step)return [];
  const lane=step.type==="pick"&&step.side==="allies"?draft.allyLanes[step.index]:null;
  const opts={side:step.side,lane,replaceIndex:step.index,step,ban:step.type==="ban",personal:step.side==="allies"&&step.index===draft.youIndex};
  const pool=HEROES.filter(h=>!unavailableReason(h,step)&&(!strictLane||!lane||h.laneList.includes(lane)));
  return pool.map(h=>candidateScore(h,opts)).sort((a,b)=>b.score-a.score||a.hero.name.localeCompare(b.hero.name));
}
function reasonHTML(reasons,limit=3){
  const filtered=[...reasons.filter(r=>r.kind!=="stat"),...reasons.filter(r=>r.kind==="stat")];
  return filtered.slice(0,limit).map(r=>`<span class="reason-tag ${r.kind}">${esc(r.label)}</span>`).join("");
}
function patchBadge(hero){
  const patch=hero.stats?.patch;
  if(!patch?.type)return "";
  const arrow=patch.type==="buff"?String.fromCharCode(8593):patch.type==="nerf"?String.fromCharCode(8595):"";
  const label=patch.type==="buff"?"Buffed":patch.type==="nerf"?"Nerfed":"Adjusted";
  return `<span class="patch-indicator ${esc(patch.type)}" aria-label="${esc(label)}">${arrow} ${label}</span>`;
}
function patchInfoLabel(type){
  return type==="buff"?"Buffed":type==="nerf"?"Nerfed":"Adjusted";
}
function heroTooltipText(hero){
  const stats=hero.stats||{},patch=stats.patch;
  const lane=hero.laneList?.join("/")||"Unknown lane";
  const lines=[hero.name,`${hero.role} - ${lane}`];
  const winRate=stats.winRate!=null?`${formatRate(stats.winRate)}%`:"N/A";
  const banRate=stats.banRate!=null?`${formatRate(stats.banRate)}%`:"N/A";
  if(stats.winRate!=null||stats.banRate!=null)lines.push(`WR: ${winRate}  Ban: ${banRate}`);
  if(patch?.type){
    lines.push(`Patch: ${patch.patch||"Recent"}`);
    lines.push(`Info: ${patchInfoLabel(patch.type)}`);
    lines.push(`Additional info: ${patch.summary||"Balance change recorded."}`);
  }
  return lines.join("\n");
}
function heroTooltipHtml(hero){
  const stats=hero.stats||{},patch=stats.patch;
  const lane=hero.laneList?.join("/")||"Unknown lane";
  const winRate=stats.winRate!=null?`${formatRate(stats.winRate)}%`:"N/A";
  const banRate=stats.banRate!=null?`${formatRate(stats.banRate)}%`:"N/A";
  const update=patch?.type?`<div class="hero-tooltip-update ${esc(patch.type)}"><div class="hero-tooltip-update-head"><span>${esc(patchInfoLabel(patch.type))}</span><span>Patch ${esc(patch.patch||"Recent")}</span></div><p>${esc(patch.summary||"Balance change recorded.")}</p></div>`:"";
  return `<div class="hero-tooltip" role="tooltip"><strong class="hero-tooltip-name">${esc(hero.name)}</strong><span class="hero-tooltip-meta">${esc(hero.role)} · ${esc(lane)}</span><div class="hero-tooltip-stats"><span>WR <b>${winRate}</b></span><span>Ban <b>${banRate}</b></span></div>${update}</div>`;
}
function teamSynergy(team){
  const pairs=[];
  for(let i=0;i<team.length;i++)for(let j=i+1;j<team.length;j++){
    const a=team[i],b=team[j];
    if(a.assist.includes(b.id)||b.assist.includes(a.id))pairs.push(`${a.name} + ${b.name}`);
  }
  return pairs;
}
function powerMetrics(team,opponent,side){
  const p=profile(team),lanes=side==="allies"?draft.allyLanes:[];
  const lane=team.reduce((n,h,i)=>{
    const assigned=lanes[i];
    const fit=assigned?(h.laneList.includes(assigned)?1:.35):(h.laneList.length ? .7 : .35);
    const matchup=opponent.filter(e=>h.strong.includes(e.id)).length*.45-opponent.filter(e=>h.weak.includes(e.id)).length*.3;
    return n+Math.max(.2,fit+matchup);
  },0);
  const counters=team.reduce((n,h)=>n+opponent.filter(e=>h.strong.includes(e.id)||e.weak.includes(h.id)).length,0);
  return {
    lane,
    objective:1+p.objective.yes+p.frontline.yes*.35,
    mapControl:1+p.objective.yes+p.engage.yes*.65+p.cc.yes*.35,
    synergy:1+teamSynergy(team).length,
    teamfight:1+p.frontline.yes+p.engage.yes*.8+p.cc.yes*.55+p.peel.yes*.55,
    winTiming:1+p.objective.yes*.55+p.engage.yes*.45+p.scaling.yes*.8,
    scaling:1+p.scaling.yes,
    counter:1+counters*1.5
  };
}
function percentagePair(a,b){
  const total=a+b||1,first=Math.round(a/total*100);
  return [first,100-first];
}
function renderPowerScorecard(allyMetrics,enemyMetrics){
  const labels={lane:"Lane Power",teamfight:"Teamfight Power",mapControl:"Map Control",objective:"Objective Power",synergy:"Synergy Power",winTiming:"Win Timing",scaling:"Scaling Power",counter:"Counter Power"};
  $("powerScorecard").innerHTML=Object.entries(labels).map(([key,label])=>{
    const [ally,enemy]=percentagePair(allyMetrics[key],enemyMetrics[key]);
    return `<div class="power-row"><div class="power-row-head"><strong>${label}</strong><span><b class="ally-text">Your ${ally}%</b><b class="enemy-text">Enemy ${enemy}%</b></span></div><div class="power-meter"><span class="ally-fill" style="width:${ally}%"></span><span class="enemy-fill" style="width:${enemy}%"></span></div></div>`;
  }).join("");
}
function renderStrategyPlaybook(allies,enemies,map){
  const allyProfile=profile(allies);
  const carries=allies.filter(h=>strategyValue(h,"scaling")||["Marksman","Mage"].some(r=>h.roleList.includes(r))).map(h=>h.name);
  const frontline=allies.filter(h=>strategyValue(h,"frontline")).map(h=>h.name);
  const engage=allies.filter(h=>strategyValue(h,"engage")).map(h=>h.name);
  const enemyDive=enemies.filter(h=>strategyValue(h,"burst")||strategyValue(h,"engage")).map(h=>h.name);
  const enemyScale=enemies.filter(h=>strategyValue(h,"scaling")).map(h=>h.name);
  const lane=draft.allyLanes[draft.youIndex],myHero=heroAt(draft.allies[draft.youIndex]);
  const enemyLane=enemies.filter(h=>h.laneList.includes(lane)).map(h=>h.name);
  $("strategyWinCondition").textContent=allies.length?`${carries.length?`Keep ${carries.slice(0,2).join(" and ")} alive as your main damage source. `:"Create a numbers advantage through picks and wave control. "}${frontline.length?`Use ${frontline.slice(0,2).join(" and ")} to occupy space while damage follows.`:"Your team has limited frontline, so avoid blind 5v5 engagements."}`:"Log your team’s heroes to generate a composition-specific win condition.";
  $("strategyOpening").textContent=`${map.phases[0]} ${allies.length?"Mid should secure the first rotation, while Roam provides river information before any deep invade.":"Once picks are logged, assign the first rotation around your strongest lane priority."}`;
  $("strategyObjective").textContent=`${map.phases[1]} Before Turtle or Lord: push mid, show at least one side wave, place vision on the approach, and arrive together. ${allyProfile.objective.yes?"Your composition has tools to contest objectives if lanes are pushed first.":"Do not start the objective without lane priority; trade a turret or wave instead of entering late."}`;
  $("strategyTeamfight").textContent=engage.length?`${engage.slice(0,2).join(" and ")} should start only when your backline is in range. ${allyProfile.peel.yes?"Keep one peel or control tool for the enemy diver; carries hit the nearest safe target.":"Do not split from your damage dealers after engaging."}`:`Do not force a blind 5v5. Poke, clear waves, and wait for an enemy to step into vision before committing.`;
  $("strategyAvoid").textContent=enemyDive.length?`Respect ${enemyDive.slice(0,3).join(", ")} as catch or burst threats: avoid isolated side lanes and save escape or peel tools for their engage.`:enemyScale.length?`The enemy can scale through ${enemyScale.slice(0,3).join(", ")}. Do not give free waves; pressure their weaker side before the second major objective.`:"Avoid staggered rotations, late arrivals, and chasing beyond the next safe line of vision.";
  $("strategyRole").textContent=`${ROLE_TIPS[lane]||"Stay with the team’s current win condition and rotate after securing lane priority."}${myHero?` You are on ${myHero.name}.`:""}${enemyLane.length?` Possible ${lane} opponents: ${enemyLane.join(", ")}.`:""}`;
}
function renderPostDraftSummary(allies,enemies,allyEdge,enemyEdge,map){
  const complete=allies.length===5&&enemies.length===5,box=$("postDraftSummary");
  box.hidden=!complete;
  const net=allyEdge-enemyEdge, allyProfile=profile(allies), enemyProfile=profile(enemies);
  const allyMetrics=powerMetrics(allies,enemies,"allies"),enemyMetrics=powerMetrics(enemies,allies,"enemies");
  const weights={lane:.2,objective:.15,synergy:.1,teamfight:.2,mapControl:.15,winTiming:.1,counter:.1};
  const allyRaw=Object.keys(weights).reduce((n,key)=>n+allyMetrics[key]*weights[key],0),enemyRaw=Object.keys(weights).reduce((n,key)=>n+enemyMetrics[key]*weights[key],0),total=allyRaw+enemyRaw;
  const allyScore=Math.round(allyRaw/total*100),enemyScore=100-allyScore,scoreDelta=allyScore-enemyScore;
  const edgeText=scoreDelta>0?`Your team leads the relative draft score by ${scoreDelta} points`:scoreDelta<0?`Enemy team leads the relative draft score by ${Math.abs(scoreDelta)} points`:"Both teams are even on the relative draft score";
  $("allyDraftScore").textContent=allyScore+"%";$("enemyDraftScore").textContent=enemyScore+"%";
  $("allyScoreMeter").style.width=allyScore+"%";$("enemyScoreMeter").style.width=enemyScore+"%";
  renderPowerScorecard(allyMetrics,enemyMetrics);
  $("summaryEdge").textContent=scoreDelta>0?`+${scoreDelta} SCORE`:scoreDelta<0?`${scoreDelta} SCORE`:"EVEN";
  $("summaryEdge").className="summary-edge "+(scoreDelta>0?"positive":scoreDelta<0?"negative":"even");
  $("summaryVerdict").textContent=`${complete?edgeText:"Draft DNA updates as picks are logged."} Score is based on listed counters, synergies, and composition tools—not a guaranteed match win probability.`;
  const hasFrontline=allyProfile.frontline.yes>0||allyProfile.engage.yes>0;
  const hasScale=allyProfile.scaling.yes>0;
  const allyPlan=hasFrontline?"Use your frontline to start or zone fights, then let your damage dealers hit the nearest safe target.":"Avoid blind 5v5 starts. Trade waves and objectives until you can create a numbers advantage or catch an isolated target.";
  $("summaryWinCondition").textContent=hasScale?allyPlan+" Your scaling gives you permission to play for clean Lord setups instead of forcing early fights.":allyPlan+" Look to create an early tempo lead before the enemy’s late-game tools come online.";
  const synergies=teamSynergy(allies), allyNeeds=["frontline","engage","cc","peel","objective"].filter(k=>allyProfile[k].yes===0);
  $("summarySynergy").textContent=synergies.length?`Registered combinations: ${synergies.slice(0,3).join(", ")}. Prioritize fights where those heroes can connect their abilities.`:allyNeeds.length?`No direct pair synergy is listed. Play around your strongest role interaction and avoid isolated fights; the main gaps are ${allyNeeds.slice(0,2).join(" and ")}.`:"No direct pair synergy is listed. Use disciplined front-to-back positioning and fight around your clearest engage.";
  const counterRows=enemies.map(enemy=>{
    const counters=allies.filter(ally=>ally.strong.includes(enemy.id)||ally.weak.includes(enemy.id));
    return {enemy,counters};
  }).sort((a,b)=>b.counters.length-a.counters.length);
  $("summaryCounters").innerHTML=counterRows.slice(0,3).map(({enemy,counters})=>`<li><strong>${esc(enemy.name)}:</strong> ${counters.length?`respect ${counters.map(h=>esc(h.name)).join(", ")} and track their key cooldowns`:`no listed direct counter—use vision, numbers and itemization`}</li>`).join("");
  const enemyLate=enemyProfile.scaling.yes>0, enemyEngage=enemyProfile.engage.yes>0||enemyProfile.cc.yes>0;
  $("summaryEnemyPlan").textContent=enemyLate?"They want time and uncontested farm. Deny side waves, invade only with information, and force them to contest the second objective.":enemyEngage?"They want a clean catch or front-to-back engage. Spread just enough to avoid chain control, keep peel for your carry, and punish missed ultimates.":"They are likely to win through picks and tempo. Keep lanes covered, make grouped rotations, and do not donate isolated deaths.";
  $("summaryMapTitle").textContent=`${map.name} game plan`;
  $("summaryPhases").innerHTML=map.phases.map((phase,i)=>`<article><span>${["OPENING","OBJECTIVE","LATE GAME"][i]}</span><p>${esc(phase)}</p></article>`).join("");
}
function renderAdvisor(){
  const step=getCurrentStep(),allies=teamHeroes("allies"),enemies=teamHeroes("enemies"),rank=ranked(step,true);
  const recommendations=step?.type==="ban"?rank.filter(x=>
    !allBanned().has(x.hero.id) && (x.hero.stats?.banRate!=null || x.hero.stats?.tier || x.reasons.some(r=>r.kind==="risk"))
  ):rank;
  const lane=step?.type==="pick"&&step.side==="allies"?draft.allyLanes[step.index]:null;
  $("advisorContext").textContent=step?.type==="ban"? (step.side==="allies"?"Ban threats to your team":"Recording enemy bans · enemy perspective"):step?.type==="pick"?(step.side==="allies"?`Ally ${step.index+1} · ${lane}${step.index===draft.youIndex?" · your slot":""}`:"Enemy pick preview · predict their strongest response"):"Review both compositions";
  $("recTitle").textContent=step?.type==="ban"?"Top priority bans":step?.type==="pick"?(step.side==="allies"?"Top picks for your team":"Likely enemy picks / threats"):"Draft logged";
  const metaDate=new Date(META_INFO.updated||"");
  const evidenceDate=Number.isNaN(metaDate.valueOf())?"date unknown":metaDate.toLocaleDateString();
  const mapName=MAP_GUIDES[draft.settings.map]?.name||"Selected map";
  $("recHint").textContent=step?.type==="pick"&&step.side==="enemies"?`Prediction based on your logged heroes · ${mapName} · ${META_INFO.scopeLabel||"Meta"} · ${evidenceDate}`:`Heuristic points · ${mapName} · ${META_INFO.scopeLabel||"Meta"} · ${evidenceDate}`;
  $("recList").replaceChildren();
  recommendations.slice(0,3).forEach((item,i)=>{
    const h=item.hero,card=document.createElement("div");card.className="rec-card";
    const actionLabel=step.type==="pick"&&step.side==="enemies"?"Log enemy pick":`Log ${step.type}`;
    card.innerHTML=`<div class="avatar-wrap">${avatarHtml(h)}</div><div class="rec-main"><div class="rec-title"><strong>${i+1}. ${esc(h.name)}</strong>${patchBadge(h)}<span class="rec-meta">${esc(h.role)} · ${esc(h.laneList.join("/")||"Unknown lane")}</span></div><div class="rec-reasons">${reasonHTML(item.reasons)}</div></div><div class="rec-action"><span class="rec-score">${Math.round(item.score)} pts</span><button type="button">${actionLabel}</button></div>`;
    card.querySelector("button").onclick=()=>handleHeroClick(h);$("recList").append(card);
  });
  if(!recommendations.length)$("recList").innerHTML=`<p class="empty-state">${loadState==="loading"?"Loading heroes…":step?.type==="ban"?"No supported priority bans left. Browse the hero catalogue to log a ban.":step?"No eligible candidates with known lane fit. Browse the catalogue below.":"All slots logged."}</p>`;
  const teammates=$("teammateRecommendations");teammates.replaceChildren();
  draft.allies.forEach((id,i)=>{
    if(id!=null)return;
    const s={type:"pick",side:"allies",index:i},top=ranked(s,true).slice(0,2),row=document.createElement("div");row.className="teammate-row";
    row.innerHTML=`<div><strong>Ally ${i+1} · ${esc(draft.allyLanes[i])}${i===draft.youIndex?" (you)":""}</strong><small>Unpicked</small></div><div class="teammate-candidates">${top.map(x=>`<div class="suggestion" title="${esc(x.reasons.map(r=>r.label).join(" · "))}"><div class="avatar-wrap">${avatarHtml(x.hero)}</div><div>${esc(x.hero.name)}<small>${esc(x.reasons.find(r=>r.kind!=="stat"&&!r.label.endsWith(" fit"))?.label||x.reasons[0]?.label||"Lane match")}</small></div></div>`).join("")||'<span class="subtle">No eligible lane matches</span>'}</div>`;
    teammates.append(row);
  });
  if(!teammates.childElementCount)teammates.innerHTML='<p class="subtle">All teammates have locked a hero.</p>';
  const threats=$("enemyThreats");threats.innerHTML=enemies.map(h=>{
    const matches=HEROES.filter(c=>!unavailableReason(c,null)&&(c.strong.includes(h.id)||h.weak.includes(c.id))).map(c=>candidateScore(c)).sort((a,b)=>b.score-a.score).slice(0,3);
    return `<div class="threat-card"><strong>${esc(h.name)}</strong> <span class="subtle">· ${esc(h.laneList.join("/")||"Lane unknown")}</span><br>Listed counters: ${matches.length?matches.map(x=>esc(x.hero.name)).join(", "):"No available listed counter"}</div>`;
  }).join("")||'<p class="subtle">Log enemy heroes to reveal source-listed counters.</p>';
  $("picksInfo").innerHTML=[...allies.map(h=>({h,side:"Ally"})),...enemies.map(h=>({h,side:"Enemy"}))].map(({h,side})=>`<div class="pick-info-card"><strong>${side}: ${esc(h.name)}</strong> · ${esc(h.role)} · ${esc(h.laneList.join("/")||"Unknown")}${h.stats?.winRate!=null?" · WR "+h.stats.winRate.toFixed(1)+"%":""}</div>`).join("")||'<p class="subtle">No picks yet.</p>';
  $("picksInfo").querySelectorAll(".pick-info-card").forEach(card=>{card.innerHTML=card.innerHTML.replace(/(WR\s+)(\d+(?:\.\d+)?)(%)/,(_,prefix,value,suffix)=>prefix+formatRate(value)+suffix);});
  const p=profile(allies),missing=LANES.filter(l=>!draft.allyLanes.some((assigned,i)=>assigned===l&&draft.allies[i]!=null));
  const needs=missing.map(l=>({label:l+" open",kind:"warn"}));
  if(!missing.length)needs.push({label:"All lanes assigned",kind:"good"});
  draft.allies.forEach((id,i)=>{const h=heroAt(id);if(h&&h.laneList.length&&!h.laneList.includes(draft.allyLanes[i]))needs.push({label:h.name+" off-lane",kind:"warn"});});
  if(allies.length>=2)for(const k of ["frontline","engage","cc","peel"]){if(p[k].known===allies.length&&p[k].yes===0)needs.push({label:"Need "+k,kind:"warn"});}
  $("compositionPills").innerHTML=needs.map(n=>`<span class="pill ${n.kind}">${esc(n.label)}</span>`).join("");
  const edges=(a,b)=>a.reduce((n,h)=>n+b.filter(e=>h.strong.includes(e.id)||e.weak.includes(h.id)).length,0);
  const allyEdge=edges(allies,enemies),enemyEdge=edges(enemies,allies),net=allyEdge-enemyEdge;
  $("scoreCircle").textContent=allies.length&&enemies.length?(net>0?"+":"")+net+" edge":"No edge yet";
  $("scoreCircle").title="Net source-listed counter relationships; not win probability.";
  $("scoreSummary").textContent=`${allies.length}/5 allies · ${allyEdge} vs ${enemyEdge} listed counters`;
const fieldLabels={frontline:"Frontline",engage:"Engage",cc:"Crowd control",peel:"Peel",sustain:"Sustain",burst:"Burst",scaling:"Scaling",objective:"Objective pressure"};
const knownFields=STRATEGY_FIELDS.filter(k=>p[k].known===allies.length&&allies.length>0),gaps=knownFields.filter(k=>p[k].yes===0),strengths=knownFields.filter(k=>p[k].yes>=Math.max(2,Math.ceil(allies.length*.6)));
  const roleCounts=Object.entries(allies.reduce((out,h)=>{for(const role of h.roleList)out[role]=(out[role]||0)+1;return out},{})).sort((a,b)=>b[1]-a[1]);
  const damageCounts=allies.reduce((out,h)=>{const type=damageType(h);if(type)out[type]=(out[type]||0)+1;return out},{});
  const allySynergies=teamSynergy(allies);
  const laneCoverage=LANES.map(l=>draft.allyLanes.some((assigned,i)=>assigned===l&&draft.allies[i]!=null)?l:null).filter(Boolean);
  $("compositionAnalysis").innerHTML=`<div class="composition-insights">
    <article><strong>Team shape</strong><p>${roleCounts.length?roleCounts.map(([role,count])=>`${esc(role)} ×${count}`).join(" · "):"No roles logged"}</p><small>${allies.length===5?"All five heroes are locked.":`${allies.length}/5 heroes logged.`}</small></article>
  <article><strong>What works</strong><p>${strengths.length?strengths.map(k=>esc(fieldLabels[k]||k)).join(" · "):"No confirmed shared strength yet"}</p><small>${allySynergies.length?`Synergy: ${esc(allySynergies.slice(0,2).join("; "))}`:"No direct pair synergy is listed."}</small></article>
  <article><strong>Composition gaps</strong><p class="${gaps.length?"gap-text":"good-text"}">${gaps.length?gaps.map(k=>esc(fieldLabels[k]||k)).join(" · "):"No known structural gap"}</p><small>${laneCoverage.length}/5 assigned lanes have a logged hero.</small></article>
  <article><strong>Damage profile</strong><p>${Object.keys(damageCounts).length?Object.entries(damageCounts).map(([type,count])=>`${esc(type[0].toUpperCase()+type.slice(1))} ×${count}`).join(" · "):"Not tagged in catalogue"}</p><small>${Object.keys(damageCounts).length<2?"Damage tags are incomplete; verify whether the draft can pressure both armor and magic defense.":"Mixed damage profile."}</small></article>
  </div>`;
  const simStep=draft.allies[draft.youIndex]==null?{type:"pick",side:"allies",index:draft.youIndex}:{type:"pick",side:"allies",index:draft.youIndex};
  const simPool=HEROES.filter(h=>!unavailableReason(h,simStep)&&!allies.some(a=>a.id===h.id)&&!allBanned().has(h.id));
  const sim=simPool.map(h=>candidateScore(h,{side:"allies",lane:draft.allyLanes[draft.youIndex],replaceIndex:draft.youIndex,step:simStep,personal:true})).sort((a,b)=>b.score-a.score||a.hero.name.localeCompare(b.hero.name)).slice(0,3);
  $("simulatorTips").innerHTML=`<li><strong>What this means:</strong> ${allies.length===5?"Your current five are locked; these are hypothetical alternatives for your marked lane, not recommendations to replace a chosen hero.":"These candidates are evaluated against the current composition and the open lane."}</li>${sim.length?`<li><strong>Best alternative candidates:</strong><div class="candidate-preview-list">${sim.map(x=>`<span class="candidate-preview"><b>${esc(x.hero.name)}</b><small>${esc(x.hero.role)} · ${esc(x.hero.laneList.join("/")||"Unknown")}</small><em>${esc(x.reasons.filter(r=>r.kind!=="stat").slice(0,2).map(r=>r.label).join(" · ")||"Best available structural fit")}</em></span>`).join("")}</div></li>`:"<li>No unused candidate has enough verified lane or composition data.</li>"}<li><strong>Data note:</strong> Unknown strategic tags are not treated as absent capabilities.</li>`;
  const myLane=draft.allyLanes[draft.youIndex],myHero=heroAt(draft.allies[draft.youIndex]),map=MAP_GUIDES[draft.settings.map],opps=enemies.filter(h=>h.laneList.includes(myLane));
  $("strategyPreview").textContent=map.name+" · "+map.tips[0];
  const tips=[`<strong>${esc(myLane)} game plan:</strong> ${esc(ROLE_TIPS[myLane])}`,`<strong>${esc(map.name)}:</strong> ${esc(map.tips.join(" "))}`];
  if(opps.length)tips.push("<strong>Possible lane opponents:</strong> "+opps.map(h=>esc(h.name)).join(", ")+" (flex assignments are not confirmed).");
  if(myHero&&enemies.length){
    const risks=enemies.filter(h=>myHero.weak.includes(h.id)||h.strong.includes(myHero.id)),counters=enemies.filter(h=>myHero.strong.includes(h.id)||h.weak.includes(myHero.id));
    if(risks.length)tips.push("<strong>Listed threats:</strong> "+risks.map(h=>esc(h.name)).join(", "));
    if(counters.length)tips.push("<strong>Listed favorable matchups:</strong> "+counters.map(h=>esc(h.name)).join(", "));
  }else if(!myHero)tips.push("<strong>Before locking:</strong> use the teammate and active-pick tabs to cover unfilled lanes.");
  $("strategyTips").innerHTML=tips.map(s=>"<li>"+s+"</li>").join("");
  renderStrategyPlaybook(allies,enemies,map);
  renderPostDraftSummary(allies,enemies,allyEdge,enemyEdge,map);
}
function renderCatalogue(){
  const step=getCurrentStep(),rank=ranked(step),rankMap=new Map(rank.map((x,i)=>[x.hero.id,{...x,rank:i+1}]));
  const strictTop=new Map(ranked(step,true).filter(x=>step?.type!=="ban"||(!allBanned().has(x.hero.id)&&(x.hero.stats?.banRate!=null||x.hero.stats?.tier||x.reasons.some(r=>r.kind==="risk")))).slice(0,3).map((x,i)=>[x.hero.id,i+1]));
  const visible=HEROES.filter(h=>{
    const blocked=unavailableReason(h,step);
    if(blocked&&!filterState.showUnavailable)return false;
    return (filterState.role==="all"||h.roleList.includes(filterState.role))&&(filterState.lane==="all"||h.laneList.includes(filterState.lane))&&(!filterState.style||h.style===filterState.style)&&(!filterState.output||h.output===filterState.output)&&(!filterState.search||normName(h.name).includes(normName(filterState.search)));
  });
  const metric=h=>filterState.sort==="tier"?(h.stats?.tier?tierPoints[h.stats.tier]:-Infinity):h.stats?.[filterState.sort]??-Infinity;
  visible.sort((a,b)=>{
    const availability=Number(Boolean(unavailableReason(a,step)))-Number(Boolean(unavailableReason(b,step)));if(availability)return availability;
    const d=filterState.sort==="draft"?(rankMap.get(b.id)?.score??-Infinity)-(rankMap.get(a.id)?.score??-Infinity):filterState.sort==="name"?0:metric(b)-metric(a);
    return d||a.name.localeCompare(b.name);
  });
  $("grid").replaceChildren();
  visible.forEach(h=>{
    const reason=unavailableReason(h,step),rec=strictTop.get(h.id),score=rankMap.get(h.id),card=document.createElement("button"); const alreadyBanned=step?.type==="ban"&&allBanned().has(h.id);
    card.type="button";card.className="hero-mini"+(reason?" is-unavailable":"")+(rec?" recommended":"");
    card.disabled=!!reason||!step;
    card.setAttribute("aria-label",heroTooltipText(h));
    card.innerHTML=`<div class="avatar-wrap">${avatarHtml(h)}</div>${reason?`<span class="unavailable-label">${esc(reason)}</span>`:""}<div class="mini-name">${esc(h.name)}</div><div class="mini-role">${esc(h.role)} · ${esc(h.laneList.join("/")||"?")}</div><div class="mini-badges">${rec?`<span class="mini-badge recommended">#${rec}</span>`:""}${patchBadge(h)}${alreadyBanned&&!reason?'<span class="mini-badge ban">Logged ban</span>':""}${h.stats?.tier?`<span class="mini-badge tier">${esc(h.stats.tier)}</span>`:""}${h.stats?.winRate!=null?`<span class="mini-badge">WR ${h.stats.winRate.toFixed(1)}%</span>`:""}${step?.type==="ban"&&h.stats?.banRate!=null?`<span class="mini-badge ban">BAN ${h.stats.banRate.toFixed(0)}%</span>`:""}</div>${heroTooltipHtml(h)}`;
    card.querySelectorAll(".mini-badge").forEach(b=>{b.textContent=b.textContent.replace(/(WR|BAN)\s+(\d+(?:\.\d+)?)%?/,(_,label,value)=>`${label} ${formatRate(value)}%`);});
    card.onclick=()=>handleHeroClick(h);$("grid").append(card);
  });
  if(!visible.length)$("grid").innerHTML='<p class="empty-state">'+(loadState==="loading"?"Loading heroes…":"No heroes match the current filters.")+"</p>";
  $("count").textContent=`${visible.length} shown · ${HEROES.filter(h=>!unavailableReason(h,step)).length} eligible`;
}
function renderTabs(){
  document.querySelectorAll("[data-tab]").forEach(b=>{const on=b.dataset.tab===activeTab;b.setAttribute("aria-selected",String(on));b.tabIndex=on?0:-1;$("panel-"+b.dataset.tab).hidden=!on;});
}
function hasMetricData(key){
  if(key==="name"||key==="draft")return true;
  return HEROES.some(h=>Number.isFinite(h.stats?.[key])||(key==="tier"&&h.stats?.tier));
}
function syncControls(){
  const s=draft.settings;
  for(const [id,key] of Object.entries({formatSelect:"format",rankSelect:"rank",sideSelect:"side",preLaneSelect:"lane",preRoleSelect:"role",mapSelect:"map",metaProfileSelect:"metaProfile"}))$(id).value=s[key];
  $("rankSelect").disabled=s.format==="tournament";
  ["winRate","banRate","pickRate","tier"].forEach(key=>{
    const option=$("sortSelect").querySelector(`option[value="${key}"]`);
    if(!option)return;
    const unavailable=HEROES.length>0&&!hasMetricData(key);
    option.disabled=unavailable;
    option.textContent=key==="winRate"?`Win rate${unavailable?" (unavailable)":""}`:key==="banRate"?`Ban rate${unavailable?" (unavailable)":""}`:key==="pickRate"?`Pick rate${unavailable?" (unavailable)":""}`:`Tier${unavailable?" (unavailable)":""}`;
    option.title=unavailable?"This catalogue does not contain numeric values for this metric.":"";
  });
  $("sortSelect").value=filterState.sort;$("showUnavailable").checked=filterState.showUnavailable;
  if($("searchInput").value!==filterState.search)$("searchInput").value=filterState.search;
  document.querySelectorAll(".chip").forEach(b=>{const on=filterState[b.dataset.group]===b.dataset.kind;b.classList.toggle("active",on);b.setAttribute("aria-pressed",String(on));});
  $("undoBtn").disabled=!historyStack.length;$("redoBtn").disabled=!redoStack.length;
}
function renderAll(){syncControls();renderBoard();renderAdvisor();renderTabs();renderCatalogue();upgradeTooltips();}
let aiEngine=null, aiLoading=null;
const AI_MODELS=["Llama-3.2-1B-Instruct-q4f32_1-MLC","SmolLM2-360M-Instruct-q4f32_1-MLC"];
const MOBILE_AI_MODELS=["SmolLM2-135M-Instruct-q0f16-MLC","SmolLM2-360M-Instruct-q4f32_1-MLC"];
const isMobileDevice=()=>/iPhone|iPad|iPod|Android/i.test(navigator.userAgent)||Math.min(screen.width,screen.height)<=600;
function coachFacts(){
  const step=getCurrentStep(),allies=teamHeroes("allies"),enemies=teamHeroes("enemies"),map=MAP_GUIDES[draft.settings.map];
  const recommendations=step?ranked(step,true).slice(0,3).map(x=>({hero:x.hero.name,score:Math.round(x.score),reasons:x.reasons.slice(0,2).map(r=>r.label.slice(0,90))})):[];
  const needs=[...document.querySelectorAll("#compositionPills .pill")].map(x=>x.textContent.trim()).slice(0,8);
  const currentAction=step?.type==="ban"?(step.side==="allies"?"Your team is banning one hero from the enemy pool.":"The enemy team is banning; record it and prepare for the next ally action."):step?.type==="pick"?(step.side==="allies"?"Your team is selecting a hero for the listed ally slot.":"The enemy team is selecting a hero; prepare a response, but do not treat it as your pick."):"Draft complete; summarize the final matchup.";
  const recentPatches=(META_INFO.patches||[]).slice(0,1).map(p=>({version:p.version,date:p.date,heroes:(p.heroes||[]).slice(0,8).map(h=>({name:h.name,type:h.type,summary:(h.summary||"").slice(0,140)}))}));
  return {meta:{scope:META_INFO.scopeLabel||"Unknown",note:(META_INFO.scopeNote||"").slice(0,180),patches:recentPatches},draft:{format:draft.settings.format,rank:draft.settings.rank,firstPick:draft.settings.side,map:map.name,currentStep:step?`${step.side} ${step.type} ${step.index+1}`:"complete",currentAction},allies:allies.map(h=>({name:h.name,role:h.role,lanes:h.laneList})),enemies:enemies.map(h=>({name:h.name,role:h.role,lanes:h.laneList})),teamNeeds:needs,topCandidates:recommendations,mapGuidance:(map.tips||[]).slice(0,3).map(t=>t.slice(0,140))};
}
async function loadAIEngine(){
  if(aiEngine)return aiEngine;
  if(aiLoading)return aiLoading;
  if(location.protocol!=="https:"&&!(["localhost","127.0.0.1"].includes(location.hostname)))throw new Error("This local address is not a secure WebGPU origin. Open the app at http://localhost:3000 or use the deployed HTTPS URL.");
  if(!navigator.gpu)throw new Error("WebGPU is unavailable in this browser or device.");
  const models=isMobileDevice()?MOBILE_AI_MODELS:AI_MODELS;
  aiLoading=(async()=>{
    const webllm=await import("https://esm.run/@mlc-ai/web-llm");
    let lastError;
    for(const model of models){
      try{
        const engine=await webllm.CreateMLCEngine(model,{initProgressCallback:report=>{
          const progress=$("aiCoachProgress"),bar=$("aiCoachProgressBar");progress.hidden=false;
          const value=Number.isFinite(report?.progress)?Math.round(report.progress*100):0;bar.style.width=value+"%";
          const message=report?.text||`Loading ${isMobileDevice()?"lightweight mobile":"local"} AI model…`;
          $("aiCoachStatus").textContent=message;
          $("aiCoachInlineStatus").textContent=message;
        }});
        aiEngine=engine;return engine;
      }catch(error){lastError=error;}
    }
    throw lastError||new Error("No compatible local AI model could be initialized.");
  })();
  try{return await aiLoading;}finally{aiLoading=null;}
}
function publishAICoach(text,status){
  $("aiCoachInlineOutput").textContent=text;
  $("aiCoachInlineStatus").textContent=status;
  $("aiCoachInline").dataset.state=/unavailable|could not|failed|error/i.test(status) ? "error" : "ready";
  $("aiCoachInline").hidden=false;
  if($("aiCoachDialog").open)$("aiCoachDialog").close();
}
function fallbackCoachRead(facts){
  const candidates=(facts.topCandidates||[]).slice(0,2).map(x=>x.hero).join(" or ")||"the highest-ranked listed candidate";
  const allies=(facts.allies||[]).map(x=>x.name).join(", ")||"your logged allies";
  const enemies=(facts.enemies||[]).map(x=>x.name).join(", ")||"the enemy team";
  const mapTip=facts.mapGuidance?.[0]||"Play around your next objective and avoid isolated fights.";
  return `READ\n${facts.draft.currentAction} Map: ${facts.draft.map}. Meta: ${facts.meta.scope}.\n\nNEXT ACTION\nPrioritize ${candidates}, then confirm lane fit before locking.\n\nSYNERGY\nBuild around ${allies}; cover the open team needs before adding another damage profile.\n\nTHREATS\nTrack ${enemies} and do not commit without vision or a clear objective setup.\n\nFIRST 5 MINUTES\n${mapTip}`;
}
function isLeakedAIAnswer(answer){
  const text=String(answer||"");
  return text.length<80||/you are an mlbb draft coach|use only the supplied draft facts|exactly these headings|this is advice, not a guaranteed/i.test(text)||!["READ","NEXT ACTION","SYNERGY","THREATS","FIRST 5 MINUTES"].every(h=>new RegExp(`\\b${h}\\b`,'i').test(text));
}
async function runAICoach(){
  const output=$("aiCoachOutput"),status=$("aiCoachStatus"),button=$("aiCoachRun");
  const trigger=$("aiCoachBtn");
  button.disabled=true;trigger.disabled=true;$("aiCoachInline").hidden=false;
  $("aiCoachInlineOutput").textContent="The AI coach is preparing a background analysis. You can continue the draft.";
  $("aiCoachInlineStatus").textContent="Loading in background…";
  output.textContent="Preparing a grounded draft read…";
  try{
    let engine=await loadAIEngine(),facts=coachFacts();
    status.textContent="Analyzing the current draft locally…";
    const coachSystemPrompt=isMobileDevice()?"Return only five short sections: READ, NEXT ACTION, SYNERGY, THREATS, FIRST 5 MINUTES. Use only the supplied facts. Do not repeat these instructions. Do not invent hero details.":"You are an MLBB draft coach. Use only the supplied draft facts. Always state the meta scope when discussing statistical strength. Philippines Pro means professional league data, not Philippine ranked-server data. Patch labels are signals, not proof that a hero is automatically strong; weigh them with statistics, synergy, counters, lane fit, and map. Do not invent hero abilities, statistics, counters, lanes, or map mechanics. A ban by allies means YOUR TEAM is banning from the ENEMY pool. Give concise advice with exactly these headings: READ, NEXT ACTION, SYNERGY, THREATS, FIRST 5 MINUTES.";
    const request=()=>engine.chat.completions.create({messages:[
      {role:"system",content:coachSystemPrompt},
      {role:"user",content:JSON.stringify(facts)}
    ],temperature:.2,max_tokens:420});
    let response;
    try{response=await request();}catch(error){
      if(!/disposed|device lost|device.*destroyed/i.test(error?.message||""))throw error;
      aiEngine=null;
      status.textContent="Recovering the mobile AI engine…";
      engine=await loadAIEngine();
      response=await request();
    }
    const rawAnswer=response.choices?.[0]?.message?.content||"";
    const answer=isLeakedAIAnswer(rawAnswer)?fallbackCoachRead(facts):rawAnswer;
    output.textContent=answer;
    status.textContent="Generated locally on this device.";
    publishAICoach(answer,isLeakedAIAnswer(rawAnswer)?"Local read · AI response filtered":"AI-enhanced read · generated locally");
  }catch(error){
    console.info("Local AI coach unavailable; rules-based advisor remains active.",error);
    const localOrigin=location.protocol!=="https:"&&!(["localhost","127.0.0.1"].includes(location.hostname));
    const detail=error?.message?` (${error.message.slice(0,160)})`:"";
    const message=localOrigin?"This local network address cannot run the AI model because it is not HTTPS. Open http://localhost:3000 on this computer, or use the deployed HTTPS site. You can continue using the draft advisor below.":`The on-device AI coach could not start${detail}. The standard draft advisor remains available.`;
    output.textContent=message;
    status.textContent="Use the standard draft advisor on this device.";
    publishAICoach("The standard Draft Helper remains active for this draft.","Standard advisor active");
  }finally{button.disabled=false;trigger.disabled=false;$("aiCoachProgress").hidden=true;}
}
$("aiCoachBtn").onclick=runAICoach;
$("aiCoachClose").onclick=()=>$("aiCoachDialog").close();
$("aiCoachRun").onclick=runAICoach;
for(const [id,key] of Object.entries({formatSelect:"format",rankSelect:"rank",sideSelect:"side",preLaneSelect:"lane",preRoleSelect:"role",mapSelect:"map",metaProfileSelect:"metaProfile"})){
  $(id).onchange=e=>{
    const value=e.target.value;if(value===draft.settings[key])return;
    if((key==="format"||key==="rank"||key==="side")&&draftSequence.some(isLogged)&&!confirm("Changing draft rules starts a new draft. Continue?")){syncControls();return;}
    pushHistory();
    if(key==="format"||key==="rank"||key==="side"){const settings={...draft.settings,[key]:value};draft=freshDraft(settings);if(settings.lane!=="all")setLane(draft.youIndex,settings.lane);selectedStepIndex=null;buildDraftSequence();}
    else{draft.settings[key]=value;if(key==="lane"&&value!=="all")setLane(draft.youIndex,value);if(key==="metaProfile"){renderAll();loadHeroes();return;}}
    renderAll();
  };
}
$("strategyPreview").onclick=()=>{activeTab="strategy";renderTabs();};
$("skipBanBtn").onclick=skipCurrentBan;
$("resumeBtn").onclick=()=>{selectedStepIndex=null;renderAll();};
$("undoBtn").onclick=undoDraft;$("redoBtn").onclick=redoDraft;
$("resetBtn").onclick=()=>{if(draftSequence.some(isLogged)&&!confirm("Clear all picks and bans? You can undo this."))return;pushHistory();draft=freshDraft({...draft.settings});if(draft.settings.lane!=="all")setLane(draft.youIndex,draft.settings.lane);filterState=freshFilters();selectedStepIndex=null;buildDraftSequence();renderAll();};
document.querySelectorAll("[data-tab]").forEach(b=>{
  b.onclick=()=>{activeTab=b.dataset.tab;renderTabs();};
  b.onkeydown=e=>{if(!["ArrowLeft","ArrowRight","Home","End"].includes(e.key))return;e.preventDefault();const tabs=[...document.querySelectorAll("[data-tab]")],i=tabs.indexOf(b),next=e.key==="Home"?0:e.key==="End"?tabs.length-1:(i+(e.key==="ArrowRight"?1:-1)+tabs.length)%tabs.length;activeTab=tabs[next].dataset.tab;renderTabs();tabs[next].focus();};
});
document.querySelectorAll(".chip").forEach(b=>b.onclick=()=>{const g=b.dataset.group,k=b.dataset.kind;filterState[g]=["style","output"].includes(g)&&filterState[g]===k?null:k;syncControls();renderCatalogue();});
$("searchInput").oninput=e=>{filterState.search=e.target.value;renderCatalogue();};
$("sortSelect").onchange=e=>{filterState.sort=e.target.value;renderCatalogue();};
$("showUnavailable").onchange=e=>{filterState.showUnavailable=e.target.checked;renderCatalogue();};
$("clearFiltersBtn").onclick=()=>{filterState=freshFilters();syncControls();renderCatalogue();};
document.addEventListener("keydown",e=>{
  if(e.target.matches("input,select,textarea,[contenteditable]"))return;
  if(e.key==="/"&&!e.ctrlKey&&!e.metaKey){e.preventDefault();$("searchInput").focus();}
  if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==="z"){e.preventDefault();e.shiftKey?redoDraft():undoDraft();}
  if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==="y"){e.preventDefault();redoDraft();}
});
function upgradeTooltips(root=document){
  root.querySelectorAll("[title]").forEach(el=>{
    const text=el.getAttribute("title");
    if(!text)return;
    el.dataset.tooltip=text.replace(/(WR|BAN)\s+(\d+(?:\.\d+)?)%/g,(_,label,value)=>`${label} ${formatRate(value)}%`);
    el.removeAttribute("title");
  });
}
upgradeTooltips();
new MutationObserver(mutations=>mutations.forEach(m=>{
  if(m.type==="attributes"&&m.attributeName==="title")upgradeTooltips(m.target.parentElement||document);
})).observe(document.body,{subtree:true,attributes:true,attributeFilter:["title"]});
let touchTooltipTimer=null;
let tooltipSuppressedUntil=0;
function suppressTooltips(){
  tooltipSuppressedUntil=Date.now()+700;
  document.body.classList.add("tooltip-suppressed");
  window.setTimeout(()=>{if(Date.now()>=tooltipSuppressedUntil)document.body.classList.remove("tooltip-suppressed");},750);
}
function positionHeroTooltip(card){
  if(!card)return;
  const rect=card.getBoundingClientRect();
  const tooltipWidth=window.innerWidth<=600?235:286;
  const scrollBox=card.closest(".hero-scroll"),scrollRect=scrollBox?.getBoundingClientRect();
  const edgeGap=12,center=rect.left+rect.width/2;
  card.classList.remove("tooltip-left","tooltip-right");
  if(center<tooltipWidth/2+edgeGap)card.classList.add("tooltip-left");
  else if(window.innerWidth-center<tooltipWidth/2+edgeGap)card.classList.add("tooltip-right");
  card.classList.toggle("tooltip-below",Boolean(scrollRect&&rect.top-scrollRect.top<180));
}
function positionGenericTooltip(element){
  if(!element)return;
  const rect=element.getBoundingClientRect(),tooltipWidth=window.innerWidth<=600?235:310,edgeGap=12,center=rect.left+rect.width/2;
  element.classList.remove("tooltip-left","tooltip-right");
  if(center<tooltipWidth/2+edgeGap)element.classList.add("tooltip-left");
  else if(window.innerWidth-center<tooltipWidth/2+edgeGap)element.classList.add("tooltip-right");
}
document.addEventListener("pointerover",event=>{if(Date.now()<tooltipSuppressedUntil)return;positionHeroTooltip(event.target.closest?.(".hero-mini"));positionGenericTooltip(event.target.closest?.("[data-tooltip]"));});
document.addEventListener("focusin",event=>{positionHeroTooltip(event.target.closest?.(".hero-mini"));positionGenericTooltip(event.target.closest?.("[data-tooltip]"));});
document.addEventListener("pointerdown",event=>{
  if(event.pointerType!=="touch")return;
  document.querySelectorAll("[data-tooltip].tooltip-open,.hero-mini.tooltip-open,.ban-slot.tooltip-open").forEach(el=>el.classList.remove("tooltip-open"));
  const target=event.target.closest?.(".hero-mini,.ban-slot,[data-tooltip]");
  if(!target)return;
  positionHeroTooltip(target.closest?.(".hero-mini"));positionGenericTooltip(target.closest?.("[data-tooltip]"));
  clearTimeout(touchTooltipTimer);
  touchTooltipTimer=setTimeout(()=>target.classList.add("tooltip-open"),350);
});
document.addEventListener("pointerup",event=>{if(event.pointerType==="touch")clearTimeout(touchTooltipTimer);});
document.addEventListener("pointercancel",()=>clearTimeout(touchTooltipTimer));
document.addEventListener("contextmenu",event=>{
  if(event.pointerType==="touch"&&event.target.closest?.(".hero-mini,.ban-slot,[data-tooltip]"))event.preventDefault();
});
$("dnaMount").append($("postDraftSummary"));
buildDraftSequence();renderAll();loadHeroes();
