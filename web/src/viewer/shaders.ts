// GLSL ES 3.00 del visor. Lo translúcido se escribe premultiplicado por alfa
// (mezcla ONE, ONE_MINUS_SRC_ALPHA).

import { COLORMAP_GLSL } from './colormaps'

const HEAD = `#version 300 es
precision highp float;
precision highp sampler3D;
`

// Modelo: Lambert por ambas caras más luz ambiente; el color por vértice es la presión.
export const MESH_VS = `${HEAD}
layout(location = 0) in vec3 aPos;
layout(location = 1) in vec3 aNormal;
layout(location = 2) in vec3 aColor;
uniform mat4 uViewProj;
out vec3 vNormal;
out vec3 vColor;
void main() {
  vNormal = aNormal;
  vColor = aColor;
  gl_Position = uViewProj * vec4(aPos, 1.0);
}
`

export const MESH_FS = `${HEAD}
in vec3 vNormal;
in vec3 vColor;
uniform vec3 uLight;
out vec4 outColor;
void main() {
  float lambert = abs(dot(normalize(vNormal), uLight));
  outColor = vec4(vColor * (0.45 + 0.55 * lambert), 1.0);
}
`

// Suelo: rejilla de líneas de 1 px que se desvanece hacia el borde.
export const FLOOR_VS = `${HEAD}
layout(location = 0) in vec3 aPos;
uniform mat4 uViewProj;
out vec2 vPos;
void main() {
  vPos = aPos.xy;
  gl_Position = uViewProj * vec4(aPos, 1.0);
}
`

export const FLOOR_FS = `${HEAD}
in vec2 vPos;
uniform vec4 uRect;   // x0, y0, x1, y1 del suelo
uniform vec2 uGrid;   // separación entre líneas y ancho del degradado del borde
uniform vec3 uColor;
uniform vec4 uShadow; // x, y: centro de la sombra; z: radio; w: opacidad
uniform float uFloorRotation; // rotación del suelo (cinta transportera)
out vec4 outColor;
void main() {
  // Aplicar rotación al suelo para efecto de cinta transportera móvil.
  const float c = cos(uFloorRotation);
  const float s = sin(uFloorRotation);
  vec2 vRotated = vec2(c * vPos.x - s * vPos.y, s * vPos.x + c * vPos.y);
  vec2 c2 = vRotated / uGrid.x;
  vec2 d = abs(fract(c2 - 0.5) - 0.5) / fwidth(c2);
  float line = 1.0 - min(min(d.x, d.y), 1.0);
  vec2 edge = min(vRotated - uRect.xy, uRect.zw - vRotated);
  float a = line * smoothstep(0.0, uGrid.y, min(edge.x, edge.y));
  // Sombra de contacto suave bajo el modelo: degradado radial en el suelo.
  float shadow = 0.0;
  if (uShadow.z > 0.0) {
    float dist = distance(vRotated, uShadow.xy);
    shadow = uShadow.w * (1.0 - smoothstep(0.0, uShadow.z, dist));
  }
  float combinedAlpha = max(a, shadow);
  // Premultiplicado (la mezcla es ONE, ONE_MINUS_SRC_ALPHA): fuera de las líneas no se añade color.
  // La sombra oscurece el suelo y apaga las líneas bajo el modelo.
  outColor = vec4(uColor * a * (1.0 - shadow * 0.85), combinedAlpha);
}
`

// Aristas del túnel.
export const EDGE_VS = `${HEAD}
layout(location = 0) in vec3 aPos;
uniform mat4 uViewProj;
void main() {
  gl_Position = uViewProj * vec4(aPos, 1.0);
}
`

export const EDGE_FS = `${HEAD}
uniform vec3 uColor;
out vec4 outColor;
void main() {
  outColor = vec4(uColor, 1.0);
}
`

// Plano de corte: muestrea la textura 3D del snapshot y la máscara de sólido.
export const SLICE_VS = `${HEAD}
layout(location = 0) in vec3 aPos;
uniform mat4 uViewProj;
out vec3 vWorld;
void main() {
  vWorld = aPos;
  gl_Position = uViewProj * vec4(aPos, 1.0);
}
`

export const SLICE_FS = `${HEAD}
in vec3 vWorld;
uniform sampler3D uField;   // ρ, ux, uy, uz
uniform sampler3D uMask;    // 1 = sólido
uniform vec3 uFieldScale;   // mundo → coordenadas de textura del snapshot
uniform vec3 uMaskScale;    // mundo → coordenadas de textura de la rejilla
uniform vec3 uTexel;        // 1 / celdas del snapshot
uniform int uKind;          // 0 velocidad, 1 presión, 2 vorticidad
uniform vec2 uRange;
uniform float uU;           // velocidad de entrada en unidades de malla
uniform float uAlpha;
uniform vec3 uSolid;
out vec4 outColor;
${COLORMAP_GLSL}
void main() {
  vec3 uvw = vWorld * uFieldScale;
  vec4 f = texture(uField, uvw);
  float value;
  if (uKind == 0) {
    value = length(f.yzw) / uU;
  } else if (uKind == 1) {
    value = (f.x - 1.0) / (1.5 * uU * uU);
  } else {
    vec3 dx = texture(uField, uvw + vec3(uTexel.x, 0.0, 0.0)).yzw - texture(uField, uvw - vec3(uTexel.x, 0.0, 0.0)).yzw;
    vec3 dy = texture(uField, uvw + vec3(0.0, uTexel.y, 0.0)).yzw - texture(uField, uvw - vec3(0.0, uTexel.y, 0.0)).yzw;
    vec3 dz = texture(uField, uvw + vec3(0.0, 0.0, uTexel.z)).yzw - texture(uField, uvw - vec3(0.0, 0.0, uTexel.z)).yzw;
    value = 0.5 * length(vec3(dy.z - dz.y, dz.x - dx.z, dx.y - dy.x));
  }
  // La presión usa una escala simétrica (el 0 en el centro); las otras dos, [mín, máx].
  float t = uKind == 1
    ? 0.5 + 0.5 * clamp(value / max(uRange.y, 1e-6), -1.0, 1.0)
    : clamp((value - uRange.x) / max(uRange.y - uRange.x, 1e-6), 0.0, 1.0);
  vec3 color = uKind == 0 ? speedRamp(t) : uKind == 1 ? pressureRamp(t) : vorticityRamp(t);
  float solid = smoothstep(0.0, 0.008, texture(uMask, vWorld * uMaskScale).r);
  color = mix(color, uSolid, solid);
  float alpha = mix(uAlpha, 1.0, solid);
  outColor = vec4(color * alpha, alpha);
}
`

// Modelo con materiales: sombreado físico sencillo (color base, metal, rugosidad, opacidad)
// con un entorno procedural para los reflejos. Los atributos por vértice son baseColor,
// metalness, roughness y opacity (pasados desde viewer.ts).
export const MESH_MATERIAL_VS = `${HEAD}
layout(location = 0) in vec3 aPos;
layout(location = 1) in vec3 aNormal;
layout(location = 2) in vec3 aBaseColor;
layout(location = 3) in float aMetalness;
layout(location = 4) in float aRoughness;
layout(location = 5) in float aOpacity;
uniform mat4 uViewProj;
uniform vec3 uEye;
out vec3 vWorldPos;
out vec3 vNormal;
out vec3 vBaseColor;
out float vMetalness;
out float vRoughness;
out float vOpacity;
void main() {
  vWorldPos = aPos;
  vNormal = aNormal;
  vBaseColor = aBaseColor;
  vMetalness = aMetalness;
  vRoughness = aRoughness;
  vOpacity = aOpacity;
  gl_Position = uViewProj * vec4(aPos, 1.0);
}
`

export const MESH_MATERIAL_FS = `${HEAD}
in vec3 vWorldPos;
in vec3 vNormal;
in vec3 vBaseColor;
in float vMetalness;
in float vRoughness;
in float vOpacity;
uniform vec3 uLight;
uniform vec3 uEye;
uniform float uAlpha; // fundido global del modelo (0-1)
out vec4 outColor;

/** Entorno procedural: cielo arriba, suelo abajo, con un destello de sol. */
vec3 envColor(vec3 reflectDir) {
  float horizon = 0.5 * (reflectDir.z + 1.0);
  vec3 sky = vec3(0.46, 0.54, 0.66);
  vec3 ground = vec3(0.12, 0.13, 0.15);
  vec3 env = mix(ground, sky, horizon);
  vec3 sunDir = normalize(vec3(-0.3, -0.45, 0.84));
  float sun = pow(max(dot(reflectDir, sunDir), 0.0), 64.0);
  env += sun * 0.9;
  return env;
}

void main() {
  vec3 N = normalize(vNormal);
  vec3 V = normalize(uEye - vWorldPos);
  vec3 L = normalize(uLight);

  float lambert = max(dot(N, L), 0.0);
  vec3 H = normalize(L + V);
  float shininess = 8.0 + 90.0 * (1.0 - vRoughness);
  float spec = pow(max(dot(N, H), 0.0), shininess);

  // Schlick Fresnel: más reflectante hacia el rasante.
  float fresnel = pow(1.0 - max(dot(V, N), 0.0), 5.0);

  // El dieléctrico especula en blanco (~0.08); el metal especula en su color base.
  vec3 dielectricSpecular = vec3(0.08);
  vec3 specularColor = mix(dielectricSpecular, vBaseColor, vMetalness);

  // Difusa solo para dieléctricos; los metales no la tienen.
  vec3 diffuse = vBaseColor * (1.0 - vMetalness) * lambert;
  vec3 lighting = diffuse + specularColor * spec * lambert;

  // Reflejos del entorno: un metal refleja el entorno teñido por su color base (si no, se vería
  // casi negro); un dieléctrico, solo hacia el rasante.
  vec3 R = reflect(-V, N);
  vec3 env = envColor(R);
  float gloss = 1.0 - vRoughness;
  vec3 metalEnv = vBaseColor * env * (0.55 + 0.45 * gloss);
  float envStrength = mix(fresnel * (0.25 + 0.75 * gloss), 1.0, vMetalness);
  lighting = mix(lighting, metalEnv, envStrength);

  // Luz ambiente suave.
  lighting += vBaseColor * 0.15 * (1.0 - vMetalness);

  outColor = vec4(lighting * uAlpha, vOpacity * uAlpha);
}
`

// Humo: cada partícula es una cinta que va de su posición anterior a la actual, de cara a la cámara.
export const SMOKE_VS = `${HEAD}
layout(location = 0) in vec2 aCorner;   // x: 0 = cola, 1 = cabeza; y: -1..1 a lo ancho
layout(location = 1) in vec3 aTail;
layout(location = 2) in vec3 aHead;
layout(location = 3) in float aAge;     // 0..1
uniform mat4 uViewProj;
uniform vec3 uEye;
uniform vec4 uWidth;   // x: ancho en metros, y: ancho mínimo en píxeles, z: metros por píxel a distancia 1, w: opacidad
out float vAcross;
out float vAlpha;
void main() {
  vec3 mid = 0.5 * (aHead + aTail);
  vec3 toEye = uEye - mid;
  vec3 side = cross(aHead - aTail, toEye);
  float len = length(side);
  side = len > 1e-12 ? side / len : vec3(0.0, 0.0, 1.0);
  // El humo se ensancha al envejecer y nunca baja de un mínimo de píxeles: entonces se aclara.
  float width = uWidth.x * (1.0 + 2.0 * aAge);
  float minWidth = uWidth.y * uWidth.z * length(toEye);
  float thin = width / max(width, minWidth);
  width = max(width, minWidth);
  vec3 p = mix(aTail, aHead, aCorner.x) + side * (aCorner.y * 0.5 * width);
  gl_Position = uViewProj * vec4(p, 1.0);
  vAcross = aCorner.y;
  vAlpha = uWidth.w * thin * smoothstep(0.0, 0.03, aAge) * (1.0 - aAge * aAge);
}
`

export const SMOKE_FS = `${HEAD}
in float vAcross;
in float vAlpha;
uniform vec3 uColor;
out vec4 outColor;
void main() {
  float a = 1.0 - vAcross * vAcross;
  a *= a * vAlpha;
  outColor = vec4(uColor * a, a);
}
`
