#!/bin/sh
set -eu

dataset_directory="${DATASETS_MOUNT:-/datasets}"
if [ ! -d "$dataset_directory" ]; then
  echo "Dataset folder missing. Set DATASETS_PATH in .env and recreate the container." >&2
  exit 1
fi

echo "Checking the local document index..."
python3 scripts/build_rag.py "$dataset_directory" --output /app/data --ensure
echo "Checking the independent golden evaluation datasets..."
python3 scripts/build_golden.py "$dataset_directory" --output /app/data --ensure
echo "Document index ready. Starting ELFMo Decision Lab on port ${PORT:-3000}."
exec node server.js
