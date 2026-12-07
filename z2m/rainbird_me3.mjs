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
