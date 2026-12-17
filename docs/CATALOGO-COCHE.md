# Catálogo de coches — evaluación de candidatos

Objetivo: modelo de coche lo más detallado posible, tipo hipercoche/prototipo (Aston Martin Valkyrie), con grandes aberturas (túneles Venturi bajo la carrocería, entradas de aire, ruedas descubiertas o semicarenadas) para ver el aire pasar por dentro. Licencia solo CC0 / CC-BY / dominio público, verificada en la página real de la fuente, sin login, sin logotipos/libreas/insignias/marcas de fabricante. Triángulos objetivo: ≥ 300.000 si existe. Cada fichero < 200 MB.

## Tabla de candidatos evaluados

| id | nombre | fuente | licencia | triángulos | tamaño | aberturas | veredicto |
|---|---|---|---|---|---|---|---|
| coche-khronos-toycar | Toy Car | Khronos glTF Sample Assets | CC0-1.0 | 108.936 | 5,4 MB | Cerrado; sin túneles Venturi, sin entradas, ruedas cubiertas | DESCARTADO (supersedido por coche-objaverse-selva-hypercar): por debajo del objetivo de 300 k y sin aberturas |
| coche-objaverse-selva-hypercar | Selva Hypercar concept by Max Hordin 2019 | Objaverse (Sketchfab) | CC-BY 4.0 | 1.257.695 | 37,7 MB | Concepto de hipercoche (etiquetado hypercar/supercar/conceptcar); aberturas no verificadas visualmente | **ELEGIDO** (mejor disponible libre; supera el objetivo de 300 k triángulos, sin logotipos) |
| coche-objaverse-selva-hypercar-dup | Selva Hypercar Concept (dup) | Objaverse (Sketchfab) | CC-BY 4.0 | 1.257.695 | 32,7 MB | Misma geometría que el elegido | DESCARTADO: duplicado de coche-objaverse-selva-hypercar |
| coche-objaverse-scanned-racing | Scanned Racing Car Prototype | Objaverse (Sketchfab) | CC-BY 4.0 | 999.602 | 34,4 MB | Prototipo de carreras escaneado | DESCARTADO: menos detallado que el elegido |
| coche-objaverse-gerry-anderson | Gerry Anderson's Supercar | Objaverse (Sketchfab) | CC-BY 4.0 | 989.894 | 31,4 MB | Supercar de ficción (Gerry Anderson) | DESCARTADO: materiales "SuperCar_Sticker"/"Supercar_Inscr" (posibles insignias/stickers) |
| coche-objaverse-brisca-f1 | Brisca F1 Stockcar (work in progress) | Objaverse (Sketchfab) | CC-BY 4.0 | 903.215 | 30,2 MB | Stockcar F1 (work in progress) | DESCARTADO: menos detallado que el elegido |
| coche-objaverse-f1-2022 | F1 2022 concept car | Objaverse (Sketchfab) | CC-BY 4.0 | 868.807 | 58,3 MB | Concepto F1 2022 | DESCARTADO: menos detallado que el elegido |
| coche-objaverse-supercar-zudlic | Supercar Zudlic | Objaverse (Sketchfab) | CC-BY 4.0 | 806.259 | 48,1 MB | Supercar concepto | DESCARTADO: lleva meshes "Logo_0"/"Logo_1" (logotipos, regla no negociable) |
| coche-objaverse-electric-hypercar | Electric hypercar exterior design | Objaverse (Sketchfab) | CC-BY 4.0 | 694.090 | 17,5 MB | Diseño exterior hipercoche eléctrico | DESCARTADO: menos detallado que el elegido |
| coche-objaverse-red-race-car | Red Race Car | Objaverse (Sketchfab) | CC-BY 4.0 | 670.749 | 49,6 MB | Coche de carreras rojo | DESCARTADO: menos detallado que el elegido |
| coche-objaverse-f1-lp950 | Formula One LP-950 SDC | Objaverse (Sketchfab) | CC-BY 4.0 | 617.220 | 20,4 MB | Fórmula 1 | DESCARTADO: menos detallado que el elegido |
| coche-objaverse-2021scarf1 | 2021scarf1.2 | Objaverse (Sketchfab) | CC-BY 4.0 | 573.740 | 17,2 MB | Coche F1 2021 | DESCARTADO: menos detallado que el elegido |
| coche-objaverse-iconic-italian | Iconic_italian_super_car_Copy_Copy | Objaverse (Sketchfab) | CC-BY 4.0 | — | 342 MB | Supercoche italiano | DESCARTADO: supera 250 MB (límite del encargo) |
| coche-objaverse-fantasy-f1 | Fantasy F1 Car | Objaverse (Sketchfab) | CC-BY 4.0 | — | — | F1 de fantasía | DESCARTADO: descarga falló (fichero corrupto) |
| coche-khronos-carconcept | Car Concept | Khronos glTF Sample Assets | CC-BY-4.0 | 213.347 | 11,8 MB | Carrocería de concepto, pero lleva emblema de volante, placa y **logotipos Khronos / 3D Commerce** | DESCARTADO: insignias/marcas (regla no negociable) |
| coche-polyhaven-covered_car | Covered Car | Poly Haven | CC0-1.0 | ~12.592 caras | 32,7 MB | Tapado por lona; no se ve el aire | DESCARTADO: tapado y bajo poligonal |
| coche-mint-* | varios (Mint) | mint.gg / mintdotgg | CC0-1.0 | ≤ ~20.000 | pequeño | Cerrados | DESCARTADO: muy bajo poligonal |
| coche-smithsonian | — | Smithsonian Open Access 3D | CC0 | — | — | — | DESCARTADO: colección de patrimonio cultural; no hay coche/hipercoche moderno |
| coche-wikimedia | — | Wikimedia Commons | CC0 / PD / CC-BY | — | — | — | DESCARTADO: solo fotografías; no mallas 3D descargables de coche |
| coche-bmw27-mcguire | BMW27 / ECAT BMW | Mike Pan / McGuire CG Archive | CC-BY / CC0 | — | — | Logos/insignias BMW | DESCARTADO: marca de fabricante |

## Modelo elegido

**coche-objaverse-selva-hypercar** — `catalog/raw-hires/coche-objaverse-selva-hypercar/selva_hypercar.glb` + `SOURCE.md`
- Licencia: CC-BY 4.0 (verificada en la API de Sketchfab, página de origen, sin login)
- Sin insignias ni marcas de fabricante: concepto original de Max Hordin ("Selva Hypercar concept"), no un Valkyrie con marca; `textureCount: 0` en Sketchfab (sin texturas de logos/liveries)
- 1.257.695 triángulos (contados con `tools/parse-glb.mjs`), supera el objetivo de 300.000 triángulos
- 37,7 MB (< 200 MB)
- URL de origen: https://sketchfab.com/3d-models/selva-hypercar-concept-by-max-hordin-2019-e426a6e57b364b3fa6c29775c72cac05
- URL de descarga en Objaverse: https://huggingface.co/datasets/allenai/objaverse/resolve/main/glbs/000-147/e426a6e57b364b3fa6c29775c72cac05.glb

## Declaración clara sobre el objetivo

**Se encontró un modelo libre (CC-BY 4.0, descarga sin login) de hipercoche/concepto con más de 300.000 triángulos en Objaverse: el Selva Hypercar concept by Max Hordin 2019 (1.257.695 triángulos).** No obstante, no se pudo verificar visualmente la presencia de túneles Venturi, entradas de aire y ruedas descubiertas (limitación del entorno: la herramienta `read` no puede renderizar miniaturas/imágenes). Es un concepto original sin marca de fabricante, no un Aston Martin Valkyrie con marca.

- El modelo elegido es **coche-objaverse-selva-hypercar (Selva Hypercar concept, 1.257.695 triángulos, CC-BY 4.0)**, superando el objetivo de 300 k triángulos.
- El anterior mejor candidato, **Toy Car (108.936 triángulos, CC0)**, queda descartado por estar por debajo del objetivo y sin aberturas.
- **Car Concept (213.347 triángulos, CC-BY-4.0)** sigue descartado por llevar logotipos/insignias (regla no negociable).

Por tanto, el catálogo recibe el Selva Hypercar concept como mejor opción verificable disponible. La verificación visual de aberturas (túneles Venturi, entradas de aire, ruedas descubiertas) queda pendiente para una revisión posterior con un visor 3D.

## Modelos descartados con motivo

1. **coche-khronos-carconcept (Car Concept)** — CC-BY-4.0, 213.347 triángulos. Descargado y contado (`tools/parse-glb.mjs`). **Descartado:** lleva insignias/marcas (logotipos Khronos y 3D Commerce, `InteriorSteeringEmblem`, placa de matrícula), prohibido por la regla de "sin logotipos, libreas, insignias ni marcas de fabricante".
2. **coche-polyhaven-covered_car (Covered Car)** — CC0, ~12.592 caras. Poly Haven solo tiene este coche. **Descartado:** vehículo tapado por lona (no se ve el aire por dentro) y bajo poligonal.
3. **coche-mint-* (Mint / mintdotgg)** — CC0, modelos de 2.088 a ~20.000 triángulos. **Descartado:** muy bajo poligonal, lejos del objetivo.
4. **coche-smithsonian (Smithsonian Open Access 3D)** — CC0, API `3d-api.si.edu`. **Descartado:** colección de patrimonio cultural (aeronaves históricas, Apolo, fósiles); no contiene coche/hipercoche moderno.
5. **coche-wikimedia (Wikimedia Commons)** — CC0 / PD / CC-BY. **Descartado:** las categorías de automóviles contienen casi exclusivamente fotografías (JPG), no mallas 3D descargables de coche.
6. **coche-bmw27-mcguire (BMW27 / ECAT BMW)** — CC-BY / CC0 (Mike Pan, McGuire CG Archive). **Descartado:** vehículo de marca BMW con logotipos/insignias de fabricante.

## Modelos de Objaverse descartados con motivo

7. **coche-objaverse-selva-hypercar-dup (Selva Hypercar Concept dup)** — CC-BY 4.0, 1.257.695 triángulos, 32,7 MB. **Descartado:** misma geometría que el elegido (coche-objaverse-selva-hypercar, 37,7 MB); duplicado.
8. **coche-objaverse-scanned-racing (Scanned Racing Car Prototype)** — CC-BY 4.0, 999.602 triángulos, 34,4 MB. **Descartado:** menos detallado que el elegido (1.257.695 triángulos).
9. **coche-objaverse-gerry-anderson (Gerry Anderson's Supercar)** — CC-BY 4.0, 989.894 triángulos, 31,4 MB. **Descartado:** materiales "SuperCar_Sticker" / "Supercar_Inscr_4b" (posibles insignias/stickers).
10. **coche-objaverse-brisca-f1 (Brisca F1 Stockcar)** — CC-BY 4.0, 903.215 triángulos, 30,2 MB. **Descartado:** menos detallado que el elegido.
11. **coche-objaverse-f1-2022 (F1 2022 concept car)** — CC-BY 4.0, 868.807 triángulos, 58,3 MB. **Descartado:** menos detallado que el elegido.
12. **coche-objaverse-supercar-zudlic (Supercar Zudlic)** — CC-BY 4.0, 806.259 triángulos, 48,1 MB. **Descartado:** lleva meshes "Logo_0" y "Logo_1" (logotipos, causa de descarte no negociable).
13. **coche-objaverse-electric-hypercar (Electric hypercar exterior design)** — CC-BY 4.0, 694.090 triángulos, 17,5 MB. **Descartado:** menos detallado que el elegido.
14. **coche-objaverse-red-race-car (Red Race Car)** — CC-BY 4.0, 670.749 triángulos, 49,6 MB. **Descartado:** menos detallado que el elegido.
15. **coche-objaverse-f1-lp950 (Formula One LP-950 SDC)** — CC-BY 4.0, 617.220 triángulos, 20,4 MB. **Descartado:** menos detallado que el elegido.
16. **coche-objaverse-2021scarf1 (2021scarf1.2)** — CC-BY 4.0, 573.740 triángulos, 17,2 MB. **Descartado:** menos detallado que el elegido.
17. **coche-objaverse-iconic-italian (Iconic_italian_super_car_Copy_Copy)** — CC-BY 4.0, fichero de 342 MB. **Descartado:** supera el límite de 250 MB del encargo.
18. **coche-objaverse-fantasy-f1 (Fantasy F1 Car)** — CC-BY 4.0. **Descartado:** descarga falló (fichero corrupto, 15 bytes).

## Modelos descartados con motivo (fuentes previas, sin cambios)

1. **coche-khronos-carconcept (Car Concept)** — CC-BY-4.0, 213.347 triángulos. Descargado y contado (`tools/parse-glb.mjs`). **Descartado:** lleva insignias/marcas (logotipos Khronos y 3D Commerce, `InteriorSteeringEmblem`, placa de matrícula), prohibido por la regla de "sin logotipos, libreas, insignias ni marcas de fabricante".
2. **coche-polyhaven-covered_car (Covered Car)** — CC0, ~12.592 caras. Poly Haven solo tiene este coche. **Descartado:** vehículo tapado por lona (no se ve el aire por dentro) y bajo poligonal.
3. **coche-mint-* (Mint / mintdotgg)** — CC0, modelos de 2.088 a ~20.000 triángulos. **Descartado:** muy bajo poligonal, lejos del objetivo.
4. **coche-smithsonian (Smithsonian Open Access 3D)** — CC0, API `3d-api.si.edu`. **Descartado:** colección de patrimonio cultural (aeronaves históricas, Apolo, fósiles); no contiene coche/hipercoche moderno.
5. **coche-wikimedia (Wikimedia Commons)** — CC0 / PD / CC-BY. **Descartado:** las categorías de automóviles contienen casi exclusivamente fotografías (JPG), no mallas 3D descargables de coche.

Fuentes descartadas por requerir login (no se consultaron descargas): Sketchfab, Thingiverse, Printables, GrabCAD, CGTrader, MyMiniFactory.
