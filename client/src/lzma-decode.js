// Pure-JS LZMA1 decoder for GRF entries compressed with LZMA (e.g., 0x5D props header).
// Implements the standard LZMA range decoder + literal/match/rep state machine.

const NUM_POS_BITS_MAX = 4;
const NUM_STATES = 12;
const NUM_LEN_TO_POS_STATES = 4;
const NUM_ALIGN_BITS = 4;
const START_POS_MODEL_INDEX = 4;
const END_POS_MODEL_INDEX = 14;
const NUM_FULL_DISTANCES = 1 << (END_POS_MODEL_INDEX >> 1);
const NUM_LOW_BITS = 3;
const NUM_MID_BITS = 3;
const NUM_HIGH_BITS = 8;
const LOW_SYMBOLS = 1 << NUM_LOW_BITS;
const MID_SYMBOLS = 1 << NUM_MID_BITS;
const HIGH_SYMBOLS = 1 << NUM_HIGH_BITS;
const MATCH_MIN_LEN = 2;
const INIT_PROB = 1024;
const NUM_MOVE_BITS = 5;

class RangeDecoder {
  constructor(bytes, offset) {
    this.bytes = bytes;
    this.pos = offset;
    this.range = 0xffffffff;
    this.code = 0;
    for (let i = 0; i < 5; i++) {
      this.code = ((this.code << 8) | (this.pos < bytes.length ? bytes[this.pos++] : 0)) >>> 0;
    }
  }
  normalize() {
    if (this.range < 0x01000000) {
      this.range = (this.range << 8) >>> 0;
      this.code = ((this.code << 8) | (this.pos < this.bytes.length ? this.bytes[this.pos++] : 0)) >>> 0;
    }
  }
  decodeBit(probs, index) {
    const prob = probs[index];
    const bound = (this.range >>> 11) * prob;
    if (this.code < bound) {
      this.range = bound >>> 0;
      probs[index] = prob + ((2048 - prob) >>> NUM_MOVE_BITS);
      this.normalize();
      return 0;
    } else {
      this.range = (this.range - bound) >>> 0;
      this.code = (this.code - bound) >>> 0;
      probs[index] = prob - (prob >>> NUM_MOVE_BITS);
      this.normalize();
      return 1;
    }
  }
  decodeDirectBits(numBits) {
    let res = 0;
    for (let i = numBits; i > 0; i--) {
      this.range >>>= 1;
      const t = (this.code - this.range) >>> 31;
      this.code = (this.code - (this.range & (t - 1))) >>> 0;
      res = (res << 1) | (1 - t);
      this.normalize();
    }
    return res >>> 0;
  }
  decodeBitTree(probs, offset, numBits) {
    let m = 1;
    for (let i = 0; i < numBits; i++) {
      m = (m << 1) | this.decodeBit(probs, offset + m);
    }
    return m - (1 << numBits);
  }
  decodeReverseBitTree(probs, offset, numBits) {
    let m = 1;
    let symbol = 0;
    for (let i = 0; i < numBits; i++) {
      const bit = this.decodeBit(probs, offset + m);
      m = (m << 1) | bit;
      symbol |= bit << i;
    }
    return symbol;
  }
}

function makeLenDecoder() {
  return {
    choice: new Uint16Array([INIT_PROB, INIT_PROB]),
    low: new Uint16Array((1 << NUM_POS_BITS_MAX) * LOW_SYMBOLS).fill(INIT_PROB),
    mid: new Uint16Array((1 << NUM_POS_BITS_MAX) * MID_SYMBOLS).fill(INIT_PROB),
    high: new Uint16Array(HIGH_SYMBOLS).fill(INIT_PROB)
  };
}

function decodeLen(rc, dec, posState) {
  if (rc.decodeBit(dec.choice, 0) === 0) {
    return rc.decodeBitTree(dec.low, posState << NUM_LOW_BITS, NUM_LOW_BITS);
  }
  if (rc.decodeBit(dec.choice, 1) === 0) {
    return LOW_SYMBOLS + rc.decodeBitTree(dec.mid, posState << NUM_MID_BITS, NUM_MID_BITS);
  }
  return LOW_SYMBOLS + MID_SYMBOLS + rc.decodeBitTree(dec.high, 0, NUM_HIGH_BITS);
}

export function isLzmaStream(bytes) {
  if (!bytes || bytes.length < 13) return false;
  // Standard LZMA1 header: 1 byte props (<225), 4 bytes dictSize, 8 bytes uncompressed size (or GRF 0x04 + props)
  const prop = bytes[0];
  return prop < 225 && prop !== 0x78;
}

export function decodeLzma(input, expectedSize = -1) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  let headerOffset = 0;
  // Some GRF tools prepend a 1-byte marker (0x00 or 0x04) before standard 5-byte/13-byte LZMA properties
  if (bytes.length >= 14 && (bytes[0] === 0x00 || bytes[0] === 0x04) && bytes[1] < 225) {
    if (bytes[1] === 0x5d) headerOffset = 1;
  }
  if (bytes.length < headerOffset + 13) {
    throw new Error("LZMA stream header truncated");
  }
  const prop = bytes[headerOffset];
  if (prop >= 9 * 5 * 5) throw new Error("Invalid LZMA properties byte");
  const lc = prop % 9;
  const rem = Math.floor(prop / 9);
  const lp = rem % 5;
  const pb = Math.floor(rem / 5);

  const view = new DataView(bytes.buffer, bytes.byteOffset + headerOffset, bytes.byteLength - headerOffset);
  const dictSize = Math.max(4096, view.getUint32(1, true));
  const rawSizeLow = view.getUint32(5, true);
  const rawSizeHigh = view.getUint32(9, true);
  let outSize = expectedSize >= 0 ? expectedSize : rawSizeLow + rawSizeHigh * 0x100000000;
  if (rawSizeLow === 0xffffffff && rawSizeHigh === 0xffffffff && expectedSize < 0) {
    throw new Error("LZMA stream missing explicit output size");
  }
  if (outSize > 512 * 1024 * 1024) throw new Error("LZMA output size exceeds safety limit");

  const rc = new RangeDecoder(bytes, headerOffset + 13);
  const out = new Uint8Array(outSize);
  const posMask = (1 << pb) - 1;
  const litPosMask = (1 << lp) - 1;
  const literalProbs = new Uint16Array((0x300) << (lc + lp)).fill(INIT_PROB);
  const isMatch = new Uint16Array(NUM_STATES << NUM_POS_BITS_MAX).fill(INIT_PROB);
  const isRep = new Uint16Array(NUM_STATES).fill(INIT_PROB);
  const isRepG0 = new Uint16Array(NUM_STATES).fill(INIT_PROB);
  const isRepG1 = new Uint16Array(NUM_STATES).fill(INIT_PROB);
  const isRepG2 = new Uint16Array(NUM_STATES).fill(INIT_PROB);
  const isRep0Long = new Uint16Array(NUM_STATES << NUM_POS_BITS_MAX).fill(INIT_PROB);
  const posSlotDecoder = Array.from({ length: NUM_LEN_TO_POS_STATES }, () => new Uint16Array(64).fill(INIT_PROB));
  const posDecoders = new Uint16Array(NUM_FULL_DISTANCES - END_POS_MODEL_INDEX + 1).fill(INIT_PROB);
  const alignDecoder = new Uint16Array(1 << NUM_ALIGN_BITS).fill(INIT_PROB);
  const lenDecoder = makeLenDecoder();
  const repLenDecoder = makeLenDecoder();

  let state = 0;
  let rep0 = 0;
  let rep1 = 0;
  let rep2 = 0;
  let rep3 = 0;
  let outPos = 0;

  while (outPos < outSize) {
    const posState = outPos & posMask;
    if (rc.decodeBit(isMatch, (state << NUM_POS_BITS_MAX) + posState) === 0) {
      const prevByte = outPos > 0 ? out[outPos - 1] : 0;
      const litIndex = ((outPos & litPosMask) << lc) + (prevByte >>> (8 - lc));
      const probOffset = litIndex * 0x300;
      let symbol = 1;
      if (state >= 7) {
        let matchByte = outPos >= rep0 + 1 ? out[outPos - rep0 - 1] : 0;
        while (symbol < 0x100) {
          const matchBit = (matchByte >>> 7) & 1;
          matchByte = (matchByte << 1) & 0xff;
          const bit = rc.decodeBit(literalProbs, probOffset + ((1 + matchBit) << 8) + symbol);
          symbol = (symbol << 1) | bit;
          if (matchBit !== bit) break;
        }
      }
      while (symbol < 0x100) {
        symbol = (symbol << 1) | rc.decodeBit(literalProbs, probOffset + symbol);
      }
      out[outPos++] = symbol & 0xff;
      state = state < 4 ? 0 : state < 10 ? state - 3 : state - 6;
    } else {
      let len;
      if (rc.decodeBit(isRep, state) === 1) {
        if (rc.decodeBit(isRepG0, state) === 0) {
          if (rc.decodeBit(isRep0Long, (state << NUM_POS_BITS_MAX) + posState) === 0) {
            state = state < 7 ? 9 : 11;
            const src = outPos - rep0 - 1;
            out[outPos++] = src >= 0 ? out[src] : 0;
            continue;
          }
        } else {
          let dist;
          if (rc.decodeBit(isRepG1, state) === 0) {
            dist = rep1;
          } else {
            if (rc.decodeBit(isRepG2, state) === 0) {
              dist = rep2;
            } else {
              dist = rep3;
              rep3 = rep2;
            }
            rep2 = rep1;
          }
          rep1 = rep0;
          rep0 = dist;
        }
        len = decodeLen(rc, repLenDecoder, posState) + MATCH_MIN_LEN;
        state = state < 7 ? 8 : 11;
      } else {
        rep3 = rep2;
        rep2 = rep1;
        rep1 = rep0;
        len = decodeLen(rc, lenDecoder, posState) + MATCH_MIN_LEN;
        state = state < 7 ? 7 : 10;
        const lenToPosState = Math.min(len - MATCH_MIN_LEN, NUM_LEN_TO_POS_STATES - 1);
        const posSlot = rc.decodeBitTree(posSlotDecoder[lenToPosState], 0, 6);
        if (posSlot >= START_POS_MODEL_INDEX) {
          const numDirectBits = (posSlot >> 1) - 1;
          let dist = (2 | (posSlot & 1)) << numDirectBits;
          if (posSlot < END_POS_MODEL_INDEX) {
            dist += rc.decodeReverseBitTree(posDecoders, dist - posSlot, numDirectBits);
          } else {
            dist += rc.decodeDirectBits(numDirectBits - NUM_ALIGN_BITS) << NUM_ALIGN_BITS;
            dist += rc.decodeReverseBitTree(alignDecoder, 0, NUM_ALIGN_BITS);
          }
          rep0 = dist >>> 0;
        } else {
          rep0 = posSlot;
        }
        if (rep0 === 0xffffffff) break;
      }
      if (rep0 >= dictSize && rep0 >= outPos) {
        throw new Error("LZMA distance out of range");
      }
      for (let i = 0; i < len && outPos < outSize; i++) {
        const src = outPos - rep0 - 1;
        out[outPos] = src >= 0 ? out[src] : 0;
        outPos++;
      }
    }
  }
  return out.buffer;
}
