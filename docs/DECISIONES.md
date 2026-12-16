# Decisiones

Una fila por decisión: qué se decidió y por qué. Las nuevas se añaden arriba.

## 16 dic 2026 — M0

| Decisión | Por qué |
|---|---|
| `.claude/skills/` fuera de git | Las regenera el instalador de ClaudeChan; son 4,8 MB de contenido de terceros |
| Puerto de dev 5173 y backend local 8787 | Puertos fijos, según convención |
| Implementación con mis propios subagentes, sin Hermes | El usuario lo pidió expresamente el 16 dic 2026 |
| Patrón AA (dos buffers) en vez de streaming in-place | Libre de carreras por construcción. El límite de WebGPU es de 2 GB por buffer, así que no reduce la resolución máxima alcanzable |
| `native/smoke` compila con `CMAKE_CUDA_ARCHITECTURES native` | Binario solo para esta GPU; es una prueba de toolchain, no un entregable |
| Vite 8 + React 19 + TypeScript 7 | Lo que instala `npm install` hoy; sin fijar versiones antiguas |

## 16 dic 2026 — entrevista inicial

| Decisión | Por qué |
|---|---|
| Propósito: aprender y disfrutar | Lo visual y lo interactivo mandan; modo educativo |
| Navegador + backend local en CUDA | Los usuarios lo abren en sus PCs; CUDA da la resolución que el navegador no alcanza |
| CUDA desde el principio, sin paso intermedio por Dawn | Elección del usuario |
| React + WebGL2 propio, sin Three.js | Elección del usuario; menos peso y control total del render |
| WebGPU para calcular, WebGL2 para dibujar | El visor funciona en cualquier equipo; los datos viajan como snapshots |
| Lattice Boltzmann D3Q19 in-place | Método explícito y local, ideal para GPU; geometría voxelizada |
| Validación física obligatoria, sin tests unitarios | Un simulador sin validar da números falsos; convención ClaudeChan de no gastar en tests |
| Catálogo solo con CC0, CC-BY o dominio público | Evitar problemas legales; sin logotipos ni libreas |
| Nombre: Sotavento | Elegido entre cuatro candidatos con dominio libre |
| Tiempo a rachas | Hitos autocontenidos y `docs/STATE.md` |
| Voz Claude-chan | Elección del usuario |
