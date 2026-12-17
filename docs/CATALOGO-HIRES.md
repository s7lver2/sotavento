# Catálogo de modelos de alta fidelidad (HIRES)

**Fecha:** 17 dic 2026  
**Regla de licencias:** solo CC0, CC-BY o dominio público, verificado en la página real de la fuente. Sin login. Sin logotipos, libreas, insignias ni marcas de fabricantes o agencias: si el modelo lleva una insignia, se descarta.  
**Alcance:** modelos de alta fidelidad (> 50 000 triángulos o escaneos), vehículos y aeronaves reales priorizados, cada archivo por debajo de 150 MB y el conjunto por debajo de 500 MB. Se convirtió todo lo admisible a `catalog/models/<id>.bin` (SVMH) sin decimación (malla entera). `gh-toycar` se eliminó por ser duplicado de `coche-khronos-toycar`; `gh-carconcept` NO se convirtió (logotipos embebidos, no separables: ver sección «CarConcept y logotipos»).

Los archivos están en `catalog/raw-hires/<id>/`, sin convertir ni procesar, con su `SOURCE.md` (autor, licencia con enlace, URL de origen y fecha de descarga).

## Tabla

| id | nombre | categoría | formato | tamaño | triángulos | autor | licencia | origen | notas |
|---|---|---|---|---|---|---|---|---|---|
| `nasaj-space-shuttle-a` | Space Shuttle (A) | Naves y espacio | GLB | 1,14 MB | 212 970 | NASA | Dominio público ([directrices](https://www.nasa.gov/nasa-brand-center/images-and-media/)) | https://github.com/nasa/NASA-3D-Resources/tree/master/3D%20Models/Space%20Shuttle%20(A) | Transbordador orbital real de la NASA. Malla blanca, 0 imágenes/0 texturas (sin logotipos ni librea). Sin Draco. Unidades sin especificar. **Convertido:** `catalog/models/nasaj-space-shuttle-a.bin` (212 608 triángulos tras soldadura, 3,8 MB). up=y, nose=z; longitud 37,2 m. |
| `si-bell-x-1` | Bell X-1 | Aviones y alas | GLB | 31,24 MB | 103 678 | Smithsonian Institution (NASM) | [CC0-1.0](https://creativecommons.org/publicdomain/zero/1.0/) | https://huggingface.co/datasets/hugging-3d/smithsonian-3d-objects (objeto `6c69a6bb_55e6_4356_8725_120ff7f8d652`) | Avión experimental real (primer avión en romper la barrera del sonido), escaneo del Smithsonian NASM. 7 imágenes (base color, normal, occlusión). **Convertido:** `catalog/models/si-bell-x-1.bin` (99 755 triángulos tras soldadura, 1,7 MB). up=y, nose=z; longitud 9,4 m. |
| `si-apollo-11-cm` | Command Module, Apollo 11 | Naves y espacio | GLB | 38,36 MB | 481 457 | Smithsonian Institution (NASM) | [CC0-1.0](https://creativecommons.org/publicdomain/zero/1.0/) | https://huggingface.co/datasets/hugging-3d/smithsonian-3d-objects (objeto `d8c63e8a_4ebc_11ea_b77f_2e728ce88125`) | Nave espacial real (Módulo de comando Apolo 11), escaneo del Smithsonian NASM. El más denso del catálogo HIRES. 4 imágenes JPEG (interior con grafiti de vuelo). **Convertido:** `catalog/models/si-apollo-11-cm.bin` (481 452 triángulos tras soldadura, 8,9 MB). up=y, nose=z; longitud 3,9 m (diámetro). |
| `gh-carconcept` | Car Concept | Coches de calle | GLB | 9,79 MB | 213 347 | Khronos Group (glTF-Sample-Assets) | [CC-BY-4.0](https://creativecommons.org/licenses/by/4.0/legalcode) | https://github.com/KhronosGroup/glTF-Sample-Assets/tree/main/Models/CarConcept | **NO convertido.** Inspección del JSON del primer chunk: no hay materiales ni texturas con nombre de logotipo («Khronos», «3D Commerce»); los logos van embebidos en texturas o geometría y no son separables. Por la regla «sin logotipos» del catálogo no se convierte. |
| `gh-toycar` | Toy Car | Coches de calle | GLB | 5,17 MB | 108 936 | Khronos Group (glTF-Sample-Assets) | [CC0-1.0](https://creativecommons.org/publicdomain/zero/1.0/) | https://github.com/KhronosGroup/glTF-Sample-Assets/tree/main/Models/ToyCar | **Eliminado:** duplicado del mismo Toy Car de Khronos convertido como `coche-khronos-toycar` (carpeta `gh-toycar` borrada). |

**Totales:** 5 modelos en `raw-hires` (85,7 MB en conjunto) · 4 convertidos a `catalog/models/` (sin decimación; malla entera) · `gh-toycar` eliminado (duplicado) · `gh-carconcept` no convertido (logotipos embebidos, no separables).

**Cómo se midió.** Los triángulos se leyeron de los accessors del glTF/GLB sin modificar nada. El tamaño es el del archivo principal descargado.

**Sobre las licencias.** Cada `SOURCE.md` en `catalog/raw-hires/<id>/` indica dónde se verificó la licencia: página de NASA 3D Resources + directrices de uso de NASA; metadatos CC0 del dataset `hugging-3d/smithsonian-3d-objects` y de Commons; y `LICENSE.md` por modelo en `KhronosGroup/glTF-Sample-Assets`.

**Categorías usadas:** coches de calle / aviones y alas / naves y espacio (el catálogo HIRES no recibió candidatos válidos de coches de F1, motos, bicis, barcos o trenes que cumplieran la regla de licencia + sin marca + sin login).

## CarConcept y logotipos

Se inspeccionó `gh-carconcept/CarConcept.glb` (nombres de materiales, primitivas y texturas del JSON del primer chunk): no hay materiales ni texturas con nombre de logotipo (ni «Khronos» ni «3D Commerce»). Los 29 materiales son carrocería, cristales, interior, faros, frenos, llantas, neumáticos, etc., y las 15 texturas no llevan nombre. Los supuestos logotipos van embebidos en las texturas o en la geometría de la carrocería y no son separables como materiales/primitivas independientes.

Por tanto, por la regla «sin logotipos» del catálogo, **`gh-carconcept` no se convierte**. Se conserva únicamente en `catalog/raw-hires/gh-carconcept/`.

## Descartados

| Modelo / búsqueda | Origen | Motivo |
|---|---|---|
| Ingenuity Mars Helicopter | NASA 3D Resources (GitHub) | Solo 9 124 triángulos (< 50 000) y lleva 16 imágenes de textura («carbon fiber», etc.); no cumple el umbral de alta fidelidad. |
| Npg 71 6 left/right (manos de Lincoln) | Wikimedia Commons (Smithsonian) | CC0 válido, pero son manos humanas (anatomía), no un vehículo ni aeronave. |
| Locomotive (fotos) | Wikimedia Commons | Solo fotografías (CC BY-SA 4.0): licencia no admitida y no son modelos 3D. |
| beetle (coche test) | alecjacobson/common-3d-test-models | Sin archivo `LICENSE` en el repositorio: duda razonable sobre la licencia; no se verifica en la página real. |
| Poly Haven barcos (dutch_ship_large_01, ship_pinnace, dutch_ship_medium) | Poly Haven (CC0) | Modelos artísticos/genéricos, no réplicas de barcos reales; requieren decenas de texturas 4k (cientos de MB en conjunto) que exceden el presupuesto práctico. |
| Khronos: FlightHelmet, ToyCar, WaterBottle, Lantern, BoomBox, AntiqueCamera, Buggy | glTF-Sample-Assets | No vehículos/aeronaves reales priorizados o ya cubiertos; ToyCar y CarConcept sí se incluyeron. |
| McGuire Computer Graphics Archive (sportscar, etc.) | casual-effects.com | Entregado como ZIPs de OBJ+PNG (no GLB/STL suelto) y licencias por modelo no verificadas individualmente; se deja para una posible segunda ronda. |
| «Aston Martin F1 AMR23 2023.stl» | Wikimedia Commons | CC BY 4.0 pero con marca y librea de escudería (se descarta por la regla sin marca). |
| Global Hawk / VAB | NASA | Dominio público pero llevan logotipo/insignia de NASA (ya descartados en docs/CATALOGO.md). |

**Nota:** no se descargó nada de Sketchfab ni de FetchCFD (requieren login). No se tocó `catalog/index.json`, `catalog/models/`, `catalog/raw/` ni `docs/CATALOGO.md`.
