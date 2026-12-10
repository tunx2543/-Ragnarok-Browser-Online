import test from "node:test";
import assert from "node:assert/strict";
import { decodeGrfEntryPayload } from "../client/src/grf-crypto.js";

function blocks(count, pattern=[0,1,2,3,4,5,6,0x10]) {
  const bytes=new Uint8Array(count*8);
  for(let i=0;i<count;i++) bytes.set(pattern,i*8);
  return bytes;
}

test("GRF header-DES transforms only the first 20 aligned blocks",()=>{
  const input=blocks(24);
  const original=input.slice();
  const decoded=decodeGrfEntryPayload(input,0x05,4096);
  assert.notDeepEqual(decoded.slice(0,8),original.slice(0,8));
  assert.deepEqual(decoded.slice(20*8),original.slice(20*8));
  assert.deepEqual(input,original,"decoder must not mutate caller input");
});

test("GRF MIXCRYPT applies the reference shuffle cadence after the first 20 blocks",()=>{
  const input=blocks(36);
  const original=input.slice();
  // A large compressed length selects a cycle beyond this 36-block fixture.
  const decoded=decodeGrfEntryPayload(input,0x03,1e30);
  for(let i=20;i<36;i++){
    const actual=Array.from(decoded.slice(i*8,i*8+8));
    const shuffled=i===27||i===34;
    const expected=shuffled?[3,4,6,0,1,2,5,0x10]:[0,1,2,3,4,5,6,0x10];
    assert.deepEqual(actual,expected,`unexpected MIXCRYPT transform at block ${i}`);
  }
  assert.deepEqual(input,original,"decoder must not mutate caller input");
});

test("plain GRF entries pass through unchanged",()=>{
  const input=blocks(5);
  assert.deepEqual(decodeGrfEntryPayload(input,0x01,input.length),input);
});
