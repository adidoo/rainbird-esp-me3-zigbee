// Zigbee2MQTT external converter for the Rain Bird ESP-ME3 Zigbee module (ESP32-H2, firmware rainbird-me3-zigbee).
// Copy this file to <z2m data>/external_converters/ and restart Zigbee2MQTT.
//
// The module exposes one manufacturer cluster (0xFC00, endpoint 1). This converter turns its attributes into
// properties named like the entities of the WiFi (ESPHome) version, so Home Assistant entity ids stay the same once
// the Zigbee2MQTT device is named like the ESPHome device (e.g. "jardin_rain_bird_esp_me3").

// Number of zones exposed (zone_1 … zone_N). The ESP-ME3 base unit has 4 zones; modules bring it up to 22.
export const ZONES = 13;

// ---------------------------------------------------------------------------------------------------------------
// Pure helpers (tested in test/codec.test.mjs, same vectors as the firmware self-test)

const JOURS = ["dim", "lun", "mar", "mer", "jeu", "ven", "sam"];

// Durations {zone: seconds} → 11 × 4 hex digits for zones debut … debut+10
export function durationsVersHexa(durees, debut) {
  let out = "";
  for (let z = debut; z < debut + 11; z++) out += Math.min(0xffff, Math.max(0, durees[z] | 0)).toString(16).padStart(4, "0");
  return out;
}

// Inverse: only non-zero durations
export function hexaVersDurees(hexa, debut) {
  const out = {};
  for (let i = 0; (i + 1) * 4 <= (hexa || "").length && i < 11; i++) {
    const s = parseInt(hexa.slice(i * 4, i * 4 + 4), 16);
    if (s > 0) out[debut + i] = s;
  }
  return out;
}

// Header "s=…;f=…;d=…;i=…;r=…;p=…" + both duration strings → program_data of the WiFi version
export function donneesProgramme(entete, hexa1, hexa2) {
  if (!entete || entete === "?") return "?";
  const d = { ...hexaVersDurees(hexa1, 1), ...hexaVersDurees(hexa2, 12) };
  const z = Object.keys(d).map(Number).sort((a, b) => a - b).map((k) => `${k}:${d[k]}`).join(",");
  return `${entete};z=${z}`.slice(0, 250);
}

function champs(donnees) {
  const c = {};
  for (const part of donnees.split(";")) {
    const i = part.indexOf("=");
    if (i > 0) c[part.slice(0, i)] = part.slice(i + 1);
  }
  return c;
}

// printf("%.0f") rounds half to even
function arrondi(x) {
  const f = Math.floor(x);
  const r = x - f;
  return r > 0.5 || (r === 0.5 && f % 2 === 1) ? f + 1 : f;
}

const hhmm = (m) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;

// program_data → program_summary of the WiFi version
export function resumeProgramme(donnees) {
  if (!donnees || donnees === "?") return "?";
  const c = champs(donnees);
  const departs = (c.s || "").split(",").filter((x) => x !== "").map(Number).filter((m) => m < 1440);
  if (!departs.length) return "inactif (aucun départ)";
  let out = departs.map(hhmm).join(" ") + " · ";
  const f = Number(c.f);
  if (f === 0) {
    for (let d = 1; d <= 7; d++) if ((c.d || "")[d % 7] === "1") out += JOURS[d % 7] + " ";
  } else if (f === 2) out += "jours impairs ";
  else if (f === 3) out += "jours pairs ";
  else if (f === 4) out += `tous les ${c.i} j (reste ${c.r}) `;
  else out += `mode ${c.f} `;
  out += `· ${c.p} % ·`;
  for (const part of (c.z || "").split(",").filter(Boolean)) {
    const [z, s] = part.split(":").map(Number);
    if (s) out += ` Z${z} ${arrondi(s / 60)} min`;
  }
  return out.slice(0, 250);
}

// Fields of the ESPHome action programme_ecrire → write header (attribute 0x0083), at most 64 characters.
// Throws on invalid input (the firmware checks again before writing).
export function enteteEcriture({ programme, frequence, intervalle, restants, jours, departs, ajustement }) {
  const entier = (v, lo, hi, nom) => {
    const n = Number(v);
    if (!Number.isInteger(n) || n < lo || n > hi) throw new Error(`${nom} invalide : ${v}`);
    return n;
  };
  const p = entier(programme, 0, 3, "programme");
  const f = entier(frequence, 0, 4, "frequence");
  if (f === 1) throw new Error("frequence invalide : 1");
  const i = entier(intervalle, 1, 30, "intervalle");
  const r = entier(restants, 0, 30, "restants");
  const a = entier(ajustement, 0, 300, "ajustement");
  if (!/^[01]{7}$/.test(String(jours))) throw new Error(`jours invalides : ${jours}`);
  let masque = 0;
  for (let d = 0; d < 7; d++) if (jours[d] === "1") masque |= 1 << d;
  const s = String(departs || "").split(/[ ,]+/).filter(Boolean).map((t) => {
    const m = /^(\d{1,2}):(\d{2})$/.exec(t);
    if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) throw new Error(`départ invalide : ${t}`);
    return Number(m[1]) * 60 + Number(m[2]);
  });
  if (s.length > 6) throw new Error("6 départs au plus");
  return `p=${p};f=${f};i=${i};r=${r};a=${a};d=${masque.toString(16).padStart(2, "0")};s=${s.join(",")}`;
}

export function zonesDepuisMasque(masque, n) {
  const out = {};
  for (let z = 1; z <= n; z++) out[`zone_${z}`] = (masque >>> (z - 1)) & 1 ? "ON" : "OFF";
  return out;
}

// "3:1560,12:60" → {3: 1560, 12: 60}; throws outside zones 1-22 / 0-21600 s
export function lireDurees(texte) {
  const out = {};
  for (const part of String(texte || "").split(/[ ,]+/).filter(Boolean)) {
    const m = /^(\d+):(\d+)$/.exec(part);
    const z = m ? Number(m[1]) : 0;
    const s = m ? Number(m[2]) : -1;
    if (z < 1 || z > 22 || s < 0 || s > 21600) throw new Error(`durée invalide : ${part}`);
    out[z] = s;
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// Zigbee2MQTT definition

import * as exposes from "zigbee-herdsman-converters/lib/exposes";
import * as m from "zigbee-herdsman-converters/lib/modernExtend";

const e = exposes.presets;
const ea = exposes.access;
const CLUSTER = "rainbirdMe3";
// ZCL data types
const BOOL = 0x10, U8 = 0x20, U16 = 0x21, U32 = 0x23, STR = 0x42;

// Attribute table of cluster 0xFC00 (same as the firmware, see the README)
export const ATTR = {
  liaison_programmateur: { ID: 0x0000, type: BOOL },
  configuration_lue: { ID: 0x0001, type: BOOL },
  arrosage_en_cours: { ID: 0x0002, type: BOOL },
  sonde_de_pluie: { ID: 0x0003, type: BOOL },
  modele: { ID: 0x0004, type: STR },
  heure_du_programmateur: { ID: 0x0005, type: STR },
  date_du_programmateur: { ID: 0x0006, type: STR },
  zones_actives: { ID: 0x0007, type: STR },
  zone_active: { ID: 0x0008, type: U8 },
  report_d_arrosage: { ID: 0x0009, type: U16 },
  etat_d_arrosage: { ID: 0x000a, type: U8 },
  temps_restant: { ID: 0x000b, type: U32 },
  file_d_arrosage: { ID: 0x000c, type: STR },
  duree_de_fonctionnement: { ID: 0x000d, type: U32 },
  version_esphome: { ID: 0x000e, type: STR },
  masque_zones: { ID: 0x000f, type: U32 },
  commandes_autorisees: { ID: 0x0040, type: BOOL, write: true },
  file_d_attente: { ID: 0x0041, type: BOOL, write: true },
  sonde_de_pluie_active: { ID: 0x0042, type: BOOL, write: true },
  ecoute_seule: { ID: 0x0043, type: BOOL, write: true },
  duree_manuelle: { ID: 0x0044, type: U8, write: true },
  duree_du_test: { ID: 0x0045, type: U8, write: true },
  report_d_arrosage_reglage: { ID: 0x0046, type: U8, write: true },
  commande: { ID: 0x0080, type: STR, write: true },
  ecriture_hexa1: { ID: 0x0081, type: STR, write: true },
  ecriture_hexa2: { ID: 0x0082, type: STR, write: true },
  ecriture_entete: { ID: 0x0083, type: STR, write: true },
};
const LETTRES = ["a", "b", "c", "d"];
LETTRES.forEach((l, p) => {
  ATTR[`programme_${l}_entete`] = { ID: 0x0020 + 4 * p, type: STR };
  ATTR[`programme_${l}_hexa1`] = { ID: 0x0021 + 4 * p, type: STR };
  ATTR[`programme_${l}_hexa2`] = { ID: 0x0022 + 4 * p, type: STR };
});

const BINAIRES_LECTURE = ["liaison_programmateur", "configuration_lue", "arrosage_en_cours", "sonde_de_pluie"];
const INTERRUPTEURS = ["commandes_autorisees", "file_d_attente", "sonde_de_pluie_active", "ecoute_seule"];
const NOMBRES = ["duree_manuelle", "duree_du_test", "report_d_arrosage_reglage"];
const BOUTONS = {
  arreter_l_arrosage: ["Arrêter l'arrosage", () => "stop"],
  zone_suivante: ["Zone suivante", () => "suivante"],
  tester_toutes_les_zones: ["Tester toutes les zones", () => "test"],
  mettre_a_l_heure: ["Mettre à l'heure", () => {
    const d = new Date();
    const n = (v) => String(v).padStart(2, "0");
    return `heure ${d.getFullYear()}-${n(d.getMonth() + 1)}-${n(d.getDate())} ${n(d.getHours())}:${n(d.getMinutes())}:${n(d.getSeconds())}`;
  }],
  relire_la_configuration: ["Relire la configuration", () => "relire"],
  redemarrer: ["Redémarrer", () => "redemarrer"],
};
LETTRES.forEach((l, p) => (BOUTONS[`lancer_le_programme_${l}`] = [`Lancer le programme ${l.toUpperCase()}`, () => `prog ${p}`]));
const CLES_ZONES = Array.from({ length: ZONES }, (_, i) => `zone_${i + 1}`);

const fzRainbird = {
  cluster: CLUSTER,
  type: ["attributeReport", "readResponse"],
  convert: (model, msg, publish, options, meta) => {
    const out = {};
    const dev = meta.device ?? msg.device;
    for (const [k, v] of Object.entries(msg.data)) {
      if (BINAIRES_LECTURE.includes(k)) out[k] = Boolean(v);
      else if (INTERRUPTEURS.includes(k)) out[k] = v ? "ON" : "OFF";
      else if (k === "masque_zones") Object.assign(out, zonesDepuisMasque(Number(v), ZONES));
      else if (/^programme_[a-d]_/.test(k)) {
        const l = k[10];
        dev.meta ??= {};
        dev.meta.rainbird ??= {};
        dev.meta.rainbird[k] = String(v);
        dev.save?.();
        const r = dev.meta.rainbird;
        const donnees = donneesProgramme(r[`programme_${l}_entete`], r[`programme_${l}_hexa1`] ?? "", r[`programme_${l}_hexa2`] ?? "");
        out[`programme_${l}_donnees`] = donnees;
        out[`programme_${l}`] = resumeProgramme(donnees);
      } else if (k in ATTR) out[k] = typeof v === "string" ? v : Number(v);
    }
    return out;
  },
};

const tzZones = {
  key: CLES_ZONES,
  convertSet: async (entity, key, value) => {
    const on = String(value).toUpperCase() === "ON";
    await entity.write(CLUSTER, { commande: `zone ${key.slice(5)} ${on ? "on" : "off"}` });
  },
};
const tzBoutons = {
  key: Object.keys(BOUTONS),
  convertSet: async (entity, key) => {
    await entity.write(CLUSTER, { commande: BOUTONS[key][1]() });
  },
};
const tzInterrupteurs = {
  key: INTERRUPTEURS,
  convertSet: async (entity, key, value) => {
    const on = String(value).toUpperCase() === "ON";
    await entity.write(CLUSTER, { [key]: on ? 1 : 0 });
    return { state: { [key]: on ? "ON" : "OFF" } };
  },
};
const tzNombres = {
  key: NOMBRES,
  convertSet: async (entity, key, value) => {
    const n = Math.round(Number(value));
    await entity.write(CLUSTER, { [key]: n });
    return { state: { [key]: n } };
  },
};
// Same fields as the ESPHome action programme_ecrire; written in three parts, the header last (it commits)
const tzProgramme = {
  key: ["programme_ecrire"],
  convertSet: async (entity, key, value) => {
    const entete = enteteEcriture(value);
    const durees = lireDurees(value.durees);
    await entity.write(CLUSTER, { ecriture_hexa1: durationsVersHexa(durees, 1) });
    await entity.write(CLUSTER, { ecriture_hexa2: durationsVersHexa(durees, 12) });
    await entity.write(CLUSTER, { ecriture_entete: entete });
  },
};

const libelle = (x, l) => x.withLabel(l);
const exposesListe = [
  libelle(e.binary("liaison_programmateur", ea.STATE, true, false), "Liaison programmateur"),
  libelle(e.binary("configuration_lue", ea.STATE, true, false), "Configuration lue").withCategory("diagnostic"),
  libelle(e.binary("arrosage_en_cours", ea.STATE, true, false), "Arrosage en cours"),
  libelle(e.binary("sonde_de_pluie", ea.STATE, true, false), "Sonde de pluie"),
  libelle(e.text("modele", ea.STATE), "Modèle").withCategory("diagnostic"),
  libelle(e.text("heure_du_programmateur", ea.STATE), "Heure du programmateur"),
  libelle(e.text("date_du_programmateur", ea.STATE), "Date du programmateur"),
  libelle(e.text("zones_actives", ea.STATE), "Zones actives"),
  libelle(e.numeric("zone_active", ea.STATE), "Zone active"),
  libelle(e.numeric("report_d_arrosage", ea.STATE).withUnit("j"), "Report d'arrosage"),
  libelle(e.numeric("etat_d_arrosage", ea.STATE), "État d'arrosage"),
  libelle(e.numeric("temps_restant", ea.STATE).withUnit("s"), "Temps restant"),
  libelle(e.text("file_d_arrosage", ea.STATE), "File d'arrosage").withCategory("diagnostic"),
  libelle(e.numeric("duree_de_fonctionnement", ea.STATE).withUnit("s"), "Durée de fonctionnement").withCategory("diagnostic"),
  libelle(e.text("version_esphome", ea.STATE), "Version ESPHome").withCategory("diagnostic"),
  libelle(e.binary("commandes_autorisees", ea.STATE_SET, "ON", "OFF"), "Commandes autorisées"),
  libelle(e.binary("file_d_attente", ea.STATE_SET, "ON", "OFF"), "File d'attente"),
  libelle(e.binary("sonde_de_pluie_active", ea.STATE_SET, "ON", "OFF"), "Sonde de pluie active"),
  libelle(e.binary("ecoute_seule", ea.STATE_SET, "ON", "OFF"), "Écoute seule").withCategory("config"),
  libelle(e.numeric("duree_manuelle", ea.ALL).withValueMin(1).withValueMax(120).withUnit("min"), "Durée manuelle"),
  libelle(e.numeric("duree_du_test", ea.ALL).withValueMin(1).withValueMax(10).withUnit("min"), "Durée du test"),
  libelle(e.numeric("report_d_arrosage_reglage", ea.ALL).withValueMin(0).withValueMax(14).withUnit("j"),
    "Report d'arrosage (réglage)"),
  ...CLES_ZONES.map((k) => libelle(e.binary(k, ea.STATE_SET, "ON", "OFF"), `Zone ${k.slice(5)}`)),
  ...LETTRES.flatMap((l) => [
    libelle(e.text(`programme_${l}`, ea.STATE), `Programme ${l.toUpperCase()}`),
    libelle(e.text(`programme_${l}_donnees`, ea.STATE), `Programme ${l.toUpperCase()} (données)`).withCategory("diagnostic"),
  ]),
  ...Object.entries(BOUTONS).map(([k, [l]]) => libelle(e.enum(k, ea.SET, ["PRESS"]), l)),
];

// Strings are read one per request (no fragmentation), the other attributes eight at a time
async function lireTout(endpoint) {
  const lisibles = Object.entries(ATTR).filter(([k, a]) => !k.startsWith("ecriture_") && k !== "commande");
  const chaines = lisibles.filter(([, a]) => a.type === STR).map(([k]) => [k]);
  const autres = lisibles.filter(([, a]) => a.type !== STR).map(([k]) => k);
  const lots = [...chaines];
  for (let i = 0; i < autres.length; i += 8) lots.push(autres.slice(i, i + 8));
  for (const lot of lots) {
    try {
      await endpoint.read(CLUSTER, lot);
    } catch (err) {
      // a missing answer is not fatal: the module reports every change anyway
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
  toZigbee: [tzZones, tzBoutons, tzInterrupteurs, tzNombres, tzProgramme],
  exposes: exposesListe,
  configure: async (device) => {
    await lireTout(device.getEndpoint(1));
  },
};
