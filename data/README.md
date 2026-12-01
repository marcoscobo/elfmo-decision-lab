# Private corpus

Document content and corpus metadata are intentionally excluded from the public repository.

Supply the authorised `rag-index.json.gz` here to enable search, or build an index from your own PDFs:

```sh
python3 scripts/build_rag.py /path/to/authorised-pdfs --output data
```

The hosted installation receives only `rag-index.enc`, encrypted with AES-256-GCM, with its key held in a server-only Vercel Secret. Vercel Authentication also protects the app. Do not upload corpus files to the public repository.
