FROM python:3.11-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1

WORKDIR /app

RUN apt-get update \
    && apt-get install -y --no-install-recommends git \
    && git config --system core.autocrlf true \
    && git config --system --add safe.directory '/workspace/*' \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd --system tracegraph \
    && useradd --system --gid tracegraph --create-home tracegraph \
    && mkdir -p /app/data \
    && chown -R tracegraph:tracegraph /app

COPY requirements.txt .
RUN pip install --no-cache-dir --upgrade pip setuptools \
    && pip install --no-cache-dir -r requirements.txt

COPY --chown=tracegraph:tracegraph app ./app

USER tracegraph

EXPOSE 8000

CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]
