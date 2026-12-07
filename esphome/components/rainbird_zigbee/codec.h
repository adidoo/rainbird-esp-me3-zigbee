// Text formats exchanged with the Zigbee2MQTT converter (z2m/rainbird_me3.mjs). Pure functions, no ESPHome
// dependency; checked at boot by self_test() with the same vectors as z2m/test/codec.test.mjs.
#pragma once

#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <algorithm>
#include <string>

namespace esphome::rainbird_zigbee::codec {

static const int MAX_ZONES = 22;
static const size_t MAX_TEXT = 64;  // no fragmentation: a longer string attribute is cut or refused

// "s=30,735;f=0;d=1010101;i=3;r=1;p=115;z=3:1560,4:1560" → "s=30,735;f=0;d=1010101;i=3;r=1;p=115"
inline std::string program_header(const std::string &data) {
  size_t z = data.find(";z=");
  return z == std::string::npos ? data : data.substr(0, z);
}

// Durations of zones first … first+10 taken from the "z=" list of program data → 11 × 4 hex digits
inline std::string program_hex(const std::string &data, int first) {
  uint32_t dur[MAX_ZONES] = {0};
  size_t z = data.find(";z=");
  if (z != std::string::npos) {
    const char *p = data.c_str() + z + 3;
    while (*p) {
      char *end;
      long zone = strtol(p, &end, 10);
      if (end == p || *end != ':')
        break;
      p = end + 1;
      unsigned long s = strtoul(p, &end, 10);
      if (end == p)
        break;
      if (zone >= 1 && zone <= MAX_ZONES)
        dur[zone - 1] = s > 0xFFFF ? 0xFFFF : (uint32_t) s;
      p = *end == ',' ? end + 1 : end;
    }
  }
  std::string out;
  char buf[8];
  for (int zone = first; zone < first + 11; zone++) {
    snprintf(buf, sizeof(buf), "%04x", (unsigned) (zone <= MAX_ZONES ? dur[zone - 1] : 0));
    out += buf;
  }
  return out;
}

// 11 × 4 hex digits for zones first … first+10 → dur[]; false if the string is not 44 hex digits
inline bool hex_durations(const std::string &hex, int first, uint32_t dur[MAX_ZONES]) {
  if (hex.size() != 44)
    return false;
  for (int i = 0; i < 11; i++) {
    uint32_t v = 0;
    for (int k = 0; k < 4; k++) {
      char c = hex[i * 4 + k];
      int d = c >= '0' && c <= '9' ? c - '0' : c >= 'a' && c <= 'f' ? c - 'a' + 10 : c >= 'A' && c <= 'F' ? c - 'A' + 10 : -1;
      if (d < 0)
        return false;
      v = v * 16 + d;
    }
    if (first + i <= MAX_ZONES)
      dur[first + i - 1] = v;
  }
  return true;
}

// dur[] → "3:1560,12:60" (non-zero durations), the format of RainbirdME3::write_program
inline std::string durations_text(const uint32_t dur[MAX_ZONES]) {
  std::string out;
  char buf[16];
  for (int z = 0; z < MAX_ZONES; z++)
    if (dur[z]) {
      snprintf(buf, sizeof(buf), "%s%d:%u", out.empty() ? "" : ",", z + 1, (unsigned) dur[z]);
      out += buf;
    }
  return out;
}

// Cut a ";"-separated list to at most `max` characters, only between entries (never in the middle of one)
inline std::string cut_list(const std::string &text, size_t max) {
  if (text.size() <= max)
    return text;
  size_t cut = text.rfind(';', max);
  return cut == std::string::npos ? std::string() : text.substr(0, cut);
}

// Duration part of a program write: tag character + 44 hex digits; false if malformed
inline bool split_tagged(const std::string &text, char &tag, std::string &hex) {
  if (text.size() != 45)
    return false;
  tag = text[0];
  hex = text.substr(1);
  return true;
}

struct WriteHeader {
  int program, frequency, interval, remaining, adjustment;
  char tag;            // ties the header to its two duration parts
  std::string days;    // 7 characters 0/1, Sunday first
  std::string starts;  // "06:00,18:30"
};

// "p=0;f=0;i=3;r=1;a=100;d=55;s=360,1110;t=k" → WriteHeader; false if a field is missing or malformed
inline bool parse_write_header(const std::string &text, WriteHeader &h) {
  int found = 0;
  h = WriteHeader{};
  size_t pos = 0;
  while (pos <= text.size()) {
    size_t end = text.find(';', pos);
    if (end == std::string::npos)
      end = text.size();
    std::string part = text.substr(pos, end - pos);
    pos = end + 1;
    if (part.size() < 2 || part[1] != '=')
      return false;
    std::string v = part.substr(2);
    char *e;
    switch (part[0]) {
      case 'p': h.program = strtol(v.c_str(), &e, 10); if (v.empty() || *e) return false; found |= 1; break;
      case 'f': h.frequency = strtol(v.c_str(), &e, 10); if (v.empty() || *e) return false; found |= 2; break;
      case 'i': h.interval = strtol(v.c_str(), &e, 10); if (v.empty() || *e) return false; found |= 4; break;
      case 'r': h.remaining = strtol(v.c_str(), &e, 10); if (v.empty() || *e) return false; found |= 8; break;
      case 'a': h.adjustment = strtol(v.c_str(), &e, 10); if (v.empty() || *e) return false; found |= 16; break;
      case 'd': {
        long mask = strtol(v.c_str(), &e, 16);
        if (v.empty() || *e || mask < 0 || mask > 0x7F)
          return false;
        h.days.clear();
        for (int d = 0; d < 7; d++)
          h.days += (mask >> d) & 1 ? '1' : '0';
        found |= 32;
        break;
      }
      case 's': {
        h.starts.clear();
        const char *p = v.c_str();
        char buf[8];
        while (*p) {
          long m = strtol(p, &e, 10);
          if (e == p || m < 0 || m >= 1440)
            return false;
          snprintf(buf, sizeof(buf), "%s%02ld:%02ld", h.starts.empty() ? "" : ",", m / 60, m % 60);
          h.starts += buf;
          p = *e == ',' ? e + 1 : e;
          if (*e && *e != ',')
            return false;
        }
        found |= 64;
        break;
      }
      case 't':
        if (v.size() != 1)
          return false;
        h.tag = v[0];
        found |= 128;
        break;
      default:
        return false;
    }
  }
  return found == 255;
}

enum class CommandKind { INVALID, ZONE_ON, ZONE_OFF, STOP, NEXT, TEST, PROGRAM, TIME, RELOAD, RESTART };

struct Command {
  CommandKind kind{CommandKind::INVALID};
  int arg{0};  // zone or program
  int year{0}, month{0}, day{0}, hour{0}, minute{0}, second{0};
};

// "zone 3 on", "zone 3 off", "stop", "next", "test", "program 1", "time 2026-12-07 18:30:00", "reload", "restart"
inline Command parse_command(const std::string &text) {
  Command c;
  int a, n = 0;
  char word[4];
  if (text == "stop") c.kind = CommandKind::STOP;
  else if (text == "next") c.kind = CommandKind::NEXT;
  else if (text == "test") c.kind = CommandKind::TEST;
  else if (text == "reload") c.kind = CommandKind::RELOAD;
  else if (text == "restart") c.kind = CommandKind::RESTART;
  else if (sscanf(text.c_str(), "zone %d %3s%n", &a, word, &n) == 2 && (size_t) n == text.size() && a >= 1 &&
           a <= MAX_ZONES && (!strcmp(word, "on") || !strcmp(word, "off"))) {
    c.kind = strcmp(word, "on") == 0 ? CommandKind::ZONE_ON : CommandKind::ZONE_OFF;
    c.arg = a;
  } else if (sscanf(text.c_str(), "program %d%n", &a, &n) == 1 && (size_t) n == text.size() && a >= 0 && a <= 3) {
    c.kind = CommandKind::PROGRAM;
    c.arg = a;
  } else if (sscanf(text.c_str(), "time %d-%d-%d %d:%d:%d%n", &c.year, &c.month, &c.day, &c.hour, &c.minute,
                    &c.second, &n) == 6 && (size_t) n == text.size() && c.year >= 2000 && c.year <= 2099 &&
             c.month >= 1 && c.month <= 12 && c.day >= 1 && c.day <= 31 && c.hour <= 23 && c.minute <= 59 &&
             c.second <= 59 && c.hour >= 0 && c.minute >= 0 && c.second >= 0) {
    c.kind = CommandKind::TIME;
  }
  return c;
}

// A program write is accepted only if both duration parts arrived during the last 30 s
inline bool parts_fresh(uint32_t now_ms, bool got1, uint32_t t1_ms, bool got2, uint32_t t2_ms) {
  return got1 && got2 && now_ms - t1_ms <= 30000 && now_ms - t2_ms <= 30000;
}

// … and only if both carry the tag of the header (parts of another write are never mixed in)
inline bool parts_match(char header_tag, char tag1, char tag2) { return tag1 == header_tag && tag2 == header_tag; }

// Self-test, returns the number of failed checks; `total` receives the number of checks
inline int self_test(int &total) {
  int failed = 0;
  total = 0;
  auto check = [&](bool ok) {
    total++;
    if (!ok)
      failed++;
  };
  const std::string data = "s=30,735;f=0;d=1010101;i=3;r=1;p=115;z=3:1560,4:1560,11:21600,12:60,22:21600";
  check(program_header(data) == "s=30,735;f=0;d=1010101;i=3;r=1;p=115");
  check(program_header("?") == "?");
  std::string h1 = program_hex(data, 1), h2 = program_hex(data, 12);
  check(h1 == "00000000061806180000000000000000000000005460");
  check(h2.size() == 44 && h2.substr(0, 4) == "003c" && h2.substr(40, 4) == "5460");
  check(program_hex("s=;f=2;d=1111111;i=3;r=0;p=100;z=", 1) == std::string(44, '0'));
  uint32_t dur[MAX_ZONES] = {0};
  check(hex_durations(h1, 1, dur) && hex_durations(h2, 12, dur));
  check(durations_text(dur) == "3:1560,4:1560,11:21600,12:60,22:21600");
  check(!hex_durations("0618", 1, dur));
  check(!hex_durations(std::string(43, '0') + "g", 1, dur));
  WriteHeader w;
  check(parse_write_header("p=0;f=0;i=3;r=1;a=100;d=55;s=360,1110;t=k", w) && w.tag == 'k' && w.program == 0 && w.frequency == 0 &&
        w.interval == 3 && w.remaining == 1 && w.adjustment == 100 && w.days == "1010101" &&
        w.starts == "06:00,18:30");
  check(parse_write_header("p=3;f=4;i=30;r=30;a=200;d=7f;s=1439,1438,1437,1436,1435,1434;t=z", w) &&
        w.days == "1111111" && w.starts == "23:59,23:58,23:57,23:56,23:55,23:54");
  check(parse_write_header("p=1;f=0;i=1;r=0;a=100;d=00;s=;t=0", w) && w.starts.empty() && w.days == "0000000");
  check(!parse_write_header("p=0;f=0;i=3;r=1;a=100;d=55;t=k", w));       // missing s
  check(!parse_write_header("p=0;f=0;i=3;r=1;a=100;d=55;s=360", w));     // missing tag
  check(!parse_write_header("p=0;f=0;i=3;r=1;a=100;d=55;s=360;t=kk", w));
  check(!parse_write_header("p=0;f=0;i=3;r=1;a=100;d=55;s=1440", w));  // start out of range
  check(!parse_write_header("p=x;f=0;i=3;r=1;a=100;d=55;s=", w));
  Command c = parse_command("zone 3 on");
  check(c.kind == CommandKind::ZONE_ON && c.arg == 3);
  check(parse_command("zone 13 off").kind == CommandKind::ZONE_OFF);
  check(parse_command("zone 23 on").kind == CommandKind::INVALID);
  check(parse_command("zone 3 onx").kind == CommandKind::INVALID);
  c = parse_command("program 1");
  check(c.kind == CommandKind::PROGRAM && c.arg == 1);
  check(parse_command("program 4").kind == CommandKind::INVALID);
  c = parse_command("time 2026-12-07 18:30:05");
  check(c.kind == CommandKind::TIME && c.year == 2026 && c.month == 12 && c.day == 7 && c.hour == 18 &&
        c.minute == 30 && c.second == 5);
  check(parse_command("time 2026-13-07 18:30:05").kind == CommandKind::INVALID);
  check(parse_command("stop").kind == CommandKind::STOP && parse_command("next").kind == CommandKind::NEXT &&
        parse_command("test").kind == CommandKind::TEST && parse_command("reload").kind == CommandKind::RELOAD &&
        parse_command("restart").kind == CommandKind::RESTART);
  check(parse_command("").kind == CommandKind::INVALID && parse_command("stopp").kind == CommandKind::INVALID);
  check(parts_fresh(40000, true, 20000, true, 39000));
  check(!parts_fresh(60001, true, 30000, true, 59000));
  check(!parts_fresh(40000, false, 0, true, 39000));
  char t1 = 0;
  std::string hx;
  check(split_tagged("k" + h1, t1, hx) && t1 == 'k' && hx == h1 && !split_tagged(h1, t1, hx));
  check(parts_match('k', 'k', 'k') && !parts_match('k', 'k', 'j') && !parts_match('k', 'j', 'k'));
  const std::string q = "13:120;1:120;2:120;3:120;4:120;5:120;6:120;7:120;8:120;9:120;10:120;11:120;12:120";
  check(cut_list(q, 64) == "13:120;1:120;2:120;3:120;4:120;5:120;6:120;7:120;8:120;9:120" && cut_list("1:60", 64) == "1:60");
  return failed;
}

}  // namespace esphome::rainbird_zigbee::codec
