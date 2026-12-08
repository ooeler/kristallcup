// Baut aus der App-Vorlage (src/app.html) die Online-Version (docs/index.html für GitHub Pages)
import fs from 'fs';
const envLocal=fs.existsSync('.env.local')?fs.readFileSync('.env.local','utf8'):'';
const API=envLocal.match(/^NEON_FUNCTION_API_BASE_URL=(.*)$/m)?.[1]?.replace(/^"|"$/g,'').replace(/\/$/,'')
  || 'https://br-dawn-shape-bgvdjbxy-api.compute.c-9.eu-central-1.aws.neon.tech';
let h=fs.readFileSync('src/app.html','utf8');
const rep=(a,b)=>{const n=h.split(a).length-1;if(n!==1)throw new Error('Nicht eindeutig ('+n+'×): '+a.slice(0,80));h=h.replace(a,()=>b)};
// Stil
rep('</style>\n</head>',fs.readFileSync('src/online.css','utf8')+'</style>\n</head>');
// Kopfzeile: angemeldete Person, Sync-Status, Abmelden
rep('    <button data-t="einstellungen">Einstellungen</button>\n  </nav>',
 '    <button data-t="einstellungen">Einstellungen</button>\n    <button data-t="zugaenge" id="navZug" style="display:none">Zugänge</button>\n  </nav>\n  <div class="userBox" id="userBox" style="display:none"><span class="netStat ok" id="netStat"><i></i><b>Gespeichert</b></span><span id="userMail"></span><button id="logoutBtn" type="button">Abmelden</button></div>');
// Datenkarte
rep('Alle Daten werden nur auf diesem Computer im Browser gespeichert. Am Renntag regelmässig ein Backup machen!',
 'Die Daten werden online gespeichert (Neon-Datenbank in Frankfurt) und sind auf allen angemeldeten Geräten gleich. Ein Backup als Datei ist am Renntag trotzdem sinnvoll.');
// Eigene Seite «Zugänge»
rep('</main>',fs.readFileSync('src/zugaenge.html','utf8')+'</main>');
// Datenschutz-Hinweis: Löschung läuft jetzt auf dem Server
rep('An diesem Tag werden beim Öffnen der App alle Teilnehmenden samt Zeiten gelöscht.','An diesem Tag werden alle Teilnehmenden samt Zeiten automatisch gelöscht – auf dem Server, auch wenn niemand die App öffnet.');
// Statische IDs merken (für ruhiges Neuzeichnen bei Änderungen anderer)
rep('const KEY=\'kristallcup-v1\';',"const KEY='kc-cache';\nconst STATIC_IDS=new Set([...document.querySelectorAll('[id]')].map(e=>e.id));");
// Normalisierung als Funktion, damit sie auch nach dem Laden vom Server läuft
rep("try{S=JSON.parse(localStorage.getItem(KEY))||defaults()}catch(e){S=defaults()}\nif(!S.speaker)",
 "try{S=JSON.parse(localStorage.getItem(KEY))||defaults()}catch(e){S=defaults()}\nfunction fixS(){\nif(!S.speaker)");
rep("  S.nrEab1=1;try{localStorage.setItem(KEY,JSON.stringify(S))}catch(_){}\n}","  S.nrEab1=1;\n}");
rep("['fakten','werbung'].forEach(k=>{if(Array.isArray(S.speaker[k]))S.speaker[k]=S.speaker[k].map(t=>SPK_KURZ[t]||t)});",
 "['fakten','werbung'].forEach(k=>{if(Array.isArray(S.speaker[k]))S.speaker[k]=S.speaker[k].map(t=>SPK_KURZ[t]||t)});\n}\nfixS();");
// Speichern = lokal zwischenspeichern + an Server senden
rep("function save(){try{localStorage.setItem(KEY,JSON.stringify(S))}catch(e){if(!save.warned){save.warned=1;setTimeout(()=>toast('Achtung: Speichern im Browser nicht möglich – bitte Backup machen!'),300)}}}",
 "function localSave(){try{localStorage.setItem(KEY,JSON.stringify(S))}catch(e){}}\nfunction save(){localSave();onDiff()}\n"+fs.readFileSync('src/online.js','utf8').replace('__API_URL__',API));
// Mehrere Tabs: übernimmt jetzt der Server
rep("window.addEventListener('storage',e=>{if(e.key===KEY){S=JSON.parse(e.newValue);render()}});\n","");
// Zugänge beim Öffnen der Einstellungen laden
rep("render(); if(t==='zeiten')setTimeout(()=>$('zZeit').focus(),0);","render(); if(t==='zeiten')setTimeout(()=>$('zZeit').focus(),0); if(t==='zugaenge')renderTeam();");
// Start
rep("fillKatSelect($('aKat'),true);fillErf('');updKatHint();render();checkLoeschung(true);","fillKatSelect($('aKat'),true);fillErf('');updKatHint();render();onlineStart();");
fs.mkdirSync('docs',{recursive:true});
fs.writeFileSync('docs/index.html',h);
// Syntaxprüfung
const js=[...h.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m=>m[1]).join('\n;\n');
const tmp=(process.env.TEMP||'/tmp')+'/kc-check.js';fs.writeFileSync(tmp,js);
const {execFileSync}=await import('child_process');execFileSync(process.execPath,['--check',tmp],{stdio:'inherit'});fs.unlinkSync(tmp);
console.log('OK (Syntax geprüft)',h.length,'Zeichen, API',API);
