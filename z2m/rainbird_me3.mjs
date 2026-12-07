// Zigbee2MQTT external converter for the Rain Bird ESP-ME3 Zigbee module (ESP32-H2, firmware rainbird-me3-zigbee).
// Copy this file to <z2m data>/external_converters/ and restart Zigbee2MQTT.
//
// The module exposes one manufacturer cluster (0xFC00, endpoint 1). This converter turns its attributes into
// Home Assistant entities. Device option "language": "en" (default) or "fr". With "fr", the properties are named
// like the entities of the WiFi (ESPHome) version, so Home Assistant entity ids stay the same once the Zigbee2MQTT
// device has the same name as the ESPHome device (e.g. "jardin_rain_bird_esp_me3").

import * as exposes from "zigbee-herdsman-converters/lib/exposes";
import * as m from "zigbee-herdsman-converters/lib/modernExtend";

// Number of zones exposed (zone_1 … zone_N). The ESP-ME3 base unit has 4 zones; modules bring it up to 22.
export const ZONES = 13;

// ---------------------------------------------------------------------------------------------------------------
// Pure helpers (tested in test/codec.test.mjs; the firmware self-test uses the same vectors)

const DAYS = {
  en: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"],
  fr: ["dim", "lun", "mar", "mer", "jeu", "ven", "sam"],
};
const WORDS = {
  en: { inactive: "inactive (no start)", odd: "odd days", even: "even days", mode: "mode",
    every: (i, r) => `every ${i} d (${r} left)` },
  fr: { inactive: "inactif (aucun départ)", odd: "jours impairs", even: "jours pairs", mode: "mode",
    every: (i, r) => `tous les ${i} j (reste ${r})` },
};

// Durations {zone: seconds} → 11 × 4 hex digits for zones first … first+10
export function durationsToHex(durations, first) {
  let out = "";
  for (let z = first; z < first + 11; z++) out += Math.min(0xffff, Math.max(0, durations[z] | 0)).toString(16).padStart(4, "0");
  return out;
}

// Inverse: non-zero durations only
export function hexToDurations(hex, first) {
  const out = {};
  for (let i = 0; (i + 1) * 4 <= (hex || "").length && i < 11; i++) {
    const s = parseInt(hex.slice(i * 4, i * 4 + 4), 16);
    if (s > 0) out[first + i] = s;
  }
  return out;
}

// Header "s=…;f=…;d=…;i=…;r=…;p=…" + both duration strings → program data, same format as the WiFi version
export function programData(header, hex1, hex2) {
  if (!header || header === "?") return "?";
  const d = { ...hexToDurations(hex1, 1), ...hexToDurations(hex2, 12) };
  const z = Object.keys(d).map(Number).sort((a, b) => a - b).map((k) => `${k}:${d[k]}`).join(",");
  return `${header};z=${z}`.slice(0, 250);
}

function fields(data) {
  const c = {};
  for (const part of data.split(";")) {
    const i = part.indexOf("=");
    if (i > 0) c[part.slice(0, i)] = part.slice(i + 1);
  }
  return c;
}

// printf("%.0f") rounds half to even
function roundHalfEven(x) {
  const f = Math.floor(x);
  const r = x - f;
  return r > 0.5 || (r === 0.5 && f % 2 === 1) ? f + 1 : f;
}

const hhmm = (min) => `${String(Math.floor(min / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;

// Program data → one-line summary (same text as the WiFi version in French)
export function programSummary(data, lang = "en") {
  if (!data || data === "?") return "?";
  const w = WORDS[lang] ?? WORDS.en;
  const days = DAYS[lang] ?? DAYS.en;
  const c = fields(data);
  const starts = (c.s || "").split(",").filter((x) => x !== "").map(Number).filter((min) => min < 1440);
  if (!starts.length) return w.inactive;
  let out = starts.map(hhmm).join(" ") + " · ";
  const f = Number(c.f);
  if (f === 0) {
    for (let d = 1; d <= 7; d++) if ((c.d || "")[d % 7] === "1") out += days[d % 7] + " ";  // Monday first
  } else if (f === 2) out += w.odd + " ";
  else if (f === 3) out += w.even + " ";
  else if (f === 4) out += w.every(c.i, c.r) + " ";
  else out += `${w.mode} ${c.f} `;
  out += `· ${c.p} % ·`;
  for (const part of (c.z || "").split(",").filter(Boolean)) {
    const [z, s] = part.split(":").map(Number);
    if (s) out += ` Z${z} ${roundHalfEven(s / 60)} min`;
  }
  return out.slice(0, 250);
}

// Program fields → write header (attribute 0x0083), at most 64 characters. Accepts the English field names or the
// French ones of the ESPHome action programme_ecrire. Throws on invalid input (the firmware checks again).
export function writeHeader(v) {
  const pick = (en, fr) => v[en] ?? v[fr];
  const int = (x, lo, hi, name) => {
    const n = Number(x);
    if (!Number.isInteger(n) || n < lo || n > hi) throw new Error(`invalid ${name}: ${x}`);
    return n;
  };
  const p = int(pick("program", "programme"), 0, 3, "program");
  const f = int(pick("frequency", "frequence"), 0, 4, "frequency");
  if (f === 1) throw new Error("invalid frequency: 1");
  const i = int(pick("interval", "intervalle"), 1, 30, "interval");
  const r = int(pick("remaining", "restants"), 0, 30, "remaining");
  const a = int(pick("adjustment", "ajustement"), 0, 300, "adjustment");
  const days = String(pick("days", "jours"));
  if (!/^[01]{7}$/.test(days)) throw new Error(`invalid days: ${days}`);
  let mask = 0;
  for (let d = 0; d < 7; d++) if (days[d] === "1") mask |= 1 << d;
  const s = String(pick("starts", "departs") || "").split(/[ ,]+/).filter(Boolean).map((t) => {
    const mt = /^(\d{1,2}):(\d{2})$/.exec(t);
    if (!mt || Number(mt[1]) > 23 || Number(mt[2]) > 59) throw new Error(`invalid start: ${t}`);
    return Number(mt[1]) * 60 + Number(mt[2]);
  });
  if (s.length > 6) throw new Error("6 starts at most");
  return `p=${p};f=${f};i=${i};r=${r};a=${a};d=${mask.toString(16).padStart(2, "0")};s=${s.join(",")}`;
}

// "3:1560,12:60" → {3: 1560, 12: 60}; throws outside zones 1-22 / 0-21600 s
export function parseDurations(text) {
  const out = {};
  for (const part of String(text || "").split(/[ ,]+/).filter(Boolean)) {
    const mt = /^(\d+):(\d+)$/.exec(part);
    const z = mt ? Number(mt[1]) : 0;
    const s = mt ? Number(mt[2]) : -1;
    if (z < 1 || z > 22 || s < 0 || s > 21600) throw new Error(`invalid duration: ${part}`);
    out[z] = s;
  }
  return out;
}

export function zonesFromMask(mask, n) {
  const out = {};
  for (let z = 1; z <= n; z++) out[`zone_${z}`] = (mask >>> (z - 1)) & 1 ? "ON" : "OFF";
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// Cluster 0xFC00 (same table as the firmware, see the README)

const CLUSTER = "rainbirdMe3";
const BOOL = 0x10, U8 = 0x20, U16 = 0x21, U32 = 0x23, STR = 0x42;  // ZCL data types

export const ATTR = {
  link: { ID: 0x0000, type: BOOL },
  config_loaded: { ID: 0x0001, type: BOOL },
  irrigating: { ID: 0x0002, type: BOOL },
  rain_sensor: { ID: 0x0003, type: BOOL },
  model: { ID: 0x0004, type: STR },
  controller_time: { ID: 0x0005, type: STR },
  controller_date: { ID: 0x0006, type: STR },
  active_zones: { ID: 0x0007, type: STR },
  active_zone: { ID: 0x0008, type: U8 },
  rain_delay: { ID: 0x0009, type: U16 },
  irrigation_state: { ID: 0x000a, type: U8 },
  remaining_time: { ID: 0x000b, type: U32 },
  queue: { ID: 0x000c, type: STR },
  uptime: { ID: 0x000d, type: U32 },
  esphome_version: { ID: 0x000e, type: STR },
  zone_mask: { ID: 0x000f, type: U32 },
  commands_allowed: { ID: 0x0040, type: BOOL, write: true },
  queue_mode: { ID: 0x0041, type: BOOL, write: true },
  rain_sensor_enabled: { ID: 0x0042, type: BOOL, write: true },
  listen_only: { ID: 0x0043, type: BOOL, write: true },
  manual_duration: { ID: 0x0044, type: U8, write: true },
  test_duration: { ID: 0x0045, type: U8, write: true },
  rain_delay_setting: { ID: 0x0046, type: U8, write: true },
  command: { ID: 0x0080, type: STR, write: true },
  write_hex1: { ID: 0x0081, type: STR, write: true },
  write_hex2: { ID: 0x0082, type: STR, write: true },
  write_header: { ID: 0x0083, type: STR, write: true },
};
const LETTERS = ["a", "b", "c", "d"];
LETTERS.forEach((l, p) => {
  ATTR[`program_${l}_header`] = { ID: 0x0020 + 4 * p, type: STR };
  ATTR[`program_${l}_hex1`] = { ID: 0x0021 + 4 * p, type: STR };
  ATTR[`program_${l}_hex2`] = { ID: 0x0022 + 4 * p, type: STR };
});

// ---------------------------------------------------------------------------------------------------------------
// Home Assistant side: property names and labels, in English and in French (French = names of the WiFi version)

// key: [english property, french property, english label, french label]
const NAMES = {
  link: ["controller_link", "liaison_programmateur", "Controller link", "Liaison programmateur"],
  config_loaded: ["configuration_loaded", "configuration_lue", "Configuration loaded", "Configuration lue"],
  irrigating: ["irrigating", "arrosage_en_cours", "Irrigating", "Arrosage en cours"],
  rain_sensor: ["rain_sensor", "sonde_de_pluie", "Rain sensor", "Sonde de pluie"],
  model: ["model", "modele", "Model", "Modèle"],
  controller_time: ["controller_time", "heure_du_programmateur", "Controller time", "Heure du programmateur"],
  controller_date: ["controller_date", "date_du_programmateur", "Controller date", "Date du programmateur"],
  active_zones: ["active_zones", "zones_actives", "Active zones", "Zones actives"],
  active_zone: ["active_zone", "zone_active", "Active zone", "Zone active"],
  rain_delay: ["rain_delay", "report_d_arrosage", "Rain delay", "Report d'arrosage"],
  irrigation_state: ["irrigation_state", "etat_d_arrosage", "Irrigation state", "État d'arrosage"],
  remaining_time: ["remaining_time", "temps_restant", "Remaining time", "Temps restant"],
  queue: ["irrigation_queue", "file_d_arrosage", "Irrigation queue", "File d'arrosage"],
  uptime: ["uptime", "duree_de_fonctionnement", "Uptime", "Durée de fonctionnement"],
  esphome_version: ["esphome_version", "version_esphome", "ESPHome version", "Version ESPHome"],
  commands_allowed: ["commands_allowed", "commandes_autorisees", "Commands allowed", "Commandes autorisées"],
  queue_mode: ["queue_mode", "file_d_attente", "Queue mode", "File d'attente"],
  rain_sensor_enabled: ["rain_sensor_enabled", "sonde_de_pluie_active", "Rain sensor enabled", "Sonde de pluie active"],
  listen_only: ["listen_only", "ecoute_seule", "Listen only", "Écoute seule"],
  manual_duration: ["manual_duration", "duree_manuelle", "Manual duration", "Durée manuelle"],
  test_duration: ["test_duration", "duree_du_test", "Test duration", "Durée du test"],
  rain_delay_setting: ["rain_delay_setting", "report_d_arrosage_reglage", "Rain delay (setting)", "Report d'arrosage (réglage)"],
  write_program: ["write_program", "programme_ecrire", "", ""],
  stop_irrigation: ["stop_irrigation", "arreter_l_arrosage", "Stop irrigation", "Arrêter l'arrosage"],
  next_zone: ["next_zone", "zone_suivante", "Next zone", "Zone suivante"],
  test_all_zones: ["test_all_zones", "tester_toutes_les_zones", "Test all zones", "Tester toutes les zones"],
  set_clock: ["set_clock", "mettre_a_l_heure", "Set clock", "Mettre à l'heure"],
  reload_configuration: ["reload_configuration", "relire_la_configuration", "Reload configuration", "Relire la configuration"],
  restart: ["restart", "redemarrer", "Restart", "Redémarrer"],
};
for (let z = 1; z <= ZONES; z++) NAMES[`zone_${z}`] = [`zone_${z}`, `zone_${z}`, `Zone ${z}`, `Zone ${z}`];
LETTERS.forEach((l) => {
  const L = l.toUpperCase();
  NAMES[`program_${l}`] = [`program_${l}`, `programme_${l}`, `Program ${L}`, `Programme ${L}`];
  NAMES[`program_${l}_data`] = [`program_${l}_data`, `programme_${l}_donnees`, `Program ${L} (data)`, `Programme ${L} (données)`];
  NAMES[`run_program_${l}`] = [`run_program_${l}`, `lancer_le_programme_${l}`, `Run program ${L}`, `Lancer le programme ${L}`];
});

const langOf = (options) => (options?.language === "fr" ? "fr" : "en");
const prop = (key, lang) => NAMES[key][lang === "fr" ? 1 : 0];
const label = (key, lang) => NAMES[key][lang === "fr" ? 3 : 2];
// property (either language) → key
const KEY_OF = {};
for (const [k, n] of Object.entries(NAMES)) KEY_OF[n[0]] = KEY_OF[n[1]] = k;

const READ_BINARIES = ["link", "config_loaded", "irrigating", "rain_sensor"];
const SWITCHES = ["commands_allowed", "queue_mode", "rain_sensor_enabled", "listen_only"];
const NUMBERS = { manual_duration: [1, 120, "min"], test_duration: [1, 10, "min"], rain_delay_setting: [0, 14, "d"] };
const two = (v) => String(v).padStart(2, "0");
const BUTTONS = {
  stop_irrigation: () => "stop",
  next_zone: () => "next",
  test_all_zones: () => "test",
  set_clock: () => {
    const d = new Date();  // local time of Zigbee2MQTT
    return `time ${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`;
  },
  reload_configuration: () => "reload",
  restart: () => "restart",
};
LETTERS.forEach((l, p) => (BUTTONS[`run_program_${l}`] = () => `program ${p}`));
const ZONE_KEYS = Array.from({ length: ZONES }, (_, i) => `zone_${i + 1}`);
const bothNames = (keys) => [...new Set(keys.flatMap((k) => [NAMES[k][0], NAMES[k][1]]))];

const fzRainbird = {
  cluster: CLUSTER,
  type: ["attributeReport", "readResponse"],
  convert: (model, msg, publish, options, meta) => {
    const lang = langOf(options);
    const out = {};
    const dev = meta?.device ?? msg.device;
    for (const [k, v] of Object.entries(msg.data)) {
      if (READ_BINARIES.includes(k)) out[prop(k, lang)] = Boolean(v);
      else if (SWITCHES.includes(k)) out[prop(k, lang)] = v ? "ON" : "OFF";
      else if (k === "zone_mask") Object.assign(out, zonesFromMask(Number(v), ZONES));
      else if (/^program_[a-d]_/.test(k)) {
        // the three parts of a program arrive separately: keep them in the device database
        const l = k[8];
        dev.meta ??= {};
        dev.meta.rainbird ??= {};
        dev.meta.rainbird[k] = String(v);
        dev.save?.();
        const r = dev.meta.rainbird;
        const data = programData(r[`program_${l}_header`], r[`program_${l}_hex1`] ?? "", r[`program_${l}_hex2`] ?? "");
        out[prop(`program_${l}_data`, lang)] = data;
        out[prop(`program_${l}`, lang)] = programSummary(data, lang);
      } else if (k in NAMES) out[prop(k, lang)] = typeof v === "string" ? v : Number(v);
    }
    return out;
  },
};

const isOn = (value) => String(value).toUpperCase() === "ON";
const tzZones = {
  key: ZONE_KEYS,
  convertSet: async (entity, key, value) => {
    await entity.write(CLUSTER, { command: `zone ${key.slice(5)} ${isOn(value) ? "on" : "off"}` });
  },
};
const tzButtons = {
  key: bothNames(Object.keys(BUTTONS)),
  convertSet: async (entity, key) => {
    await entity.write(CLUSTER, { command: BUTTONS[KEY_OF[key]]() });
  },
};
const tzSwitches = {
  key: bothNames(SWITCHES),
  convertSet: async (entity, key, value) => {
    await entity.write(CLUSTER, { [KEY_OF[key]]: isOn(value) ? 1 : 0 });
    return { state: { [key]: isOn(value) ? "ON" : "OFF" } };
  },
};
const tzNumbers = {
  key: bothNames(Object.keys(NUMBERS)),
  convertSet: async (entity, key, value) => {
    const n = Math.round(Number(value));
    await entity.write(CLUSTER, { [KEY_OF[key]]: n });
    return { state: { [key]: n } };
  },
};
// Written in three parts; the header comes last and commits the write in the module. One tag character, new for
// each write, starts both duration parts and ends the header: the module commits only parts carrying the header's tag.
// The writes of one device are chained, so two program writes sent at once are never interleaved.
const TAGS = "0123456789abcdefghijklmnopqrstuvwxyz";
let lastTag = 0;
const chains = new Map();
const tzWriteProgram = {
  key: bothNames(["write_program"]),
  convertSet: async (entity, key, value) => {
    const header = writeHeader(value);
    const durations = parseDurations(value.durations ?? value.durees);
    const id = entity.deviceIeeeAddress ?? entity;
    const run = async () => {
      lastTag = (lastTag + 1) % TAGS.length;
      const tag = TAGS[lastTag];
      await entity.write(CLUSTER, { write_hex1: tag + durationsToHex(durations, 1) });
      await entity.write(CLUSTER, { write_hex2: tag + durationsToHex(durations, 12) });
      await entity.write(CLUSTER, { write_header: `${header};t=${tag}` });
    };
    const next = (chains.get(id) ?? Promise.resolve()).catch(() => {}).then(run);
    chains.set(id, next);
    try {
      await next;
    } finally {
      if (chains.get(id) === next) chains.delete(id);
    }
  },
};

const e = exposes.presets;
const ea = exposes.access;
function exposesFor(device, options) {
  const lang = langOf(options);
  const x = (k, make) => make(prop(k, lang)).withLabel(label(k, lang));
  const diag = (ex) => ex.withCategory("diagnostic");
  return [
    x("link", (n) => e.binary(n, ea.STATE, true, false)),
    diag(x("config_loaded", (n) => e.binary(n, ea.STATE, true, false))),
    x("irrigating", (n) => e.binary(n, ea.STATE, true, false)),
    x("rain_sensor", (n) => e.binary(n, ea.STATE, true, false)),
    diag(x("model", (n) => e.text(n, ea.STATE))),
    x("controller_time", (n) => e.text(n, ea.STATE)),
    x("controller_date", (n) => e.text(n, ea.STATE)),
    x("active_zones", (n) => e.text(n, ea.STATE)),
    x("active_zone", (n) => e.numeric(n, ea.STATE)),
    x("rain_delay", (n) => e.numeric(n, ea.STATE).withUnit("d")),
    x("irrigation_state", (n) => e.numeric(n, ea.STATE)),
    x("remaining_time", (n) => e.numeric(n, ea.STATE).withUnit("s")),
    diag(x("queue", (n) => e.text(n, ea.STATE))),
    diag(x("uptime", (n) => e.numeric(n, ea.STATE).withUnit("s"))),
    diag(x("esphome_version", (n) => e.text(n, ea.STATE))),
    x("commands_allowed", (n) => e.binary(n, ea.STATE_SET, "ON", "OFF")),
    x("queue_mode", (n) => e.binary(n, ea.STATE_SET, "ON", "OFF")),
    x("rain_sensor_enabled", (n) => e.binary(n, ea.STATE_SET, "ON", "OFF")),
    x("listen_only", (n) => e.binary(n, ea.STATE_SET, "ON", "OFF")).withCategory("config"),  // settable: not diagnostic
    ...Object.entries(NUMBERS).map(([k, [lo, hi, unit]]) =>
      x(k, (n) => e.numeric(n, ea.ALL).withValueMin(lo).withValueMax(hi).withUnit(unit))),
    ...ZONE_KEYS.map((k) => x(k, (n) => e.binary(n, ea.STATE_SET, "ON", "OFF"))),
    ...LETTERS.flatMap((l) => [
      x(`program_${l}`, (n) => e.text(n, ea.STATE)),
      diag(x(`program_${l}_data`, (n) => e.text(n, ea.STATE))),
    ]),
    ...Object.keys(BUTTONS).map((k) => x(k, (n) => e.enum(n, ea.SET, ["PRESS"]))),
  ];
}

// Strings are read one per request (no fragmentation), the other attributes eight at a time
async function readAll(endpoint) {
  const readable = Object.entries(ATTR).filter(([k]) => !k.startsWith("write_") && k !== "command");
  const batches = readable.filter(([, a]) => a.type === STR).map(([k]) => [k]);
  const others = readable.filter(([, a]) => a.type !== STR).map(([k]) => k);
  for (let i = 0; i < others.length; i += 8) batches.push(others.slice(i, i + 8));
  for (const batch of batches) {
    try {
      await endpoint.read(CLUSTER, batch);
    } catch {
      // not fatal: the module reports every change anyway
    }
  }
}

export default {
  zigbeeModel: ["rainbird-me3-zigbee"],
  model: "rainbird-me3-zigbee",
  vendor: "adidoo",
  description: "Rain Bird ESP-ME3 controller (ESP32-H2 module on the LNK2 port)",
  extend: [
    m.deviceAddCustomCluster(CLUSTER, {
      name: CLUSTER,
      ID: 0xfc00,
      attributes: Object.fromEntries(Object.entries(ATTR).map(([k, a]) => [k, { name: k, ID: a.ID, type: a.type, write: !!a.write }])),
      commands: {},
      commandsResponse: {},
    }),
  ],
  fromZigbee: [fzRainbird],
  toZigbee: [tzZones, tzButtons, tzSwitches, tzNumbers, tzWriteProgram],
  exposes: exposesFor,
  options: [
    exposes.enum("language", ea.SET, ["en", "fr"])
      .withDescription('Names of the Home Assistant entities: "en" (default) or "fr" (same names as the WiFi version)'),
  ],
  configure: async (device) => {
    await readAll(device.getEndpoint(1));
  },
};
