# ss-file-box: the locked box Moe's file scripts run in (see README.md for the threat model).
#   docker build -t ss-file-box apps/file-box
# Cloud Run runs the default command (box/server.py: one request, then the process exits). Locally the API starts one
# container per file job with `sleep infinity` as its command and runs each round with `docker exec` (file-maker/box.ts).
FROM python:3.12-slim-trixie

ENV DEBIAN_FRONTEND=noninteractive \
    PIP_NO_CACHE_DIR=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    NODE_PATH=/opt/node_modules \
    HOME=/tmp

# Security updates for the base image's own packages first (a fixed CVE in the base, e.g. zlib, blocks the Trivy
# gate otherwise), as apps/slide-render does.
RUN apt-get update \
 && apt-get upgrade -y \
 && apt-get install -y --no-install-recommends \
      libreoffice-calc libreoffice-impress libreoffice-writer \
      poppler-utils \
      fonts-liberation fonts-dejavu fonts-noto-core fonts-crosextra-carlito fonts-crosextra-caladea \
      nodejs npm \
 && rm -rf /var/lib/apt/lists/* /usr/share/doc/* /usr/share/man/*

RUN pip install \
      numpy==2.1.3 \
      openpyxl==3.1.5 \
      pandas==2.2.3 \
      xlsxwriter==3.2.0 \
      python-pptx==1.0.2 \
      matplotlib==3.9.2 \
      Pillow==13.0.0 \
      pdfplumber==0.11.9 \
      pdfminer.six==20251230

# image-size is pinned past its HIGH CVEs (2.0.3): pptxgenjs lists ^1.2.1 but its built code never requires it.
# @ironcalc/nodejs is the sheets engine (box/engine_values.mjs; the version packages/sheets-engine pins, MIT OR
# Apache-2.0). It runs here, on Debian, because IronCalc publishes no musl binary for the API's Alpine image.
RUN mkdir -p /opt/node_modules \
 && cd /opt \
 && printf '{"private":true,"overrides":{"image-size":"2.0.3"}}' > /opt/package.json \
 && npm install --no-audit --no-fund --prefix /opt exceljs@4.4.0 pptxgenjs@4.0.1 @ironcalc/nodejs@0.9.1 \
 && npm cache clean --force

# A matplotlib cache that does not need a writable HOME at build time.
RUN MPLCONFIGDIR=/opt/mplcache python -c "import matplotlib.pyplot" && chmod -R a+rX /opt/mplcache
ENV MPLCONFIGDIR=/tmp/mpl

RUN groupadd -g 1000 box && useradd -u 1000 -g 1000 -d /tmp -M -s /usr/sbin/nologin box \
 && mkdir -p /work/in /work/out && chmod 755 /work

# Root-owned and read-only to the box user: a script cannot change the checks or the server.
COPY box/ /opt/box/
RUN chown -R root:root /opt/box && chmod -R a+rX,go-w /opt/box && chmod a+x /opt/box/*.sh

WORKDIR /tmp
EXPOSE 8080
# The python base image sets GPG_KEY (the release signer's public key id, not a secret) and PYTHON_SHA256;
# drop them so a script that greps the env for KEY/TOKEN finds nothing at all.
ENTRYPOINT ["/usr/bin/env", "-u", "GPG_KEY", "-u", "PYTHON_SHA256"]
CMD ["python", "-I", "/opt/box/server.py"]
