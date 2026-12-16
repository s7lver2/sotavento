# Sotavento

Túnel de viento virtual en el navegador: sube o elige un modelo 3D y mira cómo se desarrolla el flujo a su alrededor, con números, presión, humo y estela.

Estado: M0 (bootstrap). Plan completo en `docs/PLAN.md`.

## Desarrollo

```
python tools/build.py          # servidor de dev en http://localhost:5173
python tools/build.py --build  # build de producción en web/dist
```

Requisitos: Node 22, Python 3.12 y un navegador con WebGPU. Para los modos fino y ultra hace falta el backend local con CUDA 13 y MSVC 2022 (`native/`, `backend/`).
