// Local stand-in for Firebase Auth + Realtime DB (dummy data only). Never talks to the real project.
// Extended for PR #6: stores sr-lighting/conflicts/<id>, can deny conflict writes, can hide ETag, logs headers.
const http=require('http'),fs=require('fs'),path=require('path');
const PORT=+process.env.PORT||8796, APPDIR=process.env.APPDIR, ROOT='sr-lighting/v1';
let store=null, rev=0, etag='"e0"', clients=[], log=[], down=false, conflicts={}, denyConflicts=false, hideEtag=false, raceOnce=false;
const TEST_PW='TEST-dummy-pw';
function cors(res){res.setHeader('Access-Control-Allow-Origin','*');res.setHeader('Access-Control-Allow-Headers','*');
 res.setHeader('Access-Control-Allow-Methods','GET,PUT,POST,PATCH,DELETE,OPTIONS');res.setHeader('Access-Control-Expose-Headers','ETag');}
function body(req){return new Promise(r=>{let b='';req.on('data',c=>b+=c);req.on('end',()=>r(b));});}
function bump(){rev++;etag='"e'+rev+'"';clients.forEach(c=>{try{c.write('event: put\ndata: '+JSON.stringify({path:'/',data:null})+'\n\n');}catch(e){}});}
http.createServer(async(req,res)=>{
 cors(res); const u=new URL(req.url,'http://x');
 if(req.method==='OPTIONS'){res.writeHead(204);return res.end();}
 if(u.pathname==='/__state'){res.setHeader('content-type','application/json');return res.end(JSON.stringify({store,rev,log,conflicts}));}
 if(u.pathname==='/__reset'){store=null;rev=0;etag='"e0"';log=[];down=false;conflicts={};denyConflicts=false;hideEtag=false;raceOnce=false;return res.end('ok');}
 if(u.pathname==='/__seed'){store=JSON.parse(await body(req));bump();return res.end('ok');}
 if(u.pathname==='/__legacyput'){store=JSON.parse(await body(req));bump();log.push('LEGACY PUT rev='+store.rev+' t2='+JSON.stringify(store.sites[1]&&store.sites[1].notes));return res.end('ok');}
 if(u.pathname==='/__down'){down=u.searchParams.get('v')==='1';return res.end('ok');}
 if(u.pathname==='/__denyconflicts'){denyConflicts=u.searchParams.get('v')==='1';return res.end('ok');}
 if(u.pathname==='/__hideetag'){hideEtag=u.searchParams.get('v')==='1';return res.end('ok');}
 if(u.pathname==='/__raceonce'){raceOnce=true;return res.end('ok');}
 if(u.pathname.startsWith('/identity/')){
   const b=JSON.parse(await body(req)||'{}'); res.setHeader('content-type','application/json');
   if(b.password!==TEST_PW){res.statusCode=400;return res.end(JSON.stringify({error:{message:'INVALID_LOGIN_CREDENTIALS'}}));}
   return res.end(JSON.stringify({idToken:'tok1',refreshToken:'ref1',expiresIn:'3600'}));
 }
 if(u.pathname.startsWith('/securetoken/')){res.setHeader('content-type','application/json');
   return res.end(JSON.stringify({id_token:'tok'+Date.now(),refresh_token:'ref1',expires_in:'3600'}));}
 const cm=u.pathname.match(/^\/sr-lighting\/conflicts\/([^/]+)\.json$/);
 if(cm){
   if(!u.searchParams.get('auth')){res.statusCode=401;return res.end('{}');}
   if(denyConflicts){log.push('CONFLICT PUT denied 401');res.statusCode=401;return res.end(JSON.stringify({error:'Permission denied'}));}
   if(req.method==='PUT'){conflicts[decodeURIComponent(cm[1])]=JSON.parse(await body(req));log.push('CONFLICT PUT');res.setHeader('content-type','application/json');return res.end('{}');}
   res.setHeader('content-type','application/json');return res.end(JSON.stringify(conflicts[decodeURIComponent(cm[1])]||null));
 }
 if(u.pathname==='/'+ROOT+'.json'){
   if(down){res.statusCode=503;return res.end('down');}
   if(!u.searchParams.get('auth')){res.statusCode=401;return res.end(JSON.stringify({error:'Permission denied'}));}
   if((req.headers.accept||'').includes('text/event-stream')){
     res.writeHead(200,{'content-type':'text/event-stream','cache-control':'no-cache'});
     res.write('event: put\ndata: '+JSON.stringify({path:'/',data:store})+'\n\n'); clients.push(res);
     req.on('close',()=>{clients=clients.filter(c=>c!==res);}); return;
   }
   if(req.method==='GET'){res.setHeader('content-type','application/json');
     if(!hideEtag && req.headers['x-firebase-etag']) res.setHeader('ETag',etag);
     log.push('GET'+(req.headers['x-firebase-etag']?' etag-req':''));return res.end(JSON.stringify(store));}
   if(req.method==='PUT'){
     const raw=await body(req);
     if(raceOnce){ // simulate another device writing between this client's GET and PUT
       raceOnce=false; const s=JSON.parse(JSON.stringify(store)); s.client=(s.client||'')+' (raced)'; store=s; bump(); log.push('RACE write injected');
     }
     const im=req.headers['if-match'];
     if(im&&im!==etag){log.push('PUT-412 if-match='+im+' etag='+etag);res.statusCode=412;res.setHeader('ETag',etag);return res.end(JSON.stringify(store));}
     store=JSON.parse(raw); bump(); log.push('PUT if-match='+(im||'none')+' rev='+(store&&store.rev)+' by='+(store&&store.updatedBy)+' t2='+JSON.stringify(((store&&store.sites)||[])[1]&&store.sites[1].notes)+' t1note='+JSON.stringify(store&&store.current&&store.current.results&&store.current.results.t1&&store.current.results.t1.note));
     res.setHeader('content-type','application/json');res.setHeader('ETag',etag);return res.end(raw);
   }
 }
 let f=path.join(APPDIR,u.pathname==='/'?'index.html':u.pathname);
 if(fs.existsSync(f)&&fs.statSync(f).isFile()){
   const ext=path.extname(f);const mt={'.html':'text/html','.js':'text/javascript'}[ext]||'application/octet-stream';
   res.writeHead(200,{'content-type':mt,'cache-control':'no-cache'});return res.end(fs.readFileSync(f));
 }
 res.statusCode=404;res.end('nf');
}).listen(PORT,'127.0.0.1',()=>console.log('mock on',PORT));
