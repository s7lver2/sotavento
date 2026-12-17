#include "case_io.h"

#include <cmath>
#include <fstream>
#include <sstream>
#include <stdexcept>

namespace lbm {
namespace {

[[noreturn]] void fail(const std::string& path, int line, const std::string& msg) {
  throw std::runtime_error(path + ":" + std::to_string(line) + ": " + msg);
}

double parseNumber(const std::string& path, int line, const std::string& key, const std::string& v) {
  size_t pos = 0;
  double d = 0.0;
  try {
    d = std::stod(v, &pos);
  } catch (const std::exception&) {
    fail(path, line, "valor no numérico en " + key + ": " + v);
  }
  if (pos != v.size() || !std::isfinite(d)) fail(path, line, "valor no numérico en " + key + ": " + v);
  return d;
}

int parseInt(const std::string& path, int line, const std::string& key, const std::string& v) {
  const double d = parseNumber(path, line, key, v);
  if (d != std::floor(d) || std::fabs(d) > 2.0e9) fail(path, line, "valor no entero en " + key + ": " + v);
  return (int)d;
}

unsigned parseDim(const std::string& path, int line, const std::string& key, const std::string& v) {
  const int n = parseInt(path, line, key, v);
  if (n < 1 || n > (1 << 28)) fail(path, line, key + " fuera de rango: " + v);
  return (unsigned)n;
}

}  // namespace

Case readCase(const std::string& path) {
  std::ifstream in(path);
  if (!in) throw std::runtime_error("no se puede abrir el caso: " + path);

  Case c;
  bool hasNx = false, hasNy = false, hasNz = false, hasMode = false, hasSteps = false;
  std::string line;
  int lineNo = 0;
  while (std::getline(in, line)) {
    lineNo++;
    const size_t hash = line.find('#');
    if (hash != std::string::npos) line.erase(hash);
    std::istringstream ss(line);
    std::string key, value;
    if (!(ss >> key)) continue;
    if (key == "end") break;
    if (!(ss >> value)) fail(path, lineNo, "falta el valor de " + key);

    if (key == "nx") {
      c.p.nx = parseDim(path, lineNo, key, value);
      hasNx = true;
    } else if (key == "ny") {
      c.p.ny = parseDim(path, lineNo, key, value);
      hasNy = true;
    } else if (key == "nz") {
      c.p.nz = parseDim(path, lineNo, key, value);
      hasNz = true;
    } else if (key == "mode") {
      if (value == "0" || value == "periodic") c.p.mode = 0;
      else if (value == "1" || value == "tunnel") c.p.mode = 1;
      else if (value == "2" || value == "cavity") c.p.mode = 2;
      else fail(path, lineNo, "mode desconocido: " + value);
      hasMode = true;
    } else if (key == "tau") {
      c.p.tau = (float)parseNumber(path, lineNo, key, value);
      if (!(c.p.tau > 0.5f)) fail(path, lineNo, "tau debe ser mayor que 0,5");
    } else if (key == "u_in") {
      c.p.uIn = (float)parseNumber(path, lineNo, key, value);
    } else if (key == "sponge_cells") {
      c.p.spongeCells = (float)parseNumber(path, lineNo, key, value);
      if (c.p.spongeCells < 0.0f) fail(path, lineNo, "sponge_cells no puede ser negativo");
    } else if (key == "sponge_sigma") {
      c.p.spongeSigma = (float)parseNumber(path, lineNo, key, value);
      if (c.p.spongeSigma < 0.0f || c.p.spongeSigma > 1.0f) fail(path, lineNo, "sponge_sigma debe estar entre 0 y 1");
    } else if (key == "wall_mode") {
      if (value == "0" || value == "bounce") c.p.wallMode = 0;
      else if (value == "1" || value == "interpolated") c.p.wallMode = 1;
      else fail(path, lineNo, "wall_mode desconocido: " + value);
    } else if (key == "smagorinsky_cs") {
      c.p.cs = (float)parseNumber(path, lineNo, key, value);
      if (c.p.cs < 0.0f || c.p.cs > 1.0f) fail(path, lineNo, "smagorinsky_cs debe estar entre 0 y 1");
    } else if (key == "tau_max") {
      c.p.tauMax = (float)parseNumber(path, lineNo, key, value);
      if (!(c.p.tauMax > 0.5f)) fail(path, lineNo, "tau_max debe ser mayor que 0,5");
    } else if (key == "storage") {
      if (value == "0" || value == "float" || value == "float32") c.p.storage = 0;
      else if (value == "1" || value == "half" || value == "float16") c.p.storage = 1;
      else fail(path, lineNo, "storage desconocido: " + value);
    } else if (key == "steps") {
      c.steps = parseInt(path, lineNo, key, value);
      if (c.steps < 1) fail(path, lineNo, "steps debe ser mayor que 0");
      hasSteps = true;
    } else if (key == "snapshot_every") {
      c.snapshotEvery = parseInt(path, lineNo, key, value);
      if (c.snapshotEvery < 0) fail(path, lineNo, "snapshot_every no puede ser negativo");
    } else if (key == "live_downsample") {
      c.liveDownsample = parseInt(path, lineNo, key, value);
      if (c.liveDownsample < 1) fail(path, lineNo, "live_downsample debe ser mayor que 0");
    } else if (key == "material") {
      c.material = value;
    } else if (key == "sdf") {
      c.sdf = value;
    } else if (key == "init") {
      c.init = value;
    } else {
      fail(path, lineNo, "clave desconocida: " + key);
    }
  }

  if (!hasNx || !hasNy || !hasNz) throw std::runtime_error(path + ": faltan nx, ny o nz");
  if (!hasMode) throw std::runtime_error(path + ": falta mode");
  if (!hasSteps) throw std::runtime_error(path + ": falta steps");
  return c;
}

}  // namespace lbm
