export interface Options {
 path?:Record<string,string>
 query?:Record<string,string|number|boolean|Array<string|number>>
 body?:unknown
 idempotencyKey?:string
 signal?:AbortSignal
}
export class ApiError extends Error { status:number }
export class Client {
 constructor(origin:string,config?:{token?:(refresh:boolean)=>Promise<string>,retries?:number,fetch?:typeof fetch})
 call(id:string,options?:Options):Promise<Response>
 pages<T>(id:string,options?:Options,limit?:number):AsyncIterable<T[]>
 upload(id:string,file:Blob,filename:string,options?:Options):Promise<Response>
}
