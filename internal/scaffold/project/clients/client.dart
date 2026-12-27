import 'dart:io';
import 'dart:convert';
class Client {
 final Uri origin;
 final HttpClient http;
 static const routes=<List<String>>@DART@;
 Client(this.origin,this.http){
  if(origin.scheme!='https'||origin.host.isEmpty||origin.userInfo.isNotEmpty||origin.hasQuery||origin.hasFragment)throw ArgumentError();
 }
 Future<HttpClientResponse> call(String id,Map<String,String> params,{String? token,Object? body}) async{
  final route=routes.singleWhere((r)=>r.first==id);
  var path=route[2];
  for(final entry in params.entries){
   final key='{'+entry.key+'}';
   if(!path.contains(key)||!RegExp(r'^[a-zA-Z0-9_~-]+$').hasMatch(entry.value))throw ArgumentError();
   path=path.replaceAll(key,entry.value);
  }
  if(path.contains('{'))throw ArgumentError();
  final request=await http.openUrl(route[1],origin.replace(path:path));
  request.followRedirects=false;
  if(token!=null)request.headers.set(HttpHeaders.authorizationHeader,'Bearer $token');
  if(body!=null){request.headers.contentType=ContentType.json;request.add(utf8.encode(jsonEncode(body)));}
  return request.close();
 }
}
