import java.net.URI
import java.net.http.*
import java.time.Duration

class Client(private val origin:URI,private val http:HttpClient){
 private val routes=mapOf<String,Pair<String,String>>(
@KOTLIN@
 )
 init{
  require(origin.scheme=="https" && origin.host!=null && origin.userInfo==null && origin.query==null && origin.fragment==null && http.followRedirects()==HttpClient.Redirect.NEVER)
 }
 fun request(id:String,params:Map<String,String>,token:String?,body:ByteArray?=null):HttpRequest{
  val (method,route)=routes.getValue(id)
  var path=route
  for((key,value) in params){
   require(path.contains("{$key}") && Regex("[a-zA-Z0-9_~-]+").matches(value))
   path=path.replace("{$key}",value)
  }
  val url=origin.resolve(path)
  require(origin.rawAuthority==url.rawAuthority)
  val b=HttpRequest.newBuilder(url).timeout(Duration.ofSeconds(30))
  if(token!=null)b.header("Authorization","Bearer "+token)
  if(body!=null)b.header("Content-Type","application/json")
  return b.method(method,body?.let{HttpRequest.BodyPublishers.ofByteArray(it)} ?: HttpRequest.BodyPublishers.noBody()).build()
 }
 fun call(request:HttpRequest):HttpResponse<ByteArray> = http.send(request,HttpResponse.BodyHandlers.ofByteArray())
}
