import Foundation

public final class Client: NSObject, URLSessionTaskDelegate {
 private let origin: URL
 private static let routes: [[String]] = @SWIFT@
 public init(origin: URL) throws {
   guard origin.scheme=="https",origin.host != nil,origin.user==nil,origin.password==nil,origin.query==nil,origin.fragment==nil else { throw URLError(.badURL) }
   self.origin=origin
 }
 public func request(_ id:String, path:[String:String],token:String?,body:Data?=nil) throws -> URLRequest {
   guard let row=Self.routes.first(where:{$0[0]==id}) else {throw URLError(.badURL)}
   var route=row[2]
   for (key,value) in path {
     let name="{"+key+"}"
     guard route.contains(name), value.range(of:"^[a-zA-Z0-9_~-]+$",options:.regularExpression) != nil else {throw URLError(.badURL)}
     route=route.replacingOccurrences(of:name,with:value)
   }
   guard !route.contains("{"), var parts=URLComponents(url:origin,resolvingAgainstBaseURL:false) else {throw URLError(.badURL)}
   parts.path=route
   guard let url=parts.url else {throw URLError(.badURL)}
   var r=URLRequest(url:url,timeoutInterval:30)
   r.httpMethod=row[1];r.httpBody=body
   if let token {r.setValue("Bearer "+token,forHTTPHeaderField:"Authorization")}
   if body != nil {r.setValue("application/json",forHTTPHeaderField:"Content-Type")}
   return r
 }
 public func call(_ request:URLRequest) async throws -> (Data,URLResponse){
   try await URLSession.shared.data(for:request,delegate:self)
 }
 public func urlSession(_ session:URLSession,task:URLSessionTask,willPerformHTTPRedirection response:HTTPURLResponse,newRequest request:URLRequest,completionHandler:@escaping @Sendable (URLRequest?)->Void){completionHandler(nil)}
}
