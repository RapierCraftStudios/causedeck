FROM python:3.12-slim
RUN pip install --no-cache-dir onnxruntime==1.20.1 tokenizers==0.21.0 numpy==2.2.1 huggingface_hub==0.27.0
COPY server.py /srv/server.py
ENV HF_HOME=/models
CMD ["python","/srv/server.py"]
