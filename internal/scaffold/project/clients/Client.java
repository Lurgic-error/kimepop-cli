import java.net.URI;
import java.net.http.*;
import java.time.Duration;
import java.util.*;
import java.io.IOException;
public final class Client {
  private final URI origin;
  private final HttpClient http;
  private static final Map<String,String[]> routes = new HashMap<>();
  static {
@JAVA@
  }
  public Client(URI origin,HttpClient http){
    if(!"https".equals(origin.getScheme())||origin.getHost()==null||origin.getUserInfo()!=null||origin.getQuery()!=null||origin.getFragment()!=null||http.followRedirects()!=HttpClient.Redirect.NEVER)throw new IllegalArgumentException();
    this.origin=origin;this.http=http;
  }
  public HttpRequest request(String id,Map<String,String> params,String token,byte[] body){
    var route=Objects.requireNonNull(routes.get(id));
    var path=route[1];
    for(var e:params.entrySet()){
      var key="{"+e.getKey()+"}";
      if(!path.contains(key)||!e.getValue().matches("[a-zA-Z0-9_~-]+"))throw new IllegalArgumentException();
      path=path.replace(key,e.getValue());
    }
    var url=origin.resolve(path);
    if(!origin.getRawAuthority().equals(url.getRawAuthority()))throw new IllegalArgumentException();
    var b=HttpRequest.newBuilder(url).timeout(Duration.ofSeconds(30));
    if(token!=null)b.header("Authorization","Bearer "+token);
    if(body!=null)b.header("Content-Type","application/json");
    return b.method(route[0],body==null?HttpRequest.BodyPublishers.noBody():HttpRequest.BodyPublishers.ofByteArray(body)).build();
  }
  public HttpResponse<byte[]> call(HttpRequest request)throws IOException,InterruptedException{
    return http.send(request,HttpResponse.BodyHandlers.ofByteArray());
  }
}
