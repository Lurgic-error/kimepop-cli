import json
import re
from urllib.parse import quote, urlsplit
from urllib.request import Request, build_opener, HTTPRedirectHandler

ROUTES = {key:(method,path) for key,method,path in @ROUTES@}

class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self,*args):
        return None

class Client:
    def __init__(self,origin):
        url=urlsplit(origin)
        if url.scheme!='https' or not url.hostname or url.username is not None or url.query or url.fragment or url.path not in ('','/'):
            raise ValueError('HTTPS origin required')
        self.origin=origin.rstrip('/')
    def request(self,operation,path=None,token=None,body=None):
        method,template=ROUTES[operation]
        params=dict(path or {})
        def segment(match):
            value=params.pop(match.group(1),'')
            if not value or value in ('.','..') or re.search(r'[\\/%\x00-\x1f]',value):
                raise ValueError('Invalid path value')
            return quote(value,safe='')
        url=self.origin+re.sub(r'\{([^}]+)\}',segment,template)
        if params:
            raise ValueError('Unexpected path value')
        headers={'Authorization':'Bearer '+token} if token else {}
        if body is not None:
            headers['Content-Type']='application/json'
        return Request(url,headers=headers,method=method,data=json.dumps(body).encode() if body is not None else None)
    def call(self,*args,**kwargs):
        return build_opener(NoRedirect()).open(self.request(*args,**kwargs),timeout=30)
