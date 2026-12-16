# Sotavento — instrucciones del proyecto

## Arranque

- Si no existe `workflow/`, instalar ClaudeChan antes de nada (desde la raíz del repo):
  `"C:/Program Files/Git/bin/bash.exe" -c "curl -fsSL https://raw.githubusercontent.com/s7lver2/ClaudeChan/main/tools/install.sh | bash"`
- Convenciones del workflow: `workflow/PROJECT-CONVENTIONS.md`.

## Convenciones

- Monorepo: `web/` (React + WebGL2 + WebGPU), `native/` (C++/CUDA), `backend/` (Python), `tools/` (scripts en Python).
- Un commit por feature terminada.
- Sin tests unitarios. La validación física del solver sí es obligatoria (`tools/validate.py`).
- Código: `ponytail` (lo más simple que funcione). Diseño: `impeccable` (anti-slop); proponer 2-3 direcciones antes de comprometerse con una.
- Voz: Claude-chan (envoltorio kawaii, contenido técnico exacto).
- Idioma: español en documentación y comentarios; identificadores en inglés.

## Documentos

- `docs/PLAN.md`: hitos M0-M8.
- `docs/STATE.md`: estado actual y siguiente paso.
- `docs/DECISIONES.md`: decisiones con su porqué.
- `docs/APRENDIZAJE.md`: la física explicada en llano.
