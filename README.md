# Kristallcup Rennbüro

Rennbüro für den Kristallcup (Seifenkistenrennen der Jubla Bischofszell): Teilnehmende, Startnummern, Zeitmessung mit Kisten-Angleichung, Speaker-Infos und Rangliste.

**App:** https://ooeler.github.io/kristallcup/

## Aufbau

| Teil | Wo | Inhalt |
|---|---|---|
| Web-App | GitHub Pages (`docs/index.html`) | Eine einzige HTML-Datei, gebaut aus `src/app.html` + `src/online.js` |
| API | Neon Function (`api/index.ts`), Frankfurt | Login, Lesen/Speichern, Zugänge, tägliche Löschprüfung |
| Datenbank | Neon Postgres (`db/schema.sql`), Frankfurt | `kc_people` (eine Zeile pro Person), `kc_settings` (Einstellungen, Kategorien, Kisten, Speaker) |
| Login | Neon Auth | Code per Mail, Organisation «Kristallcup» mit Rollen Besitzer/in, Admin, Mitglied |

- **Nur mit Einladung:** Codes gehen nur an Mitglieder und Eingeladene. Ein Webhook (`/hook`) lässt neue Konten nur für eingeladene Adressen zu.
- **Gleichzeitig arbeiten:** Die App sendet nur geänderte Felder und holt alle 4 Sekunden Neues ab. Ohne Internet bleiben Änderungen in einer Warteschlange und werden später gesendet.
- **Datenschutz:** Ein täglicher Trigger löscht am Löschdatum (Standard 15. Mai) alle Teilnehmenden auf dem Server. Beim Abmelden werden die Daten auf dem Gerät gelöscht.
- Im öffentlichen Code stehen keine Personendaten. Die Speaker-Vorlage liegt nur in der Datenbank.

## Ändern und veröffentlichen

```bash
npm install
npm run build      # src/app.html + src/online.js -> docs/index.html
npm run deploy     # API und Neon-Konfiguration (braucht .env.local mit SETUP_CODE, APP_ORIGIN)
git commit -am "…" && git push   # GitHub Pages aktualisiert sich selbst
```
