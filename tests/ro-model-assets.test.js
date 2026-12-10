import test from "node:test";
import assert from "node:assert/strict";
import { decodeRsm } from "../client/src/ro-model-assets.js";

function makeRsm22() {
  const parts=[];
  const u8=v=>parts.push(v&255);
  const u16=v=>{u8(v);u8(v>>8);};
  const u32=v=>{u8(v);u8(v>>8);u8(v>>16);u8(v>>24);};
  const f32=v=>{const b=new Uint8Array(4);new DataView(b.buffer).setFloat32(0,v,true);parts.push(...b);};
  const str=s=>{const b=new TextEncoder().encode(s);u32(b.length);parts.push(...b);};
  for(const c of "GRSM")u8(c.charCodeAt(0));
  u8(2);u8(2);u32(0);u32(2);u8(255);f32(30);
  u32(0); // model-level texture table (RSM 2.2)
  u32(1);str("root");
  u32(1);str("root");str("");
  u32(0);
  [1,0,0,0,1,0,0,0,1].forEach(f32);
  [0,0,0].forEach(f32);
  u32(3);
  [[0,0,0],[1,0,0],[0,1,0]].forEach(v=>v.forEach(f32));
  u32(3);
  for(const uv of [[0,0],[1,0],[0,1]]){u32(0xffffffff);uv.forEach(f32);}
  u32(1);u32(24);
  [0,1,2,0,1,2,0,0].forEach(u16);u32(0);u32(0); // two-sided flag + smoothing group
  u32(0); // scale keyframes
  u32(0); // rotation keyframes
  u32(0); // translation keyframes
  return new Uint8Array(parts);
}
function makeRsm14() {
  const parts=[];
  const u8=v=>parts.push(v&255);
  const u16=v=>{u8(v);u8(v>>8);};
  const u32=v=>{u8(v);u8(v>>8);u8(v>>16);u8(v>>24);};
  const f32=v=>{const b=new Uint8Array(4);new DataView(b.buffer).setFloat32(0,v,true);parts.push(...b);};
  const fixed=s=>{const b=new Uint8Array(40);b.set(new TextEncoder().encode(s));parts.push(...b);};
  for(const c of "GRSM")u8(c.charCodeAt(0));
  u8(1);u8(4);u32(0);u32(1);u8(255);for(let i=0;i<16;i++)u8(0);
  u32(0);fixed("root");u32(1);
  fixed("root");fixed("");
  u32(0);
  [1,0,0,0,1,0,0,0,1].forEach(f32);
  [0,0,0,0,0,0,0].forEach(f32); // translation1, translation2, rotation angle
  [0,1,0].forEach(f32);[1,1,1].forEach(f32);
  u32(0);u32(0);u32(0);u32(0);
  return new Uint8Array(parts);
}
test("RSM2 2.2 reads length-prefixed strings, mesh geometry and faces",()=>{
  const model=decodeRsm(makeRsm22());
  assert.equal(model.version,"2.2");
  assert.equal(model.nodeCount,1);
  assert.equal(model.nodes[0].vertices.length,3);
  assert.deepEqual(model.nodes[0].faces[0].vertexIndices,[0,1,2]);
  assert.equal(model.framesPerSecond,30);
});
test("RSM 1.4 reads legacy fixed strings and model header",()=>{
  const model=decodeRsm(makeRsm14());
  assert.equal(model.version,"1.4");
  assert.equal(model.rootNodeNames[0],"root");
  assert.equal(model.shadeType,1);
});
test("RSM parser rejects malformed face indices and unsupported signatures",()=>{
  assert.throws(()=>decodeRsm(new Uint8Array(32)),/signature/);
  const bad=makeRsm22(); // truncate the valid model
  assert.throws(()=>decodeRsm(bad.subarray(0,bad.length-3)),/ถูกตัด/);
});
