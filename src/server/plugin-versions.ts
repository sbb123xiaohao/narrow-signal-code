const semanticVersion=/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([a-z\d-]+(?:\.[a-z\d-]+)*))?(?:\+[a-z\d-]+(?:\.[a-z\d-]+)*)?$/i;

export function parsePluginVersion(version:string) {
  if(version.length>40)return;
  const match=semanticVersion.exec(version);
  if(!match||match[0]!==version)return;
  const prerelease=match[4]?.split('.')??[];
  if(prerelease.some(id=>/^0\d+$/.test(id)))return;
  return {release:match.slice(1,4).map(part=>BigInt(part)),prerelease};
}

const order=<T extends number|string|bigint>(left:T,right:T)=>left<right?-1:left>right?1:0;
const numeric=/^\d+$/;

export function comparePluginVersions(a:string,b:string) {
  const left=parsePluginVersion(a),right=parsePluginVersion(b);
  if(!left||!right)throw new Error('Invalid plugin version');
  for(const [index,component] of left.release.entries()){
    const result=order(component,right.release[index]);
    if(result)return result;
  }
  const x=left.prerelease,y=right.prerelease;
  if(!x.length||!y.length)return order(Number(!x.length),Number(!y.length));
  for(let i=0;i<Math.min(x.length,y.length);i++){
    if(x[i]===y[i])continue;
    const aNumeric=numeric.test(x[i]),bNumeric=numeric.test(y[i]);
    if(aNumeric!==bNumeric)return aNumeric?-1:1;
    return aNumeric?order(BigInt(x[i]),BigInt(y[i])):order(x[i],y[i]);
  }
  return order(x.length,y.length);
}
