// ---------- Online: Anmeldung (Code per Mail) und Datenbank ----------
// Die App arbeitet weiter mit S wie bisher. save() vergleicht S mit dem zuletzt bekannten Stand
// und schickt nur geänderte Felder an die API. Neues von anderen Geräten wird alle paar Sekunden abgeholt.
// Fällt das Internet aus, bleiben Änderungen in der Warteschlange und werden später gesendet.
const API='__API_URL__';
const LS={tok:'kc-token',me:'kc-me',rev:'kc-rev',base:'kc-base',q:'kc-queue'};
const lsGet=(k,d)=>{try{const v=localStorage.getItem(k);return v==null?d:JSON.parse(v)}catch(_){return d}};
const lsSet=(k,v)=>{try{localStorage.setItem(k,JSON.stringify(v))}catch(_){}};
const ON={tok:lsGet(LS.tok,''),me:lsGet(LS.me,null),rev:lsGet(LS.rev,0),base:lsGet(LS.base,{p:{},s:{}}),q:lsGet(LS.q,{p:{},s:{}}),
  ready:false,busy:false,net:true,timer:null,pollT:null,dirty:false,lastOk:0};
const clone=v=>v===undefined?null:JSON.parse(JSON.stringify(v));
function onPersist(){lsSet(LS.rev,ON.rev);lsSet(LS.base,ON.base);lsSet(LS.q,ON.q)}
const qCount=()=>Object.keys(ON.q.p).length+Object.keys(ON.q.s).length;

async function apiCall(path,body){
  let r;
  try{r=await fetch(API+path,{method:body?'POST':'GET',headers:{'content-type':'application/json',...(ON.tok?{authorization:'Bearer '+ON.tok}:{})},body:body?JSON.stringify(body):undefined})}
  catch(e){const err=new Error('Keine Verbindung zum Server.');err.net=true;throw err}
  const d=await r.json().catch(()=>({}));
  if(!r.ok){const err=new Error(d.message||('Fehler '+r.status));err.status=r.status;err.code=d.error;throw err}
  return d;
}

// Unterschiede zwischen S und dem bekannten Stand in die Warteschlange legen
function onDiff(){
  if(!ON.ready)return;
  const seen=new Set();
  for(const p of S.people){
    if(!p.id)p.id='p'+Date.now().toString(36)+Math.random().toString(36).slice(2,6);
    seen.add(p.id);
    const js=JSON.stringify(p),bjs=ON.base.p[p.id];
    if(bjs===js)continue;
    const old=bjs?JSON.parse(bjs):{},patch={};
    for(const k of new Set([...Object.keys(old),...Object.keys(p)]))if(JSON.stringify(old[k])!==JSON.stringify(p[k]))patch[k]=clone(p[k]);
    const cur=ON.q.p[p.id];
    ON.q.p[p.id]={patch:{...(cur&&cur.patch||{}),...patch}};
    ON.base.p[p.id]=js;
  }
  for(const id of Object.keys(ON.base.p))if(!seen.has(id)){ON.q.p[id]={del:true};delete ON.base.p[id]}
  for(const k of Object.keys(S)){if(k==='people')continue;const js=JSON.stringify(S[k]);if(ON.base.s[k]!==js){ON.q.s[k]=clone(S[k]);ON.base.s[k]=js}}
  for(const k of Object.keys(ON.base.s))if(!(k in S)){ON.q.s[k]=null;delete ON.base.s[k]}
  onPersist();
  if(qCount()){clearTimeout(ON.timer);ON.timer=setTimeout(onPush,250)}
  onStatus();
}

async function onPush(){
  if(ON.busy||!ON.ready)return;
  const ids=Object.keys(ON.q.p),sk=Object.keys(ON.q.s);
  if(!ids.length&&!sk.length){onStatus();return}
  ON.busy=true;
  const sentP={...ON.q.p},sentS={...ON.q.s};
  try{
    await apiCall('/sync',{people:ids.map(id=>({id,...sentP[id]})),settings:sentS});
    for(const id of ids)if(ON.q.p[id]===sentP[id])delete ON.q.p[id];
    for(const k of sk)if(ON.q.s[k]===sentS[k])delete ON.q.s[k];
    ON.net=true;ON.lastOk=Date.now();onPersist();
  }catch(e){if(e.status===401)return onExpired();ON.net=!e.net;if(!e.net)toast(e.message)}
  finally{ON.busy=false;onStatus();if(qCount()){clearTimeout(ON.timer);ON.timer=setTimeout(onPush,ON.net?300:5000)}}
}

// Daten vom Server übernehmen (full: alles neu, sonst nur Änderungen)
function onApply(d){
  let ch=false;
  if(d.full){
    const pend=ON.q;
    ON.base={p:{},s:{}};
    const people=d.people.filter(x=>!x.deleted).map(x=>x.data);
    people.forEach(p=>ON.base.p[p.id]=JSON.stringify(p));
    const st=d.settings||{};
    Object.keys(st).forEach(k=>{if(k!=='people')ON.base.s[k]=JSON.stringify(st[k])});
    S={...defaults(),...st,people};
    fixS();
    // eigene, noch nicht gesendete Änderungen wieder obendrauf
    for(const [id,x] of Object.entries(pend.p)){
      const i=S.people.findIndex(p=>p.id===id);
      if(x.del){if(i>=0)S.people.splice(i,1)}
      else if(i>=0)S.people[i]={...S.people[i],...x.patch};
      else S.people.push({...x.patch,id});
    }
    for(const [k,v] of Object.entries(pend.s))S[k]=v;
    ON.q={p:{},s:{}};
    ch=true;
  }else{
    for(const x of d.people){
      const i=S.people.findIndex(p=>p.id===x.id);
      if(x.deleted){if(i>=0){S.people.splice(i,1);ch=true}delete ON.base.p[x.id];delete ON.q.p[x.id];continue}
      const pend=ON.q.p[x.id];
      if(pend&&pend.del)continue;
      const obj=pend&&pend.patch?{...x.data,...pend.patch}:x.data;
      const js=JSON.stringify(obj);
      if(i<0){S.people.push(obj);ch=true}
      else if(JSON.stringify(S.people[i])!==js){S.people[i]=obj;ch=true}
      ON.base.p[x.id]=js;
    }
    if(d.settings)for(const k of Object.keys(d.settings)){
      if(k==='people'||k in ON.q.s)continue;
      const js=JSON.stringify(d.settings[k]);
      if(JSON.stringify(S[k])!==js){S[k]=d.settings[k];ch=true}
      ON.base.s[k]=js;
    }
  }
  ON.rev=d.rev;
  if(d.full)onDiff();else onPersist();
  if(ch){localSave();onRender()}
}

async function onPull(full){
  if(!ON.ready&&!full)return;
  try{
    const d=await apiCall('/changes?since='+(full?0:ON.rev));
    ON.net=true;ON.lastOk=Date.now();
    onApply(d);
  }catch(e){
    if(e.status===401)return onExpired();
    if(e.status===403){ON.me={...(ON.me||{}),role:null};lsSet(LS.me,ON.me);return onGate()}
    ON.net=false;
  }finally{onStatus()}
}
function onPoll(){
  clearTimeout(ON.pollT);
  ON.pollT=setTimeout(async()=>{if(ON.ready&&!ON.busy)await onPull(false);if(qCount())onPush();onPoll()},document.hidden?30000:4000);
}
document.addEventListener('visibilitychange',()=>{if(!document.hidden&&ON.ready){onPull(false);onPoll()}});
window.addEventListener('online',()=>{if(ON.ready){onPush();onPull(false)}});

// Neu zeichnen, ohne jemandem das Eingabefeld unter den Fingern wegzuziehen
function onRender(){
  const a=document.activeElement;
  if(a&&a.matches&&a.matches('input,textarea,select')&&!STATIC_IDS.has(a.id)){ON.dirty=true;return}
  const st=a&&a.id&&a.matches('input,textarea')?{id:a.id,s:a.selectionStart,e:a.selectionEnd}:null;
  render();
  if(st){const b=$(st.id);if(b&&document.activeElement!==b){b.focus();try{b.setSelectionRange(st.s,st.e)}catch(_){}}}
}
document.addEventListener('focusout',()=>setTimeout(()=>{
  const a=document.activeElement;
  if(ON.dirty&&!(a&&a.matches&&a.matches('input,textarea,select')&&!STATIC_IDS.has(a.id))){ON.dirty=false;onRender()}
},80));

function onStatus(){
  const el=$('netStat');if(!el)return;
  const n=qCount();
  let cls='ok',txt='Gespeichert';
  if(!ON.net){cls='off';txt=n?'Offline – '+(n>1?n+' Änderungen warten':'1 Änderung wartet'):'Offline'}
  else if(n||ON.busy){cls='busy';txt='Speichert …'}
  el.className='netStat '+cls;el.querySelector('b').textContent=txt;
  el.title=ON.lastOk?'Zuletzt synchronisiert: '+new Date(ON.lastOk).toLocaleTimeString('de-CH'):'';
}

// ---------- Anmeldung ----------
const LOGIN_HTML=`<div class="lgBox">
  <img class="lgLogo" alt="" id="lgLogo">
  <h1>Kristallcup <span>Rennbüro</span></h1>
  <div id="lgStep1">
    <p>Melde dich mit deiner Mailadresse an. Du bekommst einen Code per Mail.</p>
    <label>Mailadresse<input id="lgMail" type="email" autocomplete="email" inputmode="email" placeholder="vorname@beispiel.ch"></label>
    <button class="b p" id="lgSend">Code senden</button>
  </div>
  <div id="lgStep2" style="display:none">
    <p>Wir haben dir einen Code an <b id="lgMailShow"></b> geschickt. Schau auch im Spam-Ordner nach.</p>
    <label>Code<input id="lgCode" inputmode="numeric" autocomplete="one-time-code" maxlength="8" placeholder="123456"></label>
    <button class="b p" id="lgVerify">Anmelden</button>
    <button class="b lgLink" id="lgBack">Andere Mailadresse</button>
  </div>
  <div id="lgLinkStep" style="display:none">
    <p>Einladung wird geprüft …</p>
  </div>
  <div id="lgSetup" style="display:none">
    <p><b>Erste Einrichtung.</b> Noch hat niemand Zugang. Gib den Setup-Code ein – damit wirst du Admin und kannst danach andere einladen.</p>
    <label>Setup-Code<input id="lgSetCode" autocomplete="off" placeholder="KC-…"></label>
    <button class="b p" id="lgSetBtn">Einrichten</button>
    <button class="b lgLink" data-out>Abmelden</button>
  </div>
  <div id="lgNone" style="display:none">
    <p><b>Kein Zugang.</b> Du bist angemeldet als <b id="lgNoneMail"></b>, aber (noch) nicht für den Kristallcup freigeschaltet. Bitte bei der Rennleitung eine Einladung anfordern.</p>
    <button class="b" id="lgRetry">Nochmals prüfen</button>
    <button class="b lgLink" data-out>Abmelden</button>
  </div>
  <p class="lgErr" id="lgErr"></p>
</div>`;
function lgShow(step){
  const ov=$('loginOv');ov.style.display='flex';document.body.classList.add('locked');
  ['lgStep1','lgStep2','lgLinkStep','lgSetup','lgNone'].forEach(id=>$(id).style.display=id===step?'':'none');
  $('lgErr').textContent='';
  const f={lgStep1:'lgMail',lgStep2:'lgCode',lgSetup:'lgSetCode'}[step];
  if(f)setTimeout(()=>$(f).focus(),30);
}
function lgHide(){$('loginOv').style.display='none';document.body.classList.remove('locked')}
const lgErr=m=>{$('lgErr').textContent=m||''};
async function lgBusy(btn,fn){btn.disabled=true;lgErr('');try{await fn()}catch(e){lgErr(e.message)}finally{btn.disabled=false}}

function onInitLogin(){
  const ov=document.createElement('div');ov.id='loginOv';ov.innerHTML=LOGIN_HTML;document.body.appendChild(ov);
  $('lgLogo').src=LOGO_JUBLA;
  const send=()=>lgBusy($('lgSend'),async()=>{
    const email=$('lgMail').value.trim();
    await apiCall('/login/start',{email});
    $('lgMailShow').textContent=email;$('lgCode').value='';lgShow('lgStep2');
  });
  $('lgSend').onclick=send;
  $('lgMail').onkeydown=e=>{if(e.key==='Enter')send()};
  const verify=()=>lgBusy($('lgVerify'),async()=>{
    const d=await apiCall('/login/verify',{email:$('lgMail').value.trim(),code:$('lgCode').value});
    ON.tok=d.token;lsSet(LS.tok,d.token);onSetMe(d.me);onGate();
  });
  $('lgVerify').onclick=verify;
  $('lgCode').oninput=e=>{const v=e.target.value.replace(/\D/g,'');e.target.value=v;if(v.length===6)verify()};
  $('lgCode').onkeydown=e=>{if(e.key==='Enter')verify()};
  $('lgBack').onclick=()=>lgShow('lgStep1');
  $('lgSetBtn').onclick=()=>lgBusy($('lgSetBtn'),async()=>{const d=await apiCall('/setup',{code:$('lgSetCode').value.trim()});onSetMe(d);onGate()});
  $('lgRetry').onclick=()=>lgBusy($('lgRetry'),async()=>{onSetMe(await apiCall('/me'));onGate()});
  ov.querySelectorAll('[data-out]').forEach(b=>b.onclick=()=>onLogout(true));
}
// Anmeldung über Einladungslink (#einladung=…)
async function onLinkLogin(t,member){
  lgShow('lgLinkStep');
  try{
    const d=await apiCall(member?'/login/member':'/login/link',{t});
    if(d.token){ON.tok=d.token;lsSet(LS.tok,d.token);onSetMe(d.me);toast('Willkommen beim Kristallcup!');return onGate()}
    lgShow('lgStep1');$('lgMail').value=d.email||'';
    lgErr(d.message||'Du hast schon ein Konto. Tippe auf «Code senden» – der Code kommt per Mail.');
  }catch(e){lgShow('lgStep1');lgErr(e.message)}
}
function onSetMe(me){ON.me=me;lsSet(LS.me,me);onUser()}
function onUser(){
  const m=ON.me;
  $('userBox').style.display=m&&m.role?'':'none';
  if(m)$('userMail').textContent=m.email;
  $('navZug').style.display=m&&m.role?'':'none';
}

// Nach der Anmeldung: Zugang prüfen und Daten laden
async function onGate(){
  const m=ON.me;
  if(!ON.tok)return lgShow('lgStep1');
  if(!m||!m.role){
    if(m&&m.setup)return lgShow('lgSetup');
    $('lgNoneMail').textContent=m?m.email:'';
    return lgShow('lgNone');
  }
  lgHide();onUser();
  const first=!ON.ready;
  ON.ready=true;
  if(first){
    await onPull(true);
    checkLoeschung(true);
    onPoll();
  }
}
function onExpired(){
  ON.ready=false;clearTimeout(ON.pollT);
  ON.tok='';lsSet(LS.tok,'');
  lgShow('lgStep1');lgErr('Deine Anmeldung ist abgelaufen. Bitte neu anmelden.');
  if(ON.me&&ON.me.email)$('lgMail').value=ON.me.email;
}
async function onLogout(force){
  const n=qCount();
  if(!force&&n&&!confirm(n+' Änderung'+(n>1?'en sind':' ist')+' noch nicht gespeichert (keine Verbindung). Trotzdem abmelden? Sie gehen verloren.'))return;
  try{if(ON.tok)await apiCall('/logout',{})}catch(_){}
  // Auf diesem Gerät keine Teilnehmerdaten zurücklassen
  [LS.tok,LS.me,LS.rev,LS.base,LS.q,KEY].forEach(k=>{try{localStorage.removeItem(k)}catch(_){}});
  location.reload();
}

async function onlineStart(){
  onInitLogin();
  $('logoutBtn').onclick=()=>onLogout(false);
  $('tInv').onclick=teamInvite;
  $('tMail').onkeydown=e=>{if(e.key==='Enter')teamInvite()};
  $('zLinkCopy').onclick=()=>copyText($('zLinkUrl').value);
  $('zLinkShare').onclick=()=>navigator.share({title:'Einladung Kristallcup Rennbüro',text:'Hier ist deine Einladung für das Kristallcup Rennbüro:',url:$('zLinkUrl').value}).catch(()=>{});
  onUser();onStatus();
  const inv=location.hash.match(/(einladung|anmelden)=([A-Za-z0-9_.-]+)/);
  if(inv){
    history.replaceState(null,'',location.pathname+location.search);
    if(!(ON.tok&&ON.me&&ON.me.role))return onLinkLogin(inv[2],inv[1]==='anmelden');
    setTimeout(()=>toast('Du bist schon angemeldet. Den Einladungslink bitte auf dem Gerät der eingeladenen Person öffnen.'),500);
  }
  if(!ON.tok)return lgShow('lgStep1');
  if(ON.me&&ON.me.role){
    // sofort mit den gespeicherten Daten starten, dann im Hintergrund prüfen
    onGate();
    try{onSetMe(await apiCall('/me'));if(!ON.me.role){ON.ready=false;onGate()}}
    catch(e){if(e.status===401)onExpired();else{ON.net=false;onStatus()}}
    return;
  }
  try{onSetMe(await apiCall('/me'));onGate()}
  catch(e){if(e.status===401)onExpired();else{lgShow('lgStep1');lgErr(e.message)}}
}

// ---------- Zugänge (eigene Seite) ----------
const ROLLE={owner:'Besitzer/in',admin:'Admin',member:'Mitglied'};
const seit=d=>{if(!d)return '<span class="muted">noch nie</span>';const t=new Date(d),m=Math.round((Date.now()-t)/60000);
  if(m<2)return 'gerade eben';if(m<60)return 'vor '+m+' Min.';const h=Math.round(m/60);if(h<24)return 'vor '+h+' Std.';
  const g=Math.round(h/24);return g<=14?'vor '+g+' Tag'+(g>1?'en':''):t.toLocaleDateString('de-CH')};
async function renderTeam(){
  const box=$('teamList');if(!box||!ON.me||!ON.me.role)return;
  const adm=ON.me.role==='owner'||ON.me.role==='admin';
  $('zInvCard').style.display=adm?'':'none';$('zNoAdmin').style.display=adm?'none':'';
  let d;
  try{d=await apiCall('/team')}catch(e){box.innerHTML='<p class="muted">'+esc(e.message)+'</p>';return}
  $('zCount').textContent='('+d.members.length+')';
  box.innerHTML=`<div class="zList">${d.members.map(m=>{
    const self=m.id===d.me,edit=adm&&m.role!=='owner'&&!self;
    const name=m.name&&m.name!==m.email.split('@')[0]?`<div class="muted" style="font-size:13px">${esc(m.name)}</div>`:'';
    const role=edit
      ?`<select aria-label="Rolle" onchange="teamRole('${esc(m.id)}',this.value,'${esc(m.email)}')"><option value="member"${m.role==='member'?' selected':''}>Mitglied</option><option value="admin"${m.role==='admin'?' selected':''}>Admin</option></select>`
      :`<span class="pill zR-${esc(m.role)}">${esc(ROLLE[m.role]||m.role)}</span>`;
    return `<div class="zRow"><div class="zWho"><b>${esc(m.email)}</b>${self?' <span class="pill">du</span>':''}${name}</div>
      <div class="zRole">${role}</div><div class="zSeen muted">zuletzt angemeldet: ${seit(m.last_seen)}</div>
      <div class="zAct">${adm&&!self?`<button class="b sm" onclick="teamLoginLink('${esc(m.id)}','${esc(m.email)}')">Anmeldelink</button>`:''}${edit?`<button class="b sm d" onclick="teamRemove('${esc(m.id)}','${esc(m.email)}')">Entfernen</button>`:''}</div></div>`}).join('')}</div>`;
  $('zInvList').style.display=d.invitations.length?'':'none';
  $('teamInv').innerHTML=`<div class="zList">${d.invitations.map(i=>`<div class="zRow"><div class="zWho"><b>${esc(i.email)}</b></div>
    <div class="zRole"><span class="pill zR-${esc(i.role)}">${esc(ROLLE[i.role]||i.role)}</span></div>
    <div class="zSeen muted">eingeladen ${seit(i.created)} · gültig bis ${new Date(i.expires).toLocaleDateString('de-CH')}</div>
    <div class="zAct">${adm&&i.link?`<button class="b sm" onclick="showLink('${esc(i.email)}','${esc(i.link)}')">Einladungslink</button>`:''}${adm?`<button class="b sm" onclick="teamResend('${esc(i.email)}','${esc(i.role)}')">Nochmals senden</button><button class="b sm d" onclick="teamCancel('${esc(i.id)}','${esc(i.email)}')">Zurückziehen</button>`:''}</div></div>`).join('')}</div>`;
}
const linkUrl=(t,k)=>location.origin+location.pathname+'#'+(k||'einladung')+'='+t;
async function copyText(t){
  try{await navigator.clipboard.writeText(t)}
  catch(_){const a=document.createElement('textarea');a.value=t;document.body.appendChild(a);a.select();try{document.execCommand('copy')}catch(_){}a.remove()}
  toast('Link kopiert – jetzt z. B. in WhatsApp einfügen');
}
function showLink(email,t,login){
  $('zLinkTitle').textContent=login?'Anmeldelink':'Einladungslink';
  $('zLinkValid').textContent=login?'innert 7 Tagen':'solange die Einladung gültig ist';
  $('zLinkMail').textContent=email;$('zLinkUrl').value=linkUrl(t,login?'anmelden':'');
  $('zInvCard').scrollIntoView({behavior:'smooth',block:'start'});
  $('zLinkShare').style.display=navigator.share?'':'none';
  $('zLinkBox').style.display='';$('zLinkUrl').select();
}
async function teamInvite(){
  const email=$('tMail').value.trim();if(!email)return $('tMail').focus();
  const btn=$('tInv');btn.disabled=true;
  try{const d=await apiCall('/team/invite',{email,role:$('tRole').value});$('tMail').value='';$('tRole').value='member';
    if(d.link)showLink(email,d.link);
    toast('Einladung für '+email+' erstellt');renderTeam()}
  catch(e){toast(e.message)}finally{btn.disabled=false}
}
async function teamLoginLink(id,email){try{const d=await apiCall('/team/loginlink',{id});showLink(email,d.link,true)}catch(e){toast(e.message)}}
async function teamResend(email,role){try{await apiCall('/team/invite',{email,role});toast('Einladung an '+email+' nochmals gesendet');renderTeam()}catch(e){toast(e.message)}}
async function teamCancel(id,email){if(!confirm('Einladung für '+email+' zurückziehen?'))return;try{await apiCall('/team/cancel',{id});toast('Einladung zurückgezogen');renderTeam()}catch(e){toast(e.message)}}
async function teamRemove(id,email){if(!confirm(email+' entfernen?\n\nDie Person ist sofort abgemeldet und ihr Konto wird gelöscht. Wiederkommen geht nur mit neuer Einladung.'))return;try{await apiCall('/team/remove',{id});toast(email+' entfernt');renderTeam()}catch(e){toast(e.message)}}
async function teamRole(id,role,email){try{await apiCall('/team/role',{id,role});toast(email+' ist jetzt '+ROLLE[role])}catch(e){toast(e.message)}renderTeam()}
