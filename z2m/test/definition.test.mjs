import { test } from "node:test";
import assert from "node:assert/strict";
import { prepareDefinition } from "zigbee-herdsman-converters";
import definition, { ATTR, durationsToHex } from "../rainbird_me3.mjs";

const prepared = prepareDefinition(definition);
const CLUSTER = "rainbirdMe3";
const FR = { language: "fr" };

const newDevice = () => ({ meta: {}, save() {} });
const meta = (options = {}) => ({ device: newDevice(), state: {}, options, message: {}, mapped: prepared });

async function set(key, value) {
  const writes = [];
  const ep = { write: async (cluster, payload) => writes.push([cluster, payload]) };
  const conv = prepared.toZigbee.find((c) => c.key.includes(key));
  assert.ok(conv, `no converter for ${key}`);
  const result = await conv.convertSet(ep, key, value, meta());
  return { writes, result };
}

function receive(data, device, options = FR) {
  const fz = prepared.fromZigbee.find((c) => c.cluster === CLUSTER);
  return fz.convert(prepared, { cluster: CLUSTER, type: "attributeReport", data, device }, () => {}, options,
    { device, state: {}, options });
}

const exposesFor = (options) =>
  Object.fromEntries(prepared.exposes(newDevice(), options).map((x) => [x.property, x]));

test("cluster 0xFC00 declares the attributes of the table", () => {
  assert.equal(ATTR.link.ID, 0x0000);
  assert.equal(ATTR.zone_mask.ID, 0x000f);
  assert.equal(ATTR.program_b_header.ID, 0x0024);
  assert.equal(ATTR.program_d_hex2.ID, 0x002e);
  assert.equal(ATTR.commands_allowed.ID, 0x0040);
  assert.equal(ATTR.write_header.ID, 0x0083);
});

test("zone_3 ON / OFF → command", async () => {
  assert.deepEqual((await set("zone_3", "ON")).writes, [[CLUSTER, { command: "zone 3 on" }]]);
  assert.deepEqual((await set("zone_13", "off")).writes, [[CLUSTER, { command: "zone 13 off" }]]);
});

test("buttons → commands, in both languages", async () => {
  assert.deepEqual((await set("lancer_le_programme_b", "PRESS")).writes, [[CLUSTER, { command: "program 1" }]]);
  assert.deepEqual((await set("run_program_b", "PRESS")).writes, [[CLUSTER, { command: "program 1" }]]);
  assert.deepEqual((await set("arreter_l_arrosage", "PRESS")).writes, [[CLUSTER, { command: "stop" }]]);
  assert.deepEqual((await set("next_zone", "PRESS")).writes, [[CLUSTER, { command: "next" }]]);
  const t = (await set("mettre_a_l_heure", "PRESS")).writes[0][1].command;
  assert.match(t, /^time \d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
});

test("settings are written to their attribute", async () => {
  const r = await set("duree_manuelle", 15);
  assert.deepEqual(r.writes, [[CLUSTER, { manual_duration: 15 }]]);
  assert.deepEqual(r.result, { state: { duree_manuelle: 15 } });
  assert.deepEqual((await set("commands_allowed", "ON")).writes, [[CLUSTER, { commands_allowed: 1 }]]);
  assert.deepEqual((await set("commandes_autorisees", "OFF")).result, { state: { commandes_autorisees: "OFF" } });
});

test("write_program / programme_ecrire → 3 writes in order, tied by one tag", async () => {
  const { writes } = await set("programme_ecrire", { programme: 0, frequence: 0, intervalle: 3, restants: 1,
    jours: "1010101", departs: "06:00,18:30", durees: "3:1560,12:60", ajustement: 100 });
  assert.deepEqual(writes.map((w) => Object.keys(w[1])[0]), ["write_hex1", "write_hex2", "write_header"]);
  const tag = writes[0][1].write_hex1[0];
  assert.match(tag, /^[0-9a-z]$/);
  assert.equal(writes[0][1].write_hex1, tag + durationsToHex({ 3: 1560 }, 1));
  assert.equal(writes[1][1].write_hex2, tag + durationsToHex({ 12: 60 }, 12));
  assert.equal(writes[2][1].write_header, `p=0;f=0;i=3;r=1;a=100;d=55;s=360,1110;t=${tag}`);
  const en = await set("write_program", { program: 0, frequency: 0, interval: 3, remaining: 1, days: "1010101",
    starts: "06:00,18:30", durations: "3:1560,12:60", adjustment: 100 });
  const strip = (w) => w.map(([c, p]) => [c, Object.fromEntries(Object.entries(p).map(([k, v]) =>
    [k, k === "write_header" ? v.slice(0, -4) : v.slice(1)]))]);
  assert.deepEqual(strip(en.writes), strip(writes));
  assert.notEqual(en.writes[0][1].write_hex1[0], tag, "a new tag for each program write");
});

test("write_program: longest write ≤ 64 characters per attribute", async () => {
  const { writes } = await set("write_program", { program: 3, frequency: 4, interval: 30, remaining: 30,
    days: "1111111", starts: "23:59,23:58,23:57,23:56,23:55,23:54", durations: "22:21600", adjustment: 300 });
  for (const [, p] of writes) for (const v of Object.values(p)) assert.ok(v.length <= 64, `${v} (${v.length})`);
});

test("two program writes sent at once are not interleaved", async () => {
  const writes = [];
  const ep = { deviceIeeeAddress: "0x1", write: async (c, p) => { await new Promise((r) => setTimeout(r, 5)); writes.push(p); } };
  const conv = prepared.toZigbee.find((c) => c.key.includes("write_program"));
  const v = (program) => ({ program, frequency: 0, interval: 3, remaining: 1, days: "1010101", starts: "06:00",
    durations: `${program + 1}:60`, adjustment: 100 });
  await Promise.all([conv.convertSet(ep, "write_program", v(0), meta()), conv.convertSet(ep, "write_program", v(1), meta())]);
  assert.deepEqual(writes.map((w) => Object.keys(w)[0]),
    ["write_hex1", "write_hex2", "write_header", "write_hex1", "write_hex2", "write_header"]);
  assert.match(writes[2].write_header, /^p=0;/);
  assert.match(writes[5].write_header, /^p=1;/);
});

test("write_program rejects an out-of-range zone without writing anything", async () => {
  const writes = [];
  const ep = { write: async (c, p) => writes.push(p) };
  const conv = prepared.toZigbee.find((c) => c.key.includes("write_program"));
  await assert.rejects(conv.convertSet(ep, "write_program", { program: 0, frequency: 0, interval: 3, remaining: 1,
    days: "1010101", starts: "06:00", durations: "23:60", adjustment: 100 }, meta()));
  assert.equal(writes.length, 0);
});

test("reports → French properties of the WiFi version", () => {
  const device = newDevice();
  assert.deepEqual(receive({ link: 1, commands_allowed: 0, remaining_time: 120 }, device),
    { liaison_programmateur: true, commandes_autorisees: "OFF", temps_restant: 120 });
  const z = receive({ zone_mask: 0b100 }, device);
  assert.equal(z.zone_3, "ON");
  assert.equal(z.zone_1, "OFF");
  assert.equal(Object.keys(z).length, 13);
  receive({ program_a_header: "s=30,735;f=0;d=1010101;i=3;r=1;p=115" }, device);
  const p = receive({ program_a_hex1: durationsToHex({ 3: 1560, 4: 1560 }, 1) }, device);
  assert.equal(p.programme_a_donnees, "s=30,735;f=0;d=1010101;i=3;r=1;p=115;z=3:1560,4:1560");
  assert.equal(p.programme_a, "00:30 12:15 · mar jeu sam dim · 115 % · Z3 26 min Z4 26 min");
});

test("reports → English properties by default", () => {
  const device = newDevice();
  assert.deepEqual(receive({ link: 0, queue_mode: 1, queue: "-" }, device, {}),
    { controller_link: false, queue_mode: "ON", irrigation_queue: "-" });
  const p = receive({ program_c_header: "s=;f=2;d=1111111;i=3;r=0;p=100" }, device, {});
  assert.equal(p.program_c_data, "s=;f=2;d=1111111;i=3;r=0;p=100;z=");
  assert.equal(p.program_c, "inactive (no start)");
});

test("program not read yet → « ? »", () => {
  const r = receive({ program_c_header: "?" }, newDevice());
  assert.equal(r.programme_c_donnees, "?");
  assert.equal(r.programme_c, "?");
});

test("exposes in French: names of the WiFi entities; buttons = one-value set-only enums", () => {
  const ex = exposesFor(FR);
  for (const b of ["arreter_l_arrosage", "zone_suivante", "tester_toutes_les_zones", "mettre_a_l_heure",
    "relire_la_configuration", "redemarrer", "lancer_le_programme_a", "lancer_le_programme_d"]) {
    assert.equal(ex[b].type, "enum", b);
    assert.equal(ex[b].values.length, 1, b);
    assert.equal(ex[b].access, 2, b);
  }
  for (const p of ["zone_1", "zone_13", "commandes_autorisees", "file_d_attente", "sonde_de_pluie_active",
    "ecoute_seule"]) assert.equal(ex[p].type, "binary", p);
  for (const p of ["duree_manuelle", "duree_du_test", "report_d_arrosage_reglage"]) assert.equal(ex[p].access, 7, p);
  for (const p of ["liaison_programmateur", "configuration_lue", "arrosage_en_cours", "sonde_de_pluie", "modele",
    "heure_du_programmateur", "date_du_programmateur", "zones_actives", "zone_active", "report_d_arrosage",
    "etat_d_arrosage", "temps_restant", "file_d_arrosage", "duree_de_fonctionnement", "version_esphome",
    "programme_a", "programme_a_donnees", "programme_d_donnees"]) assert.ok(ex[p], p);
  assert.equal(ex.liaison_programmateur.label, "Liaison programmateur");
  assert.equal(ex.zone_14, undefined);
});

test("exposes in English by default", () => {
  const ex = exposesFor({});
  for (const p of ["controller_link", "commands_allowed", "manual_duration", "program_a", "program_a_data",
    "run_program_a", "stop_irrigation", "zone_1"]) assert.ok(ex[p], p);
  assert.equal(ex.liaison_programmateur, undefined);
  assert.equal(ex.commands_allowed.label, "Commands allowed");
});
