FROM python:3.12.16-slim-bookworm@sha256:44cf1793efa7c7a476bb0f2cff81443f4a072c90c1cb127e2924933daa3e8c64
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 LITELLM_LOCAL_MODEL_COST_MAP=True
WORKDIR /app
COPY requirements.lock .
RUN --mount=type=cache,target=/root/.cache/pip python -m pip install --only-binary=:all: -r requirements.lock
COPY --from=pageindex_src /pyproject.toml /README.md /LICENSE /tmp/pageindex/
COPY --from=pageindex_src /pageindex /tmp/pageindex/pageindex
RUN python -m pip install --no-index --no-build-isolation --no-deps /tmp/pageindex && rm -rf /tmp/pageindex && python -m pip check
COPY app.py test_offline.py ./
RUN install -d -o 1000 -g 1000 /data
USER 1000:1000
EXPOSE 8000
CMD ["python", "-m", "uvicorn", "app:app", "--host", "0.0.0.0", "--port", "8000"]
