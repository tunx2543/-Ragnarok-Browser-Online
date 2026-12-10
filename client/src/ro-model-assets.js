const MAX_NODES = 10000;
const MAX_VERTICES = 2_000_000;
const MAX_FACES = 2_000_000;
const MAX_TEXTURES = 10000;
const MAX_KEYFRAMES = 1_000_000;
const MAX_STRING = 1_048_576;

class RsmReader {
  constructor(input) {
    this.bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
    this.view = new DataView(this.bytes.buffer, this.bytes.byteOffset, this.bytes.byteLength);
    this.offset = 0;
  }
  require(size, label = "RSM data") {
    if (!Number.isSafeInteger(size) || size < 0 || this.offset + size > this.bytes.length) {
      throw new Error(label + " ถูกตัดหรืออยู่นอกไฟล์ (offset " + this.offset + ")");
    }
  }
  u8() { this.require(1); return this.view.getUint8(this.offset++); }
  u16() { this.require(2); const v=this.view.getUint16(this.offset,true); this.offset+=2; return v; }
  i32() { this.require(4); const v=this.view.getInt32(this.offset,true); this.offset+=4; return v; }
  u32() { this.require(4); const v=this.view.getUint32(this.offset,true); this.offset+=4; return v; }
  f32(label="RSM float") {
    this.require(4,label); const v=this.view.getFloat32(this.offset,true); this.offset+=4;
    if(!Number.isFinite(v)) throw new Error(label+" ไม่ใช่ตัวเลขที่ถูกต้อง");
    return v;
  }
  skip(size) { this.require(size); this.offset+=size; }
  vec2() { return [this.f32("UV U"),this.f32("UV V")]; }
  vec3() { return [this.f32("vertex X"),this.f32("vertex Y"),this.f32("vertex Z")]; }
  vec4() { return [this.f32(),this.f32(),this.f32(),this.f32()]; }
  count(label,max) { const n=this.u32(); if(n>max) throw new Error(label+" เกินขีดจำกัด ("+n+")"); return n; }
  fixedString(length=40) {
    this.require(length,"RSM fixed string");
    const raw=this.bytes.subarray(this.offset,this.offset+length); this.offset+=length;
    const end=raw.indexOf(0);
    return decodeRsmText(end<0?raw:raw.subarray(0,end));
  }
  string(version) {
    if(version[0]>2||(version[0]===2&&version[1]>=2)){
      const length=this.count("ความยาว RSM string",MAX_STRING);
      this.require(length,"RSM string");
      const raw=this.bytes.subarray(this.offset,this.offset+length);this.offset+=length;
      const end=raw.indexOf(0);
      return decodeRsmText(end<0?raw:raw.subarray(0,end));
    }
    return this.fixedString(40);
  }
}
function decodeRsmText(bytes) {
  // TextDecoder's EUC-KR covers the CP949 subset used by most legacy model names.
  try { return new TextDecoder("euc-kr").decode(bytes); }
  catch { return new TextDecoder("utf-8").decode(bytes); }
}

export function decodeRsm(input) {
  const r=new RsmReader(input);
  if(r.bytes.length<16 || String.fromCharCode(...r.bytes.subarray(0,4))!=="GRSM") throw new Error("ไม่พบ RSM signature GRSM");
  r.offset=4;
  const version=[r.u8(),r.u8()];
  const v=version[0]*10+version[1];
  if(!((version[0]===1&&version[1]>=4&&version[1]<=9)||(version[0]===2&&(version[1]===2||version[1]===3)))) {
    throw new Error("รองรับ RSM 1.4–1.9 และ RSM2 2.2–2.3 เท่านั้น (พบ "+version.join(".")+")");
  }
  const isV2=v>=22;
  const animationLength=r.u32();
  const shadeType=r.u32();
  if(shadeType>2) throw new Error("RSM shade type ไม่รู้จัก: "+shadeType);
  const alpha=v>=14?r.u8():255;
  let framesPerSecond=60;
  if(isV2){framesPerSecond=r.f32("RSM frames per second");if(framesPerSecond<=0||framesPerSecond>1000) throw new Error("RSM FPS ไม่ถูกต้อง");}
  else r.skip(16);
  const textures=[];
  if(v<23){
    const count=r.count("จำนวน RSM textures",MAX_TEXTURES);
    for(let i=0;i<count;i++) textures.push(r.string(version));
  }
  const rootNodeNames=[];
  if(isV2){
    const count=r.count("จำนวน RSM root nodes",MAX_NODES);
    for(let i=0;i<count;i++) rootNodeNames.push(r.string(version));
  } else rootNodeNames.push(r.string(version));
  const nodeCount=r.count("จำนวน RSM nodes",MAX_NODES);
  const totals={vertices:0,faces:0,keyframes:0};
  const nodes=[];
  for(let ni=0;ni<nodeCount;ni++){
    const name=r.string(version), parentName=r.string(version);
    const textureIndices=[], textureNames=[];
    if(v<23){
      const count=r.count("จำนวน node texture indices",MAX_TEXTURES);
      for(let i=0;i<count;i++) textureIndices.push(r.u32());
    } else {
      const count=r.count("จำนวน node texture names",MAX_TEXTURES);
      for(let i=0;i<count;i++) textureNames.push(r.string(version));
    }
    const offsetMatrix=Array.from({length:9},()=>r.f32("RSM offset matrix"));
    let translation1=null, rotationAngle=null, rotationAxis=null, scale=null;
    if(!isV2) translation1=r.vec3();
    const translation2=r.vec3();
    if(!isV2){rotationAngle=r.f32("RSM rotation angle");rotationAxis=r.vec3();scale=r.vec3();}
    const vertexCount=r.count("จำนวน RSM vertices",MAX_VERTICES);
    totals.vertices+=vertexCount;if(totals.vertices>MAX_VERTICES) throw new Error("จำนวน vertices รวมเกินขีดจำกัด");
    const vertices=Array.from({length:vertexCount},()=>r.vec3());
    const uvCount=r.count("จำนวน RSM UVs",MAX_VERTICES);
    const uvs=[],uvColors=[];
    for(let i=0;i<uvCount;i++){uvColors.push(v>=12?r.u32():0xffffffff);uvs.push(r.vec2());}
    const faceCount=r.count("จำนวน RSM faces",MAX_FACES);
    totals.faces+=faceCount;if(totals.faces>MAX_FACES) throw new Error("จำนวน faces รวมเกินขีดจำกัด");
    const faces=[];
    for(let i=0;i<faceCount;i++){
      const length=isV2?r.u32():24;
      if(length<24||length>4096||length%4!==0) throw new Error("RSM face record length ไม่ถูกต้อง");
      const vertexIndices=[r.u16(),r.u16(),r.u16()];
      const uvIndices=[r.u16(),r.u16(),r.u16()];
      const textureIndex=r.u16();r.u16();
      const twoSided=r.i32();
      const smoothGroup=[r.i32()];
      for(let j=0;j<(length-24)/4;j++) smoothGroup.push(r.i32());
      if(vertexIndices.some(x=>x>=vertexCount)||uvIndices.some(x=>x>=uvCount)) throw new Error("RSM face อ้างอิง vertex หรือ UV นอกช่วง");
      faces.push({vertexIndices,uvIndices,textureIndex,twoSided,smoothGroup});
    }
    const scaleKeyframes=[];
    if(v>=16){
      const count=r.count("จำนวน RSM scale keyframes",MAX_KEYFRAMES);
      totals.keyframes+=count;
      for(let i=0;i<count;i++){const frame=r.i32(),value=r.vec3();r.f32("reserved scale keyframe");scaleKeyframes.push({frame,value});}
    }
    const rotationKeyframes=[];
    {
      const count=r.count("จำนวน RSM rotation keyframes",MAX_KEYFRAMES);
      totals.keyframes+=count;
      for(let i=0;i<count;i++) rotationKeyframes.push({frame:r.i32(),value:r.vec4()});
    }
    const translationKeyframes=[];
    if(isV2){
      const count=r.count("จำนวน RSM translation keyframes",MAX_KEYFRAMES);
      totals.keyframes+=count;
      for(let i=0;i<count;i++){const frame=r.i32(),value=r.vec3();r.f32("reserved translation keyframe");translationKeyframes.push({frame,value});}
    }
    const textureAnimations=[];
    if(v>=23){
      const count=r.count("จำนวน RSM texture animation groups",MAX_KEYFRAMES);
      for(let i=0;i<count;i++){
        const textureIndex=r.u32(),channelCount=r.count("จำนวน texture animation channels",32),channels=[];
        for(let j=0;j<channelCount;j++){
          const operation=r.u32(),frameCount=r.count("จำนวน texture animation keyframes",MAX_KEYFRAMES),frames=[];
          for(let k=0;k<frameCount;k++) frames.push({frame:r.i32(),value:r.f32()});
          channels.push({operation,frames});
          totals.keyframes+=frameCount;
        }
        textureAnimations.push({textureIndex,channels});
      }
    }
    if(totals.keyframes>MAX_KEYFRAMES) throw new Error("จำนวน RSM keyframes รวมเกินขีดจำกัด");
    nodes.push({name,parentName,textureIndices,textureNames,offsetMatrix,translation1,translation2,rotationAngle,rotationAxis,scale,vertices,uvs,uvColors,faces,scaleKeyframes,rotationKeyframes,translationKeyframes,textureAnimations});
  }
  const names=new Set(nodes.map(n=>n.name));
  const validRoots=rootNodeNames.filter(name=>names.has(name));
  if(!validRoots.length&&nodes.length) validRoots.push(nodes[0].name);
  const nodeByName=new Map(nodes.map((n,i)=>[n.name,i]));
  const parents=nodes.map(n=>nodeByName.has(n.parentName)?nodeByName.get(n.parentName):-1);
  const textureFor=(node,index)=>{
    if(isV2&&version[1]>=3) return node.textureNames[index]||"";
    return textures[node.textureIndices[index]]||"";
  };
  const bounds=[Infinity,Infinity,Infinity,-Infinity,-Infinity,-Infinity];
  for(const node of nodes) for(const p of node.vertices) for(let axis=0;axis<3;axis++){
    bounds[axis]=Math.min(bounds[axis],p[axis]);bounds[axis+3]=Math.max(bounds[axis+3],p[axis]);
  }
  if(!Number.isFinite(bounds[0])) bounds.fill(0);
  return {
    format:"RSM",version:version.join("."),isV2,animationLength,shadeType,alpha,framesPerSecond,
    textures,rootNodeNames:validRoots,nodeCount:nodes.length,nodes,parents,totals,bounds,
    trailingBytes:r.bytes.length-r.offset,textureFor
  };
}

export function renderRsmWireframe(host, model) {
  const canvas=document.createElement("canvas");
  const width=640,height=360;
  canvas.width=width;canvas.height=height;
  const ctx=canvas.getContext("2d");
  ctx.fillStyle="#0b1019";ctx.fillRect(0,0,width,height);
  const points=[];
  for(const node of model.nodes) for(const vertex of node.vertices){
    // Diagnostic projection of the source mesh coordinates. Hierarchical transforms
    // and RSM1 root anchoring are reported separately; this is not final scene rendering.
    const [x,y,z]=vertex;
    points.push([x-z*0.55,(x+z)*0.28-y]);
  }
  if(!points.length){host.replaceChildren(canvas);return;}
  const minX=Math.min(...points.map(p=>p[0])),maxX=Math.max(...points.map(p=>p[0]));
  const minY=Math.min(...points.map(p=>p[1])),maxY=Math.max(...points.map(p=>p[1]));
  const scale=Math.min(560/Math.max(1,maxX-minX),270/Math.max(1,maxY-minY));
  const cx=(minX+maxX)/2,cy=(minY+maxY)/2;
  const project=p=>[width/2+(p[0]-cx)*scale,height/2-(p[1]-cy)*scale];
  ctx.strokeStyle="#d7c49b";ctx.lineWidth=1;ctx.globalAlpha=.85;
  for(const node of model.nodes) for(const face of node.faces){
    const vertices=face.vertexIndices.map(i=>project([node.vertices[i][0]-node.vertices[i][2]*.55,(node.vertices[i][0]+node.vertices[i][2])*.28-node.vertices[i][1]]));
    ctx.beginPath();ctx.moveTo(vertices[0][0],vertices[0][1]);ctx.lineTo(vertices[1][0],vertices[1][1]);ctx.lineTo(vertices[2][0],vertices[2][1]);ctx.closePath();ctx.stroke();
  }
  ctx.globalAlpha=1;
  ctx.fillStyle="#aeb8c8";ctx.font="12px system-ui";
  ctx.fillText("RSM source mesh · diagnostic wireframe (no textures / final transforms)",12,20);
  host.replaceChildren(canvas);
}
