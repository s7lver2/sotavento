// lbm_cuda: motor LBM en CUDA.
// Uso: lbm_cuda.exe --case <case.txt> --out <dir>
//      lbm_cuda.exe --gpu      (imprime el nombre de la GPU y sale)
//
// Escribe en <dir>: status.json, forces.csv, live.bin (en cada intervalo) y final.bin.
// Las fuerzas son las aerodinámicas: la fuerza sobre el sólido menos la parte estática de la
// presión ambiente (nula para un sólido cerrado).
// Devuelve 0 al terminar bien y 1 si falla, con status.json en «failed».
#include <algorithm>
#include <chrono>
#include <cstdint>
#include <cstdio>
#include <filesystem>
#include <fstream>
#include <stdexcept>
#include <string>
#include <system_error>
#include <thread>
#include <vector>

#include "case_io.h"
#include "lattice.h"
#include "solver.h"

namespace fs = std::filesystem;

namespace {

struct Progress {
  int step = 0;
  int steps = 0;
  double mlups = 0.0;
};

std::string jsonEscape(const std::string& s) {
  std::string out;
  for (const char ch : s) {
    if (ch == '"' || ch == '\\') {
      out += '\\';
      out += ch;
    } else if (static_cast<unsigned char>(ch) < 0x20) {
      out += ' ';
    } else {
      out += ch;
    }
  }
  return out;
}

void writeStatus(const fs::path& dir, const char* state, const Progress& pr, const std::string& error) {
  char mlups[32];
  std::snprintf(mlups, sizeof(mlups), "%.3f", pr.mlups);
  const std::string json = std::string("{\"state\": \"") + state + "\", \"step\": " + std::to_string(pr.step) +
                           ", \"steps\": " + std::to_string(pr.steps) + ", \"error\": \"" + jsonEscape(error) +
                           "\", \"mlups\": " + mlups + "}";
  std::ofstream out(dir / "status.json", std::ios::binary | std::ios::trunc);
  out.write(json.data(), static_cast<std::streamsize>(json.size()));
  if (!out) throw std::runtime_error("no se puede escribir " + (dir / "status.json").string());
}

// Cabecera: magic «STVN», versión u32 = 1, nx, ny, nz, step (u32) y luego rho, ux, uy, uz (float32).
// Se escribe en un temporal y se renombra sobre el destino: la API nunca sirve un fichero a medias.
// En Windows el renombrado puede fallar mientras otro proceso tiene abierto el destino; se reintenta.
void writeSnapshot(const fs::path& path, const unsigned dims[3], unsigned step, const std::vector<float>& data) {
  const fs::path tmp = path.parent_path() / (path.filename().string() + ".tmp");
  FILE* f = std::fopen(tmp.string().c_str(), "wb");
  if (!f) throw std::runtime_error("no se puede escribir " + tmp.string());
  const uint32_t header[5] = {1, dims[0], dims[1], dims[2], step};
  bool ok = std::fwrite("STVN", 1, 4, f) == 4 && std::fwrite(header, sizeof(uint32_t), 5, f) == 5 &&
            std::fwrite(data.data(), sizeof(float), data.size(), f) == data.size();
  ok = std::fclose(f) == 0 && ok;
  if (!ok) {
    std::error_code ignored;
    fs::remove(tmp, ignored);
    throw std::runtime_error("error al escribir " + tmp.string());
  }
  for (int attempt = 0;; ++attempt) {
    std::error_code ec;
    fs::rename(tmp, path, ec);
    if (!ec) return;
    if (attempt >= 1000) {  // ~5 s: un lector puede tener abierto el snapshot anterior un instante
      std::error_code ignored;
      fs::remove(tmp, ignored);
      throw std::runtime_error("no se puede reemplazar " + path.string() + ": " + ec.message());
    }
    std::this_thread::sleep_for(std::chrono::milliseconds(5));
  }
}

template <typename T>
std::vector<T> readBin(const fs::path& path, size_t count) {
  std::ifstream in(path, std::ios::binary);
  if (!in) throw std::runtime_error("no se puede abrir " + path.string());
  std::vector<T> v(count);
  const size_t bytes = count * sizeof(T);
  in.read(reinterpret_cast<char*>(v.data()), static_cast<std::streamsize>(bytes));
  if (static_cast<size_t>(in.gcount()) != bytes) {
    throw std::runtime_error(path.string() + ": tamaño incorrecto, se esperaban " + std::to_string(bytes) +
                             " bytes");
  }
  return v;
}

int run(const std::string& casePath, const fs::path& outDir, Progress& pr) {
  const lbm::Case c = lbm::readCase(casePath);
  const fs::path base = fs::path(casePath).parent_path();
  const size_t N = static_cast<size_t>(c.p.nx) * c.p.ny * c.p.nz;
  pr.steps = c.steps;

  std::vector<unsigned char> mat(N, 0);
  if (!c.material.empty()) mat = readBin<unsigned char>(base / c.material, N);
  std::vector<float> sdf;
  const bool hasSdf = !c.sdf.empty();
  if (hasSdf) sdf = readBin<float>(base / c.sdf, N);

  lbm::LbmCuda solver(c.p, mat, hasSdf ? &sdf : nullptr);
  std::fprintf(stderr, "lbm_cuda: %s, %u x %u x %u = %zu celdas, %d pasos\n", lbm::deviceName().c_str(),
               c.p.nx, c.p.ny, c.p.nz, N, c.steps);

  // La fuerza medida incluye la presión ambiente sobre las partes del sólido cortadas por el
  // contorno (o las mallas abiertas). Se resta para dejar la fuerza aerodinámica.
  double fs[3] = {0.0, 0.0, 0.0};
  lbm::staticForce(c.p, mat, fs);
  if (fs[0] != 0.0 || fs[1] != 0.0 || fs[2] != 0.0) {
    std::fprintf(stderr, "lbm_cuda: término estático restado (%.6g, %.6g, %.6g)\n", fs[0], fs[1], fs[2]);
  }

  // Sin «init», el dominio arranca en equilibrio: con la velocidad de entrada en el túnel y en
  // reposo en los demás modos (en la cavidad, u_in es la velocidad de la tapa).
  if (!c.init.empty()) {
    solver.setState(readBin<float>(base / c.init, N * lbm::Q));
  } else {
    solver.initUniform(c.p.mode == 1 ? c.p.uIn : 0.0f);
  }

  const int every = c.snapshotEvery > 0 ? std::min(c.snapshotEvery, c.steps) : c.steps;
  FILE* csv = std::fopen((outDir / "forces.csv").string().c_str(), "wb");
  if (!csv) throw std::runtime_error("no se puede escribir " + (outDir / "forces.csv").string());
  std::fprintf(csv, "step,fx,fy,fz\n");
  writeStatus(outDir, "running", pr, "");

  std::vector<float> macro;
  unsigned dims[3] = {0, 0, 0};
  while (pr.step < c.steps) {
    const int n = std::min(every, c.steps - pr.step);
    const auto t0 = std::chrono::steady_clock::now();
    solver.advance(n);
    float f[3] = {0.0f, 0.0f, 0.0f};
    solver.readForces(f);
    // El término estático se acumula en cada paso: se resta n veces, no una.
    const float fx = f[0] - static_cast<float>(fs[0] * n);
    const float fy = f[1] - static_cast<float>(fs[1] * n);
    const float fz = f[2] - static_cast<float>(fs[2] * n);
    const double dt = std::chrono::duration<double>(std::chrono::steady_clock::now() - t0).count();
    pr.step += n;
    if (dt > 0.0) pr.mlups = static_cast<double>(n) * static_cast<double>(N) / dt / 1.0e6;

    std::fprintf(csv, "%d,%.9g,%.9g,%.9g\n", pr.step, fx, fy, fz);
    std::fflush(csv);

    solver.readMacro(c.liveDownsample, macro, dims);
    writeSnapshot(outDir / "live.bin", dims, static_cast<unsigned>(pr.step), macro);
    writeStatus(outDir, "running", pr, "");
    std::printf("step=%d steps=%d fx=%.6g fy=%.6g fz=%.6g mlups=%.6g\n", pr.step, c.steps, fx, fy, fz,
                pr.mlups);
    std::fflush(stdout);
  }
  if (std::fclose(csv) != 0) throw std::runtime_error("error al cerrar forces.csv");

  solver.readMacro(c.liveDownsample, macro, dims);
  writeSnapshot(outDir / "final.bin", dims, static_cast<unsigned>(pr.step), macro);
  writeStatus(outDir, "done", pr, "");
  return 0;
}

}  // namespace

int main(int argc, char** argv) {
  if (argc == 2 && std::string(argv[1]) == "--gpu") {
    std::printf("%s\n", lbm::deviceName().c_str());
    return 0;
  }

  std::string casePath;
  std::string outDir;
  for (int i = 1; i < argc; i++) {
    const std::string a = argv[i];
    if (a == "--case" && i + 1 < argc) {
      casePath = argv[++i];
    } else if (a == "--out" && i + 1 < argc) {
      outDir = argv[++i];
    } else {
      std::fprintf(stderr, "uso: lbm_cuda --case <case.txt> --out <dir>\n");
      return 1;
    }
  }
  if (casePath.empty() || outDir.empty()) {
    std::fprintf(stderr, "uso: lbm_cuda --case <case.txt> --out <dir>\n");
    return 1;
  }

  std::error_code ec;
  fs::create_directories(outDir, ec);
  if (ec) {
    std::fprintf(stderr, "no se puede crear %s: %s\n", outDir.c_str(), ec.message().c_str());
    return 1;
  }

  Progress pr;
  try {
    return run(casePath, outDir, pr);
  } catch (const std::exception& e) {
    std::fprintf(stderr, "error: %s\n", e.what());
    try {
      writeStatus(outDir, "failed", pr, e.what());
    } catch (const std::exception&) {
      // Sin status.json, la API lo interpretará como trabajo interrumpido.
    }
    return 1;
  }
}
