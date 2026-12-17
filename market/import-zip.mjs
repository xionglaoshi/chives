import {createPublicKey} from 'node:crypto'
import {readFundArchive} from '../apps/server/dist/bots/fund-archive.js'
export function inspectArchive(bytes,publicKey){
 return readFundArchive(Buffer.from(bytes),createPublicKey(publicKey))
}
