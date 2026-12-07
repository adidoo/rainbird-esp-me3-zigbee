import { test } from "node:test";
import assert from "node:assert/strict";
import {
  durationsVersHexa, hexaVersDurees, donneesProgramme, resumeProgramme, enteteEcriture, zonesDepuisMasque,
} from "../rainbird_me3.mjs";

test("hexa : aller-retour zones 1-11 et 12-22", () => {
  const d = { 1: 0, 3: 1560, 11: 21600, 12: 60, 22: 21600 };
  const h1 = durationsVersHexa(d, 1);
  const h2 = durationsVersHexa(d, 12);
  assert.equal(h1.length, 44);
  assert.equal(h2.length, 44);
  assert.equal(h1.slice(8, 12), "0618");
  assert.equal(h1.slice(40, 44), "5460");
  assert.deepEqual({ ...hexaVersDurees(h1, 1), ...hexaVersDurees(h2, 12) }, { 3: 1560, 11: 21600, 12: 60, 22: 21600 });
});

test("hexa : chaîne vide ou incomplète → aucune durée", () => {
  assert.deepEqual(hexaVersDurees("", 1), {});
  assert.deepEqual(hexaVersDurees("0618", 12), { 12: 1560 });
});

const ENTETE = "s=30,735;f=0;d=1010101;i=3;r=1;p=115";
const H1 = durationsVersHexa({ 3: 1560, 4: 1560 }, 1);
const H2 = durationsVersHexa({}, 12);

test("donneesProgramme reproduit program_data", () => {
  assert.equal(donneesProgramme(ENTETE, H1, H2), "s=30,735;f=0;d=1010101;i=3;r=1;p=115;z=3:1560,4:1560");
  assert.equal(donneesProgramme("s=;f=2;d=1111111;i=3;r=0;p=100", H2, H2), "s=;f=2;d=1111111;i=3;r=0;p=100;z=");
  assert.equal(donneesProgramme("?", H1, H2), "?");
  assert.equal(donneesProgramme(undefined, H1, H2), "?");
});

test("resumeProgramme reproduit program_summary", () => {
  assert.equal(resumeProgramme(donneesProgramme(ENTETE, H1, H2)),
    "00:30 12:15 · mar jeu sam dim · 115 % · Z3 26 min Z4 26 min");
  assert.equal(resumeProgramme("s=;f=0;d=1101010;i=3;r=1;p=115;z=3:1560"), "inactif (aucun départ)");
  assert.equal(resumeProgramme("s=360;f=4;d=0000000;i=3;r=1;p=100;z="), "06:00 · tous les 3 j (reste 1) · 100 % ·");
  assert.equal(resumeProgramme("s=360;f=2;d=0000000;i=3;r=1;p=100;z=1:90"), "06:00 · jours impairs · 100 % · Z1 2 min");
  assert.equal(resumeProgramme("?"), "?");
});

test("enteteEcriture : format et longueur ≤ 64", () => {
  assert.equal(enteteEcriture({ programme: 0, frequence: 0, intervalle: 3, restants: 1, jours: "1010101",
    departs: "06:00,18:30", ajustement: 100 }), "p=0;f=0;i=3;r=1;a=100;d=55;s=360,1110");
  const long = enteteEcriture({ programme: 3, frequence: 4, intervalle: 30, restants: 30, jours: "1111111",
    departs: "23:59,23:58,23:57,23:56,23:55,23:54", ajustement: 200 });
  assert.ok(long.length <= 64, long);
  assert.match(long, /;d=7f;/);
  assert.match(enteteEcriture({ programme: 1, frequence: 0, intervalle: 1, restants: 0, jours: "0000000",
    departs: "", ajustement: 100 }), /;d=00;s=$/);
});

test("enteteEcriture refuse les valeurs invalides", () => {
  const ok = { programme: 0, frequence: 0, intervalle: 3, restants: 1, jours: "1010101", departs: "06:00", ajustement: 100 };
  assert.throws(() => enteteEcriture({ ...ok, programme: 4 }));
  assert.throws(() => enteteEcriture({ ...ok, jours: "101" }));
  assert.throws(() => enteteEcriture({ ...ok, departs: "25:00" }));
  assert.throws(() => enteteEcriture({ ...ok, departs: "1:00,2:00,3:00,4:00,5:00,6:00,7:00" }));
});

test("zonesDepuisMasque", () => {
  assert.deepEqual(zonesDepuisMasque(0b101, 3), { zone_1: "ON", zone_2: "OFF", zone_3: "ON" });
  assert.equal(Object.keys(zonesDepuisMasque(0, 13)).length, 13);
});
