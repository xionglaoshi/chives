import {createHash,verify,type KeyObject} from 'node:crypto';
import {crc32,inflateRawSync} from 'node:zlib';
import {fundReleaseSignatureInput,signedPackageSchema} from './fund-market.js';
import {fundPackageDigest} from './fund-package.js';

const limit=13*1024*1024;
const name=Buffer.from('release.json');

// The hub writes one deflated JSON entry, with no extras, comments or descriptors.
// Read it in memory, without ever extracting paths from untrusted input.
export function readFundArchive(zip:Buffer,key:KeyObject){
  const end=zip.length-22,central=end-46-name.length,start=30+name.length;
  const short=(at:number)=>zip.readUInt16LE(at);
  const word=(at:number)=>zip.readUInt32LE(at);
  if(zip.length>limit||central<=start||word(end)!==0x06054b50||word(end+4)!==0||
    short(end+8)!==1||short(end+10)!==1||word(end+12)!==end-central||word(end+16)!==central||short(end+20)!==0||
    word(0)!==0x04034b50||word(central)!==0x02014b50||word(central+42)!==0||
    short(6)!==0||short(8)!==8||short(26)!==name.length||short(28)!==0||
    !zip.subarray(30,start).equals(name)||!zip.subarray(central+46,end).equals(name)||
    !zip.subarray(4,30).equals(zip.subarray(central+6,central+32))||word(central+32)!==0||
    word(18)!==central-start||word(22)>limit)throw Error('无效的 Chives 发行压缩包');
  const bytes=inflateRawSync(zip.subarray(start,central),{maxOutputLength:limit});
  if(bytes.length!==word(22)||crc32(bytes)!==word(14))throw Error('发行包内容损坏');
  const release=signedPackageSchema.parse(JSON.parse(bytes.toString('utf8')));
  const {source,package:pkg}=release;
  if(key.type!=='public'||key.asymmetricKeyType!=='ed25519'||source.id!==pkg.id||source.release!==pkg.release||
    source.digest!==fundPackageDigest(pkg)||!verify(null,fundReleaseSignatureInput(release),key,Buffer.from(release.signature,'base64')))
    throw Error('发行包签名或摘要无效');
  return release;
}

export function archiveRequestId(owner:string,id:string){
  const hex=createHash('sha256').update(JSON.stringify(['chives-zip-v1',owner,id])).digest('hex');
  return [hex.slice(0,8),hex.slice(8,12),'8'+hex.slice(13,16),'a'+hex.slice(17,20),hex.slice(20,32)].join('-');
}
