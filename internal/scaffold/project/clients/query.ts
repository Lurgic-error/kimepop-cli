import {useQuery} from '@tanstack/react-query'
import type {Client,Options} from './client.mjs'
// Use a tenant, subject and grant revision as the principal cache key.
// Clear the QueryClient on logout or role changes.
export function useService<T>(client:Client,principal:string,id:string,options:Pick<Options,'path'|'query'>={}){
 if(!reads.has(id)) throw new TypeError('Only queries support automatic refetch')
 return useQuery<T>({
  queryKey:[principal,id,options],
  enabled:Boolean(principal),
  queryFn:async ({signal})=>(await client.call(id,{...options,signal})).json()
 })
}
const reads=new Set(@ROUTES@.filter(r=>r[1]==='GET').map(r=>r[0]))
