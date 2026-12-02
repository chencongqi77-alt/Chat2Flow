FROM python:3.12.16-slim-bookworm@sha256:44cf1793efa7c7a476bb0f2cff81443f4a072c90c1cb127e2924933daa3e8c64
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
WORKDIR /app
COPY requirements.lock .
RUN --mount=type=cache,target=/root/.cache/pip python -m pip install --only-binary=:all: -r requirements.lock
# Package the exact local checkout entirely inside the build container.
COPY --from=deal_survey /pyproject.toml /README.md /tmp/deal_survey/
COPY --from=deal_survey /src /tmp/deal_survey/src
RUN python -m pip install --no-index --no-build-isolation --no-deps /tmp/deal_survey && rm -rf /tmp/deal_survey && python -m pip check
COPY --from=catalog_index /index.json ./catalog/index.json
COPY --from=catalog_supplement /surveys-2026.json ./catalog/surveys-2026.json
COPY --from=catalog_supplement /surveys-2026-batch2.json ./catalog/surveys-2026-batch2.json
COPY *.py ./
COPY verified_reference_sources.json ./
RUN install -d -o 1000 -g 1000 /data
USER 1000:1000
EXPOSE 8000
CMD ["python", "-m", "uvicorn", "app:app", "--host", "0.0.0.0", "--port", "8000"]
