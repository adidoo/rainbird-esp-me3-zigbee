"""ESPHome component: Zigbee link of the Rain Bird ESP-ME3 module (ESP32-H2), for Zigbee2MQTT.

Creates a manufacturer cluster (0xFC00) on endpoint 1 that carries the state, the settings and the commands of the
rainbird_me3 component. No ESPHome entity is exposed in Zigbee. Converter: z2m/rainbird_me3.mjs.
"""
import esphome.codegen as cg
import esphome.config_validation as cv
from esphome.components import light
from esphome.components.zigbee.const import ZigbeeComponent
from esphome.const import CONF_ID

DEPENDENCIES = ["zigbee", "rainbird_me3"]

CONF_ZIGBEE_ID = "zigbee_id"
CONF_RAINBIRD_ID = "rainbird_id"
CONF_STATUS_LED = "status_led"

rainbird_me3_ns = cg.esphome_ns.namespace("rainbird_me3")
RainbirdME3 = rainbird_me3_ns.class_("RainbirdME3", cg.PollingComponent)
rainbird_zigbee_ns = cg.esphome_ns.namespace("rainbird_zigbee")
RainbirdZigbee = rainbird_zigbee_ns.class_("RainbirdZigbee", cg.Component)

CONFIG_SCHEMA = cv.Schema(
    {
        cv.GenerateID(): cv.declare_id(RainbirdZigbee),
        cv.GenerateID(CONF_ZIGBEE_ID): cv.use_id(ZigbeeComponent),
        cv.GenerateID(CONF_RAINBIRD_ID): cv.use_id(RainbirdME3),
        cv.Optional(CONF_STATUS_LED): cv.use_id(light.LightState),
    }
).extend(cv.COMPONENT_SCHEMA)


async def to_code(config):
    var = cg.new_Pvariable(config[CONF_ID])
    await cg.register_component(var, config)
    cg.add(var.set_zigbee(await cg.get_variable(config[CONF_ZIGBEE_ID])))
    cg.add(var.set_rainbird(await cg.get_variable(config[CONF_RAINBIRD_ID])))
    if CONF_STATUS_LED in config:
        cg.add(var.set_led(await cg.get_variable(config[CONF_STATUS_LED])))
