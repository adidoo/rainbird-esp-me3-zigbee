# Rain Bird ESP-ME3 en Zigbee

*English: [README.md](README.md)*

Variante Zigbee de [adidoo/rainbird-esp-me3](https://github.com/adidoo/rainbird-esp-me3) : le module WiFi LNK2 d'un
programmateur d'arrosage Rain Bird **ESP-ME3** est remplacé par un **ESP32-H2** sous ESPHome, appairé à
**Zigbee2MQTT**. Pas de WiFi, pas de cloud.

Le travail sur le protocole (réveil Manchester, poignée de main, UART, commandes, programmes) est fait par le
composant `rainbird_me3` du projet WiFi, repris tel quel. Ce dépôt ajoute :

| Chemin | Rôle |
|---|---|
| `esphome/components/rainbird_zigbee/` | Composant ESPHome : cluster Zigbee fabricant `0xFC00` qui porte l'état, les réglages et les commandes ; LED d'état |
| `esphome/rainbird-me3-zigbee.yaml` | Firmware de l'ESP32-H2 sur la carte support v2.1 |
| `z2m/rainbird_me3.mjs` | Convertisseur externe Zigbee2MQTT (entités Home Assistant en anglais ou en français) |
| `z2m/test/` | Tests du convertisseur (`npm install && npm test`) |

**État : projet personnel.** Testé sur table (appairage, chaque commande et chaque réglage reçus par le module,
redémarrage à distance, réglages conservés) ; pour ce qui a été testé sur le programmateur lui-même, voir le projet WiFi.

## Matériel

- **ESP32-H2-Zero Waveshare** (4 Mo) sur la **carte support v2.1** du projet WiFi (`carte_pcb/`), à la place de
  l'ESP32-C6-Zero : même empreinte et mêmes broches (TX GPIO0, RX GPIO1, LED WS2812 GPIO8).
- Le module est un **routeur** Zigbee (alimenté en permanence par le programmateur).

## Firmware

```
esphome compile esphome/rainbird-me3-zigbee.yaml
esptool --port COMx erase-flash
esptool --port COMx write-flash 0x0 firmware.factory.bin
```

Le YAML prend le composant `rainbird_me3` dans une copie locale du projet WiFi (`../../rainbird/esphome/components`).
Pour le prendre sur GitHub :

```yaml
external_components:
  - source:
      type: local
      path: components
  - source: github://adidoo/rainbird-esp-me3@main
    components: [rainbird_me3]
```

**Pas de mise à jour OTA en Zigbee** : les mises à jour se flashent par l'USB. Au démarrage, le journal (USB) affiche
`SELFTEST OK 28/28` (contrôle des formats de texte partagés avec le convertisseur).

## Zigbee2MQTT

1. Copier `z2m/rainbird_me3.mjs` dans `<données zigbee2mqtt>/external_converters/` et redémarrer Zigbee2MQTT.
2. Autoriser l'appairage, mettre le programmateur sous tension : le module rejoint le réseau et est interrogé (modèle
   `rainbird-me3-zigbee`).
3. Facultatif : option d'appareil **`language`** = `fr` pour des noms d'entités en français, les mêmes que la version
   WiFi (par défaut `en`). Changer l'option remplace les entités dans Home Assistant.
4. Renommer l'appareil. Avec `language: fr` et le nom de l'ancien appareil ESPHome (par ex. `jardin_rain_bird_esp_me3`),
   les identifiants d'entités Home Assistant sont les mêmes qu'avec le module WiFi (supprimer d'abord l'appareil ESPHome).
5. Facultatif : rendre ses statistiques au capteur de durée de fonctionnement. Zigbee2MQTT n'envoie à Home Assistant une
   classe d'appareil et une classe d'état que pour les noms de valeurs qu'il connaît, et la durée de fonctionnement n'en
   fait pas partie. Sans elles, après le passage depuis le module WiFi, Home Assistant affiche une réparation « classe
   d'état supprimée » et arrête les statistiques long terme du capteur. Ajouter à l'appareil dans le
   `configuration.yaml` de Zigbee2MQTT (clé `uptime` avec `language: en`) :

   ```yaml
   homeassistant:
     duree_de_fonctionnement:
       device_class: duration
       state_class: total_increasing
   ```

   ou l'envoyer sans toucher au fichier, sur `zigbee2mqtt/bridge/request/device/options` :
   `{"id": "<appareil>", "options": {"homeassistant": {"duree_de_fonctionnement": {"device_class": "duration", "state_class": "total_increasing"}}}}`

### LED d'état

| Couleur | Signification |
|---|---|
| rouge, vert, bleu (3 premières s) | démarrage, vérifie l'ordre des couleurs |
| orange, clignotement rapide | pas dans un réseau Zigbee (autoriser l'appairage) |
| rouge, clignotement lent | le programmateur ne répond pas |
| violet | écoute seule |
| vert | liaison avec le programmateur OK |
| bref éclair bleu | commande ou réglage reçu |

## Entités

| Anglais (`language: en`) | Français (`language: fr`, = version WiFi) | Type |
|---|---|---|
| `zone_1` … `zone_13` | idem | interrupteur (ON = lance la zone pour la durée manuelle) |
| `commands_allowed` | `commandes_autorisees` | interrupteur, OFF à chaque démarrage (tant qu'il est OFF, seules les lectures et l'arrêt partent) |
| `queue_mode` | `file_d_attente` | interrupteur : une zone lancée pendant un arrosage est mise en file |
| `rain_sensor_enabled` | `sonde_de_pluie_active` | interrupteur |
| `listen_only` | `ecoute_seule` | interrupteur (diagnostic) |
| `manual_duration`, `test_duration`, `rain_delay_setting` | `duree_manuelle`, `duree_du_test`, `report_d_arrosage_reglage` | nombre |
| `controller_link`, `configuration_loaded`, `irrigating`, `rain_sensor` | `liaison_programmateur`, `configuration_lue`, `arrosage_en_cours`, `sonde_de_pluie` | capteur binaire |
| `model`, `controller_time`, `controller_date`, `active_zones`, `irrigation_queue`, `esphome_version` | `modele`, `heure_du_programmateur`, `date_du_programmateur`, `zones_actives`, `file_d_arrosage`, `version_esphome` | capteur (texte) |
| `active_zone`, `rain_delay`, `irrigation_state`, `remaining_time`, `uptime` | `zone_active`, `report_d_arrosage`, `etat_d_arrosage`, `temps_restant`, `duree_de_fonctionnement` | capteur |
| `program_a` … `program_d`, `program_a_data` … | `programme_a` …, `programme_a_donnees` … | capteur (résumé, données brutes) |
| `stop_irrigation`, `next_zone`, `test_all_zones`, `set_clock`, `reload_configuration`, `restart`, `run_program_a` … `_d` | `arreter_l_arrosage`, `zone_suivante`, `tester_toutes_les_zones`, `mettre_a_l_heure`, `relire_la_configuration`, `redemarrer`, `lancer_le_programme_a` … | bouton |

`mettre_a_l_heure` envoie l'heure locale de la machine où tourne Zigbee2MQTT : vérifier son fuseau horaire (en Docker,
régler la variable d'environnement `TZ`, par ex. `TZ=Europe/Paris`, sinon le programmateur est mis à l'heure UTC). Écriture d'un programme (un seul message MQTT, mêmes champs
que l'action ESPHome `programme_ecrire` ; les noms anglais `program`, `frequency`, `interval`, `remaining`, `days`,
`starts`, `durations`, `adjustment` sont aussi acceptés) :

```
sujet :  zigbee2mqtt/<appareil>/set
contenu : {"programme_ecrire": {"programme": 0, "frequence": 0, "intervalle": 3, "restants": 1, "jours": "1010101",
           "departs": "06:00,18:30", "durees": "3:1560,4:1560", "ajustement": 100}}
```

La carte Lovelace du projet WiFi écrit les programmes ainsi avec l'option
`zigbee2mqtt_topic: zigbee2mqtt/<appareil>` ; elle lit les noms d'entités français (`language: fr`).

## Ce qui manque par rapport à la version WiFi

- **Entités de l'éditeur de programme** (programme et zone édités, fréquence, départs 1 à 6, jours, durée par zone,
  intervalle cyclique, jours restants, ajustement saisonnier) : les programmes s'écrivent d'un bloc (`programme_ecrire`,
  éditeur de la carte).
- **Cycle et ressuyage** par zone : non disponibles.
- Actions ESPHome de la version WiFi (`lancer_zone`, `lancer_programme`, trames brutes, tests UART/Manchester, réveil) :
  utiliser les interrupteurs de zone avec `duree_manuelle`, et les boutons de programme.
- Signal WiFi, dernière trame reçue, serveur web, journaux par le réseau, API native, OTA.
- 13 zones exposées (constante `ZONES` en tête du convertisseur ; le module en gère jusqu'à 22).

## Fonctionnement

Un cluster fabricant `0xFC00` sur l'endpoint 1 ; les trames Zigbee ne sont pas fragmentées, donc chaque attribut
chaîne fait au plus 64 caractères. Chaque programme est découpé en trois attributs (en-tête, durées des zones 1-11 et
12-22 en 4 chiffres hexadécimaux par zone, en secondes) ; une écriture de programme = trois écritures, l'en-tête en
dernier, acceptée seulement si les deux morceaux de durées sont arrivés depuis moins de 30 s avec le même jeton que
l'en-tête. Tous les attributs sont renvoyés toutes les 10 minutes.

| Id | Attribut | Type |
|---|---|---|
| 0x0000-0x0003 | liaison, configuration lue, arrosage en cours, sonde de pluie | bool, report |
| 0x0004-0x0007 | modèle, heure du programmateur, date, zones actives | chaîne, report |
| 0x0008-0x000B | zone active (u8), report d'arrosage (u16, jours), état d'arrosage (u8), temps restant (u32, s) | report |
| 0x000C-0x000F | file (chaîne), durée de fonctionnement (u32, s), version ESPHome (chaîne), masque des zones (u32, bit z-1) | report |
| 0x0020 + 4p, +1, +2 | programme p (0-3) : en-tête `s=…;f=…;d=…;i=…;r=…;p=…`, durées hexa des zones 1-11, 12-22 | chaîne, report |
| 0x0040-0x0043 | commandes autorisées, file d'attente, sonde de pluie active, écoute seule | bool, lecture/écriture |
| 0x0044-0x0046 | durée manuelle (1-120 min), durée du test (1-10 min), report d'arrosage (0-14 j) | u8, lecture/écriture |
| 0x0080 | commande : `zone N on`, `zone N off`, `stop`, `next`, `test`, `program P`, `time AAAA-MM-JJ HH:MM:SS`, `reload`, `restart` | chaîne, écriture |
| 0x0081, 0x0082, 0x0083 | écriture de programme : jeton + durées 1-11, jeton + durées 12-22, puis en-tête `p=0;f=0;i=3;r=1;a=100;d=55;s=360,1110;t=<jeton>` (d = masque des jours, bit 0 = dimanche ; s = minutes ; un caractère de jeton par écriture, le module n'accepte que les morceaux qui portent le jeton de l'en-tête) | chaîne, écriture |

## Retour au WiFi

Remettre l'ESP32-C6 sur la carte support ; dans Home Assistant, supprimer l'appareil Zigbee2MQTT et rajouter
l'appareil ESPHome (mêmes identifiants d'entités avec `language: fr`).

## Licence

MIT, voir `LICENSE`.
