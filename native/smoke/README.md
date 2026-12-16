# Smoke test de CUDA

Prueba minima para comprobar que el toolchain CUDA compila y ejecuta en esta maquina:
un kernel que suma dos vectores de 1024 floats en GPU y verifica el resultado en CPU.

## Uso

```powershell
powershell -ExecutionPolicy Bypass -File E:\airflow\native\smoke\build.ps1
```

El script carga el entorno de MSVC (`vcvars64.bat`), configura con CMake + Ninja,
compila y ejecuta `build\smoke.exe`. Debe terminar con codigo 0 e imprimir el nombre
de la GPU y `OK`.

La carpeta `build/` es temporal y esta ignorada por git.
