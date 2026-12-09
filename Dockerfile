# One container: builds the front end, then serves it and the API from FastAPI.
FROM node:22-slim AS web
WORKDIR /web
COPY frontend/package*.json ./
RUN npm ci
COPY frontend/ ./
RUN npm run build

FROM python:3.12-slim
WORKDIR /app
COPY backend/requirements.txt backend/
RUN pip install --no-cache-dir -r backend/requirements.txt
COPY backend/ backend/
COPY --from=web /web/dist frontend/dist
ENV MANIFEST_DATA=/data
VOLUME /data
EXPOSE 8000
CMD ["sh", "-c", "if [ -n \"$DATABASE_URL\" ]; then alembic -c backend/alembic.ini upgrade head; fi && python -m uvicorn app.main:app --app-dir backend --host 0.0.0.0 --port ${PORT:-8000} --proxy-headers --forwarded-allow-ips='*'"]
