#!/usr/bin/env python3
"""Prepare private evaluation datasets separately from the retrieval index.

Only a dedicated Goldens directory at the dataset root is enabled. Expected
answers and any historical generated answers or labels are never RAG evidence.
"""

import argparse
import csv
import datetime
import gzip
import hashlib
import json
import os
import re
import tempfile
import unicodedata
from pathlib import Path


VERSION = 1
DIRECTORIES = {'goldens', 'golden_datasets', 'golden-datasets'}
FORMATS = {'.csv', '.json', '.jsonl'}
CONFIG = {'version': VERSION, 'formats': sorted(FORMATS),
          'directories': sorted(DIRECTORIES),
          'implementationSha256': hashlib.sha256(Path(__file__).read_bytes()).hexdigest()}
MAX_QUESTIONS = 5000


def discover(corpus, output=None):
    corpus = corpus.resolve()
    if not corpus.is_dir():
        raise ValueError(f'Dataset folder does not exist: {corpus}')
    roots = [corpus] if corpus.name.casefold() in DIRECTORIES else sorted(
        child for child in corpus.iterdir()
        if child.is_dir() and not child.is_symlink() and child.name.casefold() in DIRECTORIES)
    output = output.resolve() if output is not None else None
    found = []
    for root in roots:
        for directory, names, filenames in os.walk(root, followlinks=False):
            folder = Path(directory)
            names[:] = sorted(name for name in names
                              if not name.startswith('.') and not (folder / name).is_symlink()
                              and (output is None or (folder / name).resolve() != output))
            for name in sorted(filenames):
                path = folder / name
                if path.suffix.casefold() in FORMATS and not path.is_symlink() and not name.startswith('.'):
                    found.append(path)
    return sorted(found, key=lambda source: source.relative_to(corpus).as_posix())


def slug(value):
    folded = unicodedata.normalize('NFKD', value).encode('ascii', 'ignore').decode().casefold()
    return re.sub(r'[^a-z0-9]+', '-', folded).strip('-') or 'dataset'


def display_name(path):
    name = re.sub(r'^golden[_ -]*(?:data[_ -]*set)?[_ -]*', '', path.stem, flags=re.I)
    return re.sub(r'[_-]+', ' ', name).strip().title() or 'Golden dataset'


def read_rows(path):
    """Accept question/answer rows; ignore previous outputs and labels."""
    with path.open(encoding='utf-8-sig', newline='') as handle:
        if path.suffix.casefold() == '.csv':
            sample = handle.read(8192)
            handle.seek(0)
            try:
                delimiter = csv.Sniffer().sniff(sample, delimiters=',;\t').delimiter
            except csv.Error:
                delimiter = ','
            reader = csv.DictReader(handle, delimiter=delimiter)
            if not reader.fieldnames or 'question' not in reader.fieldnames or not ({'answer', 'referenceAnswer'} & set(reader.fieldnames)):
                raise ValueError('CSV requires question and answer (or referenceAnswer) columns')
            return list(reader), None
        if path.suffix.casefold() == '.jsonl':
            rows = [json.loads(line) for line in handle if line.strip()]
            return rows, None
        value = json.load(handle)
        if isinstance(value, dict):
            return value.get('questions'), value.get('name')
        return value, None


def inspect_source(path, corpus):
    source = path.relative_to(corpus).as_posix()
    rows, name = read_rows(path)
    if not isinstance(rows, list) or not rows or len(rows) > MAX_QUESTIONS:
        raise ValueError(f'Expected between 1 and {MAX_QUESTIONS} question rows')
    if name is not None and (not isinstance(name, str) or not name.strip() or len(name) > 200):
        raise ValueError('Dataset name must be a nonempty string of at most 200 characters')
    identifier = slug(path.stem) + '-' + hashlib.sha256(source.encode()).hexdigest()[:8]
    questions, seen = [], set()
    for number, row in enumerate(rows, 1):
        if not isinstance(row, dict):
            raise ValueError(f'Row {number}: expected a question/answer object')
        question = row.get('question')
        reference = row.get('referenceAnswer', row.get('answer'))
        if not isinstance(question, str) or not 3 <= len(question.strip()) <= 2000:
            raise ValueError(f'Row {number}: question must contain 3 to 2000 characters')
        if not isinstance(reference, str) or not 1 <= len(reference.strip()) <= 50000:
            raise ValueError(f'Row {number}: answer must contain 1 to 50000 characters')
        question, reference = question.strip(), reference.strip()
        question_id = row.get('id') or f'q{number:04d}-' + hashlib.sha256(question.encode()).hexdigest()[:10]
        if not isinstance(question_id, str) or not question_id.strip() or len(question_id) > 200:
            raise ValueError(f'Row {number}: id must contain 1 to 200 characters')
        if question_id in seen:
            raise ValueError(f'Row {number}: duplicate question id')
        seen.add(question_id)
        questions.append({'id': question_id, 'question': question, 'referenceAnswer': reference})
    dataset = {'id': identifier, 'name': name.strip() if name else display_name(path),
               'sourceFile': source, 'questionCount': len(questions), 'questions': questions}
    dataset['revision'] = hashlib.sha256(json.dumps(
        [CONFIG, source, dataset], ensure_ascii=False, sort_keys=True,
        separators=(',', ':')).encode()).hexdigest()[:16]
    return dataset


def atomic_write(path, data):
    with tempfile.NamedTemporaryFile(dir=path.parent, prefix='.' + path.name + '-', delete=False) as handle:
        temporary = Path(handle.name)
        try:
            handle.write(data)
            handle.flush()
            os.fsync(handle.fileno())
            handle.close()
            temporary.replace(path)
        finally:
            temporary.unlink(missing_ok=True)


def digest(path):
    result = hashlib.sha256()
    with path.open('rb') as handle:
        for block in iter(lambda: handle.read(1024 * 1024), b''):
            result.update(block)
    return result.hexdigest()


def build(corpus, output, ensure=False):
    corpus, output = corpus.resolve(), output.resolve()
    sources = discover(corpus, output)
    inventory = [[path.relative_to(corpus).as_posix(), digest(path)] for path in sources]
    fingerprint = hashlib.sha256(json.dumps([CONFIG, inventory], separators=(',', ':')).encode()).hexdigest()
    archive_path, manifest_path = output / 'golden-datasets.json.gz', output / 'golden-manifest.json'
    if ensure and archive_path.is_file() and manifest_path.is_file():
        try:
            existing = json.loads(manifest_path.read_text())
            if (existing.get('sourceFingerprint') == fingerprint
                    and existing.get('version') == VERSION
                    and existing.get('archiveBytes') == archive_path.stat().st_size
                    and existing.get('archiveSha256') == digest(archive_path)):
                return existing, False
        except (OSError, ValueError):
            pass
    datasets = []
    for path in sources:
        try:
            datasets.append(inspect_source(path, corpus))
        except (ValueError, UnicodeError, csv.Error) as error:
            # Do not echo private question/reference text in diagnostics.
            raise ValueError(f'{path.name}: {error}') from None
    revision = hashlib.sha256(json.dumps([CONFIG, inventory], separators=(',', ':')).encode()).hexdigest()[:16]
    archive = {'version': VERSION, 'revision': revision,
               'builtAt': datetime.datetime.now(datetime.timezone.utc).isoformat(timespec='seconds'),
               'datasets': datasets}
    manifest = {**archive, 'datasets': [{key: value for key, value in dataset.items() if key != 'questions'}
                                     for dataset in datasets],
                'sourceFingerprint': fingerprint}
    encoded = gzip.compress(json.dumps(archive, ensure_ascii=False, separators=(',', ':')).encode(), mtime=0)
    manifest.update({'archiveBytes': len(encoded), 'archiveSha256': hashlib.sha256(encoded).hexdigest()})
    output.mkdir(parents=True, exist_ok=True)
    atomic_write(archive_path, encoded)
    atomic_write(manifest_path, (json.dumps(manifest, ensure_ascii=False, indent=2) + '\n').encode())
    return manifest, True


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('corpus', type=Path, help='Dataset root containing Goldens, or the Goldens folder itself')
    parser.add_argument('--output', type=Path, default=Path('data'))
    parser.add_argument('--ensure', action='store_true', help='Reuse a fresh, intact private archive')
    args = parser.parse_args()
    try:
        manifest, rebuilt = build(args.corpus, args.output, args.ensure)
    except (OSError, ValueError, UnicodeError, csv.Error) as error:
        parser.exit(1, f'Golden dataset preparation failed: {error}\n')
    print(json.dumps({'rebuilt': rebuilt, 'revision': manifest['revision'],
                      'datasetCount': len(manifest['datasets']),
                      'questionCount': sum(dataset['questionCount'] for dataset in manifest['datasets']),
                      'archiveBytes': manifest['archiveBytes']}, indent=2))


if __name__ == '__main__':
    main()
