const routes = new Map(@ROUTES@.map(([id,method,path])=>[id,{method,path}]))
export class ApiError extends Error {
  constructor(status){super('Service returned HTTP '+status);this.status=status}
}
export class Client {
  constructor(origin,{token,retries=0,fetch=globalThis.fetch}={}){
    const url=new URL(origin)
    if(url.protocol!=='https:'||url.username||url.password||url.pathname!=='/'||url.search||url.hash)throw new TypeError('HTTPS origin required')
    if(!Number.isInteger(retries)||retries<0||retries>5)throw new RangeError('Invalid retry count')
    this.origin=url.origin;this.token=token;this.retries=retries;this.fetch=fetch.bind(globalThis)
  }
  async call(id,{path={},query={},body,idempotencyKey,signal}={}){
    const op=routes.get(id)
    if(!op)throw new TypeError('Unknown operation')
    const used=new Set()
    const route=op.path.replace(/\{([^}]+)\}/g,(_,key)=>{
      const v=path[key]
      if(typeof v!=='string'||!v||v==='.'||v==='..'||/[\\/%\x00-\x1f]/.test(v))throw new TypeError('Invalid identifier')
      used.add(key)
      return encodeURIComponent(v)
    })
    if(used.size!==Object.keys(path).length)throw new TypeError('Unexpected identifier')
    const url=new URL(this.origin+route)
    if(url.origin!==this.origin)throw new TypeError('Unexpected origin')
    for(const [key,v] of Object.entries(query))for(const item of [v].flat())url.searchParams.append(key,item)
    const headers={}
    let payload=body
    if(body!==undefined&&!(body instanceof FormData)){payload=JSON.stringify(body);headers['Content-Type']='application/json'}
    if(idempotencyKey)headers['Idempotency-Key']=idempotencyKey
    let refreshed=false,remaining=this.retries
    const authorize=async refresh=>{const value=await this.token(refresh);if(!value)throw new Error('Sign in required');headers.Authorization='Bearer '+value}
    if(this.token)await authorize(false)
    for(;;){
      const response=await this.fetch(url,{method:op.method,headers:{...headers},body:payload,signal,credentials:'omit',redirect:'error'})
      if(response.ok)return response
      await response.body?.cancel()
      if(response.status===401&&this.token&&!refreshed){refreshed=true;await authorize(true);continue}
      if((op.method==='GET'||idempotencyKey)&&[429,502,503,504].includes(response.status)&&remaining>0){
        await new Promise(resolve=>setTimeout(resolve,100*2**(this.retries-remaining--)))
        continue
      }
      throw new ApiError(response.status)
    }
  }
  async *pages(id,options={},limit=50){
    if(!Number.isInteger(limit)||limit<1||limit>100)throw new RangeError('Invalid page size')
    for(let page=1;page<=1000000;page++){
      const result=await (await this.call(id,{...options,query:{...options.query,page,limit}})).json()
      if(!Array.isArray(result.data))throw new TypeError('Expected a collection')
      yield result.data
      if(result.data.length<limit||page*limit>=result.meta?.total)return
    }
  }
  upload(id,file,filename,options={}){
    if(!(file instanceof Blob)||file.size>8388608||!filename||/[\\/\r\n]/.test(filename))throw new TypeError('Invalid file')
    const body=new FormData();body.append('file',file,filename)
    return this.call(id,{...options,body})
  }
}
