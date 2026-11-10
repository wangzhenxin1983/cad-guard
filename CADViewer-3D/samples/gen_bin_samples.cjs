// 生成二进制样例：cube.glb（最小 GLB，2 三角形）+ cube.3mf（存储型 zip，1 三角形）
// 用法：node gen_bin_samples.cjs（生成到当前 samples/ 目录）
'use strict';
const fs = require('fs');
const path = require('path');

// ---------- 最小 GLB：立方体（8 顶点 / 12 三角形，中心在原点）----------
function makeGlb(){
  const positions = [
    -10,-10,-10,  10,-10,-10,  10,10,-10,  -10,10,-10,
    -10,-10, 10,  10,-10, 10,  10,10, 10,  -10,10, 10,
  ];
  const indices = [
    0,2,1, 0,3,2, 4,5,6, 4,6,7,
    0,4,5, 0,5,1, 1,5,6, 1,6,2,
    2,6,7, 2,7,3, 3,7,4, 3,4,0,
  ];
  const posBuf = Buffer.alloc(8 * 3 * 4);
  positions.forEach((v, i) => posBuf.writeFloatLE(v, i * 4));
  const idxBuf = Buffer.alloc(indices.length * 2);
  indices.forEach((v, i) => idxBuf.writeUInt16LE(v, i * 2));
  // BIN: indices @0（4字节对齐前补 2 字节）+ positions @8
  const bin = Buffer.alloc(8 + posBuf.length);
  idxBuf.copy(bin, 0);
  posBuf.copy(bin, 8);
  const json = {
    asset: { version: '2.0', generator: 'hand-made' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0, name: 'cube' }],
    meshes: [{ name: 'cube', primitives: [{ attributes: { POSITION: 1 }, indices: 0 }] }],
    buffers: [{ byteLength: bin.length }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: idxBuf.length, target: 34963 },
      { buffer: 0, byteOffset: 8, byteLength: posBuf.length, target: 34962 },
    ],
    accessors: [
      { bufferView: 0, componentType: 5123, count: indices.length, type: 'SCALAR', min: [0], max: [7] },
      { bufferView: 1, componentType: 5126, count: 8, type: 'VEC3', min: [-10,-10,-10], max: [10,10,10] },
    ],
  };
  let jsonBuf = Buffer.from(JSON.stringify(json), 'utf8');
  const jsonPad = (4 - (jsonBuf.length % 4)) % 4;
  if (jsonPad) jsonBuf = Buffer.concat([jsonBuf, Buffer.alloc(jsonPad, 0x20)]);  // 空格补齐
  const header = Buffer.alloc(12);
  header.write('glTF', 0, 'ascii');
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(12 + 8 + jsonBuf.length + 8 + bin.length, 8);
  const jsonChunk = Buffer.alloc(8);
  jsonChunk.writeUInt32LE(jsonBuf.length, 0);
  jsonChunk.write('JSON', 4, 'ascii');
  const binChunk = Buffer.alloc(8);
  binChunk.writeUInt32LE(bin.length, 0);
  binChunk.writeUInt32LE(0x004E4942, 4);  // 'BIN\0'
  return Buffer.concat([header, jsonChunk, jsonBuf, binChunk, bin]);
}

// ---------- 最小 3MF：存储型（不压缩）zip ----------
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++){
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf){
  let c = 0xFFFFFFFF;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}
function makeZip(entries){  // entries: [{name, data(Buffer)}]
  const locals = [], centrals = [];
  let offset = 0;
  for (const e of entries){
    const nameBuf = Buffer.from(e.name, 'utf8');
    const crc = crc32(e.data);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);       // version needed
    lh.writeUInt16LE(0, 6);        // flags
    lh.writeUInt16LE(0, 8);        // method: stored
    lh.writeUInt16LE(0, 10); lh.writeUInt16LE(0, 12);  // time/date
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(e.data.length, 18);
    lh.writeUInt32LE(e.data.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    lh.writeUInt16LE(0, 28);
    locals.push(lh, nameBuf, e.data);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(0, 8); ch.writeUInt16LE(0, 10);
    ch.writeUInt16LE(0, 12); ch.writeUInt16LE(0, 14);
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(e.data.length, 20);
    ch.writeUInt32LE(e.data.length, 24);
    ch.writeUInt16LE(nameBuf.length, 28);
    ch.writeUInt32LE(0, 42);       // local header offset
    ch.writeUInt32LE(offset, 42);
    centrals.push(ch, nameBuf);
    offset += 30 + nameBuf.length + e.data.length;
  }
  const cdBuf = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cdBuf, eocd]);
}
function make3mf(){
  const V = [
    'x="-10" y="-10" z="-10"', 'x="10" y="-10" z="-10"', 'x="10" y="10" z="-10"', 'x="-10" y="10" z="-10"',
    'x="-10" y="-10" z="10"', 'x="10" y="-10" z="10"', 'x="10" y="10" z="10"', 'x="-10" y="10" z="10"',
  ];
  const I = [0,2,1, 0,3,2, 4,5,6, 4,6,7, 0,4,5, 0,5,1, 1,5,6, 1,6,2, 2,6,7, 2,7,3, 3,7,4, 3,4,0];
  const model =
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">\n' +
    ' <resources>\n' +
    '  <object id="1" type="model" name="cube">\n' +
    '   <mesh>\n' +
    '    <vertices>' + V.map(a => '<vertex ' + a + '/>').join('') + '</vertices>\n' +
    '    <triangles>' + I.map(i => '<triangle v1="' + I[i] + '" v2="' + I[i+1] + '" v3="' + I[i+2] + '"/>').join('') + '</triangles>\n' +
    '   </mesh>\n' +
    '  </object>\n' +
    ' </resources>\n' +
    ' <build><item objectid="1"/></build>\n' +
    '</model>';
  const contentTypes =
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>' +
    '</Types>';
  const rels =
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/>' +
    '</Relationships>';
  return makeZip([
    { name: '[Content_Types].xml', data: Buffer.from(contentTypes, 'utf8') },
    { name: '_rels/.rels', data: Buffer.from(rels, 'utf8') },
    { name: '3D/3dmodel.model', data: Buffer.from(model, 'utf8') },
  ]);
}

const DIR = __dirname;
fs.writeFileSync(path.join(DIR, 'cube.glb'), makeGlb());
fs.writeFileSync(path.join(DIR, 'cube.3mf'), make3mf());
console.log('OK cube.glb=' + fs.statSync(path.join(DIR, 'cube.glb')).size + 'B cube.3mf=' + fs.statSync(path.join(DIR, 'cube.3mf')).size + 'B');
