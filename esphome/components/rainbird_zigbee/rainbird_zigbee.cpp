#include "rainbird_zigbee.h"
#include "codec.h"

#include <ctime>
#include <cstring>

#include "esphome/core/application.h"
#include "esphome/core/hal.h"
#include "esphome/core/log.h"
#include "esphome/core/version.h"
#include "ezbee/zcl/cluster/custom.h"

namespace esphome::rainbird_zigbee {

static const char *const TAG = "rainbird_zigbee";
static const uint8_t EP = 1;
static const uint16_t CLUSTER = 0xFC00;
static const uint8_t STR_MAX = codec::MAX_TEXT;
static const uint32_t SEND_INTERVAL_MS = 50;  // one attribute report every 50 ms
static const uint32_t POLL_INTERVAL_MS = 1000;
static const uint32_t REFRESH_INTERVAL_MS = 10 * 60 * 1000;  // everything is reported again: lost reports, Z2M restart

// Access to two protected members of ZigbeeComponent (device descriptor and attribute callbacks), through the
// explicit instantiation of a member pointer (standard C++, no change to ESPHome).
template<typename Tag, typename Tag::type M> struct Rob {
  friend typename Tag::type get(Tag) { return M; }
};
struct DevDesc {
  typedef ezb_af_device_desc_t zigbee::ZigbeeComponent::*type;
  friend type get(DevDesc);
};
template struct Rob<DevDesc, &zigbee::ZigbeeComponent::dev_desc_>;
struct AttrMap {
  typedef std::map<std::tuple<uint8_t, uint16_t, uint8_t, uint16_t>, zigbee::ZigbeeAttribute *>
      zigbee::ZigbeeComponent::*type;
  friend type get(AttrMap);
};
template struct Rob<AttrMap, &zigbee::ZigbeeComponent::attributes_>;

// ZCL string: length byte + characters, buffer of the maximum size
static void zcl_string(const std::string &s, uint8_t *buf, bool full_length) {
  size_t n = std::min<size_t>(s.size(), STR_MAX);
  memset(buf, 0, STR_MAX + 1);
  buf[0] = full_length ? STR_MAX : (uint8_t) n;
  memcpy(buf + 1, s.data(), n);
}

void RainbirdZigbee::setup() {
  int total = 0;
  this->self_test_failed_ = codec::self_test(total);
  this->self_test_total_ = total;
  if (this->self_test_failed_ == 0)
    ESP_LOGI(TAG, "SELFTEST OK %d/%d", total, total);
  else
    ESP_LOGE(TAG, "SELFTEST FAILED %d/%d", this->self_test_failed_, total);

  this->pref_ = global_preferences->make_preference<Settings>(0x52425A42);  // "RBZB"
  Settings saved;
  if (this->pref_.load(&saved) && saved.manual_duration >= 1 && saved.manual_duration <= 120 &&
      saved.test_duration >= 1 && saved.test_duration <= 10)
    this->settings_ = saved;

  // No ESPHome entity is exposed in Zigbee: create endpoint 1 (basic + identify) and our cluster
  this->zb_->create_default_cluster(EP, 0x0007 /* combined interface */);
  this->zb_->add_cluster(EP, CLUSTER, EZB_ZCL_CLUSTER_SERVER);

  using codec::MAX_TEXT;
  const uint16_t read_bool[] = {A_LINK, A_CONFIG_LOADED, A_IRRIGATING, A_RAIN_SENSOR};
  for (uint16_t id : read_bool)
    this->add_attr_(id, EZB_ZCL_ATTR_TYPE_BOOL, false);
  const uint16_t read_str[] = {A_MODEL, A_CONTROLLER_TIME, A_CONTROLLER_DATE, A_ACTIVE_ZONES, A_QUEUE,
                               A_ESPHOME_VERSION};
  for (uint16_t id : read_str)
    this->add_attr_(id, EZB_ZCL_ATTR_TYPE_STRING, false);
  this->add_attr_(A_ACTIVE_ZONE, EZB_ZCL_ATTR_TYPE_UINT8, false);
  this->add_attr_(A_RAIN_DELAY, EZB_ZCL_ATTR_TYPE_UINT16, false);
  this->add_attr_(A_IRRIGATION_STATE, EZB_ZCL_ATTR_TYPE_UINT8, false);
  this->add_attr_(A_REMAINING_TIME, EZB_ZCL_ATTR_TYPE_UINT32, false);
  this->add_attr_(A_UPTIME, EZB_ZCL_ATTR_TYPE_UINT32, false);
  this->add_attr_(A_ZONE_MASK, EZB_ZCL_ATTR_TYPE_UINT32, false);
  for (int p = 0; p < 4; p++)
    for (int k = 0; k < 3; k++)
      this->add_attr_(A_PROGRAM_BASE + 4 * p + k, EZB_ZCL_ATTR_TYPE_STRING, false);
  const uint16_t write_bool[] = {A_COMMANDS_ALLOWED, A_QUEUE_MODE, A_RAIN_SENSOR_ENABLED, A_LISTEN_ONLY};
  for (uint16_t id : write_bool)
    this->add_attr_(id, EZB_ZCL_ATTR_TYPE_BOOL, true);
  const uint16_t write_u8[] = {A_MANUAL_DURATION, A_TEST_DURATION, A_RAIN_DELAY_SETTING};
  for (uint16_t id : write_u8)
    this->add_attr_(id, EZB_ZCL_ATTR_TYPE_UINT8, true);
  const uint16_t write_str[] = {A_COMMAND, A_WRITE_HEX1, A_WRITE_HEX2, A_WRITE_HEADER};
  for (uint16_t id : write_str)
    this->add_attr_(id, EZB_ZCL_ATTR_TYPE_STRING, true);

  // Initial values
  for (int p = 0; p < 4; p++)
    this->publish_str(A_PROGRAM_BASE + 4 * p, "?");
  this->publish_u8(A_MANUAL_DURATION, this->settings_.manual_duration);
  this->publish_u8(A_TEST_DURATION, this->settings_.test_duration);
  this->publish_bool(A_QUEUE_MODE, this->settings_.queue_mode);
  this->publish_bool(A_LISTEN_ONLY, false);
  char version[STR_MAX + 1];
  time_t built = App.get_build_time();
  char date[24];
  strftime(date, sizeof(date), "%Y-%m-%d %H:%M", localtime(&built));
  snprintf(version, sizeof(version), "%s (built %s)", ESPHOME_VERSION, date);
  this->publish_str(A_ESPHOME_VERSION, version);

  // After a (re)join, send everything again
  this->zb_->add_on_join_callback([this](bool) { this->mark_all_dirty_(); });
}

void RainbirdZigbee::add_attr_(uint16_t id, uint8_t type, bool writable) {
  ezb_af_device_desc_t dev = (*this->zb_).*get(DevDesc());
  ezb_af_ep_desc_t ep = ezb_af_device_get_endpoint_desc(dev, EP);
  ezb_zcl_cluster_desc_t cl = ep ? ezb_af_endpoint_get_cluster_desc(ep, CLUSTER, EZB_ZCL_CLUSTER_SERVER) : nullptr;
  if (cl == nullptr) {
    ESP_LOGE(TAG, "Cluster 0x%04X missing", CLUSTER);
    this->mark_failed();
    return;
  }
  uint8_t access = writable ? EZB_ZCL_ATTR_ACCESS_READ_WRITE | EZB_ZCL_ATTR_ACCESS_REPORTING
                            : EZB_ZCL_ATTR_ACCESS_READ | EZB_ZCL_ATTR_ACCESS_REPORTING;
  uint8_t buf[STR_MAX + 1] = {0};
  if (type == EZB_ZCL_ATTR_TYPE_STRING)
    zcl_string("", buf, true);  // the library sizes the storage from this length byte
  ezb_err_t err = ezb_zcl_custom_cluster_desc_add_attr(cl, id, type, access, buf);
  if (err != EZB_ERR_NONE)
    ESP_LOGE(TAG, "Attribute 0x%04X not added (%d)", id, (int) err);
  Attr a;
  a.type = type;
  a.dirty = type != EZB_ZCL_ATTR_TYPE_STRING || !writable;  // write-only strings are never reported
  this->attrs_[id] = a;
  if (writable) {
    auto *h = new zigbee::ZigbeeAttribute(this->zb_, EP, CLUSTER, EZB_ZCL_CLUSTER_SERVER, id, type, 1,
                                          type == EZB_ZCL_ATTR_TYPE_STRING ? STR_MAX : 0);
    h->add_on_value_callback([this, id](ezb_zcl_attribute_t attribute) { this->on_write_(id, attribute); });
    ((*this->zb_).*get(AttrMap()))[{EP, CLUSTER, EZB_ZCL_CLUSTER_SERVER, id}] = h;
    this->handlers_.push_back(h);
  }
}

void RainbirdZigbee::mark_all_dirty_() {
  for (auto &kv : this->attrs_)
    if (kv.second.known)
      kv.second.dirty = true;
}

void RainbirdZigbee::publish_num_(uint16_t id, uint32_t v) {
  auto it = this->attrs_.find(id);
  if (it == this->attrs_.end())
    return;
  if (it->second.num != v || !it->second.known) {
    it->second.num = v;
    it->second.known = true;
    it->second.dirty = true;
  }
  if (id == A_LINK)
    this->link_ = v != 0;
}

void RainbirdZigbee::publish_str(uint16_t id, const std::string &v) {
  auto it = this->attrs_.find(id);
  if (it == this->attrs_.end())
    return;
  std::string s = v.substr(0, STR_MAX);
  if (it->second.text != s || !it->second.known) {
    it->second.text = s;
    it->second.known = true;
    it->second.dirty = true;
  }
}

// Sets the attribute value in the stack and reports it to the coordinator (caller holds no lock)
void RainbirdZigbee::send_(uint16_t id, Attr &a) {
  if (!esp_zigbee_lock_acquire(10 / portTICK_PERIOD_MS))
    return;
  uint8_t buf[STR_MAX + 1];
  uint8_t u8 = a.num;
  uint16_t u16 = a.num;
  uint32_t u32 = a.num;
  void *value = &u32;
  if (a.type == EZB_ZCL_ATTR_TYPE_STRING) {
    zcl_string(a.text, buf, false);
    value = buf;
  } else if (a.type == EZB_ZCL_ATTR_TYPE_BOOL || a.type == EZB_ZCL_ATTR_TYPE_UINT8) {
    value = &u8;
  } else if (a.type == EZB_ZCL_ATTR_TYPE_UINT16) {
    value = &u16;
  }
  ezb_zcl_status_t st = ezb_zcl_set_attr_value(EP, CLUSTER, EZB_ZCL_CLUSTER_SERVER, id, EZB_ZCL_STD_MANUF_CODE, value,
                                               false);
  ezb_zcl_report_attr_cmd_t cmd = {};
  cmd.cmd_ctrl.fc.direction = EZB_ZCL_CMD_DIRECTION_TO_CLI;
  cmd.cmd_ctrl.fc.dis_default_rsp = 1;
  cmd.cmd_ctrl.dst_addr.addr_mode = EZB_ADDR_MODE_SHORT;
  cmd.cmd_ctrl.dst_addr.u.short_addr = 0x0000;
  cmd.cmd_ctrl.dst_ep = 1;
  cmd.cmd_ctrl.src_ep = EP;
  cmd.cmd_ctrl.cluster_id = CLUSTER;
  cmd.payload.attr_id = id;
  ezb_err_t r = ezb_zcl_report_attr_cmd_req(&cmd);
  esp_zigbee_lock_release();
  if (st != EZB_ZCL_STATUS_SUCCESS || r != EZB_ERR_NONE) {
    ESP_LOGW(TAG, "Attribute 0x%04X: set %d, report %d", id, (int) st, (int) r);  // stays dirty: sent again
  } else {
    a.dirty = false;
    ESP_LOGV(TAG, "Attribute 0x%04X reported", id);
  }
}

void RainbirdZigbee::loop() {
  const uint32_t now = millis();
  if (now - this->last_poll_ >= POLL_INTERVAL_MS) {
    this->last_poll_ = now;
    this->poll_component_();
  }
  if (now - this->last_led_ >= 100) {
    this->last_led_ = now;
    this->update_led_();
  }
  if (!this->zb_->is_started() || !this->zb_->is_joined() || now - this->last_send_ < SEND_INTERVAL_MS)
    return;
  if (now - this->last_refresh_ >= REFRESH_INTERVAL_MS) {
    this->last_refresh_ = now;
    this->mark_all_dirty_();
  }
  // round robin from the last attribute sent, so a failing attribute does not block the others
  auto start = this->attrs_.upper_bound(this->last_sent_id_);
  for (size_t n = 0; n < this->attrs_.size(); n++, start++) {
    if (start == this->attrs_.end())
      start = this->attrs_.begin();
    auto &kv = *start;
    if (kv.second.dirty && kv.second.known) {
      this->last_sent_id_ = kv.first;
      this->last_send_ = now;
      this->send_(kv.first, kv.second);
      return;
    }
  }
}

void RainbirdZigbee::poll_component_() {
  static uint32_t last_ms = 0;
  static uint64_t uptime_ms = 0;
  const uint32_t now = millis();
  uptime_ms += now - last_ms;  // survives the 49-day wrap of millis()
  last_ms = now;
  if (uptime_ms / 60000 != this->attrs_[A_UPTIME].num / 60)  // like the uptime sensor: once a minute
    this->publish_u32(A_UPTIME, (uint32_t) (uptime_ms / 1000));
  if (this->rb_ == nullptr)
    return;
  const bool loaded = this->rb_->config_loaded();
  this->publish_bool(A_CONFIG_LOADED, loaded);
  this->publish_bool(A_IRRIGATING, this->rb_->irrigating());
  this->publish_u32(A_REMAINING_TIME, (uint32_t) std::max(0, this->rb_->remaining_seconds()));
  this->publish_str(A_QUEUE, codec::cut_list(this->rb_->queue_text(), STR_MAX));
  uint32_t mask = 0;
  for (int z = 1; z <= 32; z++)
    if (this->rb_->zone_active(z))
      mask |= 1u << (z - 1);
  this->publish_u32(A_ZONE_MASK, mask);
  this->publish_bool(A_COMMANDS_ALLOWED, this->rb_->commands_allowed());
  if (loaded) {
    this->publish_bool(A_RAIN_SENSOR_ENABLED, this->rb_->rain_sensor_enabled());
    this->publish_u8(A_RAIN_DELAY_SETTING, this->rb_->rain_delay_days());
  }
  for (int p = 0; p < 4; p++) {
    std::string data = this->rb_->program_data(p);
    this->publish_str(A_PROGRAM_BASE + 4 * p, codec::program_header(data));
    this->publish_str(A_PROGRAM_BASE + 4 * p + 1, codec::program_hex(data, 1));
    this->publish_str(A_PROGRAM_BASE + 4 * p + 2, codec::program_hex(data, 12));
  }
}

void RainbirdZigbee::on_write_(uint16_t id, const ezb_zcl_attribute_t &attribute) {
  this->flash_until_ = millis() + 150;
  const uint8_t *v = (const uint8_t *) attribute.data.value;
  auto force = [this](uint16_t aid) {
    auto it = this->attrs_.find(aid);
    if (it != this->attrs_.end())
      it->second.dirty = true;  // report the real value even if unchanged (Zigbee2MQTT set it optimistically)
  };
  std::string text;
  if (attribute.data.type == EZB_ZCL_ATTR_TYPE_STRING)
    text.assign((const char *) v + 1, std::min<uint8_t>(v[0], STR_MAX));
  switch (id) {
    case A_COMMANDS_ALLOWED:
      this->rb_->set_commands_allowed(v[0] != 0);
      ESP_LOGI(TAG, "Commands %s", v[0] ? "allowed" : "locked");
      this->publish_bool(id, this->rb_->commands_allowed());
      force(id);
      break;
    case A_QUEUE_MODE:
      this->settings_.queue_mode = v[0] != 0;
      this->save_settings_();
      this->publish_bool(id, this->settings_.queue_mode);
      force(id);
      break;
    case A_RAIN_SENSOR_ENABLED:
      if (this->rb_->set_rain_sensor_enabled(v[0] != 0))
        this->publish_bool(id, this->rb_->rain_sensor_enabled());
      force(id);
      break;
    case A_LISTEN_ONLY:
      this->listen_only_ = v[0] != 0;
      this->rb_->set_listen_only(this->listen_only_);
      this->publish_bool(id, this->listen_only_);
      force(id);
      break;
    case A_MANUAL_DURATION:
      this->settings_.manual_duration = std::max<uint8_t>(1, std::min<uint8_t>(120, v[0]));
      this->save_settings_();
      this->publish_u8(id, this->settings_.manual_duration);
      force(id);
      break;
    case A_TEST_DURATION:
      this->settings_.test_duration = std::max<uint8_t>(1, std::min<uint8_t>(10, v[0]));
      this->save_settings_();
      this->publish_u8(id, this->settings_.test_duration);
      force(id);
      break;
    case A_RAIN_DELAY_SETTING:
      if (this->rb_->set_rain_delay(std::min<uint8_t>(14, v[0])))
        this->publish_u8(id, this->rb_->rain_delay_days());
      force(id);
      break;
    case A_COMMAND:
      this->run_command_(text);
      break;
    case A_WRITE_HEX1:
    case A_WRITE_HEX2: {
      int k = id - A_WRITE_HEX1;
      this->write_got_[k] = codec::split_tagged(text, this->write_tag_[k], this->write_hex_[k]);
      this->write_ms_[k] = millis();
      break;
    }
    case A_WRITE_HEADER:
      this->write_program_(text);
      break;
    default:
      break;
  }
}

void RainbirdZigbee::run_command_(const std::string &text) {
  codec::Command c = codec::parse_command(text);
  ESP_LOGI(TAG, "Command « %s »", text.c_str());
  auto *rb = this->rb_;
  switch (c.kind) {
    case codec::CommandKind::ZONE_ON:
      if (this->settings_.queue_mode && rb->irrigating())
        rb->stack_zone(c.arg, this->settings_.manual_duration);
      else
        rb->run_zone(c.arg, this->settings_.manual_duration);
      break;
    case codec::CommandKind::ZONE_OFF:
      if (!rb->zone_active(c.arg))
        break;
      if (this->settings_.queue_mode)
        rb->advance_zone();
      else
        rb->stop_irrigation();
      break;
    case codec::CommandKind::STOP:
      rb->stop_irrigation();
      break;
    case codec::CommandKind::NEXT:
      rb->advance_zone();
      break;
    case codec::CommandKind::TEST:
      rb->test_all_zones(this->settings_.test_duration);
      break;
    case codec::CommandKind::PROGRAM:
      rb->run_program(c.arg);
      break;
    case codec::CommandKind::TIME:
      rb->set_clock(c.hour, c.minute, c.second, c.day, c.month, c.year);
      break;
    case codec::CommandKind::RELOAD:
      rb->request_config();
      break;
    case codec::CommandKind::RESTART:
      this->set_timeout(500, []() { App.safe_reboot(); });
      break;
    default:
      ESP_LOGW(TAG, "Unknown command « %s »", text.c_str());
      break;
  }
}

void RainbirdZigbee::write_program_(const std::string &header) {
  const bool fresh =
      codec::parts_fresh(millis(), this->write_got_[0], this->write_ms_[0], this->write_got_[1], this->write_ms_[1]);
  codec::WriteHeader h;
  uint32_t dur[codec::MAX_ZONES] = {0};
  if (!codec::parse_write_header(header, h)) {
    ESP_LOGW(TAG, "Program write refused: malformed « %s »", header.c_str());
    return;
  }
  if (!fresh || !codec::parts_match(h.tag, this->write_tag_[0], this->write_tag_[1])) {
    // parts of another write may still be completed by their own header: keep them
    ESP_LOGW(TAG, "Program write refused: durations of this write (tag %c) missing or older than 30 s", h.tag);
    return;
  }
  this->write_got_[0] = this->write_got_[1] = false;
  if (!codec::hex_durations(this->write_hex_[0], 1, dur) || !codec::hex_durations(this->write_hex_[1], 12, dur)) {
    ESP_LOGW(TAG, "Program write refused: malformed durations");
    return;
  }
  ESP_LOGI(TAG, "Program %c write", 'A' + h.program);
  this->rb_->write_program(h.program, h.frequency, h.interval, h.remaining, h.days, h.starts,
                           codec::durations_text(dur), h.adjustment);
}

void RainbirdZigbee::save_settings_() { this->pref_.save(&this->settings_); }

// LED, by priority: start-up (first 3 s) red, green, blue; command received: blue flash; not in a Zigbee network:
// orange, fast blinking; no reply from the controller: red, slow blinking; listen only: purple; link OK: green.
void RainbirdZigbee::update_led_() {
  if (this->led_ == nullptr)
    return;
  static uint32_t last_rgb = 0xFFFFFFFF;
  const uint32_t now = millis();
  uint32_t rgb;
  if (now < 3000)
    rgb = now < 1000 ? 0xFF0000 : now < 2000 ? 0x00FF00 : 0x0000FF;
  else if ((int32_t) (this->flash_until_ - now) > 0)
    rgb = 0x0000FF;
  else if (!this->zb_->is_joined())
    rgb = (now % 250 < 125) ? 0xFF6000 : 0;
  else if (!this->link_)
    rgb = (now % 2000 < 1000) ? 0xFF0000 : 0;
  else if (this->listen_only_)
    rgb = 0x8000FF;
  else
    rgb = 0x00FF00;
  if (rgb == last_rgb)
    return;
  last_rgb = rgb;
  auto call = rgb == 0 ? this->led_->turn_off() : this->led_->turn_on();
  if (rgb != 0) {
    call.set_rgb(((rgb >> 16) & 0xFF) / 255.0f, ((rgb >> 8) & 0xFF) / 255.0f, (rgb & 0xFF) / 255.0f);
    call.set_brightness(0.25f);
  }
  call.set_transition_length(0);
  call.perform();
}

void RainbirdZigbee::dump_config() {
  ESP_LOGCONFIG(TAG, "Rain Bird Zigbee: cluster 0x%04X on endpoint %u, %u attributes", CLUSTER, EP,
                (unsigned) this->attrs_.size());
  if (this->self_test_failed_ == 0)
    ESP_LOGCONFIG(TAG, "  SELFTEST OK %d/%d", this->self_test_total_, this->self_test_total_);
  else
    ESP_LOGE(TAG, "  SELFTEST FAILED %d/%d", this->self_test_failed_, this->self_test_total_);
}

}  // namespace esphome::rainbird_zigbee
