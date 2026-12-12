import {createHash,createHmac,randomBytes,scrypt,timingSafeEqual} from 'node:crypto';
import {promisify} from 'node:util';
const derive=promisify(scrypt);
export const hash=(s:string)=>createHash('sha256').update(s).digest('hex');
export function same(a:string,b:string){const x=Buffer.from(a),y=Buffer.from(b);return x.length===y.length&&timingSafeEqual(x,y);}
export async function password(value:string,salt=randomBytes(16).toString('hex')) {
  const key=await derive(value,salt,64) as Buffer;return salt+':'+key.toString('hex');
}
const alphabet='ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export function secret(){const data=randomBytes(20);let bits=0,n=0,out='';for(const b of data){n=(n<<8)|b;bits+=8;while(bits>=5){out+=alphabet[(n>>>(bits-5))&31];bits-=5;}}return out;}
export function otp(seed:string,step:number){
  let n=0,bits=0;const bytes:number[]=[];
  for(const ch of seed){n=(n<<5)|alphabet.indexOf(ch);bits+=5;if(bits>=8){bytes.push((n>>>(bits-8))&255);bits-=8;}}
  const time=Buffer.alloc(8);time.writeBigUInt64BE(BigInt(step));
  const data=createHmac('sha1',Buffer.from(bytes)).update(time).digest();const pos=data[19]&15;
  return String((data.readUInt32BE(pos)&0x7fffffff)%1_000_000).padStart(6,'0');
}
export function verify(seed:string,input:unknown) {
  if(typeof input!=='string'||!/^\d{6}$/.test(input))return false;
  const step=Math.floor(Date.now()/30000);return [-1,0,1].some(d=>same(otp(seed,step+d),input));
}
