# Minimal text-embeddings-inference compatible server (POST /embed) for bge-m3 dense vectors,
# int8 ONNX on CPU. Preview only: runs on Legion, no data leaves the machine.
import json, os, numpy as np, onnxruntime as ort
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from tokenizers import Tokenizer
from huggingface_hub import hf_hub_download
REPO=os.environ.get("MODEL_REPO","Xenova/bge-m3"); FILE=os.environ.get("MODEL_FILE","onnx/model_quantized.onnx")
MAXLEN=int(os.environ.get("MAX_LEN","512"))
tok=Tokenizer.from_file(hf_hub_download(REPO,"tokenizer.json")); tok.enable_truncation(MAXLEN); tok.enable_padding()
so=ort.SessionOptions(); so.intra_op_num_threads=int(os.environ.get("THREADS","4")); so.inter_op_num_threads=1
sess=ort.InferenceSession(hf_hub_download(REPO,FILE),so,providers=["CPUExecutionProvider"])
names=[i.name for i in sess.get_inputs()]
def embed(texts):
    out=[]
    for i in range(0,len(texts),8):
        enc=tok.encode_batch(texts[i:i+8])
        ids=np.array([e.ids for e in enc],dtype=np.int64); am=np.array([e.attention_mask for e in enc],dtype=np.int64)
        feed={"input_ids":ids,"attention_mask":am}
        if "token_type_ids" in names: feed["token_type_ids"]=np.zeros_like(ids)
        h=sess.run(None,feed)[0][:,0]
        h=h/np.linalg.norm(h,axis=1,keepdims=True)
        out.extend(h.astype(float).round(6).tolist())
    return out
class H(BaseHTTPRequestHandler):
    def log_message(self,*a): pass
    def _send(self,code,obj):
        b=json.dumps(obj).encode(); self.send_response(code); self.send_header("content-type","application/json"); self.send_header("content-length",str(len(b))); self.end_headers(); self.wfile.write(b)
    def do_GET(self): self._send(200,{"model":REPO,"dimensions":1024}) if self.path in("/health","/info") else self._send(404,{})
    def do_POST(self):
        if self.path!="/embed": return self._send(404,{})
        try:
            body=json.loads(self.rfile.read(int(self.headers.get("content-length","0"))))
            inp=body.get("inputs"); inp=[inp] if isinstance(inp,str) else inp
            self._send(200,embed(inp))
        except Exception as e: self._send(400,{"error":str(e)[:200]})
ThreadingHTTPServer(("0.0.0.0",8080),H).serve_forever()
