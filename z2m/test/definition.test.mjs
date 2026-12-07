import { test } from "node:test";
import assert from "node:assert/strict";
import { prepareDefinition } from "zigbee-herdsman-converters";
import definition, { ATTR, durationsVersHexa } from "../rainbird_me3.mjs";

const prepared = prepareDefinition(definition);
const CLUSTER = "rainbirdMe3";

function fauxEndpoint() {
  const writes = [];
  return { writes, write: async (cluster, payload) => writes.push([cluster, payload]) };
}

function meta(device = { meta: {}, save() {} }) {
  return { device, state: {}, options: {}, message: {}, mapped: prepared, logger: console };
}

async function set(key, value) {
  const ep = fauxEndpoint();
  const conv = prepared.toZigbee.find((c) => c.key.includes(key));
  assert.ok(conv, `pas de convertisseur pour ${key}`);
  const r = await conv.convertSet(ep, key, value, meta());
  return { writes: ep.writes, result: r };
}

function recevoir(data, device) {
  const fz = prepared.fromZigbee.find((c) => c.cluster === CLUSTER);
  return fz.convert(prepared, { cluster: CLUSTER, type: "attributeReport", data, device }, () => {}, {}, meta(device));
}

test("le cluster 0xFC00 déclare les attributs de la table", () => {
  assert.equal(ATTR.liaison_programmateur.ID, 0x0000);
  assert.equal(ATTR.masque_zones.ID, 0x000f);
  assert.equal(ATTR.programme_b_entete.ID, 0x0024);
  assert.equal(ATTR.programme_d_hexa2.ID, 0x002e);
  assert.equal(ATTR.commandes_autorisees.ID, 0x0040);
  assert.equal(ATTR.ecriture_entete.ID, 0x0083);
});

test("zone_3 ON / OFF → commande", async () => {
  assert.deepEqual((await set("zone_3", "ON")).writes, [[CLUSTER, { commande: "zone 3 on" }]]);
  assert.deepEqual((await set("zone_13", "off")).writes, [[CLUSTER, { commande: "zone 13 off" }]]);
});

test("boutons → commandes", async () => {
  assert.deepEqual((await set("lancer_le_programme_b", "PRESS")).writes, [[CLUSTER, { commande: "prog 1" }]]);
  assert.deepEqual((await set("arreter_l_arrosage", "PRESS")).writes, [[CLUSTER, { commande: "stop" }]]);
  const h = (await set("mettre_a_l_heure", "PRESS")).writes[0][1].commande;
  assert.match(h, /^heure \d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
});

test("réglages écrits dans leur attribut", async () => {
  const r = await set("duree_manuelle", 15);
  assert.deepEqual(r.writes, [[CLUSTER, { duree_manuelle: 15 }]]);
  assert.deepEqual(r.result, { state: { duree_manuelle: 15 } });
  assert.deepEqual((await set("commandes_autorisees", "ON")).writes, [[CLUSTER, { commandes_autorisees: 1 }]]);
});

test("programme_ecrire → 3 écritures dans l'ordre", async () => {
  const { writes } = await set("programme_ecrire", { programme: 0, frequence: 0, intervalle: 3, restants: 1,
    jours: "1010101", departs: "06:00,18:30", durees: "3:1560,12:60", ajustement: 100 });
  assert.deepEqual(writes.map((w) => Object.keys(w[1])[0]), ["ecriture_hexa1", "ecriture_hexa2", "ecriture_entete"]);
  assert.equal(writes[0][1].ecriture_hexa1, durationsVersHexa({ 3: 1560 }, 1));
  assert.equal(writes[1][1].ecriture_hexa2, durationsVersHexa({ 12: 60 }, 12));
  assert.equal(writes[2][1].ecriture_entete, "p=0;f=0;i=3;r=1;a=100;d=55;s=360,1110");
});

test("programme_ecrire refuse une zone hors limites sans rien écrire", async () => {
  const ep = fauxEndpoint();
  const conv = prepared.toZigbee.find((c) => c.key.includes("programme_ecrire"));
  await assert.rejects(conv.convertSet(ep, "programme_ecrire", { programme: 0, frequence: 0, intervalle: 3,
    restants: 1, jours: "1010101", departs: "06:00", durees: "23:60", ajustement: 100 }, meta()));
  assert.equal(ep.writes.length, 0);
});

test("reports → propriétés de la version WiFi", () => {
  const device = { meta: {}, save() {} };
  assert.deepEqual(recevoir({ liaison_programmateur: 1, commandes_autorisees: 0, temps_restant: 120 }, device),
    { liaison_programmateur: true, commandes_autorisees: "OFF", temps_restant: 120 });
  const z = recevoir({ masque_zones: 0b100 }, device);
  assert.equal(z.zone_3, "ON");
  assert.equal(z.zone_1, "OFF");
  assert.equal(Object.keys(z).length, 13);
  recevoir({ programme_a_entete: "s=30,735;f=0;d=1010101;i=3;r=1;p=115" }, device);
  const p = recevoir({ programme_a_hexa1: durationsVersHexa({ 3: 1560, 4: 1560 }, 1) }, device);
  assert.equal(p.programme_a_donnees, "s=30,735;f=0;d=1010101;i=3;r=1;p=115;z=3:1560,4:1560");
  assert.equal(p.programme_a, "00:30 12:15 · mar jeu sam dim · 115 % · Z3 26 min Z4 26 min");
});

test("programme pas encore lu → « ? »", () => {
  const r = recevoir({ programme_c_entete: "?" }, { meta: {}, save() {} });
  assert.equal(r.programme_c_donnees, "?");
  assert.equal(r.programme_c, "?");
});

test("exposes : boutons = enum à une valeur en écriture seule, noms des entités WiFi", () => {
  const ex = Object.fromEntries(prepared.exposes.map((x) => [x.property, x]));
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
  assert.equal(ex.zone_14, undefined);
});
