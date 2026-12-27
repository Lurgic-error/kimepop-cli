using System;
using System.Collections.Generic;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
public sealed class Client : IDisposable {
 readonly HttpClient http=new HttpClient(new HttpClientHandler { AllowAutoRedirect=false,UseCookies=false });
 readonly Uri origin;
 static readonly Dictionary<string,(string,string)> routes = new(){
@CS@
 };
 public Client(Uri origin){
  if(origin.Scheme!="https"||origin.Host.Length==0||origin.UserInfo!=""||origin.Query!=""||origin.Fragment!="")throw new ArgumentException();
  this.origin=origin;
 }
 public HttpRequestMessage Request(string id,Dictionary<string,string> path,string? token,string? body=null){
  var (method,route)=routes[id];
  foreach(var part in path){
   var key="{"+part.Key+"}";
   if(!route.Contains(key)||!Regex.IsMatch(part.Value,@"\A[a-zA-Z0-9_~-]+\z"))throw new ArgumentException();
   route=route.Replace(key,part.Value);
  }
  var url=new Uri(origin,route);
  if(route.Contains("{")||url.Authority!=origin.Authority)throw new ArgumentException();
  var r=new HttpRequestMessage(new HttpMethod(method),url);
  if(token!=null)r.Headers.Authorization=new AuthenticationHeaderValue("Bearer",token);
  if(body!=null)r.Content=new StringContent(body,System.Text.Encoding.UTF8,"application/json");
  return r;
 }
 public Task<HttpResponseMessage> Call(HttpRequestMessage r,CancellationToken ct)=>http.SendAsync(r,ct);
 public void Dispose()=>http.Dispose();
}
