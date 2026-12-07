# Rain Bird ESP-ME3 over Zigbee

*Français : [README_FR.md](README_FR.md)*

Zigbee variant of [adidoo/rainbird-esp-me3](https://github.com/adidoo/rainbird-esp-me3): the LNK2 WiFi module of a
Rain Bird **ESP-ME3** irrigation controller is replaced by an **ESP32-H2** running ESPHome, paired with
**Zigbee2MQTT**. No WiFi, no cloud.

The protocol work (Manchester wake-up, session handshake, UART, commands, programs) is done by the `rainbird_me3`
component of the WiFi project, used here unchanged. This repository adds:

| Path | Purpose |
|---|---|
| `esphome/components/rainbird_zigbee/` | ESPHome component: Zigbee manufacturer cluster `0xFC00` carrying the state, settings and commands; status LED |
| `esphome/rainbird-me3-zigbee.yaml` | Firmware of the ESP32-H2 on the v2.1 carrier board |
| `z2m/rainbird_me3.mjs` | Zigbee2MQTT external converter (Home Assistant entities in English or French) |
| `z2m/test/` | Converter tests (`npm install && npm test`) |

**Status: personal project.** Tested on the bench (pairing, every command and setting reaching the module, remote
restart, settings kept); on the controller: see the WiFi project for what has been tested on the controller itself.

## Hardware

- **Waveshare ESP32-H2-Zero** (4 MB) on the **v2.1 carrier board** of the WiFi project (`carte_pcb/`), in place of
  the ESP32-C6-Zero: same footprint and same pins (TX GPIO0, RX GPIO1, WS2812 LED GPIO8).
- The module is a Zigbee **router** (mains powered by the controller).

## Firmware

```
esphome compile esphome/rainbird-me3-zigbee.yaml
esptool --port COMx erase-flash
esptool --port COMx write-flash 0x0 firmware.factory.bin
```

The YAML takes the `rainbird_me3` component from a local copy of the WiFi project (`../../rainbird/esphome/components`).
To take it from GitHub instead:

```yaml
external_components:
  - source:
      type: local
      path: components
  - source: github://adidoo/rainbird-esp-me3@main
    components: [rainbird_me3]
```

There is **no OTA update over Zigbee**: updates are flashed over USB. At boot the log (USB) shows
`SELFTEST OK 28/28` (check of the text formats shared with the converter).

## Zigbee2MQTT

1. Copy `z2m/rainbird_me3.mjs` to `<zigbee2mqtt data>/external_converters/` and restart Zigbee2MQTT.
2. Permit join, power the controller: the module joins and is interviewed (model `rainbird-me3-zigbee`).
3. Optional: device option **`language`** = `fr` for French entity names, the same as the WiFi version (default
   `en`). Changing the option replaces the entities in Home Assistant.
4. Rename the device. With `language: fr` and the name of the former ESPHome device (e.g. `jardin_rain_bird_esp_me3`),
   the Home Assistant entity ids are the same as with the WiFi module (the ESPHome device must be deleted first).
5. Optional: give the uptime sensor its statistics back. Zigbee2MQTT only sends a device class and a state class to
   Home Assistant for property names it knows, and the uptime is not one of them. Without them, after switching from
   the WiFi module, Home Assistant shows a repair "state class removed" and stops the long-term statistics of the
   sensor. Add to the device in Zigbee2MQTT's `configuration.yaml` (key `uptime` with `language: en`):

   ```yaml
   homeassistant:
     duree_de_fonctionnement:
       device_class: duration
       state_class: total_increasing
   ```

   or send it without editing the file, to `zigbee2mqtt/bridge/request/device/options`:
   `{"id": "<device>", "options": {"homeassistant": {"duree_de_fonctionnement": {"device_class": "duration", "state_class": "total_increasing"}}}}`

### Status LED

| Colour | Meaning |
|---|---|
| red, green, blue (first 3 s) | start-up, checks the colour order |
| orange, fast blinking | not in a Zigbee network (permit join) |
| red, slow blinking | no reply from the controller |
| purple | listen only |
| green | link with the controller OK |
| short blue flash | command or setting received |

## Entities

| English (`language: en`) | French (`language: fr`, = WiFi version) | Type |
|---|---|---|
| `zone_1` … `zone_13` | same | switch (ON = run the zone for the manual duration) |
| `commands_allowed` | `commandes_autorisees` | switch, OFF at every start-up (only reads and stop are sent while OFF) |
| `queue_mode` | `file_d_attente` | switch: a zone started during irrigation is queued |
| `rain_sensor_enabled` | `sonde_de_pluie_active` | switch |
| `listen_only` | `ecoute_seule` | switch (diagnostic) |
| `manual_duration`, `test_duration`, `rain_delay_setting` | `duree_manuelle`, `duree_du_test`, `report_d_arrosage_reglage` | number |
| `controller_link`, `configuration_loaded`, `irrigating`, `rain_sensor` | `liaison_programmateur`, `configuration_lue`, `arrosage_en_cours`, `sonde_de_pluie` | binary sensor |
| `model`, `controller_time`, `controller_date`, `active_zones`, `irrigation_queue`, `esphome_version` | `modele`, `heure_du_programmateur`, `date_du_programmateur`, `zones_actives`, `file_d_arrosage`, `version_esphome` | sensor (text) |
| `active_zone`, `rain_delay`, `irrigation_state`, `remaining_time`, `uptime` | `zone_active`, `report_d_arrosage`, `etat_d_arrosage`, `temps_restant`, `duree_de_fonctionnement` | sensor |
| `program_a` … `program_d`, `program_a_data` … | `programme_a` …, `programme_a_donnees` … | sensor (summary, raw data) |
| `stop_irrigation`, `next_zone`, `test_all_zones`, `set_clock`, `reload_configuration`, `restart`, `run_program_a` … `_d` | `arreter_l_arrosage`, `zone_suivante`, `tester_toutes_les_zones`, `mettre_a_l_heure`, `relire_la_configuration`, `redemarrer`, `lancer_le_programme_a` … | button |

`set_clock` sends the local time of the machine running Zigbee2MQTT: check its time zone (in Docker, set the `TZ`
environment variable, e.g. `TZ=Europe/Paris`, otherwise the controller is set to UTC). Program write (one MQTT message, same fields as the ESPHome action
`programme_ecrire`; English names `program`, `frequency`, `interval`, `remaining`, `days`, `starts`, `durations`,
`adjustment` also accepted):

```
topic:   zigbee2mqtt/<device>/set
payload: {"write_program": {"programme": 0, "frequence": 0, "intervalle": 3, "restants": 1, "jours": "1010101",
          "departs": "06:00,18:30", "durees": "3:1560,4:1560", "ajustement": 100}}
```

The Lovelace card of the WiFi project writes programs this way with the option
`zigbee2mqtt_topic: zigbee2mqtt/<device>`; it reads the French entity names (`language: fr`).

## Missing compared with the WiFi version

- **Program editor entities** (edited program and zone, frequency, starts 1-6, days, duration per zone, cyclic
  interval, remaining days, seasonal adjustment): programs are written as a whole (`write_program`, card editor).
- **Cycle and soak** per zone: not available.
- ESPHome actions of the WiFi version (`lancer_zone`, `lancer_programme`, raw frames, UART/Manchester tests, wake-up):
  use the zone switches with `manual_duration`, and the program buttons.
- WiFi signal, last received frame, web server, logs over the network, native API, OTA.
- 13 zones exposed (constant `ZONES` at the top of the converter; the module handles up to 22).

## How it works

One manufacturer cluster `0xFC00` on endpoint 1; Zigbee frames are not fragmented, so every string attribute is at
most 64 characters. Each program is split in three attributes (header, durations of zones 1-11 and 12-22 as 4 hex
digits per zone, in seconds); a program write is three writes, the header last, accepted only if both duration parts
arrived within the last 30 s with the same tag as the header. Every attribute is reported again every 10 minutes.

| Id | Attribute | Type |
|---|---|---|
| 0x0000-0x0003 | link, configuration loaded, irrigating, rain sensor | bool, reported |
| 0x0004-0x0007 | model, controller time, controller date, active zones | string, reported |
| 0x0008-0x000B | active zone (u8), rain delay (u16, days), irrigation state (u8), remaining time (u32, s) | reported |
| 0x000C-0x000F | queue (string), uptime (u32, s), ESPHome version (string), zone mask (u32, bit z-1) | reported |
| 0x0020 + 4p, +1, +2 | program p (0-3): header `s=…;f=…;d=…;i=…;r=…;p=…`, hex durations of zones 1-11, 12-22 | string, reported |
| 0x0040-0x0043 | commands allowed, queue mode, rain sensor enabled, listen only | bool, read/write |
| 0x0044-0x0046 | manual duration (1-120 min), test duration (1-10 min), rain delay setting (0-14 d) | u8, read/write |
| 0x0080 | command: `zone N on`, `zone N off`, `stop`, `next`, `test`, `program P`, `time YYYY-MM-DD HH:MM:SS`, `reload`, `restart` | string, write |
| 0x0081, 0x0082, 0x0083 | program write: tag + durations 1-11, tag + durations 12-22, then header `p=0;f=0;i=3;r=1;a=100;d=55;s=360,1110;t=<tag>` (d = days bit mask, bit 0 = Sunday; s = minutes; one tag character per write, the module commits only parts carrying the header's tag) | string, write |

## Going back to WiFi

Put the ESP32-C6 back on the carrier board; in Home Assistant, remove the Zigbee2MQTT device and re-add the ESPHome
device (same entity ids with `language: fr`).

## License

MIT, see `LICENSE`.
