const MAX_CELLS = 20_000_000;
const MAX_DIMENSION = 8192;
const MAX_GND_CUBES = 5_000_000;
const MAX_RSW_OBJECTS = 100_000;

function reader(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  return { bytes, view: new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), text: (start, length) => new TextDecoder("latin1").decode(bytes.subarray(start, start + length)) };
}
function checkedDimensions(width, height, available, bytesPerCell, offset, maxCells = MAX_CELLS) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 || width > MAX_DIMENSION || height > MAX_DIMENSION || width * height > maxCells) throw new Error("ขนาดแผนที่ไม่สมเหตุสมผล");
  if (offset + width * height * bytesPerCell > available) throw new Error("ข้อมูลไฟล์ไม่ครบตามขนาดที่ระบุ");
}
function readCString(bytes, start, length) {
  const slice = bytes.subarray(start, start + length);
  const end = slice.indexOf(0);
  return new TextDecoder("utf-8").decode(end < 0 ? slice : slice.subarray(0, end)).trim();
}
function finiteFloat(view, offset, label) {
  const value = view.getFloat32(offset, true);
  if (!Number.isFinite(value)) throw new Error("ค่า " + label + " ไม่ใช่ตัวเลขที่ถูกต้อง");
  return value;
}
function readWater(view, offset) {
  return {
    level: finiteFloat(view, offset, "water level"),
    type: view.getInt32(offset + 4, true),
    waveHeight: finiteFloat(view, offset + 8, "wave height"),
    waveSpeed: finiteFloat(view, offset + 12, "wave speed"),
    wavePitch: finiteFloat(view, offset + 16, "wave pitch"),
    cycle: view.getInt32(offset + 20, true)
  };
}

export function decodeGat(input) {
  const r = reader(input), { bytes, view } = r;
  if (bytes.length < 14 || r.text(0, 4) !== "GRAT") throw new Error("ไม่พบ GAT header GRAT");
  const major = bytes[4], minor = bytes[5];
  if (major !== 1 || ![2, 3].includes(minor)) throw new Error("ยังไม่รองรับ GAT " + major + "." + minor);
  const width = view.getUint32(6, true), height = view.getUint32(10, true), offset = 14;
  checkedDimensions(width, height, bytes.length, 20, offset);
  const tiles = new Uint32Array(width * height);
  const heights = new Float32Array(width * height * 4);
  const counts = { walkable: 0, blocked: 0, cliff: 0, water: 0, other: 0 };
  let minHeight = Infinity, maxHeight = -Infinity;
  for (let i = 0; i < tiles.length; i++) {
    const p = offset + i * 20;
    for (let c = 0; c < 4; c++) {
      const h = finiteFloat(view, p + c * 4, "GAT height");
      heights[i * 4 + c] = h; minHeight = Math.min(minHeight, h); maxHeight = Math.max(maxHeight, h);
    }
    const raw = view.getUint32(p + 16, true);
    tiles[i] = raw;
    // GAT 1.3 marks water with bit 7 (0x80) in the terrain field.
    const water = minor >= 3 && Boolean(raw & 0x80);
    const type = minor >= 3 ? (raw & ~0x80) : raw;
    if (water) counts.water++;
    else if (type === 0) counts.walkable++;
    else if (type === 1) counts.blocked++;
    else if (type === 5) counts.cliff++;
    else counts.other++;
  }
  return { format: "GAT", version: major + "." + minor, width, height, tiles, heights, counts, minHeight, maxHeight };
}

export function decodeGnd(input) {
  const r = reader(input), { bytes, view } = r;
  if (bytes.length < 24 || r.text(0, 4) !== "GRGN") throw new Error("ไม่พบ GND header GRGN");
  const major = bytes[4], minor = bytes[5], version = major + "." + minor;
  if (major !== 1 || minor < 7 || minor > 9) throw new Error("ตัวอ่าน GND รองรับเวอร์ชัน 1.7–1.9 เท่านั้น (พบ " + version + ")");
  const width = view.getUint32(6, true), height = view.getUint32(10, true);
  const scale = finiteFloat(view, 14, "GND scale");
  const textureCount = view.getUint32(16, true), pathLength = view.getUint32(20, true);
  if (textureCount > 10000 || pathLength < 1 || pathLength > 1024) throw new Error("จำนวน texture หรือความยาว path ผิดปกติ");
  let offset = 24;
  if (offset + textureCount * pathLength + 4 > bytes.length) throw new Error("รายการ texture ใน GND ไม่ครบ");
  const textures = [];
  for (let i = 0; i < textureCount; i++, offset += pathLength) textures.push(readCString(bytes, offset, pathLength));
  const lightmapCount = view.getUint32(offset, true); offset += 4;
  if (lightmapCount > 100000 || offset + lightmapCount * 268 + 4 > bytes.length) throw new Error("Lightmap slice count ไม่สมเหตุสมผล");
  offset += lightmapCount * 268;
  const surfaceCount = view.getUint32(offset, true); offset += 4;
  if (surfaceCount > 5_000_000 || offset + surfaceCount * 56 > bytes.length) throw new Error("Surface count ไม่สมเหตุสมผล");
  const surfacesOffset = offset; offset += surfaceCount * 56;
  checkedDimensions(width, height, bytes.length, 28, offset, MAX_GND_CUBES);
  const cubeCount = width * height;
  const surfaceTextureIds = new Int16Array(surfaceCount);
  const surfaceLightmapIds = new Uint16Array(surfaceCount);
  const surfaceUvs = new Float32Array(surfaceCount * 8);
  const surfaceVertexColors = new Uint8Array(surfaceCount * 16);
  for (let i = 0; i < surfaceCount; i++) {
    const p = surfacesOffset + i * 56;
    for (let j = 0; j < 8; j++) surfaceUvs[i * 8 + j] = finiteFloat(view, p + j * 4, "GND surface UV");
    surfaceTextureIds[i] = view.getInt16(p + 32, true); // -1 is the documented no-texture sentinel.
    surfaceLightmapIds[i] = view.getUint16(p + 36, true);
    surfaceVertexColors.set(bytes.subarray(p + 40, p + 56), i * 16);
  }
  const topSurfaceIds = new Int32Array(cubeCount);
  const northSurfaceIds = new Int32Array(cubeCount);
  const eastSurfaceIds = new Int32Array(cubeCount);
  const cubeHeights = new Float32Array(cubeCount * 4);
  let validTop = 0, validNorth = 0, validEast = 0, minHeight = Infinity, maxHeight = -Infinity;
  for (let i = 0; i < cubeCount; i++) {
    const p = offset + i * 28;
    for (let j = 0; j < 4; j++) {
      const h = finiteFloat(view, p + j * 4, "GND height");
      cubeHeights[i * 4 + j] = h;
      minHeight = Math.min(minHeight, h); maxHeight = Math.max(maxHeight, h);
    }
    const top = view.getInt32(p + 16, true), north = view.getInt32(p + 20, true), east = view.getInt32(p + 24, true);
    topSurfaceIds[i] = top; northSurfaceIds[i] = north; eastSurfaceIds[i] = east;
    if (top >= 0 && top < surfaceCount) validTop++;
    if (north >= 0 && north < surfaceCount) validNorth++;
    if (east >= 0 && east < surfaceCount) validEast++;
  }
  offset += cubeCount * 28;
  const result = { format: "GND", version, width, height, scale, textureCount, textures, lightmapCount, surfaceCount, cubeCount, validTop, validNorth, validEast, minHeight, maxHeight, surfaceTextureIds, surfaceLightmapIds, surfaceUvs, surfaceVertexColors, topSurfaceIds, northSurfaceIds, eastSurfaceIds, cubeHeights, trailingBytes: bytes.length - offset };
  if (minor === 8) {
    if (offset + 36 > bytes.length) throw new Error("GND 1.8 water configuration ไม่ครบ");
    result.water = readWater(view, offset);
    result.waterGrid = { u: view.getUint32(offset + 24, true), v: view.getUint32(offset + 28, true), level: finiteFloat(view, offset + 32, "water grid level") };
  } else if (minor === 9) {
    if (offset + 8 > bytes.length) throw new Error("GND 1.9 water grid ไม่ครบ");
    const u = view.getUint32(offset, true), v = view.getUint32(offset + 4, true);
    if (u > 256 || v > 256 || u * v > 4096 || offset + 8 + u * v * 24 > bytes.length) throw new Error("จำนวน water planes ใน GND 1.9 ไม่สมเหตุสมผล");
    result.waterGrid = { u, v };
    result.waterPlanes = [];
    offset += 8;
    for (let i = 0; i < u * v; i++, offset += 24) result.waterPlanes.push(readWater(view, offset));
    result.trailingBytes = bytes.length - offset;
  }
  return result;
}

export function decodeRsw(input) {
  const r = reader(input), { bytes, view } = r;
  if (bytes.length < 6 || r.text(0, 4) !== "GRSW") throw new Error("ไม่พบ RSW header GRSW");
  const major = bytes[4], minor = bytes[5], version = major + "." + minor;
  if (!((major === 1 && minor === 9) || (major === 2 && minor === 1))) {
    throw new Error("ตัวถอดวัตถุ RSW รองรับรุ่น 1.9 และ 2.1 ก่อน (พบ " + version + "); รุ่น 2.2+ มี build header เพิ่ม");
  }
  if (bytes.length < 86) throw new Error("RSW header ไม่ครบ");
  const result = {
    format: "RSW", version, byteLength: bytes.length,
    water: readWater(view, 6),
    light: {
      longitude: view.getUint32(30, true), latitude: view.getUint32(34, true),
      diffuse: [8, 12, 16].map(n => finiteFloat(view, 30 + n, "diffuse light")),
      ambient: [20, 24, 28].map(n => finiteFloat(view, 30 + n, "ambient light")),
      shadowAlpha: finiteFloat(view, 62, "shadow alpha")
    },
    bounds: [66, 70, 74, 78].map(n => view.getUint32(n, true))
  };
  const count = view.getUint32(82, true);
  if (count > MAX_RSW_OBJECTS) throw new Error("จำนวนวัตถุ RSW มากเกินขอบเขตความปลอดภัย");
  let offset = 86;
  const objects = [];
  const readPosition = p => [finiteFloat(view, p, "object X"), finiteFloat(view, p + 4, "object Y"), finiteFloat(view, p + 8, "object Z")];
  for (let i = 0; i < count; i++) {
    if (offset + 4 > bytes.length) throw new Error("RSW object table ถูกตัดก่อนครบจำนวน");
    const type = view.getUint32(offset, true); offset += 4;
    if (type === 1) {
      if (offset + 248 > bytes.length) throw new Error("RSW animated prop ไม่ครบ");
      objects.push({
        type, kind: "model", name: readCString(bytes, offset, 40),
        animationType: view.getInt32(offset + 40, true),
        animationSpeed: finiteFloat(view, offset + 44, "animation speed"),
        collisionFlags: view.getInt32(offset + 48, true),
        model: readCString(bytes, offset + 52, 80),
        node: readCString(bytes, offset + 132, 80),
        position: readPosition(offset + 212),
        rotation: [0, 4, 8].map(n => finiteFloat(view, offset + 224 + n, "model rotation")),
        scale: [0, 4, 8].map(n => finiteFloat(view, offset + 236 + n, "model scale"))
      });
      offset += 248;
    } else if (type === 2) {
      if (offset + 108 > bytes.length) throw new Error("RSW dynamic light ไม่ครบ");
      objects.push({
        type, kind: "light", name: readCString(bytes, offset, 80),
        position: readPosition(offset + 80),
        color: [0, 4, 8].map(n => finiteFloat(view, offset + 92 + n, "dynamic light color")),
        range: finiteFloat(view, offset + 104, "dynamic light range")
      });
      offset += 108;
    } else if (type === 3) {
      const size = major === 1 ? 188 : 192;
      if (offset + size > bytes.length) throw new Error("RSW spatial audio source ไม่ครบ");
      objects.push({
        type, kind: "audio", name: readCString(bytes, offset, 80),
        sound: readCString(bytes, offset + 80, 80),
        position: readPosition(offset + 160),
        volume: finiteFloat(view, offset + 172, "audio volume"),
        width: view.getUint32(offset + 176, true), height: view.getUint32(offset + 180, true),
        range: finiteFloat(view, offset + 184, "audio range"),
        cycle: major === 2 ? finiteFloat(view, offset + 188, "audio cycle") : 4
      });
      offset += size;
    } else if (type === 4) {
      if (offset + 116 > bytes.length) throw new Error("RSW particle emitter ไม่ครบ");
      objects.push({
        type, kind: "effect", name: readCString(bytes, offset, 80),
        position: readPosition(offset + 80),
        presetId: view.getUint32(offset + 92, true),
        emissionDelay: finiteFloat(view, offset + 96, "particle emission delay"),
        parameters: [0, 4, 8, 12].map(n => finiteFloat(view, offset + 100 + n, "particle parameter"))
      });
      offset += 116;
    } else {
      throw new Error("RSW object type " + type + " ยังไม่รู้จัก จึงหยุดอ่านเพื่อป้องกัน offset คลาดเคลื่อน");
    }
  }
  result.sceneObjectCount = count;
  result.objects = objects;
  result.sceneDataOffset = 86;
  result.sceneDataEnd = offset;
  result.quadTreeBytesAvailable = Math.max(0, bytes.length - offset);
  result.objectCounts = objects.reduce((acc, item) => { acc[item.kind] = (acc[item.kind] || 0) + 1; return acc; }, {});
  return result;
}

export function renderGatPreview(host, gat) {
  const canvas = document.createElement("canvas");
  const scale = Math.min(1, 512 / gat.width, 512 / gat.height);
  canvas.width = Math.max(1, Math.floor(gat.width * scale));
  canvas.height = Math.max(1, Math.floor(gat.height * scale));
  const ctx = canvas.getContext("2d", { alpha: false });
  const image = ctx.createImageData(canvas.width, canvas.height);
  for (let y = 0; y < canvas.height; y++) for (let x = 0; x < canvas.width; x++) {
    const sx = Math.min(gat.width - 1, Math.floor(x / scale)), sy = gat.height - 1 - Math.min(gat.height - 1, Math.floor(y / scale));
    const raw = gat.tiles[sy * gat.width + sx], water = gat.version === "1.3" && Boolean(raw & 0x80), type = gat.version === "1.3" ? raw & ~0x80 : raw;
    const color = water ? [35, 111, 173] : type === 0 ? [91, 139, 89] : type === 1 ? [164, 75, 67] : type === 5 ? [197, 137, 67] : [116, 119, 128];
    const p = (y * canvas.width + x) * 4; image.data[p] = color[0]; image.data[p + 1] = color[1]; image.data[p + 2] = color[2]; image.data[p + 3] = 255;
  }
  ctx.putImageData(image, 0, 0);
  canvas.title = "GAT navigation preview · green walkable, red blocked, amber cliff, blue water";
  host.replaceChildren(canvas);
}

export function decodeTga(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (bytes.length < 18) throw new Error("TGA header ไม่ครบ");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const idLength = bytes[0], colorMapType = bytes[1], imageType = bytes[2];
  const width = view.getUint16(12, true), height = view.getUint16(14, true);
  const depth = bytes[16], descriptor = bytes[17];
  if (colorMapType !== 0 || ![2,3,10,11].includes(imageType)) throw new Error("รองรับเฉพาะ TGA true-color/grayscale แบบไม่ใช้ color map");
  if (!width || !height || width * height > 16_777_216) throw new Error("ขนาด TGA เกินขอบเขต");
  if (![8,16,24,32].includes(depth) || ((imageType===3||imageType===11) && depth!==8)) throw new Error("TGA pixel depth ยังไม่รองรับ");
  const bytesPerPixel=depth>>3;
  let offset=18+idLength;
  if(offset>bytes.length) throw new Error("TGA image ID อยู่นอกไฟล์");
  const data=new Uint8ClampedArray(width*height*4);
  const topOrigin=Boolean(descriptor&0x20), rightOrigin=Boolean(descriptor&0x10);
  let pixelIndex=0;
  const readPixel=()=>{
    if(offset+bytesPerPixel>bytes.length) throw new Error("ข้อมูล pixel ใน TGA ถูกตัด");
    let r,g,b,a=255;
    if(depth===8){r=g=b=bytes[offset++];}
    else if(depth===16){
      const value=bytes[offset]|(bytes[offset+1]<<8); offset+=2;
      b=Math.round((value&31)*255/31); g=Math.round(((value>>5)&31)*255/31); r=Math.round(((value>>10)&31)*255/31); a=(value&0x8000)?255:0;
    } else {
      b=bytes[offset++]; g=bytes[offset++]; r=bytes[offset++]; if(depth===32)a=bytes[offset++];
    }
    return [r,g,b,a];
  };
  const writePixel=(rgba)=>{
    const row=Math.floor(pixelIndex/width), col=pixelIndex%width;
    const x=rightOrigin?width-1-col:col, y=topOrigin?row:height-1-row;
    const p=(y*width+x)*4;
    data[p]=rgba[0]; data[p+1]=rgba[1]; data[p+2]=rgba[2]; data[p+3]=rgba[3];
    pixelIndex++;
  };
  const total=width*height, rle=imageType===10||imageType===11;
  while(pixelIndex<total){
    if(!rle){writePixel(readPixel());continue;}
    if(offset>=bytes.length) throw new Error("TGA RLE packet header ไม่ครบ");
    const packet=bytes[offset++], count=(packet&0x7f)+1;
    if(pixelIndex+count>total) throw new Error("TGA RLE packet เกินจำนวน pixel");
    if(packet&0x80){const rgba=readPixel();for(let i=0;i<count;i++)writePixel(rgba);}
    else for(let i=0;i<count;i++)writePixel(readPixel());
  }
  return {width,height,data};
}

export function renderGndPreview(host, gnd, texturePixels = new Map()) {
  const canvas=document.createElement("canvas");
  const scale=Math.min(1,1024/gnd.width,1024/gnd.height);
  canvas.width=Math.max(1,Math.floor(gnd.width*scale));
  canvas.height=Math.max(1,Math.floor(gnd.height*scale));
  const ctx=canvas.getContext("2d",{alpha:false});
  const image=ctx.createImageData(canvas.width,canvas.height);
  const sample=(value,size)=>{
    const normalized=value>=0&&value<=1?value:value-Math.floor(value);
    return Math.max(0,Math.min(size-1,Math.round(normalized*(size-1))));
  };
  for(let y=0;y<canvas.height;y++) for(let x=0;x<canvas.width;x++){
    const sx=Math.min(gnd.width-1,Math.floor(x/scale));
    const sy=gnd.height-1-Math.min(gnd.height-1,Math.floor(y/scale));
    const cube=sy*gnd.width+sx, surface=gnd.topSurfaceIds[cube];
    const p=(y*canvas.width+x)*4;
    let color=[35,40,48,255];
    if(surface>=0&&surface<gnd.surfaceTextureIds.length){
      const textureId=gnd.surfaceTextureIds[surface], texture=texturePixels.get(textureId);
      if(texture&&texture.width&&texture.height){
        const tx=Math.min(1,Math.max(0,x/scale-sx)), ty=Math.min(1,Math.max(0,y/scale-(gnd.height-1-sy)));
        const uv=gnd.surfaceUvs.subarray(surface*8,surface*8+8);
        const uTop=uv[2]+(uv[3]-uv[2])*tx, uBottom=uv[0]+(uv[1]-uv[0])*tx;
        const vTop=uv[6]+(uv[7]-uv[6])*tx, vBottom=uv[4]+(uv[5]-uv[4])*tx;
        const u=uTop+(uBottom-uTop)*ty, v=vTop+(vBottom-vTop)*ty;
        const ix=sample(u,texture.width), iy=sample(1-v,texture.height), q=(iy*texture.width+ix)*4;
        color=[texture.data[q],texture.data[q+1],texture.data[q+2],texture.data[q+3]];
        const vc=gnd.surfaceVertexColors.subarray(surface*16,surface*16+16);
        let allZero=true; for(let k=0;k<16;k++) if(vc[k]){allZero=false;break;}
        if(!allZero){
          const weights=[(1-tx)*ty,tx*ty,(1-tx)*(1-ty),tx*(1-ty)];
          const channels=[2,1,0,3];
          color=color.map((value,ch)=>{
            let factor=0; for(let k=0;k<4;k++) factor+=vc[k*4+channels[ch]]*weights[k]/255;
            return Math.round(value*factor);
          });
        }
      } else if(textureId>=0) color=[75,82,88,255];
    }
    image.data[p]=color[0]; image.data[p+1]=color[1]; image.data[p+2]=color[2]; image.data[p+3]=255;
  }
  ctx.putImageData(image,0,0);
  canvas.title=texturePixels.size?"GND preview using original GRF diffuse textures and surface UVs":"GND geometry preview; original diffuse textures were not found";
  host.replaceChildren(canvas);
}
