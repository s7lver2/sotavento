// Lectura del fichero de caso: líneas «clave valor», comentarios con # y «end» al final.
#pragma once

#include <string>

#include "params.h"

namespace lbm {

struct Case {
  Params p;
  int steps = 0;
  int snapshotEvery = 0;  // 0 = un solo intervalo, sin snapshots intermedios
  int liveDownsample = 1;
  std::string material;  // rutas relativas a la carpeta del fichero de caso
  std::string sdf;
  std::string init;
};

// Lanza std::runtime_error con el fichero y la línea si el caso no es válido.
Case readCase(const std::string& path);

}  // namespace lbm
