
// StoreTracker Pro
const APP_URL = location.origin + "/";
let sb = null, role = "", timerId = 0;
const SIZES = ["XS","S","M","L","XL"];
const $ = s => document.querySelector(s);
const esc = v => String(v ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
let bays = [], people = [], items = [], look = {}, history = null, query = "", loaded = false;
let stream = null, camUsed = false, scanned = false, back = 0;

function say(t){ const m=$("#msg"); m.textContent=t; m.hidden=false; clearTimeout(say.t); say.t=setTimeout(()=>m.hidden=true,4000); }
const admin = () => role === "admin";
// engineer bays carry a name; their code only appears inside the QR link
const nameOf = code => bays.find(b => b.code === code)?.label || code;
const sizeText = b => b.size === "ENG" ? "Engineer" : b.size;
function engineerCode(name){
  const base = ("ENG-" + name.normalize("NFD").replace(/[\u0300-\u036f]/g,"").toUpperCase().replace(/[^A-Z0-9]+/g,"-")).slice(0,17).replace(/-+$/,"");
  let code = base, n = 2;
  while (bays.some(b => b.code === code)) code = `${base}-${n++}`;
  return code;
}
const toItem = r => ({id:r.id, bay:r.bay || r.bay_label, job:r.job, po:r.po, by:r.added_by, at:Date.parse(r.added_at), active:!r.removed_at, removedBy:r.removed_by, movedTo:r.moved_to, movedFrom:r.moved_from, removedAt:r.removed_at && Date.parse(r.removed_at), note:r.note || "", noteBy:r.note_by || "", firstAt:Date.parse(r.first_in || r.added_at)});

// ---- time in bay ----
const DAY = 864e5;
const DEFAULT_BANDS = [{days:7, colour:"#b85400"}, {days:14, colour:"#6a1b9a"}];
const bands = () => (look.ageBands || DEFAULT_BANDS).filter(b => hex(b.colour) && b.days > 0).sort((a,b) => a.days - b.days);
const span = (from, to) => Math.max(0, (to || Date.now()) - from);
const daysIn = i => Math.floor(span(i.at, i.removedAt) / DAY);
function howLong(ms){
  const h = Math.floor(ms / 36e5), d = Math.floor(h / 24);
  if (!h) return "under an hour";
  if (!d) return `${h} hr${h === 1 ? "" : "s"}`;
  return `${d} day${d === 1 ? "" : "s"}${h % 24 ? ` ${h % 24} hr${h % 24 === 1 ? "" : "s"}` : ""}`;
}
const short = i => { const h = Math.floor(span(i.at) / 36e5); return h < 24 ? `${h}h` : `${Math.floor(h/24)}d`; };
// the colour band reached by the longest-waiting entry, if any
const bandFor = list => { const oldest = Math.max(-1, ...list.map(daysIn)); return bands().filter(b => oldest >= b.days).pop(); };
const bandStyle = band => band ? `;background:${band.colour};color:${textOn(band.colour)}` : "";
const tileLine = i => `<span>Job ${esc(i.job)} · PO ${esc(i.po)} · ${short(i)}${i.note ? " 📝" : ""}</span>`;
const active = code => items.filter(i => i.bay === code).sort((a,b)=>a.at-b.at);
const when = t => t ? new Date(t).toLocaleString("en-GB",{day:"numeric",month:"short",hour:"2-digit",minute:"2-digit"}) : "";
const slug = code => "bay-" + code;
// racks follow the order saved in Setup; new ones go to the end, alphabetically
const rackPos = r => { const i = (look.rackOrder || []).indexOf(r); return i < 0 ? 1e6 : i; };
const sortBays = () => bays.sort((a,b)=>rackPos(a.row)-rackPos(b.row) || a.row.localeCompare(b.row) || SIZES.indexOf(a.size)-SIZES.indexOf(b.size) || (a.label || a.code).localeCompare(b.label || b.code,undefined,{numeric:true}));
const matches = (i,q) => [i.job,i.po,i.by,i.removedBy,i.note,bays.find(b => b.code === i.bay)?.label].some(v => String(v||"").toLowerCase().includes(q));
const route = () => location.hash.slice(1) || (admin() ? "map" : "scan");

const hex = v => /^#[0-9a-f]{6}$/i.test(v || "") ? v : "";
const textOn = h => { const n = parseInt(h.slice(1),16); return (n>>16)*.299 + (n>>8&255)*.587 + (n&255)*.114 > 150 ? "#000000" : "#ffffff"; };
const COLOURS = [["sub","Subtitles","--fg"],["accent","Buttons and tabs","--accent"],["free","Free bays","--free"],["taken","Used bays","--taken"]];

function applyLook(){
  const st = document.documentElement.style;
  const put = (k,v) => v ? st.setProperty(k,v) : st.removeProperty(k);
  for (const [key] of COLOURS) put("--"+key, hex(look[key]));
  for (const k of ["free","taken","accent"]) put("--on-"+k, hex(look[k]) && textOn(look[k]));
  const img = $("#logo"), ok = String(look.logo||"").startsWith("data:image/");
  if (ok) img.src = look.logo;
  img.hidden = !ok;
}

// runs a database call; shows a message and returns null if it fails
async function run(query){
  try {
    const {data, error} = await query;
    if (error) throw error;
    return data ?? true;
  } catch { say("Not saved. Check the Wi-Fi and try again."); return null; }
}

// PIN functions answer with {error} when the PIN is wrong
async function pinCall(fn, args){
  const res = await run(sb.rpc(fn, args));
  if (!res) return null;
  if (res.error) { say(res.error); if ($("#pin")) { $("#pin").value = ""; $("#hello").textContent = ""; $("#pin").focus(); } return null; }
  return res;
}
const readPin = () => { const pin = $("#pin").value; if (/^\d{4}$/.test(pin)) return pin; say("Enter your 4-digit PIN."); $("#pin").focus(); return ""; };

async function saveLook(change){
  const next = {...look, ...change};
  if (await run(sb.from("settings").update({data:next}).eq("id",1))) refresh();
}

// bays saved under the old name "Engineers" show as "Engineer Bays", keeping their order and colour
const rackName = r => r === "Engineers" ? "Engineer Bays" : r;

async function refresh(){
  const [b, i, l, p] = await Promise.all([
    sb.from("bays").select("*"),
    sb.from("items").select("*").is("removed_at", null).limit(1000),
    sb.from("settings").select("data").eq("id",1).single(),
    admin() ? sb.from("people").select("id,name") : {data:[]}
  ]);
  if (b.error || i.error || l.error || p.error) { say("Can't reach the stock data. Check the Wi-Fi."); return; }
  const next = JSON.stringify([b.data,i.data,l.data,p.data,Math.floor(Date.now() / 36e5)]); // redraws hourly for the timers
  if (next === refresh.last) return;
  refresh.last = next;
  look = l.data.data || {};
  if (look.rackOrder) look.rackOrder = look.rackOrder.map(rackName);
  if (look.racks) look.racks = Object.fromEntries(Object.entries(look.racks).map(([k,v]) => [rackName(k), v]));
  bays = b.data.map(x => ({code:x.code, size:x.size, row:rackName(x.rack), label:x.label || ""})); sortBays();
  items = i.data.map(toItem);
  people = p.data.sort((a,b)=>a.name.localeCompare(b.name));
  loaded = true; applyLook(); render();
}

function render(){
  let r = route();
  if (!admin() && (r === "labels" || r === "setup" || r === "log" || r === "times")) r = "scan";
  document.querySelectorAll("nav a").forEach(a => a.getAttribute("href")==="#"+r ? a.setAttribute("aria-current","page") : a.removeAttribute("aria-current"));
  if (r !== "scan") stopCam();
  if (!loaded) return;
  if (r === "scan") scanView();
  else if (r.startsWith("bay-")) bayView(r.slice(4));
  else if (r === "labels" && admin()) labelsView();
  else if (r === "setup" && admin()) setupView();
  else if (r === "log" && admin()) logView();
  else if (r === "times" && admin()) timeView();
  else mapView();
}

function stopCam(){ stream?.getTracks().forEach(t => t.stop()); stream = null; }

function scanView(){
  if ($("#cam")) return; // data updates must not restart the camera
  $("#view").innerHTML = `<div class="form"><h2>Scan a bay label</h2>
    <video id="cam" class="cam" playsinline muted hidden></video>
    <button class="primary big" id="start">Open camera</button>
    <p id="camMsg" class="muted">Or tap a bay on the <a href="#map">stores map</a>.</p></div>`;
  $("#start").onclick = startCam;
  if (camUsed) startCam();
}

async function startCam(){
  const video = $("#cam"), button = $("#start");
  button.hidden = true;
  try {
    const s = await navigator.mediaDevices.getUserMedia({video:{facingMode:"environment"}});
    if (!video.isConnected || stream) return s.getTracks().forEach(t => t.stop());
    stream = s; video.srcObject = s; video.hidden = false; await video.play(); camUsed = true;
  } catch {
    button.hidden = false;
    $("#camMsg") && ($("#camMsg").textContent = "The camera isn't available. Open this page in the device's web browser and allow camera access.");
    return;
  }
  const canvas = document.createElement("canvas"), c = canvas.getContext("2d", {willReadFrequently:true});
  let ignored = "";
  (function tick(){
    if (!stream || !video.isConnected) return;
    if (video.videoWidth) {
      canvas.width = video.videoWidth; canvas.height = video.videoHeight;
      c.drawImage(video,0,0);
      const hit = jsQR(c.getImageData(0,0,canvas.width,canvas.height).data, canvas.width, canvas.height);
      if (hit && hit.data && hit.data !== ignored) {
        const code = hit.data.match(/#bay-([A-Za-z0-9-]+)$/)?.[1];
        if (code && bays.some(b => b.code === code)) { scanned = true; location.hash = slug(code); return; }
        ignored = hit.data; say("That isn't a label for one of your bays.");
      }
    }
    setTimeout(tick, 200);
  })();
}

// after a scanned booking, return to the camera for the next person
function done(){ if (scanned) back = setTimeout(() => location.hash = "scan", 2500); }

const COLS = 30;
const TILE_W = 6, TILE_H = 4; // every box on the floor plan starts, and is cleaned up to, this size
let noteFor = ""; // the entry whose note is being edited
let draft = null; // positions being arranged, not yet saved

// saved positions, with any new bays lined up underneath
function placed(saved){
  const plan = {};
  for (const b of bays) if (saved?.[b.code]) plan[b.code] = {...saved[b.code]};
  let x = 0, y = Math.max(0, ...Object.values(plan).map(r => r.y + r.h)), tall = 0, rack = null;
  for (const b of bays) {
    if (plan[b.code]) continue;
    const w = TILE_W, h = TILE_H;
    if (x + w > COLS || (rack !== null && rack !== b.row)) { x = 0; y += tall + 1; tall = 0; }
    plan[b.code] = {x, y, w, h}; x += w; tall = Math.max(tall, h); rack = b.row;
  }
  return plan;
}
const overlaps = (a,b) => a.x < b.x+b.w && b.x < a.x+a.w && a.y < b.y+b.h && b.y < a.y+a.h;

// every box the same size, in the usual order, one block per rack with room above for its title
function tidied(){
  const plan = {};
  let top = 2;
  for (const rack of [...new Set(bays.map(b=>b.row))]) {
    const inRack = bays.filter(b => b.row === rack);
    const across = Math.floor(COLS / TILE_W);
    inRack.forEach((b,n) => plan[b.code] = {x:(n % across) * TILE_W, y:top + Math.floor(n / across) * TILE_H, w:TILE_W, h:TILE_H});
    top += Math.ceil(inRack.length / across) * TILE_H + 3;
  }
  return plan;
}

// the panel behind each rack; left out where racks have been arranged so that panels would collide
function boxesFor(plan){
  const boxes = [...new Set(bays.map(b=>b.row))].map(rack => {
    const r = bays.filter(b => b.row === rack).map(b => plan[b.code]);
    const x = Math.min(...r.map(t=>t.x)), y = Math.min(...r.map(t=>t.y)) - 2;
    return {rack, x, y, w:Math.max(...r.map(t=>t.x+t.w)) - x, h:Math.max(...r.map(t=>t.y+t.h)) - y};
  });
  return boxes.filter(a => a.y >= 0 && !boxes.some(b => b !== a && overlaps(a,b)));
}
function rackBoxes(plan){
  return boxesFor(plan).map(b => {
    const rc = hex(look.racks?.[b.rack]);
    return `<div class="rackbox" style="--x:${b.x};--y:${b.y};--w:${b.w};--h:${b.h}${rc?`;background:${rc};color:${textOn(rc)}`:""}"><span>${esc(b.rack)}</span></div>`;
  }).join("");
}

function planHtml(plan, q){
  const bottom = Math.max(1, ...Object.values(plan).map(r => r.y + r.h)) + (draft ? 6 : 0);
  const boxed = new Set(boxesFor(plan).map(x => x.rack));
  return `<div class="planwrap"><div class="plan${draft?" arranging":""}" style="--rows:${bottom}"><div id="boxes">${rackBoxes(plan)}</div>` + bays.map(b => {
    const r = plan[b.code], list = active(b.code), dim = !draft && q && !list.some(i=>matches(i,q));
    const rc = hex(look.racks?.[b.row]);
    const lines = !list.length ? "<span>Free</span>" : list.map(tileLine).join("");
    const tag = draft ? "div" : "a";
    return `<${tag} class="bay tile ${list.length?"taken":"free"}${dim?" dim":""}" data-code="${esc(b.code)}"${draft?"":` href="#${slug(esc(b.code))}"`} title="${esc(nameOf(b.code))} · ${esc(b.row)}" style="--x:${r.x};--y:${r.y};--w:${r.w};--h:${r.h}${rc?`;border-color:${rc}`:""}${bandStyle(bandFor(list))}"><span class="code">${esc(nameOf(b.code))}${list.length>1?` (${list.length})`:""}</span>${lines}${boxed.has(b.row) ? "" : `<small>${esc(b.row)}</small>`}${draft?'<i class="grip" aria-hidden="true"></i>':""}</${tag}>`;
  }).join("") + `</div></div>`;
}

// one grid square fills the width on a computer, and never shrinks below a thumb-friendly size
function sizePlan(){
  const wrap = $(".planwrap");
  if (wrap) wrap.style.setProperty("--cell", Math.max(20, (wrap.clientWidth - 8) / COLS) + "px");
}
window.addEventListener("resize", sizePlan);

function markOverlaps(){
  document.querySelectorAll(".tile").forEach(t => t.classList.toggle("clash", Object.entries(draft).some(([code,r]) => code !== t.dataset.code && draft[t.dataset.code] && overlaps(draft[t.dataset.code], r))));
}

function arrangeHandlers(){
  document.querySelectorAll(".tile").forEach(tile => tile.onpointerdown = e => {
    e.preventDefault();
    const r = draft[tile.dataset.code], start = {...r}, resize = e.target.classList.contains("grip");
    const cell = parseFloat($(".planwrap").style.getPropertyValue("--cell"));
    const clamp = (v,lo,hi) => Math.min(hi, Math.max(lo, v));
    tile.setPointerCapture(e.pointerId);
    tile.onpointermove = m => {
      const dx = Math.round((m.clientX - e.clientX) / cell), dy = Math.round((m.clientY - e.clientY) / cell);
      if (resize) { r.w = clamp(start.w + dx, 2, COLS - r.x); r.h = clamp(start.h + dy, 2, 20); }
      else { r.x = clamp(start.x + dx, 0, COLS - r.w); r.y = clamp(start.y + dy, 0, 150); }
      for (const k of ["x","y","w","h"]) tile.style.setProperty("--"+k, r[k]);
      const plan = $(".plan");
      plan.style.setProperty("--rows", Math.max(Number(plan.style.getPropertyValue("--rows")), r.y + r.h + 6));
      markOverlaps(); $("#boxes").innerHTML = rackBoxes(draft);
    };
    tile.onpointerup = tile.onpointercancel = () => { tile.onpointermove = null; };
  });
}

function startArranging(plan){
  draft = placed(plan); query = "";
  $("#view").innerHTML = `<div class="row"><button class="primary" id="planSave">Save layout</button><button id="planTidy">Clean up</button><button id="planCancel">Cancel</button><button class="danger" id="planRows">Go back to rows</button></div>
    <p class="muted">Clean up makes every box the same size and groups them by rack. Drag a box to move it. Drag its bottom-right corner to resize it. A dashed outline means two boxes overlap.</p><div id="results"></div>`;
  const redraw = () => { $("#results").innerHTML = planHtml(draft, ""); sizePlan(); arrangeHandlers(); markOverlaps(); };
  redraw();
  $("#planTidy").onclick = () => { draft = tidied(); redraw(); say("Tidied up. Press Save layout to keep it."); };
  const leave = () => { draft = null; $("#view").innerHTML = ""; render(); };
  $("#planCancel").onclick = leave;
  $("#planSave").onclick = async () => {
    if (await run(sb.from("settings").update({data:{...look, plan:draft}}).eq("id",1))) { look.plan = draft; choosePlan(true); leave(); say("Layout saved."); await refresh(); }
  };
  $("#planRows").onclick = async e => {
    if (e.target.textContent !== "Tap again to discard the layout") { e.target.textContent = "Tap again to discard the layout"; return; }
    const {plan:_, ...rest} = look;
    if (await run(sb.from("settings").update({data:rest}).eq("id",1))) { look = rest; leave(); await refresh(); }
  };
}

// racks start closed; each device remembers whether it prefers racks or the floor plan
const openRacks = new Set();
let showPlan = (() => { try { return localStorage.getItem("mapView") === "plan"; } catch { return false; } })();
function choosePlan(on){ showPlan = on; try { localStorage.setItem("mapView", on ? "plan" : "racks"); } catch {} }

let showAll = (() => { try { return localStorage.getItem("mapAll") === "yes"; } catch { return false; } })();

function mapView(){
  if (draft) return; // a background refresh mustn't undo the arranging

  if (!$("#q")) {
    $("#view").innerHTML = `<input id="q" class="search" type="search" placeholder="Search job number, PO number or user" aria-label="Search job number, PO number or user" value="${esc(query)}">
      <div class="row" style="margin-top:8px;justify-content:space-between"><label class="check"><input type="checkbox" id="old"> Include removed equipment</label><span class="row"><button id="showAll"></button>${admin() ? `<button id="arrange">Arrange map</button>` : ""}</span></div><div id="results"></div>`;
    $("#q").oninput = e => { query = e.target.value; drawMap(); };
    $("#old").onchange = async e => {
      if (!e.target.checked) { history = null; return drawMap(); }
      const {data, error} = await sb.from("items").select("*").not("removed_at","is",null).order("removed_at",{ascending:false}).limit(1000);
      if (error) { say("Couldn't load removed equipment. Try again."); e.target.checked = false; return; }
      history = data.map(toItem); drawMap();
    };
    history = null;
    $("#showAll").onclick = () => {
      showAll = !showAll;
      try { localStorage.setItem("mapAll", showAll ? "yes" : "no"); } catch {}
      drawMap();
    };
    $("#arrange") && ($("#arrange").onclick = () => startArranging(look.plan));
  }
  drawMap();
}

// lets a closed rack still show that something has been waiting
const lateCounts = list => bands().map(band => {
  const n = list.filter(b => bandFor(active(b.code))?.days === band.days).length;
  return n ? ` <i class="dot" style="background:${band.colour}"></i>${n} over ${band.days}d` : "";
}).join("");

function drawMap(){
  const q = query.trim().toLowerCase();
  const taken = bays.filter(b => active(b.code).length).length;
  let h = "";
  if (q) {
    const hits = items.concat(history || []).filter(i => matches(i,q));
    h += `<h3>${hits.length} result${hits.length===1?"":"s"}</h3>` + hits.slice(0,100).map(i => `<div class="card row"><div class="grow"><strong>Bay ${esc(nameOf(i.bay))}</strong> · Job ${esc(i.job)} · PO ${esc(i.po)}<br><span class="muted">In: ${esc(i.by)}, ${when(i.at)}${i.movedFrom?` (from ${esc(nameOf(i.movedFrom))})`:""}${i.active?"":` · ${i.movedTo?`Moved to ${esc(nameOf(i.movedTo))} by`:"Out:"} ${esc(i.removedBy)}, ${when(i.removedAt)}`}<br>${i.active ? "In this bay" : "Was in this bay"} ${howLong(span(i.at, i.removedAt))}</span>${i.note ? `<div class="note">📝 ${esc(i.note)}</div>` : ""}</div>${i.active?`<a href="#${slug(esc(i.bay))}">Open bay</a>`:`<span class="muted">${i.movedTo?"Moved":"Removed"}</span>`}</div>`).join("");
  }
  h += `<div class="stats"><span><i class="dot" style="background:var(--free)"></i>${bays.length-taken} free</span><span><i class="dot" style="background:var(--taken)"></i>${taken} taken</span>${bands().map(b => `<span><i class="dot" style="background:${b.colour}"></i>${b.days}+ days</span>`).join("")}</div>`;
  if (!bays.length) h += `<p class="card">No bays yet.${admin()?` Add them under <a href="#setup">Setup</a>.`:""}</p>`;
  if (look.plan && bays.length) h += `<div class="row views"><button data-view="racks" aria-pressed="${!showPlan}">Racks</button><button data-view="plan" aria-pressed="${showPlan}">Floor plan</button></div>`;
  if (showPlan && look.plan && bays.length) h += planHtml(placed(look.plan), q);
  else for (const row of [...new Set(bays.map(b=>b.row))]) {
    const rc = hex(look.racks?.[row]);
    const inRow = bays.filter(b=>b.row===row), used = inRow.filter(b => active(b.code).length).length;
    // while searching, only the racks with a match are open
    const open = q ? inRow.some(b => active(b.code).some(i=>matches(i,q))) : openRacks.has(row);
    const style = rc ? ` style="background:${rc};border-color:${rc}"` : "";
    h += (showAll ? `<h3>${esc(row)}</h3><div class="rack"${style}>` : `<div class="group${open?" open":""}"><button class="grouphead" data-rack-name="${esc(row)}" aria-expanded="${open}"><span class="grow">${esc(row)}</span><span class="counts"><i class="dot" style="background:var(--free)"></i>${inRow.length-used} free <i class="dot" style="background:var(--taken)"></i>${used} taken${lateCounts(inRow)}</span></button>
    <div class="groupbody"><div><div class="rack"${style}>`) + inRow.map(b => {
      const list = active(b.code), dim = q && !list.some(i=>matches(i,q));
      return `<a class="bay ${b.size} ${list.length?"taken":"free"}${dim?" dim":""}" href="#${slug(esc(b.code))}" style="${bandStyle(bandFor(list)).slice(1)}"><span class="code">${esc(nameOf(b.code))}</span>${list.length ? list.slice(0,2).map(tileLine).join("") + (list.length>2?`<span>+${list.length-2} more</span>`:"") : "<span>Free</span>"}</a>`;
    }).join("") + (showAll ? `</div>` : `</div></div></div></div>`);
  }
  $("#results").innerHTML = h;
  // the floor plan already shows every bay
  $("#showAll").textContent = showAll ? "Show rack buttons" : "Show all bays";
  $("#showAll").hidden = showPlan && !!look.plan;
  document.querySelectorAll(".grouphead").forEach(button => button.onclick = () => {
    const open = button.parentElement.classList.toggle("open"), name = button.dataset.rackName;
    button.setAttribute("aria-expanded", open);
    openRacks[open ? "add" : "delete"](name);
  });
  document.querySelectorAll("[data-view]").forEach(button => button.onclick = () => { choosePlan(button.dataset.view === "plan"); drawMap(); });
  sizePlan();
}

function bayView(code){
  const b = bays.find(x => x.code === code);
  if (!b) { $("#view").innerHTML = `<p class="card">Bay ${esc(code)} doesn't exist. <a href="#map">Back to the map</a></p>`; return; }
  // keep what's being typed when another device updates the data
  const keep = $("#view").dataset.bay === code && $("#in") ? {dest:$("#dest")?.value || "", pin:$("#pin").value, job:$("#job").value, po:$("#po").value, note:$("#note").value, edit:$("#editNote")?.value, focus:document.activeElement?.id, ticked:[...document.querySelectorAll("[name=po]:checked")].map(x=>x.value)} : null;
  const list = active(code);
  $("#view").dataset.bay = code;
  $("#view").innerHTML = `<div class="form">
    <div class="row"><h2>Bay ${esc(nameOf(code))} (${sizeText(b)})</h2><span class="pill ${list.length?"taken":"free"}" style="${bandStyle(bandFor(list)).slice(1)}">${list.length?"Taken":"Free"}</span></div>
    ${scanned ? `<a href="#scan">Scan a different bay</a>` : ""}
    <label>Your 4-digit PIN<input id="pin" class="pin" type="text" inputmode="numeric" maxlength="4" autocomplete="off" data-lpignore="true" data-1p-ignore></label>
    <p id="hello" role="status" style="margin:0;font-weight:600"></p>
    <form id="in" class="card form"><h2>Put equipment in</h2>
      <label>Job number<input id="job" required autocomplete="off"></label>
      <label>PO number<input id="po" required autocomplete="off"></label>
      <label>Note (optional)<textarea id="note" rows="2" maxlength="500" placeholder="e.g. Only half the order received"></textarea></label>
      <button class="primary">Book into bay ${esc(nameOf(code))}</button></form>
    <div class="card form"><h2>Take equipment out</h2>
      ${list.length ? list.map(i=>`<div class="item"><label class="check"><input type="checkbox" name="po" value="${esc(i.id)}"><span><strong>PO ${esc(i.po)}</strong> · Job ${esc(i.job)}<br><span class="muted">${esc(i.by)}, ${when(i.at)}</span><br><span class="age" style="${bandStyle(bandFor([i])).slice(1)}">⏱ ${howLong(span(i.at))} in this bay</span>${i.at - i.firstAt > 6e4 ? `<br><span class="muted">First booked in ${howLong(span(i.firstAt))} ago</span>` : ""}</span></label>
        ${i.note ? `<div class="note">📝 ${esc(i.note)}<br><span class="muted">${esc(i.noteBy)}</span></div>` : ""}
        ${noteFor === i.id ? `<textarea id="editNote" rows="3" maxlength="500" aria-label="Note">${esc(i.note)}</textarea><div class="row"><button type="button" class="primary" id="noteSave">Save note</button><button type="button" id="noteCancel">Cancel</button></div>` : `<button type="button" data-note="${esc(i.id)}">${i.note ? "Edit note" : "Add note"}</button>`}</div>`).join("") + `<button type="button" class="primary" id="take">Take selected POs</button><button type="button" class="primary" id="all">Remove all equipment</button><label>Transfer to<select id="dest"><option value="">Choose a bay</option>${bays.filter(x=>x.code!==code).map(x=>`<option value="${esc(x.code)}">${esc(nameOf(x.code))}${active(x.code).length?" (taken)":""}</option>`).join("")}</select></label><button type="button" id="move">Transfer selected POs</button><button type="button" id="moveAll">Transfer all</button>` : `<p class="muted">This bay is empty.</p>`}
    </div></div>`;
  if (keep) {
    if ($("#dest")) $("#dest").value = keep.dest;
    $("#pin").value = keep.pin; $("#job").value = keep.job; $("#po").value = keep.po; $("#note").value = keep.note;
    if ($("#editNote") && keep.edit !== undefined) $("#editNote").value = keep.edit;
    document.querySelectorAll("[name=po]").forEach(x => x.checked = keep.ticked.includes(x.value));
    if (keep.focus) document.getElementById(keep.focus)?.focus();
  }
  const hello = async () => {
    const pin = $("#pin").value;
    if (pin.length !== 4) return $("#hello").textContent = "";
    const res = await pinCall("identify_pin", {p_pin:pin});
    if (res && $("#pin")?.value === pin) $("#hello").textContent = `Hello ${res.name}`;
  };
  $("#pin").oninput = hello;
  document.querySelectorAll("[data-note]").forEach(btn => btn.onclick = () => { noteFor = btn.dataset.note; $("#editNote")?.remove(); bayView(code); $("#editNote")?.focus(); });
  $("#noteCancel") && ($("#noteCancel").onclick = () => { noteFor = ""; $("#editNote").remove(); bayView(code); });
  $("#noteSave") && ($("#noteSave").onclick = async () => {
    const pin = readPin(); if (!pin) return;
    const {data, error} = await sb.rpc("set_note", {p_pin:pin, p_id:noteFor, p_note:$("#editNote").value});
    if (error) return say(error.code === "PGRST202" ? "Run the database update first, then try again." : "Note not saved. Check the Wi-Fi.");
    if (data.error) { $("#pin").value = $("#hello").textContent = ""; return say(data.error); }
    noteFor = ""; $("#editNote").remove(); $("#pin").value = $("#hello").textContent = "";
    say(`Note saved by ${data.name}.`); await refresh(); bayView(code);
  });
  $("#in").onsubmit = async e => {
    e.preventDefault();
    const job = $("#job").value.trim(), po = $("#po").value.trim();
    if (!job || !po) return say("Enter both a job number and a PO number.");
    const pin = readPin(); if (!pin) return;
    const button = e.submitter; button.disabled = true;
    const note = $("#note").value.trim();
    // the note is only sent when typed, so booking still works before the database update
    const {data:res, error} = await sb.rpc("book_in", {p_pin:pin, p_bay:code, p_job:job, p_po:po, ...(note && {p_note:note})});
    button.disabled = false;
    if (error) return say(error.code === "PGRST202" ? "Notes need the database update. Clear the note, or run the update." : "Not saved. Check the Wi-Fi and try again.");
    if (res.error) { $("#pin").value = $("#hello").textContent = ""; return say(res.error); }
    if ($("#job")) $("#job").value = $("#po").value = $("#note").value = $("#pin").value = $("#hello").textContent = "";
    say(`PO ${po} booked into bay ${nameOf(code)} by ${res.name}.`); await refresh(); done();
  };
  const remove = async ids => {
    const pin = readPin(); if (!pin) return;
    const res = await pinCall("take_out", {p_pin:pin, p_ids:ids});
    if (!res) return;
    if ($("#pin")) $("#pin").value = $("#hello").textContent = "";
    say(`${res.removed} PO${res.removed===1?"":"s"} removed from bay ${nameOf(code)} by ${res.name}.`); await refresh(); done();
  };
  const move = async ids => {
    const dest = $("#dest").value;
    if (!ids.length) return say("Tick the POs you're transferring.");
    if (!dest) { $("#dest").focus(); return say("Choose the bay to transfer to."); }
    const pin = readPin(); if (!pin) return;
    const {data, error} = await sb.rpc("move_items", {p_pin:pin, p_ids:ids, p_bay:dest});
    if (error) return say(error.code === "PGRST202" ? "Run the database update first, then try again." : "Not saved. Check the Wi-Fi and try again.");
    if (data.error) { $("#pin").value = $("#hello").textContent = ""; return say(data.error); }
    if ($("#pin")) $("#pin").value = $("#hello").textContent = "";
    say(`${data.moved} PO${data.moved===1?"":"s"} transferred to ${nameOf(dest)} by ${data.name}.`); await refresh(); done();
  };
  if (list.length) {
    $("#move").onclick = () => move([...document.querySelectorAll("[name=po]:checked")].map(x=>x.value));
    $("#moveAll").onclick = () => move(list.map(i=>i.id));
    $("#take").onclick = () => { const ids = [...document.querySelectorAll("[name=po]:checked")].map(x=>x.value); ids.length ? remove(ids) : say("Tick the POs you're taking."); };
    let armed = false;
    $("#all").onclick = e => { if (!armed) { armed = true; e.target.textContent = `Tap again to remove all ${list.length}`; return; } remove(list.map(i=>i.id)); };
  }
}

function drawQR(code, canvas){
  const qr = qrcode(0,"M"); qr.addData(APP_URL + "#" + slug(code)); qr.make();
  const n = qr.getModuleCount(), s = 8, pad = 4;
  canvas.width = canvas.height = (n+pad*2)*s;
  const c = canvas.getContext("2d"); c.fillStyle="#fff"; c.fillRect(0,0,canvas.width,canvas.height); c.fillStyle="#000";
  for (let y=0;y<n;y++) for (let x=0;x<n;x++) if (qr.isDark(y,x)) c.fillRect((x+pad)*s,(y+pad)*s,s,s);
}

function labelsView(){
  $("#view").innerHTML = `<p class="noprint">Print one label per bay. Scan it from the Scan screen, or with a phone camera, to open that bay.</p>
    <p class="noprint"><button class="primary" id="print">Print labels</button></p>
    <div class="labels">${bays.map(b=>`<div class="lab"><canvas data-c="${esc(b.code)}"></canvas><h2>${esc(nameOf(b.code))} (${sizeText(b)})</h2></div>`).join("")}</div>`;
  document.querySelectorAll("canvas[data-c]").forEach(c => drawQR(c.dataset.c, c));
  $("#print").onclick = () => window.print();
}

// ---- import and export (CSV, which Excel opens and saves) ----
let pending = null, report = [], importing = false; // a chosen file awaiting confirmation, and the last result
const byName = (list, key, value) => list.find(x => String(x[key]).toLowerCase() === value.toLowerCase());
const KINDS = {
  engineers: {label:"Engineer bays", cols:["name","rack"], rows:() => bays.filter(b => b.size === "ENG").map(b => [b.label, b.row])},
  bays: {label:"Numbered bays", cols:["code","size","rack"], rows:() => bays.filter(b => b.size !== "ENG").map(b => [b.code, b.size, b.row])},
  racks: {label:"Rack order", cols:["rack"], rows:() => [...new Set(bays.map(b => b.row))].map(r => [r])},
  people: {label:"People", cols:["name","pin"], rows:() => people.map(p => [p.name, ""])}
};

// a leading quote stops Excel treating a cell as a formula
const toCsv = rows => rows.map(r => r.map(v => { let t = String(v ?? ""); if (/^[=+\-@]/.test(t)) t = "'" + t; return /[",\r\n]/.test(t) ? `"${t.replace(/"/g,'""')}"` : t; }).join(",")).join("\r\n") + "\r\n";

function parseCsv(text){
  text = text.replace(/^\uFEFF/, "");
  const first = text.split(/\r?\n/)[0], sep = first.includes(";") && !first.includes(",") ? ";" : ",";
  const rows = []; let row = [], cell = "", quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) { if (c !== '"') cell += c; else if (text[i+1] === '"') { cell += '"'; i++; } else quoted = false; }
    else if (c === '"') quoted = true;
    else if (c === sep) { row.push(cell); cell = ""; }
    else if (c === "\n" || c === "\r") { if (c === "\r" && text[i+1] === "\n") i++; row.push(cell); rows.push(row); row = []; cell = ""; }
    else cell += c;
  }
  row.push(cell); rows.push(row);
  return rows.map(r => r.map(v => v.trim().replace(/^'(?=[=+\-@])/, ""))).filter(r => r.some(Boolean));
}

function download(kind){
  const k = KINDS[kind], a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob(["\uFEFF" + toCsv([k.cols, ...k.rows()])], {type:"text/csv"}));
  a.download = `storetracker-${kind}.csv`; document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

async function readImport(kind, file){
  const rows = parseCsv(await file.text()), head = (rows.shift() || []).map(h => h.toLowerCase());
  const k = KINDS[kind], at = k.cols.map(c => head.indexOf(c));
  report = []; pending = null;
  if (at.includes(-1)) report = [`That file needs these column headings: ${k.cols.join(", ")}. Export first to get the right layout.`];
  else if (!rows.length) report = ["That file has headings but no rows."];
  else pending = {kind, rows: rows.map(r => Object.fromEntries(k.cols.map((c,i) => [c, r[at[i]] || ""])))};
}

// adds new entries and updates matching ones; never deletes
async function runImport(){
  const {kind, rows} = pending; pending = null; importing = true; report = []; setupView();
  let added = 0, updated = 0, same = 0; const problems = [];
  const problem = (n, why) => problems.push(`Row ${n}: ${why}`);
  const failed = "not saved. Check the Wi-Fi.";
  if (kind === "racks") {
    const order = [...new Set(rows.map(r => r.rack).filter(Boolean))];
    const {error} = await sb.from("settings").update({data:{...look, rackOrder:order}}).eq("id",1);
    if (error) problems.push("Rack order " + failed); else { look.rackOrder = order; updated = order.length; }
  } else for (const [i, r] of rows.entries()) {
    const n = i + 2; // row number as Excel shows it
    if (kind === "people") {
      const old = byName(people, "name", r.name), pin = /^\d{1,4}$/.test(r.pin) ? r.pin.padStart(4,"0") : r.pin;
      if (!r.name || r.name.length > 60) { problem(n, "needs a name of up to 60 characters."); continue; }
      if (old && !pin) { same++; continue; }
      if (!/^\d{4}$/.test(pin)) { problem(n, `${r.name} needs a 4-digit PIN.`); continue; }
      const {data, error} = await sb.rpc("save_person", {p_id:old?.id || null, p_name:r.name, p_pin:pin});
      if (error || data.error) problem(n, `${r.name}: ${data?.error || failed}`);
      else if (old) updated++; else { added++; people.push({id:null, name:r.name}); }
      continue;
    }
    const rack = r.rack || (kind === "engineers" ? "Engineer Bays" : "");
    if (!rack || rack.length > 40) { problem(n, "needs a rack name of up to 40 characters."); continue; }
    let old, fresh, change;
    if (kind === "engineers") {
      if (!r.name || r.name.length > 40) { problem(n, "needs a name of up to 40 characters."); continue; }
      old = byName(bays.filter(b => b.size === "ENG"), "label", r.name);
      change = {rack}; fresh = old ? null : {code:engineerCode(r.name), size:"ENG", rack, label:r.name};
    } else {
      const code = r.code.toUpperCase(), size = r.size.toUpperCase();
      if (!/^[A-Z0-9-]{1,20}$/.test(code)) { problem(n, "the code can only use letters, numbers and hyphens (up to 20)."); continue; }
      if (!SIZES.includes(size)) { problem(n, `${code}: size must be ${SIZES.join(", ")}.`); continue; }
      old = bays.find(b => b.code === code);
      if (old?.size === "ENG") { problem(n, `${code} is an engineer bay.`); continue; }
      change = {size, rack}; fresh = old ? null : {code, size, rack};
    }
    if (old && old.row === rack && (kind === "engineers" || old.size === change.size)) { same++; continue; }
    const {error} = old ? await sb.from("bays").update(change).eq("code", old.code) : await sb.from("bays").insert(fresh);
    if (error) { problem(n, failed); continue; }
    if (old) { updated++; Object.assign(old, {row:rack, size:change.size || old.size}); }
    else { added++; bays.push({code:fresh.code, size:fresh.size, row:rack, label:fresh.label || ""}); }
  }
  report = [kind === "racks" ? (problems.length ? "Nothing changed." : `Rack order saved (${updated} racks).`) : `${added} added, ${updated} updated, ${same} unchanged, ${problems.length} skipped.`, ...problems];
  importing = false; refresh.last = ""; document.activeElement?.blur(); await refresh();
}

const transferHtml = () => `<div class="card form">
      <p class="muted" style="margin:0">Export a list, edit it in Excel, save it as CSV, then import it. Importing adds and updates entries, and never deletes any. PINs are never exported.</p>
      ${Object.entries(KINDS).map(([key,k]) => `<div class="row"><span class="grow"><strong>${k.label}</strong></span><button data-export="${key}">Export</button><button data-import="${key}"${importing?" disabled":""}>Import</button></div>`).join("")}
      <input type="file" id="csvFile" accept=".csv,text/csv" hidden>
      ${pending ? `<div class="row"><span class="grow">${KINDS[pending.kind].label}: ${pending.rows.length} rows ready.</span><button class="primary" id="csvGo">Import now</button><button id="csvCancel">Cancel</button></div>` : ""}
      ${importing ? `<p role="status">Importing… keep this page open.</p>` : ""}
      ${report.length ? `<div role="status">${report.map(l => `<div>${esc(l)}</div>`).join("")}</div>` : ""}
    </div>`;

function transferHandlers(){
  const input = $("#csvFile");
  document.querySelectorAll("[data-export]").forEach(b => b.onclick = () => download(b.dataset.export));
  document.querySelectorAll("[data-import]").forEach(b => b.onclick = () => { input.dataset.kind = b.dataset.import; input.click(); });
  input.onchange = async () => {
    if (!input.files[0]) return;
    await readImport(input.dataset.kind, input.files[0]); document.activeElement?.blur(); setupView();
  };
  $("#csvGo") && ($("#csvGo").onclick = runImport);
  $("#csvCancel") && ($("#csvCancel").onclick = e => { pending = null; e.target.blur(); setupView(); });
}

// Activity log: every booking in, take out and move, newest first
const day = d => d.toLocaleDateString("en-CA"); // yyyy-mm-dd, local time
const logFilter = {from:"", to:"", bays:new Set(), person:"", text:""};
let logEvents = null;

function eventsFrom(list, start, end){
  const events = [];
  for (const i of list) {
    const add = (at, what, by) => { if (at >= start && at < end) events.push({at, bay:i.bay, what, by, job:i.job, po:i.po, note:i.note}); };
    add(i.at, i.movedFrom ? `Moved in from ${nameOf(i.movedFrom)}` : "Booked in", i.by);
    if (!i.active) add(i.removedAt, i.movedTo ? `Moved out to ${nameOf(i.movedTo)}` : "Taken out", i.removedBy);
  }
  return events.sort((a,b) => b.at - a.at);
}

async function searchLog(){
  const start = new Date(logFilter.from + "T00:00"), end = new Date(logFilter.to + "T00:00");
  end.setDate(end.getDate() + 1);
  if (!(start < end)) return say("The From date must be before the To date.");
  const a = start.toISOString(), b = end.toISOString(), rows = [];
  $("#logResults").innerHTML = `<p class="muted">Searching…</p>`;
  for (let at = 0; ; at += 1000) { // the database sends at most 1000 at a time
    const res = await sb.from("items").select("*").or(`and(added_at.gte.${a},added_at.lt.${b}),and(removed_at.gte.${a},removed_at.lt.${b})`).order("added_at").order("id").range(at, at + 999);
    if (res.error) { logEvents = null; showLog(); return say("Can't get the log. Check the Wi-Fi."); }
    rows.push(...res.data);
    if (res.data.length < 1000) break;
  }
  const text = logFilter.text.toLowerCase();
  logEvents = eventsFrom(rows.map(toItem), start.getTime(), end.getTime()).filter(e =>
    (!logFilter.bays.size || logFilter.bays.has(e.bay)) &&
    (!logFilter.person || e.by === logFilter.person) &&
    (!text || e.job.toLowerCase().includes(text) || e.po.toLowerCase().includes(text)));
  showLog();
}

const stamp = t => new Date(t).toLocaleString("en-GB",{day:"2-digit",month:"2-digit",year:"numeric",hour:"2-digit",minute:"2-digit"});

function showLog(){
  const box = $("#logResults");
  if (!box) return;
  if (!logEvents) { box.innerHTML = ""; return; }
  box.innerHTML = !logEvents.length ? `<p class="card">Nothing found. Try a longer time or fewer filters.</p>` :
    `<div class="row"><strong class="grow">${logEvents.length} ${logEvents.length === 1 ? "entry" : "entries"}</strong><button id="logExport">Export</button></div>
    <div class="card">${logEvents.map(e => `<div class="entry"><div><strong>${esc(nameOf(e.bay))}</strong> · ${esc(e.what)} by <strong>${esc(e.by)}</strong></div><div>Job ${esc(e.job)} · PO ${esc(e.po)}</div>${e.note ? `<div class="note">📝 ${esc(e.note)}</div>` : ""}<div class="muted">${stamp(e.at)}</div></div>`).join("")}</div>`;
  $("#logExport") && ($("#logExport").onclick = () => {
    const rows = [["date and time","bay","action","person","job","po","note"], ...logEvents.map(e => [stamp(e.at), nameOf(e.bay), e.what, e.by, e.job, e.po, e.note])];
    saveCsv(rows, `storetracker-log-${logFilter.from}-to-${logFilter.to}.csv`);
  });
}

function saveCsv(rows, name){
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob(["\uFEFF" + toCsv(rows)], {type:"text/csv"}));
  link.download = name; document.body.append(link); link.click(); link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 5000);
}

// ---- time report: how long each entry has been (or was) in its bay ----
const timeFilter = {show:"now", from:"", to:"", min:0, where:""};
let timeRows = null;

async function searchTimes(){
  $("#timeResults").innerHTML = `<p class="muted">Working it out…</p>`;
  const past = timeFilter.show === "past", rows = [];
  let start, end;
  if (past) {
    start = new Date(timeFilter.from + "T00:00"); end = new Date(timeFilter.to + "T00:00"); end.setDate(end.getDate() + 1);
    if (!(start < end)) { $("#timeResults").innerHTML = ""; return say("The From date must be before the To date."); }
  }
  for (let at = 0; ; at += 1000) {
    let query = sb.from("items").select("*");
    query = past ? query.not("removed_at","is",null).or(`and(removed_at.gte.${start.toISOString()},removed_at.lt.${end.toISOString()})`) : query.is("removed_at", null);
    const res = await query.order("added_at").order("id").range(at, at + 999);
    if (res.error) { timeRows = null; showTimes(); return say("Can't get the report. Check the Wi-Fi."); }
    rows.push(...res.data);
    if (res.data.length < 1000) break;
  }
  const engineer = code => code.startsWith("ENG-");
  const where = timeFilter.where;
  timeRows = rows.map(toItem).filter(i => daysIn(i) >= timeFilter.min &&
    (!where || (where === "eng" ? engineer(i.bay) : where === "num" ? !engineer(i.bay) : i.bay === where)))
    .sort((a,b) => span(b.at, b.removedAt) - span(a.at, a.removedAt));
  showTimes();
}

function byBay(rows){
  const groups = new Map();
  for (const i of rows) groups.set(i.bay, [...(groups.get(i.bay) || []), span(i.at, i.removedAt)]);
  return [...groups].map(([bay, t]) => ({bay, n:t.length, longest:Math.max(...t), average:t.reduce((a,b)=>a+b,0) / t.length})).sort((a,b) => b.average - a.average);
}

function showTimes(){
  const box = $("#timeResults");
  if (!box) return;
  if (!timeRows) { box.innerHTML = ""; return; }
  const outcome = i => i.active ? "Still in the bay" : i.movedTo ? `Moved to ${nameOf(i.movedTo)} by ${i.removedBy}` : `Taken out by ${i.removedBy}`;
  box.innerHTML = !timeRows.length ? `<p class="card">Nothing matches.</p>` :
    `<h3>Summary by bay</h3><div class="card">${byBay(timeRows).map(g => `<div class="entry"><strong>${esc(nameOf(g.bay))}</strong> · ${g.n} ${g.n === 1 ? "entry" : "entries"}<div class="muted">Average ${howLong(g.average)} · Longest ${howLong(g.longest)}</div></div>`).join("")}</div>
    <div class="row"><h3 class="grow">Longest first</h3><button id="timeExport">Export</button></div>
    <div class="card">${timeRows.map(i => `<div class="entry"><div><a href="#${slug(esc(i.bay))}"><strong>${esc(nameOf(i.bay))}</strong></a> · <span class="age" style="${bandStyle(bandFor([i])).slice(1)}">⏱ ${howLong(span(i.at, i.removedAt))}</span></div><div>Job ${esc(i.job)} · PO ${esc(i.po)}</div>${i.note ? `<div class="note">📝 ${esc(i.note)}</div>` : ""}<div class="muted">In ${stamp(i.at)} by ${esc(i.by)} · ${esc(outcome(i))}</div></div>`).join("")}</div>`;
  $("#timeExport") && ($("#timeExport").onclick = () => saveCsv([["bay","job","po","days in bay","time in bay","booked in","booked in by","first booked in","status","note"],
    ...timeRows.map(i => [nameOf(i.bay), i.job, i.po, daysIn(i), howLong(span(i.at, i.removedAt)), stamp(i.at), i.by, stamp(i.firstAt), outcome(i), i.note])], `storetracker-time-report-${day(new Date())}.csv`));
}

function timeView(){
  if ($("#timeForm")) return;
  if (!timeFilter.from) { const d = new Date(); timeFilter.to = day(d); d.setDate(d.getDate() - 30); timeFilter.from = day(d); }
  const option = (v, text, now) => `<option value="${esc(v)}"${v === now ? " selected" : ""}>${esc(text)}</option>`;
  $("#view").innerHTML = `<h2>Time report</h2>
    <form id="timeForm" class="card form">
      <label>Show<select id="timeShow">${option("now","What is in the bays now",timeFilter.show)}${option("past","What has been taken out or moved",timeFilter.show)}</select></label>
      <div class="row" id="timeDates"><label class="grow">From<input type="date" id="timeFrom" value="${timeFilter.from}"></label><label class="grow">To<input type="date" id="timeTo" value="${timeFilter.to}"></label></div>
      <label>In the bay for at least this many days<input type="number" id="timeMin" min="0" step="1" value="${timeFilter.min}"></label>
      <label>Bays<select id="timeWhere">${option("","All bays",timeFilter.where)}${option("eng","Engineer bays",timeFilter.where)}${option("num","Numbered bays",timeFilter.where)}${bays.map(b => option(b.code, nameOf(b.code), timeFilter.where)).join("")}</select></label>
      <button class="primary">Show report</button>
    </form>
    <div id="timeResults"></div>`;
  const dates = () => $("#timeDates").hidden = $("#timeShow").value !== "past";
  $("#timeShow").onchange = dates; dates();
  $("#timeForm").onsubmit = e => {
    e.preventDefault();
    Object.assign(timeFilter, {show:$("#timeShow").value, from:$("#timeFrom").value, to:$("#timeTo").value, min:Math.max(0, Number($("#timeMin").value) || 0), where:$("#timeWhere").value});
    searchTimes();
  };
  searchTimes();
}

function logView(){
  if ($("#logForm")) return; // data updates must not reset the filters
  if (!logFilter.from) { const d = new Date(); logFilter.to = day(d); d.setDate(d.getDate() - 30); logFilter.from = day(d); }
  const chosen = () => logFilter.bays.size ? [...logFilter.bays].map(nameOf).join(", ") : "All bays";
  const names = [...new Set([...people.map(p => p.name), logFilter.person].filter(Boolean))];
  $("#view").innerHTML = `<h2>Activity log</h2>
    <form id="logForm" class="card form">
      <div class="row"><label class="grow">From<input type="date" id="logFrom" value="${logFilter.from}" required></label><label class="grow">To<input type="date" id="logTo" value="${logFilter.to}" required></label></div>
      <details class="pick"><summary>Bays: <span id="logChosen">${esc(chosen())}</span></summary>
        <div class="picks">${bays.map(b => `<label class="check"><input type="checkbox" value="${esc(b.code)}"${logFilter.bays.has(b.code) ? " checked" : ""}><span>${esc(nameOf(b.code))}</span></label>`).join("")}</div>
        <button type="button" id="logAll">All bays</button></details>
      <label>Person<select id="logPerson"><option value="">Anyone</option>${names.map(n => `<option${n === logFilter.person ? " selected" : ""}>${esc(n)}</option>`).join("")}</select></label>
      <label>Job or PO number (optional)<input id="logText" value="${esc(logFilter.text)}" autocomplete="off"></label>
      <button class="primary">Show activity</button>
    </form>
    <div id="logResults"></div>`;
  const boxes = [...document.querySelectorAll(".picks input")];
  const picked = () => { logFilter.bays = new Set(boxes.filter(x => x.checked).map(x => x.value)); $("#logChosen").textContent = chosen(); };
  boxes.forEach(x => x.onchange = picked);
  $("#logAll").onclick = () => { boxes.forEach(x => x.checked = false); picked(); };
  $("#logForm").onsubmit = e => {
    e.preventDefault();
    Object.assign(logFilter, {from:$("#logFrom").value, to:$("#logTo").value, person:$("#logPerson").value, text:$("#logText").value.trim()});
    searchLog();
  };
  showLog();
}

// Setup sections start closed; this remembers the open ones when the page redraws
const openSections = new Set();
const section = (name, html) => `<details class="section" data-section="${name}"${openSections.has(name)?" open":""}><summary>${name}</summary>${html}</details>`;
let editing = ""; // "bay:CODE" or "person:ID" while that row is open in Setup
function setupView(){
  if ($("#addBay") && document.activeElement?.closest("form")) return;
  $("#view").innerHTML = `<h2>Setup</h2>
    ${section("Bays", `<h3>Add an engineer bay</h3>
    <form id="addEng" class="row card"><input id="en" class="grow" placeholder="Engineer's name" required maxlength="40" aria-label="Engineer's name"><input id="er" class="grow" value="Engineer Bays" required maxlength="40" aria-label="Rack or area"><button class="primary">Add engineer bay</button></form>
    <h3>Add a numbered bay</h3>
    <form id="addBay" class="row card"><input id="bc" class="grow" placeholder="Bay code, e.g. M-05" required pattern="[A-Za-z0-9\\-]+" title="Letters, numbers and hyphens" aria-label="Bay code">
      <select id="bs" aria-label="Size">${SIZES.map(s=>`<option>${s}</option>`).join("")}</select>
      <input id="br" class="grow" placeholder="Row, e.g. Rack A" required aria-label="Row"><button class="primary">Add bay</button></form>
    <div class="card">${bays.map(b=> editing === "bay:"+b.code ? `<form class="row" style="padding:4px 0" data-bayform="${esc(b.code)}">${b.size === "ENG" ? `<input class="grow" data-label value="${esc(nameOf(b.code))}" required maxlength="40" aria-label="Engineer name">` : `<strong class="grow">${esc(b.code)}</strong><select aria-label="Size">${SIZES.map(z=>`<option${z===b.size?" selected":""}>${z}</option>`).join("")}</select>`}<input data-rackname value="${esc(b.row)}" required maxlength="40" aria-label="Rack"><button class="primary">Save</button><button type="button" data-cancel>Cancel</button></form>` : `<div class="row" style="padding:4px 0"><span class="grow"><strong>${esc(nameOf(b.code))}</strong> · ${sizeText(b)} · ${esc(b.row)}</span><button data-edit="bay:${esc(b.code)}">Edit</button><button class="danger" data-bay="${esc(b.code)}">Delete</button></div>`).join("") || "No bays yet."}</div>`)}
    ${section("Rack order", `<div class="card">${[...new Set(bays.map(b=>b.row))].map((row,i,all)=>`<div class="row" style="padding:4px 0"><span class="grow">${esc(row)}</span><button data-move="${i}" data-by="-1" aria-label="Move ${esc(row)} up"${i?"":" disabled"}>▲</button><button data-move="${i}" data-by="1" aria-label="Move ${esc(row)} down"${i<all.length-1?"":" disabled"}>▼</button></div>`).join("") || "No racks yet."}</div>`)}
    ${section("People", `<form id="addP" class="row card"><input id="pn" class="grow" placeholder="Name" required aria-label="Name"><input id="pp" inputmode="numeric" maxlength="4" pattern="\\d{4}" title="Four digits" placeholder="4-digit PIN" required autocomplete="off" aria-label="4-digit PIN"><button class="primary">Add person</button></form>
    <div class="card">${people.map(p=> editing === "person:"+p.id ? `<form class="row" style="padding:4px 0" data-personform="${esc(p.id)}"><input class="grow" value="${esc(p.name)}" required maxlength="60" aria-label="Name"><input inputmode="numeric" maxlength="4" pattern="\\d{4}" title="Four digits" placeholder="New PIN (optional)" autocomplete="off" style="width:170px" aria-label="New PIN"><button class="primary">Save</button><button type="button" data-cancel>Cancel</button></form>` : `<div class="row" style="padding:4px 0"><span class="grow">${esc(p.name)}</span><button data-edit="person:${esc(p.id)}">Edit</button><button class="danger" data-p="${esc(p.id)}">Delete</button></div>`).join("") || "No people yet."}</div>`)}
    ${section("Import and export", transferHtml())}
    ${section("Time colours", `<div class="card form">
      <p class="muted" style="margin:0">A used bay changes colour once something has been in it for this many days.</p>
      ${bands().map((b,n) => `<div class="row"><span>After</span><input type="number" min="1" max="999" value="${b.days}" data-days="${n}" aria-label="Days" style="width:90px"><span class="grow">days</span><input type="color" value="${b.colour}" data-bandcolour="${n}" aria-label="Colour"><button type="button" class="danger" data-noband="${n}">Remove</button></div>`).join("") || "No time colours. Used bays keep one colour."}
      ${bands().length < 6 ? `<button type="button" id="addBand">Add a time colour</button>` : ""}
    </div>`)}
    ${section("Appearance", `<form class="card form" id="look" onsubmit="return false">
      <label>Company logo<input type="file" id="logoFile" accept="image/*"></label>
      ${look.logo ? `<button type="button" id="noLogo">Remove logo</button>` : ""}
      ${COLOURS.map(([k,label,token])=>`<label class="check"><input type="color" data-colour="${k}" value="${hex(look[k]) || getComputedStyle(document.documentElement).getPropertyValue(token).trim().replace(/^#(.)(.)(.)$/,"#$1$1$2$2$3$3")}"><span>${label}</span></label>`).join("")}
      ${[...new Set(bays.map(b=>b.row))].map(row=>`<label class="check"><input type="color" data-rack="${esc(row)}" value="${hex(look.racks?.[row]) || "#ffffff"}"><span>${esc(row)} background</span></label>`).join("")}
      <button type="button" id="defaults">Use the default colours</button>
    </form>`)}`;
  document.querySelectorAll("[data-section]").forEach(d => d.ontoggle = () => { if (d.isConnected) openSections[d.open ? "add" : "delete"](d.dataset.section); });
  document.querySelectorAll("[data-colour]").forEach(i => i.onchange = () => { i.blur(); saveLook({[i.dataset.colour]:i.value}); });
  document.querySelectorAll("[data-rack]").forEach(i => i.onchange = () => { i.blur(); saveLook({racks:{...look.racks, [i.dataset.rack]:i.value}}); });
  $("#defaults").onclick = e => { e.target.blur(); run(sb.from("settings").update({data:{...(look.logo && {logo:look.logo}), ...(look.rackOrder && {rackOrder:look.rackOrder}), ...(look.plan && {plan:look.plan}), ...(look.ageBands && {ageBands:look.ageBands})}}).eq("id",1)).then(refresh); };
  $("#noLogo") && ($("#noLogo").onclick = e => { e.target.blur(); saveLook({logo:""}); });
  $("#logoFile").onchange = async e => {
    const file = e.target.files[0]; if (!file) return;
    try {
      const img = await createImageBitmap(file), k = Math.min(1, 400/img.width, 120/img.height);
      const c = document.createElement("canvas"); c.width = Math.max(1,Math.round(img.width*k)); c.height = Math.max(1,Math.round(img.height*k));
      c.getContext("2d").drawImage(img,0,0,c.width,c.height);
      e.target.blur(); await saveLook({logo:c.toDataURL("image/png")});
    } catch { say("That file couldn't be read. Try a PNG or JPEG."); }
  };
  // redraw even though a button may still have focus
  const changed = async query => { const res = await run(query); if (res) { document.activeElement?.blur(); await refresh(); } return res; };
  const person = async (id, name, pin, form, ok) => {
    const res = await run(sb.rpc("save_person", {p_id:id, p_name:name, p_pin:pin}));
    if (!res) return;
    if (res.error) return say(res.error);
    form.reset(); document.activeElement?.blur(); say(ok); await refresh();
  };
  document.querySelectorAll("[data-move]").forEach(btn => btn.onclick = () => {
    const order = [...new Set(bays.map(b=>b.row))], i = Number(btn.dataset.move), j = i + Number(btn.dataset.by);
    [order[i], order[j]] = [order[j], order[i]];
    btn.blur(); saveLook({rackOrder:order});
  });
  transferHandlers();
  const saveBands = next => { document.activeElement?.blur(); saveLook({ageBands:next}); };
  const editBand = (n, change) => saveBands(bands().map((b,i) => i === n ? {...b, ...change} : b));
  document.querySelectorAll("[data-days]").forEach(i => i.onchange = () => {
    const days = Math.round(Number(i.value)), n = Number(i.dataset.days);
    if (!(days >= 1 && days <= 999)) { i.value = bands()[n].days; return say("Enter a number of days from 1 to 999."); }
    if (bands().some((b,x) => x !== n && b.days === days)) { i.value = bands()[n].days; return say("There's already a colour for that many days."); }
    editBand(n, {days});
  });
  document.querySelectorAll("[data-bandcolour]").forEach(i => i.onchange = () => editBand(Number(i.dataset.bandcolour), {colour:i.value}));
  document.querySelectorAll("[data-noband]").forEach(btn => btn.onclick = () => saveBands(bands().filter((_,i) => i !== Number(btn.dataset.noband))));
  $("#addBand") && ($("#addBand").onclick = () => saveBands([...bands(), {days:(bands().pop()?.days || 0) + 7, colour:"#1565c0"}]));
  const show = what => { editing = what; document.activeElement?.blur(); setupView(); };
  document.querySelectorAll("[data-edit]").forEach(btn => btn.onclick = () => show(btn.dataset.edit));
  document.querySelectorAll("[data-cancel]").forEach(btn => btn.onclick = () => show(""));
  document.querySelectorAll("[data-bayform]").forEach(form => form.onsubmit = async e => {
    e.preventDefault();
    const code = form.dataset.bayform, rack = form.querySelector("[data-rackname]").value.trim(), label = form.querySelector("[data-label]")?.value.trim();
    if (!rack || label === "") return say("Fill in both boxes.");
    if (label && bays.some(b => b.code !== code && b.label.toLowerCase() === label.toLowerCase())) return say("There's already a bay for that name.");
    const change = label === undefined ? {size:form.querySelector("select").value, rack} : {label, rack};
    if (await run(sb.from("bays").update(change).eq("code", code))) { await refresh(); show(""); say("Bay saved."); }
  });
  document.querySelectorAll("[data-personform]").forEach(form => form.onsubmit = async e => {
    e.preventDefault();
    const id = form.dataset.personform, [nameBox, pinBox] = form.querySelectorAll("input");
    const name = nameBox.value.trim(), pin = pinBox.value, old = people.find(p => p.id === id)?.name;
    if (!name) return say("Enter a name.");
    if (pin) {
      const res = await run(sb.rpc("save_person", {p_id:id, p_name:null, p_pin:pin}));
      if (!res) return;
      if (res.error) return say(res.error);
    }
    if (name !== old) {
      const {error} = await sb.from("people").update({name}).eq("id", id);
      if (error) return say(error.code === "23505" ? "That name is already on the list." : error.code === "42501" ? "Run the database update first, then try again." : "Name not saved. Check the Wi-Fi.");
    }
    await refresh(); show(""); say("Saved.");
  });
  $("#addBay").onsubmit = async e => {
    e.preventDefault();
    const form = e.target, code = $("#bc").value.trim().toUpperCase(), size = $("#bs").value, rack = $("#br").value.trim();
    if (bays.some(b=>b.code===code)) return say("That bay code already exists.");
    if (await changed(sb.from("bays").insert({code,size,rack}))) form.reset();
  };
  $("#addEng").onsubmit = async e => {
    e.preventDefault();
    const form = e.target, label = $("#en").value.trim(), rack = $("#er").value.trim();
    if (!label || !rack) return say("Fill in both boxes.");
    if (bays.some(b => b.label.toLowerCase() === label.toLowerCase())) return say("There's already a bay for that name.");
    const {error} = await sb.from("bays").insert({code:engineerCode(label), size:"ENG", rack, label});
    if (error) return say(["PGRST204","42703","23514"].includes(error.code) ? "Run the database update first, then try again." : "Not saved. Check the Wi-Fi and try again.");
    form.reset(); document.activeElement?.blur(); say(`Bay added for ${label}.`); await refresh();
  };
  $("#addP").onsubmit = e => {
    e.preventDefault(); const name = $("#pn").value.trim();
    person(null, name, $("#pp").value, e.target, `${name} added.`);
  };
  document.querySelectorAll("[data-bay],[data-p]").forEach(btn => btn.onclick = async () => {
    if (btn.dataset.bay && active(btn.dataset.bay).length) return say("Empty this bay before deleting it.");
    if (btn.textContent === "Delete") { btn.textContent = "Tap again to delete"; return; }
    await changed(btn.dataset.bay ? sb.from("bays").delete().eq("code",btn.dataset.bay) : sb.from("people").delete().eq("id",btn.dataset.p));
  });
}

window.addEventListener("hashchange", () => { editing = ""; pending = null; report = []; draft = null; clearTimeout(back); if (!route().startsWith("bay-")) scanned = false; delete $("#view").dataset.bay; $("#view").innerHTML = ""; render(); });

function signInView(message){
  draft = null; clearInterval(timerId); stopCam(); loaded = false; refresh.last = ""; role = "";
  $("nav").hidden = $("#signout").hidden = true;
  $("#view").innerHTML = `<form id="login" class="card form"><h2>Sign in</h2>
    <label>Email<input id="email" type="email" required autocomplete="username"></label>
    <label>Password<input id="password" type="password" required autocomplete="current-password"></label>
    <button class="primary">Sign in</button><p role="status">${esc(message || "")}</p></form>`;
  $("#login").onsubmit = async e => {
    e.preventDefault();
    const {error} = await sb.auth.signInWithPassword({email:$("#email").value, password:$("#password").value});
    if (error) return signInView("Sign-in failed. Check the email, password and Wi-Fi.");
    start();
  };
}

async function start(){
  const {data:{session}} = await sb.auth.getSession();
  if (!session) return signInView();
  const {data, error} = await sb.rpc("my_role");
  if (error) { $("#view").innerHTML = `<p class="card">Can't reach the stock data. Check the Wi-Fi.</p>`; setTimeout(start, 5000); return; }
  if (!data) { await sb.auth.signOut({scope:"local"}); return signInView("This sign-in hasn't been given access."); }
  role = data;
  $("nav").hidden = $("#signout").hidden = false;
  document.querySelectorAll("[data-admin]").forEach(a => a.hidden = !admin());
  $("#view").innerHTML = `<p class="muted">Loading the stores…</p>`;
  await refresh();
  clearInterval(timerId); timerId = setInterval(refresh, 15000);
}

$("#signout").onclick = async e => {
  if (e.target.textContent === "Sign out") { e.target.textContent = "Tap again to sign out"; return; }
  e.target.textContent = "Sign out"; await sb.auth.signOut({scope:"local"}); window.history.replaceState(null, "", location.pathname); signInView();
};
document.addEventListener("visibilitychange", () => { if (!document.hidden && loaded) refresh(); });
if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});

const config = window.STORETRACKER_CONFIG || {};
if (!config.url || !config.key) $("#view").innerHTML = `<p class="card">Not connected to a database yet. Add the project URL and publishable key to config.js.</p>`;
else { sb = window.supabase.createClient(config.url, config.key); start(); }
