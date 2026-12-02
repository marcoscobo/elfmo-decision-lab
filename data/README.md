# Private generated index

Dataset content and corpus metadata are excluded from Git and the Docker build context.

For normal use, set `DATASETS_PATH` in `.env` and run `docker compose up --build -d`. The container builds its own index in the private `rag-index` Docker volume before starting the app. It reuses that index while the source inventory and builder match.

For development without Docker:

```sh
python3 scripts/build_rag.py /absolute/path/to/consortium-datasets --output data --ensure
```

This produces `rag-index.json.gz` and `corpus-manifest.json` locally. Never publish them to the public repository. The protected hosted installation receives only `rag-index.enc`, encrypted with AES-256-GCM; its key is held in a server-only Vercel Secret. See the root README for deployment and access requirements.

Golden evaluations are prepared separately with `python3 scripts/build_golden.py /absolute/path/to/consortium-datasets --output data --ensure`. References never enter the RAG index. For hosted use, encrypt and supply `golden-datasets.enc` alongside `rag-index.enc`, using the same server-only corpus key. Never publish either plaintext archive or its manifests.
