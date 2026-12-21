# Smoke test de CUDA

Prueba minima para comprobar que el toolchain CUDA compila y ejecuta en esta maquina:
un kernel que suma dos vectores de 1024 floats en GPU y verifica el resultado en CPU.

## Uso

Desde `native/smoke/`, con el entorno de MSVC (y CUDA) cargado:

```powershell
cmake -S . -B build -G Ninja
cmake --build build
build\smoke.exe
```

Configura con CMake + Ninja, compila y ejecuta `build\smoke.exe`. Debe terminar
con codigo 0 e imprimir el nombre de la GPU y `OK`.

La carpeta `build/` es temporal y esta ignorada por git.
