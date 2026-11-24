FROM python:3.12-slim
WORKDIR /worker
COPY workers/voice/requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY workers/voice/ .
CMD ["python", "main.py"]
