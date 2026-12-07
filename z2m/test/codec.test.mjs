import { test } from "node:test";
import assert from "node:assert/strict";
import {
  durationsToHex, hexToDurations, programData, programSummary, writeHeader, parseDurations, zonesFromMask,
} from "../rainbird_me3.mjs";

test("hex: round trip for zones 1-11 and 12-22", () => {
  const d = { 1: 0, 3: 1560, 11: 21600, 12: 60, 22: 21600 };
  const h1 = durationsToHex(d, 1);
  const h2 = durationsToHex(d, 12);
  assert.equal(h1.length, 44);
  assert.equal(h2.length, 44);
  assert.equal(h1.slice(8, 12), "0618");
  assert.equal(h1.slice(40, 44), "5460");
  assert.deepEqual({ ...hexToDurations(h1, 1), ...hexToDurations(h2, 12) }, { 3: 1560, 11: 21600, 12: 60, 22: 21600 });
});

test("hex: empty or short string gives no duration", () => {
  assert.deepEqual(hexToDurations("", 1), {});
  assert.deepEqual(hexToDurations("0618", 12), { 12: 1560 });
});

const HEADER = "s=30,735;f=0;d=1010101;i=3;r=1;p=115";
const H1 = durationsToHex({ 3: 1560, 4: 1560 }, 1);
const H2 = durationsToHex({}, 12);

test("programData matches program_data of the WiFi version", () => {
  assert.equal(programData(HEADER, H1, H2), "s=30,735;f=0;d=1010101;i=3;r=1;p=115;z=3:1560,4:1560");
  assert.equal(programData("s=;f=2;d=1111111;i=3;r=0;p=100", H2, H2), "s=;f=2;d=1111111;i=3;r=0;p=100;z=");
  assert.equal(programData("?", H1, H2), "?");
  assert.equal(programData(undefined, H1, H2), "?");
});

test("programSummary in French matches program_summary of the WiFi version", () => {
  assert.equal(programSummary(programData(HEADER, H1, H2), "fr"),
    "00:30 12:15 · mar jeu sam dim · 115 % · Z3 26 min Z4 26 min");
  assert.equal(programSummary("s=;f=0;d=1101010;i=3;r=1;p=115;z=3:1560", "fr"), "inactif (aucun départ)");
  assert.equal(programSummary("s=360;f=4;d=0000000;i=3;r=1;p=100;z=", "fr"), "06:00 · tous les 3 j (reste 1) · 100 % ·");
  assert.equal(programSummary("s=360;f=2;d=0000000;i=3;r=1;p=100;z=1:90", "fr"), "06:00 · jours impairs · 100 % · Z1 2 min");
  assert.equal(programSummary("?", "fr"), "?");
});

test("programSummary in English", () => {
  assert.equal(programSummary(programData(HEADER, H1, H2)), "00:30 12:15 · Tue Thu Sat Sun · 115 % · Z3 26 min Z4 26 min");
  assert.equal(programSummary("s=;f=0;d=0000000;i=3;r=1;p=100;z="), "inactive (no start)");
  assert.equal(programSummary("s=360;f=4;d=0000000;i=3;r=1;p=100;z="), "06:00 · every 3 d (1 left) · 100 % ·");
});

test("writeHeader: format and length ≤ 64, English or French fields", () => {
  const expected = "p=0;f=0;i=3;r=1;a=100;d=55;s=360,1110";
  assert.equal(writeHeader({ programme: 0, frequence: 0, intervalle: 3, restants: 1, jours: "1010101",
    departs: "06:00,18:30", ajustement: 100 }), expected);
  assert.equal(writeHeader({ program: 0, frequency: 0, interval: 3, remaining: 1, days: "1010101",
    starts: "06:00,18:30", adjustment: 100 }), expected);
  const long = writeHeader({ program: 3, frequency: 4, interval: 30, remaining: 30, days: "1111111",
    starts: "23:59,23:58,23:57,23:56,23:55,23:54", adjustment: 200 });
  assert.ok(long.length <= 64, long);
  assert.match(long, /;d=7f;/);
  assert.match(writeHeader({ program: 1, frequency: 0, interval: 1, remaining: 0, days: "0000000",
    starts: "", adjustment: 100 }), /;d=00;s=$/);
});

test("writeHeader rejects invalid values", () => {
  const ok = { program: 0, frequency: 0, interval: 3, remaining: 1, days: "1010101", starts: "06:00", adjustment: 100 };
  assert.throws(() => writeHeader({ ...ok, program: 4 }));
  assert.throws(() => writeHeader({ ...ok, frequency: 1 }));
  assert.throws(() => writeHeader({ ...ok, days: "101" }));
  assert.throws(() => writeHeader({ ...ok, starts: "25:00" }));
  assert.throws(() => writeHeader({ ...ok, starts: "1:00,2:00,3:00,4:00,5:00,6:00,7:00" }));
});

test("parseDurations", () => {
  assert.deepEqual(parseDurations("3:1560,12:60"), { 3: 1560, 12: 60 });
  assert.deepEqual(parseDurations(""), {});
  assert.throws(() => parseDurations("23:60"));
  assert.throws(() => parseDurations("3:21601"));
});

test("zonesFromMask", () => {
  assert.deepEqual(zonesFromMask(0b101, 3), { zone_1: "ON", zone_2: "OFF", zone_3: "ON" });
  assert.equal(Object.keys(zonesFromMask(0, 13)).length, 13);
});
