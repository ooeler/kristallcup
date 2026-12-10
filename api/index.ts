// Kristallcup Rennbüro – API (Neon Function)
// Login läuft über diese API: Der Browser bekommt ein Sitzungs-Token und schickt es als
// «Authorization: Bearer …». So braucht es keine Cookies über Domaingrenzen (Safari/iPhone).
import { Hono } from "hono";
import { cors } from "hono/cors";
import { Pool } from "pg";
import crypto from "node:crypto";
import { attachDatabasePool } from "@neon/functions";
import { parseTriggerDelivery } from "@neon/functions/triggers";

const AUTH = process.env.NEON_AUTH_BASE_URL!;
const APP_ORIGIN = process.env.APP_ORIGIN || "https://ooeler.github.io";
const SETUP_CODE = process.env.SETUP_CODE || "";
const COOKIE = "__Secure-neon-auth.session_token";
const ORG_SLUG = "kristallcup";

const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 5 });
attachDatabasePool(pool);
const q = (sql: string, params: unknown[] = []) => pool.query(sql, params);

type Me = { userId: string; email: string; name: string; role: string | null; memberId: string | null; cookie: string };
type Env = { Variables: { me: Me } };
const app = new Hono<Env>();

app.use("*", cors({
  origin: (o) => (o === APP_ORIGIN || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(o) ? o : null),
  allowHeaders: ["authorization", "content-type"],
  allowMethods: ["GET", "POST", "OPTIONS"],
  maxAge: 86400,
}));

// ---------- Hilfsfunktionen ----------
const norm = (e: unknown) => String(e || "").trim().toLowerCase();
const okMail = (e: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) && e.length < 200;

async function orgId(): Promise<string | null> {
  const r = await q(`select value from kc_config where key='org_id'`);
  return r.rows[0]?.value ?? null;
}

// Aufruf der Neon-Auth-API im Namen des angemeldeten Nutzers
async function authCall(path: string, body: unknown, cookie?: string) {
  const headers: Record<string, string> = { "Content-Type": "application/json", Origin: APP_ORIGIN };
  if (cookie) headers.Cookie = `${COOKIE}=${cookie}`;
  const r = await fetch(AUTH + path, { method: body === undefined ? "GET" : "POST", headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  let data: any = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = { message: text }; }
  return { status: r.status, ok: r.ok, data, setCookie: r.headers.getSetCookie?.() ?? [] };
}

async function pendingInvitation(email: string, org: string) {
  const r = await q(
    `select id, role from neon_auth.invitation where "organizationId"=$1 and lower(email)=$2 and status='pending' and "expiresAt">now() order by "createdAt" desc limit 1`,
    [org, email]);
  return r.rows[0] ?? null;
}

// ---------- Einladungslinks ----------
// Link = Einladungs-ID + Signatur. Das Geheimnis liegt nur in der Datenbank (kc_config).
let linkKey: string | null = null;
async function linkSecret() {
  if (linkKey) return linkKey;
  await q(`insert into kc_config(key, value) values ('link_secret', $1) on conflict (key) do nothing`, [crypto.randomBytes(32).toString("base64url")]);
  linkKey = (await q(`select value from kc_config where key='link_secret'`)).rows[0].value as string;
  return linkKey;
}
const linkSig = async (id: string) => crypto.createHmac("sha256", await linkSecret()).update("einladung:" + id).digest("base64url").slice(0, 24);
const linkToken = async (id: string) => id + "." + (await linkSig(id));
async function linkCheck(t: unknown) {
  const [id, sig] = String(t || "").split(".");
  if (!id || !sig || id.length > 100) return null;
  const want = Buffer.from(await linkSig(id)), got = Buffer.from(sig);
  return want.length === got.length && crypto.timingSafeEqual(want, got) ? id : null;
}

// Anmeldung ohne Mail für ein bestehendes Konto: kurz ein Zufallspasswort setzen
// (Better-Auth-Format scrypt «salt:hash»), damit anmelden, danach wieder entfernen.
async function signInWithoutMail(userId: string, email: string): Promise<string | null> {
  const pw = crypto.randomBytes(32).toString("base64url");
  const salt = crypto.randomBytes(16).toString("hex");
  const key = crypto.scryptSync(pw.normalize("NFKC"), salt, 64, { N: 16384, r: 16, p: 1, maxmem: 64 * 1024 * 1024 });
  const hash = salt + ":" + key.toString("hex");
  const old = (await q(`select id, password from neon_auth.account where "userId"=$1 and "providerId"='credential'`, [userId])).rows[0];
  let accId = old?.id;
  if (old) await q(`update neon_auth.account set password=$2 where id=$1`, [accId, hash]);
  else accId = (await q(`insert into neon_auth.account("accountId","providerId","userId",password,"updatedAt") values($1,'credential',$3,$2,now()) returning id`, [userId, hash, userId])).rows[0].id;
  try {
    await q(`update neon_auth."user" set "emailVerified"=true where id=$1`, [userId]);
    const si = await authCall("/sign-in/email", { email, password: pw });
    const sc = si.setCookie.find((x) => x.startsWith(COOKIE + "="));
    return si.ok && sc ? sc.slice(COOKIE.length + 1).split(";")[0] : null;
  } finally {
    if (old) await q(`update neon_auth.account set password=$2 where id=$1`, [accId, old.password]);
    else await q(`delete from neon_auth.account where id=$1`, [accId]);
  }
}

// Sitzung prüfen (kurz zwischengespeichert)
const meCache = new Map<string, { at: number; me: Me | null }>();
async function lookup(cookie: string): Promise<Me | null> {
  const hit = meCache.get(cookie);
  if (hit && Date.now() - hit.at < 30_000) return hit.me;
  let token = "";
  try { token = decodeURIComponent(cookie).split(".")[0]; } catch { return null; }
  if (!token) return null;
  const org = await orgId();
  const r = await q(
    `select u.id, u.email, u.name, m.id as member_id, m.role
       from neon_auth.session s join neon_auth."user" u on u.id=s."userId"
       left join neon_auth.member m on m."userId"=u.id and m."organizationId"::text=$2
      where s.token=$1 and s."expiresAt">now() and coalesce(u.banned,false)=false`, [token, org ?? ""]);
  const row = r.rows[0];
  const me = row ? { userId: row.id, email: row.email, name: row.name, role: row.role, memberId: row.member_id, cookie } : null;
  meCache.set(cookie, { at: Date.now(), me });
  if (meCache.size > 500) meCache.clear();
  return me;
}

const bearer = (h?: string) => (h && /^bearer /i.test(h) ? h.slice(7).trim() : "");

// Angemeldet sein (Mitgliedschaft wird je nach Route geprüft)
const signedIn = async (c: any, next: any) => {
  const me = await lookup(bearer(c.req.header("authorization")));
  if (!me) return c.json({ error: "login", message: "Bitte neu anmelden." }, 401);
  c.set("me", me);
  await next();
};
const member = async (c: any, next: any) => {
  const me = c.get("me") as Me;
  if (!me.role) return c.json({ error: "kein_zugang", message: "Kein Zugang zum Kristallcup." }, 403);
  await next();
};
const admin = async (c: any, next: any) => {
  const me = c.get("me") as Me;
  if (me.role !== "owner" && me.role !== "admin") return c.json({ error: "admin", message: "Nur für Admins." }, 403);
  await next();
};

app.get("/", (c) => c.json({ app: "Kristallcup Rennbüro API", ok: true, version: process.env.NEON_BRANCH ? "deployed" : "local" }));

// ---------- Login mit Code per Mail ----------
app.post("/login/start", async (c) => {
  const { email: raw } = await c.req.json().catch(() => ({}));
  const email = norm(raw);
  if (!okMail(email)) return c.json({ message: "Bitte eine gültige Mailadresse eingeben." }, 400);
  const org = await orgId();
  if (org) {
    // Codes nur an Mitglieder und Eingeladene – keine Mails an Fremde
    const isMember = await q(
      `select 1 from neon_auth."user" u join neon_auth.member m on m."userId"=u.id where lower(u.email)=$1 and m."organizationId"::text=$2`, [email, org]);
    if (!isMember.rowCount && !(await pendingInvitation(email, org)))
      return c.json({ error: "nicht_eingeladen", message: "Diese Mailadresse ist nicht eingeladen. Bitte bei der Rennleitung melden." }, 403);
  }
  const r = await authCall("/email-otp/send-verification-otp", { email, type: "sign-in" });
  if (!r.ok) return c.json({ message: r.data?.message || "Code konnte nicht gesendet werden." }, 502);
  return c.json({ ok: true });
});

app.post("/login/verify", async (c) => {
  const { email: raw, code } = await c.req.json().catch(() => ({}));
  const email = norm(raw), otp = String(code || "").replace(/\D/g, "");
  if (!okMail(email) || otp.length < 4) return c.json({ message: "Mailadresse und Code eingeben." }, 400);
  const r = await authCall("/sign-in/email-otp", { email, otp });
  if (!r.ok) {
    const m = String(r.data?.message || "");
    const msg = /expired/i.test(m) ? "Der Code ist abgelaufen. Bitte einen neuen anfordern."
      : /attempt/i.test(m) ? "Zu viele Versuche. Bitte einen neuen Code anfordern."
      : r.data?.code === "WEBHOOK_DELIVERY_FAILED" || /not allowed|eingeladen/i.test(m) ? (m || "Diese Mailadresse ist nicht eingeladen.")
      : "Der Code stimmt nicht.";
    return c.json({ message: msg }, 401);
  }
  const sc = r.setCookie.find((s) => s.startsWith(COOKIE + "="));
  if (!sc) return c.json({ message: "Anmeldung fehlgeschlagen." }, 502);
  const cookie = sc.slice(COOKIE.length + 1).split(";")[0];
  // Offene Einladung gleich annehmen
  const org = await orgId();
  if (org) {
    const inv = await pendingInvitation(email, org);
    if (inv) await authCall("/organization/accept-invitation", { invitationId: inv.id }, cookie);
  }
  meCache.delete(cookie);
  return c.json({ token: cookie, me: await meInfo((await lookup(cookie))!) });
});

// Anmeldung über Einladungslink: ohne Code per Mail
app.post("/login/link", async (c) => {
  const { t } = await c.req.json().catch(() => ({}));
  const id = await linkCheck(t);
  if (!id) return c.json({ message: "Dieser Einladungslink ist ungültig. Bitte den ganzen Link kopieren oder einen neuen anfordern." }, 400);
  const org = await orgId();
  const inv = (await q(`select id, email, status, "expiresAt" > now() as valid from neon_auth.invitation where id::text=$1 and "organizationId"::text=$2`, [id, org ?? ""])).rows[0];
  if (!inv) return c.json({ message: "Diese Einladung gibt es nicht mehr. Bitte bei der Rennleitung eine neue anfordern." }, 410);
  const email = norm(inv.email);
  const user = (await q(`select id from neon_auth."user" where lower(email)=$1`, [email])).rows[0];
  if (inv.status !== "pending" || !inv.valid) {
    if (user && inv.status === "accepted") return c.json({ email, code: true, message: "Du hast bereits Zugang. Melde dich mit dem Code per Mail an." });
    return c.json({ message: "Diese Einladung ist abgelaufen oder zurückgezogen. Bitte bei der Rennleitung eine neue anfordern." }, 410);
  }
  // Konto gibt es schon (z. B. früher angemeldet): ebenfalls ohne Mail anmelden
  if (user) {
    const ck = await signInWithoutMail(user.id, email);
    if (!ck) return c.json({ email, code: true, message: "Bitte mit dem Code per Mail anmelden." });
    await authCall("/organization/accept-invitation", { invitationId: inv.id }, ck);
    meCache.delete(ck);
    return c.json({ token: ck, me: await meInfo((await lookup(ck))!) });
  }
  // Neues Konto anlegen – das Passwort kennt niemand, es dient nur dieser ersten Anmeldung
  const pw = crypto.randomBytes(32).toString("base64url");
  const su = await authCall("/sign-up/email", { email, password: pw, name: email.split("@")[0] });
  if (!su.ok) return c.json({ message: su.data?.message || "Konto konnte nicht angelegt werden." }, 502);
  await q(`update neon_auth."user" set "emailVerified"=true where lower(email)=$1`, [email]);
  const si = await authCall("/sign-in/email", { email, password: pw });
  const sc = si.setCookie.find((s) => s.startsWith(COOKIE + "="));
  if (!si.ok || !sc) return c.json({ message: "Anmeldung fehlgeschlagen. Bitte mit dem Code per Mail anmelden.", email, code: true }, 502);
  const cookie = sc.slice(COOKIE.length + 1).split(";")[0];
  await authCall("/organization/accept-invitation", { invitationId: inv.id }, cookie);
  meCache.delete(cookie);
  return c.json({ token: cookie, me: await meInfo((await lookup(cookie))!) });
});

// Anmeldelink für bestehende Mitglieder (von einem Admin erstellt, einmalig, 7 Tage gültig)
app.post("/login/member", async (c) => {
  const { t } = await c.req.json().catch(() => ({}));
  const tok = String(t || "");
  if (!/^[A-Za-z0-9_-]{20,60}$/.test(tok)) return c.json({ message: "Dieser Anmeldelink ist ungültig. Bitte den ganzen Link kopieren." }, 400);
  const row = (await q(`delete from kc_config where key=$1 returning value`, ["login:" + tok])).rows[0];
  const [userId, exp] = String(row?.value || "").split("|");
  if (!row || Date.now() > Number(exp)) return c.json({ message: "Dieser Anmeldelink ist abgelaufen oder wurde schon benutzt. Bitte bei einem Admin einen neuen anfordern." }, 410);
  const org = await orgId();
  const u = (await q(`select u.email from neon_auth."user" u join neon_auth.member m on m."userId"=u.id where u.id=$1 and m."organizationId"::text=$2`, [userId, org ?? ""])).rows[0];
  if (!u) return c.json({ message: "Diese Person hat keinen Zugang mehr." }, 410);
  const cookie = await signInWithoutMail(userId, norm(u.email));
  if (!cookie) return c.json({ message: "Anmeldung fehlgeschlagen. Bitte einen neuen Link anfordern." }, 502);
  meCache.delete(cookie);
  return c.json({ token: cookie, me: await meInfo((await lookup(cookie))!) });
});

app.post("/logout", signedIn, async (c) => {
  const me = c.get("me");
  await authCall("/sign-out", {}, me.cookie);
  meCache.delete(me.cookie);
  return c.json({ ok: true });
});

async function meInfo(me: Me) {
  const org = await orgId();
  return { email: me.email, name: me.name, role: me.role, setup: !org };
}
app.get("/me", signedIn, async (c) => c.json(await meInfo(c.get("me"))));

// Erste Einrichtung: Organisation «Kristallcup» anlegen (nur mit Setup-Code, nur einmal)
app.post("/setup", signedIn, async (c) => {
  if (await orgId()) return c.json({ message: "Bereits eingerichtet." }, 409);
  const { code } = await c.req.json().catch(() => ({}));
  const a = Buffer.from(String(code || "")), b = Buffer.from(SETUP_CODE);
  if (!SETUP_CODE || a.length !== b.length || !crypto.timingSafeEqual(a, b)) return c.json({ message: "Setup-Code stimmt nicht." }, 403);
  const me = c.get("me");
  const r = await authCall("/organization/create", { name: "Kristallcup", slug: ORG_SLUG }, me.cookie);
  if (!r.ok || !r.data?.id) return c.json({ message: r.data?.message || "Einrichtung fehlgeschlagen." }, 502);
  await q(`insert into kc_config(key,value) values('org_id',$1) on conflict do nothing`, [r.data.id]);
  meCache.clear();
  return c.json(await meInfo((await lookup(me.cookie))!));
});

// ---------- Daten ----------
app.get("/changes", signedIn, member, async (c) => {
  const since = Math.max(0, Number(c.req.query("since")) || 0);
  const full = since === 0;
  const people = await q(
    `select id, data, deleted, rev from kc_people where rev>$1 ${full ? "and not deleted" : ""} order by rev`, [since]);
  const st = await q(`select data, rev from kc_settings where id=1 and rev>$1`, [since]);
  const top = await q(`select greatest((select coalesce(max(rev),0) from kc_people),(select rev from kc_settings where id=1)) as rev`);
  return c.json({
    rev: Number(top.rows[0].rev),
    full,
    people: people.rows.map((p) => ({ id: p.id, data: p.deleted ? null : p.data, deleted: p.deleted })),
    settings: st.rows[0]?.data ?? null,
  });
});

// Änderungen speichern: nur geänderte Felder (Patch) – so überschreiben sich zwei Geräte nicht
app.post("/sync", signedIn, member, async (c) => {
  const body = await c.req.json().catch(() => null);
  if (!body || typeof body !== "object") return c.json({ message: "Ungültige Daten." }, 400);
  const me = c.get("me");
  const people = Array.isArray(body.people) ? body.people : [];
  if (people.length > 2000) return c.json({ message: "Zu viele Änderungen auf einmal." }, 413);
  const client = await pool.connect();
  try {
    await client.query("begin");
    for (const p of people) {
      const id = String(p?.id || "").slice(0, 80);
      if (!id) continue;
      if (p.del) {
        await client.query(
          `update kc_people set data='{}'::jsonb, deleted=true, rev=nextval('kc_rev'), updated_at=now(), updated_by=$2 where id=$1 and not deleted`, [id, me.email]);
      } else if (p.patch && typeof p.patch === "object") {
        await client.query(
          `insert into kc_people(id,data,updated_by) values($1,$2::jsonb,$3)
             on conflict (id) do update set data=kc_people.data || excluded.data,
               rev=nextval('kc_rev'), updated_at=now(), updated_by=$3 where not kc_people.deleted`,
          [id, JSON.stringify({ ...p.patch, id }), me.email]);
      }
    }
    if (body.settings && typeof body.settings === "object" && Object.keys(body.settings).length) {
      const s = { ...body.settings };
      delete s.people;
      await client.query(
        `update kc_settings set data=data || $1::jsonb, rev=nextval('kc_rev'), updated_at=now(), updated_by=$2 where id=1`,
        [JSON.stringify(s), me.email]);
    }
    await client.query("commit");
  } catch (e) {
    await client.query("rollback").catch(() => {});
    console.error("sync", e);
    return c.json({ message: "Speichern fehlgeschlagen." }, 500);
  } finally {
    client.release();
  }
  return c.json({ ok: true });
});

// ---------- Zugänge (Team) ----------
app.get("/team", signedIn, member, async (c) => {
  const org = await orgId();
  const members = await q(
    `select m.id, m.role, u.email, u.name, m."createdAt" as since,
            (select max(s."updatedAt") from neon_auth.session s where s."userId"=u.id) as last_seen
       from neon_auth.member m join neon_auth."user" u on u.id=m."userId"
      where m."organizationId"::text=$1
      order by case m.role when 'owner' then 0 when 'admin' then 1 else 2 end, u.email`, [org]);
  const inv = await q(
    `select id, email, role, "expiresAt" as expires, "createdAt" as created from neon_auth.invitation
      where "organizationId"::text=$1 and status='pending' and "expiresAt">now() order by "createdAt" desc`, [org]);
  const me = c.get("me");
  if (me.role === "owner" || me.role === "admin") for (const i of inv.rows) i.link = await linkToken(i.id);
  return c.json({ members: members.rows, invitations: inv.rows, me: me.memberId });
});

app.post("/team/invite", signedIn, member, admin, async (c) => {
  const { email: raw, role } = await c.req.json().catch(() => ({}));
  const email = norm(raw);
  if (!okMail(email)) return c.json({ message: "Bitte eine gültige Mailadresse eingeben." }, 400);
  const r = await authCall("/organization/invite-member",
    { email, role: role === "admin" ? "admin" : "member", organizationId: await orgId(), resend: true }, c.get("me").cookie);
  if (!r.ok) {
    const m = String(r.data?.message || "");
    return c.json({ message: /already a member/i.test(m) ? "Diese Person hat bereits Zugang." : m || "Einladung fehlgeschlagen." }, 400);
  }
  const inv = await pendingInvitation(email, (await orgId())!);
  return c.json({ ok: true, link: inv ? await linkToken(inv.id) : null });
});

app.post("/team/cancel", signedIn, member, admin, async (c) => {
  const { id } = await c.req.json().catch(() => ({}));
  const r = await authCall("/organization/cancel-invitation", { invitationId: String(id || "") }, c.get("me").cookie);
  return r.ok ? c.json({ ok: true }) : c.json({ message: r.data?.message || "Fehlgeschlagen." }, 400);
});

app.post("/team/remove", signedIn, member, admin, async (c) => {
  const { id } = await c.req.json().catch(() => ({}));
  if (String(id) === c.get("me").memberId) return c.json({ message: "Du kannst dich nicht selbst entfernen." }, 400);
  const org = await orgId();
  const m = (await q(`select "userId" from neon_auth.member where id::text=$1 and "organizationId"::text=$2`, [String(id || ""), org])).rows[0];
  if (!m) return c.json({ message: "Person nicht gefunden." }, 404);
  const r = await authCall("/organization/remove-member", { memberIdOrEmail: String(id), organizationId: org }, c.get("me").cookie);
  if (!r.ok) return c.json({ message: /owner/i.test(String(r.data?.message)) ? "Die Besitzerin / der Besitzer kann nicht entfernt werden." : r.data?.message || "Fehlgeschlagen." }, 400);
  // Datenschutz: Konto ganz löschen (meldet die Person auch sofort ab), sofern sie nirgends sonst Mitglied ist
  await q(`delete from neon_auth."user" u where u.id=$1 and not exists (select 1 from neon_auth.member x where x."userId"=u.id)`, [m.userId]);
  meCache.clear();
  return c.json({ ok: true });
});

app.post("/team/loginlink", signedIn, member, admin, async (c) => {
  const { id } = await c.req.json().catch(() => ({}));
  const org = await orgId();
  const m = (await q(`select "userId" from neon_auth.member where id::text=$1 and "organizationId"::text=$2`, [String(id || ""), org])).rows[0];
  if (!m) return c.json({ message: "Person nicht gefunden." }, 404);
  await q(`delete from kc_config where key like 'login:%' and split_part(value,'|',2)::bigint < $1`, [Date.now()]);
  const tok = crypto.randomBytes(24).toString("base64url");
  await q(`insert into kc_config(key, value) values($1, $2)`, ["login:" + tok, m.userId + "|" + (Date.now() + 7 * 864e5)]);
  return c.json({ link: tok });
});

app.post("/team/role", signedIn, member, admin, async (c) => {
  const { id, role } = await c.req.json().catch(() => ({}));
  const r = await authCall("/organization/update-member-role",
    { memberId: String(id || ""), role: role === "admin" ? "admin" : "member", organizationId: await orgId() }, c.get("me").cookie);
  meCache.clear();
  return r.ok ? c.json({ ok: true }) : c.json({ message: r.data?.message || "Fehlgeschlagen." }, 400);
});

// ---------- Webhook von Neon Auth: Registrierung nur mit Einladung ----------
let jwksCache: { at: number; keys: any[] } | null = null;
async function jwk(kid: string) {
  if (!jwksCache || Date.now() - jwksCache.at > 3600_000 || !jwksCache.keys.find((k) => k.kid === kid)) {
    const r = await fetch(`${AUTH}/.well-known/jwks.json`);
    jwksCache = { at: Date.now(), keys: (await r.json()).keys || [] };
  }
  return jwksCache.keys.find((k) => k.kid === kid);
}
async function verifyWebhook(raw: string, h: Headers) {
  const sig = h.get("neon-better-auth-signature"), kid = h.get("neon-better-auth-signature-kid"), ts = h.get("neon-better-auth-timestamp");
  if (!sig || !kid || !ts) throw new Error("headers");
  const key = await jwk(kid);
  if (!key) throw new Error("kid");
  const [hdr, empty, s] = sig.split(".");
  if (empty !== "") throw new Error("format");
  const input = `${hdr}.${Buffer.from(`${ts}.${Buffer.from(raw, "utf8").toString("base64url")}`, "utf8").toString("base64url")}`;
  const ok = crypto.verify(null, Buffer.from(input), crypto.createPublicKey({ key, format: "jwk" }), Buffer.from(s, "base64url"));
  if (!ok) throw new Error("signature");
  if (Date.now() - parseInt(ts, 10) > 5 * 60_000) throw new Error("old");
  return JSON.parse(raw);
}
app.post("/hook", async (c) => {
  const raw = await c.req.text();
  let ev: any;
  try { ev = await verifyWebhook(raw, c.req.raw.headers); } catch (e) { console.error("hook rejected:", (e as Error).message); return c.text("invalid", 401); }
  console.log("hook", ev.event_type);
  if (ev.event_type === "user.before_create") {
    const email = norm(ev.user?.email), org = await orgId();
    if (!org) return c.json({ allowed: true }); // erste Einrichtung
    if (await pendingInvitation(email, org)) return c.json({ allowed: true });
    return c.json({ allowed: false, error_code: "NOT_INVITED", error_message: "Diese Mailadresse ist nicht eingeladen. Bitte bei der Rennleitung melden." });
  }
  return c.json({ ok: true });
});

// ---------- Datenschutz: täglich prüfen, ob das Löschdatum erreicht ist ----------
app.post("/cron", async (c) => {
  const d = await parseTriggerDelivery(c.req.raw);
  if (!d.ok) return c.text("not a trigger", 400);
  const st = (await q(`select data from kc_settings where id=1`)).rows[0]?.data || {};
  const datum = st.loeschen || (st.jahr ? `${st.jahr}-05-15` : "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(datum)) return c.json({ skipped: "kein Datum" });
  const heute = new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Zurich" });
  if (heute < datum) return c.json({ skipped: "noch nicht", datum });
  const r = await q(`update kc_people set data='{}'::jsonb, deleted=true, rev=nextval('kc_rev'), updated_at=now(), updated_by='löschfrist' where not deleted`);
  if (r.rowCount) {
    await q(`update kc_settings set data=data || $1::jsonb, rev=nextval('kc_rev'), updated_at=now(), updated_by='löschfrist' where id=1`,
      [JSON.stringify({ geloescht: { am: heute, n: r.rowCount } })]);
  }
  // Gelöschte Zeilen nach 30 Tagen ganz entfernen
  await q(`delete from kc_people where deleted and updated_at < now() - interval '30 days'`);
  return c.json({ deleted: r.rowCount });
});

app.onError((e, c) => { console.error(e); return c.json({ message: "Serverfehler." }, 500); });

export default app;
