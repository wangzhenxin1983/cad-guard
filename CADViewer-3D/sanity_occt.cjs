// Node sanity: occt-import-js with wasmBinary (no fetch) -> ReadStepFile
const fs = require('fs');
const path = require('path');
const DIR = path.dirname(__filename);
const glue = require(path.join(DIR, 'deps/package/dist/occt-import-js.js'));
const wasm = fs.readFileSync(path.join(DIR, 'deps/package/dist/occt-import-js.wasm'));
const b64js = fs.readFileSync(path.join(DIR, 'deps/occt_wasm_base64.js'), 'utf8');
const m = b64js.match(/"([A-Za-z0-9+/=]+)"/);
const binFromB64 = Buffer.from(m[1], 'base64');
console.log('wasm direct:', wasm.length, '| from b64:', binFromB64.length, '| equal:', Buffer.compare(wasm, binFromB64) === 0);

glue({ wasmBinary: binFromB64.buffer.slice(binFromB64.byteOffset, binFromB64.byteOffset + binFromB64.byteLength) }).then(occt => {
  const stp = fs.readFileSync(path.join(DIR, 'samples/cube.stp'));
  const u8 = new Uint8Array(stp);
  const res = occt.ReadStepFile(u8, null);
  console.log('success:', res.success, '| meshes:', res.meshes.length, '| root nodes:', res.root.children.length);
  for (const mesh of res.meshes) {
    const pos = mesh.attributes.position;
    console.log(`  mesh "${mesh.name}" verts=${pos.array.length/3} tris=${mesh.index.array.length/3} color=${JSON.stringify(mesh.color)} faces=${mesh.brepFaces ? mesh.brepFaces.length : 0}`);
  }
  console.log('NODE-SANITY-PASS');
}).catch(e => { console.error('SANITY-FAIL:', e.message); process.exit(1); });
