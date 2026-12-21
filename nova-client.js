/* Browser adapter for Kaplya-demo.html.
   Load after Socket.IO client: <script src="/socket.io/socket.io.js"></script>
   Then include this file and call Nova.connect(token). */
(() => {
  const api = (window.NOVA_API || "").replace(/\/$/,"");
  let token = localStorage.getItem("nova_token") || "";
  let socket = null;
  const headers = () => ({ "Content-Type":"application/json", ...(token?{Authorization:`Bearer ${token}`}:{}) });
  async function request(url, options={}) {
    const r=await fetch(api+url,{...options,headers:{...headers(),...(options.headers||{})}});
    const data=await r.json().catch(()=>({}));
    if(!r.ok) throw new Error(data.error||`HTTP ${r.status}`);
    return data;
  }
  const clone=x=>x==null?x:JSON.parse(JSON.stringify(x));
  const rid=()=>crypto.randomUUID().replace(/-/g,"");
  const listeners=new Set();
  const changed=()=>listeners.forEach(f=>f());
  const docCache=new Map();
  async function getDoc(path){const r=await request(`/api/docs/doc?path=${encodeURIComponent(path)}`);return r;}
  function snapshot(path,exists,data){return{id:path.split("/").pop(),exists:!!exists,data:()=>clone(data),metadata:{fromCache:false,hasPendingWrites:false}};}
  function doc(path){
    return {id:path.split("/").pop(),path,
      get:async()=>{const r=await getDoc(path);return snapshot(path,r.exists,r.data);},
      set:async data=>{await request("/api/docs/doc",{method:"PUT",body:JSON.stringify({path,data})});changed();},
      update:async data=>{await request("/api/docs/doc",{method:"PATCH",body:JSON.stringify({path,data})});changed();},
      delete:async()=>{await request(`/api/docs/doc?path=${encodeURIComponent(path)}`,{method:"DELETE"});changed();},
      onSnapshot:fn=>{let active=true,last="";const pull=async()=>{try{const r=await getDoc(path);const s=JSON.stringify([r.exists,r.data]);if(active&&s!==last){last=s;fn(snapshot(path,r.exists,r.data));}}catch(e){if(active)console.error(e);}};pull();const f=()=>pull();listeners.add(f);return()=>{active=false;listeners.delete(f);};},
      collection:name=>collection(path+"/"+name)
    };
  }
  function collection(prefix,query={}){
    const fetchDocs=async()=>{const r=await request(`/api/docs?prefix=${encodeURIComponent(prefix+"/")}`);let docs=r.docs.map(x=>({id:x.path.split("/").pop(),data:()=>clone(x.data),exists:true,metadata:{}}));if(query.order)docs.sort((a,b)=>(a.data()[query.order.field]-b.data()[query.order.field])*(query.order.dir==="desc"?-1:1));if(query.limit)docs=docs.slice(0,query.limit);return{docs,size:docs.length,empty:!docs.length,metadata:{fromCache:false}};};
    return {path:prefix,doc:id=>doc(prefix+"/"+(id||rid())),
      orderBy:(field,dir="asc")=>collection(prefix,{...query,order:{field,dir}}),
      limit:n=>collection(prefix,{...query,limit:n}),
      get:fetchDocs,
      add:async data=>{const ref=doc(prefix+"/"+rid());await ref.set(data);return ref;},
      onSnapshot:fn=>{let active=true,last="";const pull=async()=>{try{const s=await fetchDocs();const key=JSON.stringify(s.docs.map(d=>[d.id,d.data()]));if(active&&key!==last){last=key;fn(s);}}catch(e){if(active)console.error(e);}};pull();const f=()=>pull();listeners.add(f);return()=>{active=false;listeners.delete(f);};}
    };
  }
  const db={doc,collection};
  const user={
    me:async()=>{const r=await request("/api/auth/me");return r.user;},
    profiles:async ids=>{const out={};await Promise.all(ids.map(async id=>{try{const r=await request(`/api/users/${encodeURIComponent(id)}`);out[id]={name:r.user.name,avatarUrl:r.user.avatar?assetUrl(r.user.avatar):null};}catch{}}));return out;},
    search:async q=>(await request(`/api/users/search?q=${encodeURIComponent(q)}`)).users,
    can:async()=>true
  };
  function assetUrl(id){return `${api}/api/assets/${encodeURIComponent(id)}`;}
  const assets={
    upload:async file=>{const form=new FormData();form.append("file",file);const r=await fetch(api+"/api/assets",{method:"POST",headers:token?{Authorization:`Bearer ${token}`}:{},body:form});const d=await r.json();if(!r.ok)throw new Error(d.error||"Не удалось загрузить файл");return d;},
    delete:async id=>request(`/api/assets/${encodeURIComponent(id)}`,{method:"DELETE"}),
    list:async()=>[]
  };
  const room={
    presence:async()=>{},
    emit:async(topic,data)=>{if(topic==="typing")socket?.emit("typing",data);},
    onPeers:fn=>{const update=()=>fn({peers:[],joined:[],left:[],updated:[]});update();return()=>{};},
    on:(topic,fn)=>{if(topic==="typing")socket?.on("typing",fn);return()=>socket?.off(topic,fn);}
  };
  const Nova={
    db,user,assets,room,
    setToken(value){token=value||"";if(token)localStorage.setItem("nova_token",token);else localStorage.removeItem("nova_token");},
    async register({email,password,name}){const r=await request("/api/auth/register",{method:"POST",body:JSON.stringify({email,password,name})});this.setToken(r.token);return r.user;},
    async login({email,password}){const r=await request("/api/auth/login",{method:"POST",body:JSON.stringify({email,password})});this.setToken(r.token);return r.user;},
    logout(){this.setToken("");socket?.disconnect();socket=null;},
    async connect(value){if(value)this.setToken(value);if(!token)throw new Error("Сначала войдите в аккаунт");socket?.disconnect();socket=window.io(api||undefined,{auth:{token}});socket.on("doc:changed",changed);return this;},
    profile:async data=>request("/api/profile",{method:"PATCH",body:JSON.stringify(data)}),
    assetUrl
  };
  window.Nova=Nova;
})();