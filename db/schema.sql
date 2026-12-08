-- Kristallcup Rennbüro: Datenmodell
-- Jede Änderung bekommt eine fortlaufende Revision, damit Geräte nur Neues abholen.
create sequence if not exists kc_rev;

-- Eine Zeile pro teilnehmende Person (Daten als JSON, wie in der App)
create table if not exists kc_people (
  id         text primary key,
  data       jsonb not null default '{}'::jsonb,
  deleted    boolean not null default false,
  rev        bigint not null default nextval('kc_rev'),
  updated_at timestamptz not null default now(),
  updated_by text
);
create index if not exists kc_people_rev on kc_people (rev);

-- Einstellungen, Kategorien, Kisten, Speaker-Texte (eine Zeile)
create table if not exists kc_settings (
  id         int primary key default 1 check (id = 1),
  data       jsonb not null default '{}'::jsonb,
  rev        bigint not null default nextval('kc_rev'),
  updated_at timestamptz not null default now(),
  updated_by text
);
insert into kc_settings (id) values (1) on conflict do nothing;

-- Interne Konfiguration (z. B. ID der Organisation «Kristallcup»)
create table if not exists kc_config (
  key   text primary key,
  value text not null
);
