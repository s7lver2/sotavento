import { readFileSync } from 'node:fs';

const JSON_CHUNK = 0x4e4f534a; // "JSON" (little-endian)

function readU32LE(d, o) { return d[o] | (d[o+1] << 8) | (d[o+2] << 16) | (d[o+3] << 24); }

function parseGlb(path) {
  const buf = readFileSync(path);
  const magic = buf.slice(0, 4).toString('ascii');
  if (magic !== 'glTF') throw new Error(`${path}: no es GLB (magic=${magic})`);
  const version = readU32LE(buf, 4);
  const length = readU32LE(buf, 8);
  let off = 12;
  let json = null;
  while (off < length) {
    const chunkLen = readU32LE(buf, off);
    const chunkType = readU32LE(buf, off + 4);
    const data = buf.slice(off + 8, off + 8 + chunkLen);
    if (chunkType === JSON_CHUNK) {
      json = JSON.parse(data.toString('utf8'));
    }
    off += 8 + chunkLen;
  }
  if (!json) throw new Error(`${path}: no hay chunk JSON`);

  const acc = json.accessors || [];
  const bvs = json.bufferViews || [];
  const bufs = json.buffers || [];
  const meshes = json.meshes || [];
  const images = json.images || [];
  const textures = json.textures || [];
  const materials = json.materials || [];

  // component type sizes
  const ctsize = {5120:1,5121:1,5122:2,5123:2,5125:4,5126:4};
  const typesize = {SCALAR:1,VEC2:2,VEC3:3,VEC4:4,MAT2:4,MAT3:9,MAT4:16};

  // resolve accessor count (already on accessor) — for indexed triangles use accessor.count
  let totalTri = 0;
  const perMesh = [];
  for (const mesh of meshes) {
    let meshTri = 0;
    const prims = [];
    for (const prim of mesh.primitives || []) {
      let tri = 0;
      const mode = prim.mode === undefined ? 4 : prim.mode; // default TRIANGLES
      if (prim.indices !== undefined) {
        const a = acc[prim.indices];
        if (a && mode === 4) tri = a.count / 3;
        else if (a) tri = a.count / 3; // approximate
      } else {
        // non-indexed: use first attribute count
        const firstAttr = Object.values(prim.attributes || {})[0];
        if (firstAttr !== undefined) {
          const a = acc[firstAttr];
          if (a && mode === 4) tri = a.count / 3;
        }
      }
      meshTri += tri;
      prims.push({tri, mode, indices: prim.indices, attrs: Object.keys(prim.attributes || {}).length});
    }
    perMesh.push({name: mesh.name, tri: meshTri, prims});
    totalTri += meshTri;
  }

  // image sources
  const imageInfo = images.map(img => {
    let uri = img.uri || '';
    let mime = img.mimeType || '';
    let bv = img.bufferView !== undefined ? `bufferView[${img.bufferView}]` : '';
    let w = img.width || '', h = img.height || '';
    return {uri, mime, bv, w, h};
  });

  // materials using textures
  const matTex = materials.map(m => {
    const pbr = m.pbrMetallicRoughness || {};
    const used = [];
    if (pbr.baseColorTexture) used.push('baseColor');
    if (m.emissiveTexture) used.push('emissive');
    if (m.normalTexture) used.push('normal');
    if (m.occlusionTexture) used.push('occlusion');
    if (pbr.metallicRoughnessTexture) used.push('metallicRoughness');
    return {name: m.name, used};
  });

  return {path, version, length, totalTri, perMesh, numImages: images.length, numTextures: textures.length, imageInfo, matTex};
}

for (const p of process.argv.slice(2)) {
  try {
    const r = parseGlb(p);
    console.log(`=== ${p} ===`);
    console.log(`version=${r.version} bytes=${r.length} totalTriangles=${Math.round(r.totalTri)} images=${r.numImages} textures=${r.numTextures}`);
    for (const m of r.perMesh) {
      console.log(`  mesh "${m.name}": ${Math.round(m.tri)} tri (${m.prims.length} prims)` + m.prims.map(pr=>` [tri=${Math.round(pr.tri)} mode=${pr.mode} idx=${pr.indices} attrs=${pr.attrs}]`).join(''));
    }
    if (r.imageInfo.length) {
      console.log(' IMAGES:');
      for (const im of r.imageInfo) console.log(`    uri=${im.uri} mime=${im.mime} ${im.bv} ${im.w}x${im.h}`);
    }
    if (r.matTex.length) {
      console.log(' MATERIALS with textures:');
      for (const m of r.matTex) {
        if (m.used.length) console.log(`    "${m.name}": ${m.used.join(',')}`);
      }
    }
  } catch (e) {
    console.log(`=== ${p} === ERROR ${e.message}`);
  }
}
