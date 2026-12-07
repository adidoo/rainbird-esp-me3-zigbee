// Zigbee link of the Rain Bird ESP-ME3 module: one manufacturer cluster (0xFC00) on endpoint 1 carries the state,
// the settings and the commands (attribute table in the README). Zigbee2MQTT side: z2m/rainbird_me3.mjs.
#pragma once

#include <map>
#include <string>
#include <vector>

#include "esphome/core/component.h"
#include "esphome/core/preferences.h"
#include "esphome/components/light/light_state.h"
#include "esphome/components/rainbird_me3/rainbird_me3.h"
#include "esphome/components/zigbee/zigbee_esp32.h"
#include "esphome/components/zigbee/zigbee_attribute_esp32.h"

namespace esphome::rainbird_zigbee {

// Attribute ids of cluster 0xFC00
enum : uint16_t {
  A_LINK = 0x0000,
  A_CONFIG_LOADED = 0x0001,
  A_IRRIGATING = 0x0002,
  A_RAIN_SENSOR = 0x0003,
  A_MODEL = 0x0004,
  A_CONTROLLER_TIME = 0x0005,
  A_CONTROLLER_DATE = 0x0006,
  A_ACTIVE_ZONES = 0x0007,
  A_ACTIVE_ZONE = 0x0008,
  A_RAIN_DELAY = 0x0009,
  A_IRRIGATION_STATE = 0x000A,
  A_REMAINING_TIME = 0x000B,
  A_QUEUE = 0x000C,
  A_UPTIME = 0x000D,
  A_ESPHOME_VERSION = 0x000E,
  A_ZONE_MASK = 0x000F,
  A_PROGRAM_BASE = 0x0020,  // + 4 × program: header, + 1: durations of zones 1-11, + 2: zones 12-22
  A_COMMANDS_ALLOWED = 0x0040,
  A_QUEUE_MODE = 0x0041,
  A_RAIN_SENSOR_ENABLED = 0x0042,
  A_LISTEN_ONLY = 0x0043,
  A_MANUAL_DURATION = 0x0044,
  A_TEST_DURATION = 0x0045,
  A_RAIN_DELAY_SETTING = 0x0046,
  A_COMMAND = 0x0080,
  A_WRITE_HEX1 = 0x0081,
  A_WRITE_HEX2 = 0x0082,
  A_WRITE_HEADER = 0x0083,
};

class RainbirdZigbee : public Component {
 public:
  void set_zigbee(zigbee::ZigbeeComponent *zb) { zb_ = zb; }
  void set_rainbird(rainbird_me3::RainbirdME3 *rb) { rb_ = rb; }
  void set_led(light::LightState *led) { led_ = led; }

  // Before the Zigbee component: the cluster must exist when the stack registers the device
  float get_setup_priority() const override { return setup_priority::HARDWARE; }
  void setup() override;
  void loop() override;
  void dump_config() override;

  // Values coming from the sensors of the rainbird_me3 component (YAML on_value)
  void publish_bool(uint16_t id, bool v) { this->publish_num_(id, v ? 1 : 0); }
  void publish_u8(uint16_t id, int v) { this->publish_num_(id, (uint32_t) (v < 0 ? 0 : v > 255 ? 255 : v)); }
  void publish_u16(uint16_t id, int v) { this->publish_num_(id, (uint32_t) (v < 0 ? 0 : v > 65535 ? 65535 : v)); }
  void publish_u32(uint16_t id, uint32_t v) { this->publish_num_(id, v); }
  void publish_str(uint16_t id, const std::string &v);

 protected:
  struct Attr {
    uint8_t type;
    uint32_t num{0};
    std::string text;
    bool dirty{true};
    bool known{false};  // never reported before a first value (Home Assistant shows « unknown », as in WiFi)
  };
  struct Settings {
    uint8_t manual_duration;
    uint8_t test_duration;
    bool queue_mode;
  };

  void add_attr_(uint16_t id, uint8_t type, bool writable);
  void publish_num_(uint16_t id, uint32_t v);
  void mark_all_dirty_();
  void send_(uint16_t id, Attr &a);
  void on_write_(uint16_t id, const ezb_zcl_attribute_t &attribute);
  void run_command_(const std::string &text);
  void write_program_(const std::string &header);
  void poll_component_();
  void save_settings_();
  void update_led_();

  zigbee::ZigbeeComponent *zb_{nullptr};
  rainbird_me3::RainbirdME3 *rb_{nullptr};
  light::LightState *led_{nullptr};
  std::map<uint16_t, Attr> attrs_;
  std::vector<zigbee::ZigbeeAttribute *> handlers_;
  ESPPreferenceObject pref_;
  Settings settings_{10, 2, false};
  bool link_{false};
  bool listen_only_{false};
  std::string write_hex_[2];
  bool write_got_[2]{false, false};
  char write_tag_[2]{0, 0};
  uint32_t write_ms_[2]{0, 0};
  uint32_t last_send_{0};
  uint16_t last_sent_id_{0xFFFF};
  uint32_t last_poll_{0};
  uint32_t last_refresh_{0};
  uint32_t last_led_{0};
  uint32_t flash_until_{0};
  int self_test_failed_{-1};
  int self_test_total_{0};
};

}  // namespace esphome::rainbird_zigbee
