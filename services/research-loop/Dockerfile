# research-loop: GPT-Researcher behind POST /section (see README.md).
# Pinned by digest (python:3.12.14-slim, the 3.12-slim index on 2026-09-26): a rebuild never picks
# up a different base. Bump the tag and digest together.
FROM python:3.12.14-slim@sha256:f77ac9e44ae96ef2c90b8053ea08c31f8be030f824196b0ae4db6d462c84e51f

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PORT=8080

# Debian security fixes land faster than new base digests, and the Trivy gate blocks a deploy on any fixed HIGH:
# take them on every build.
RUN apt-get update \
    && apt-get upgrade -y --no-install-recommends \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY requirements.txt .
# CVE-2026-71428: unstructured>=0.24.0 is in requirements.txt.
# CVE-2026-112940: filelock>=4.2.1 must be forced with --no-deps — litellm and
# unstructured still declare filelock<4 (Python 3.10 floors); a normal upgrade
# is ResolutionImpossible. We run 3.12; both packages only use FileLock, not
# the vulnerable ReadWriteLock path.
RUN pip install --no-cache-dir -r requirements.txt \
    && pip install --no-cache-dir --no-deps --upgrade "filelock>=4.2.1"

COPY app.py loop.py ./
RUN useradd --create-home --uid 10001 loop && chown -R loop /app
USER loop

EXPOSE 8080
CMD ["sh", "-c", "exec uvicorn app:app --host 0.0.0.0 --port ${PORT}"]
