import {createHash} from 'node:crypto';
import {examplePlugin} from '../dist/shared/plugins.js';
import {pluginKind} from '../dist/shared/plugin-catalog.js';

export const catalogTool={...examplePlugin,id:'catalog-test-tool',name:'Catalog test tool',modes:['plan','build']};

export function catalogRelease(plugin=catalogTool){
  const bytes=JSON.stringify(plugin,null,2)+'\n';
  const {id,version,name,description,modes}=plugin;
  return {bytes,entry:{id,version,name,description,modes,
    selectedFiles:plugin.tools.some(tool=>tool.files==='selected'),
    kind:pluginKind(plugin),
    sha256:createHash('sha256').update(bytes).digest('hex'),
  }};
}

export function catalogFixtureResponse(req,res,release){
  res.setHeader('Content-Type','application/json');
  if(req.url==='/plugins/index.json'){
    res.end(JSON.stringify({format:'nuvora-catalog-v1',entries:[release.entry]}));
  }else if(req.url==='/plugins/manifests/'+release.entry.id+'/'+encodeURIComponent(release.entry.version)+'.json'){
    res.end(release.bytes);
  }else{
    res.statusCode=404;
    res.end('{}');
  }
}
