#!/usr/bin/env python3
"""Build a private local BM25 index from a dataset folder without model calls.

PDFs retain page citations. Markdown, JSON, BDF and F06 files retain line
citations and table spacing. Identical text chunks share one indexed body while
keeping every original source location. Benchmark answers/evaluators are never
indexed. Run with --ensure to reuse an index when the source inventory is fresh.
"""

import argparse
import collections
import concurrent.futures
import datetime
import gzip
import hashlib
import json
import os
import re
import subprocess
import tempfile
import unicodedata
from pathlib import Path


INDEX_VERSION = 3
CHUNK_CHARACTERS = 2200
PDF_OVERLAP_CHARACTERS = 360
TEXT_MIN_LINES = 8
TEXT_MAX_LINES = 32
TEXT_OVERLAP_LINES = 3
FORMATS = {'.pdf', '.md', '.json', '.bdf', '.f06'}
EXCLUDED_DIRECTORIES = {
    'answer_key', 'answer_keys', 'answer-key', 'answer-keys',
    'answers', 'expected_answers', 'expected-answers',
    'golden', 'goldens', 'golden_datasets', 'golden-datasets', 'golden_answers', 'golden-answers',
    'evaluator', 'evaluators', 'evaluation', 'tools',
    '.git', 'node_modules', '__pycache__',
}
STOP = set('a an the and or of to in on for from with by as at is are was were be been being it its this that these those what which how when where why can could should would do does did have has had not no yes about according using use into than then their there they you your we our if only also que de del la el los las un una en y o para por con como cual se es son le al'.split())
BUILDER_CONFIG = {
    'version': INDEX_VERSION,
    'chunkCharacters': CHUNK_CHARACTERS,
    'overlapCharacters': PDF_OVERLAP_CHARACTERS,
    'textMinLines': TEXT_MIN_LINES,
    'textMaxLines': TEXT_MAX_LINES,
    'textOverlapLines': TEXT_OVERLAP_LINES,
    'formats': sorted(FORMATS),
    'excludedDirectories': sorted(EXCLUDED_DIRECTORIES),
    'textChunking': 'content-defined-blake2s-line-boundaries-v1',
    'tokenizationVersion': 1,
    'implementationSha256': hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
}


def terms(text):
    folded = unicodedata.normalize('NFKD', text.lower())
    folded = ''.join(c for c in folded if not unicodedata.combining(c))
    return [word for word in re.findall(r'[a-z0-9]+(?:-[a-z0-9]+)*', folded.replace('_', ' '))
            if len(word) > 1 and word not in STOP]


def chunks(text, size=CHUNK_CHARACTERS, overlap=PDF_OVERLAP_CHARACTERS):
    """Keep the existing PDF chunking and page IDs stable."""
    text = '\n'.join(re.sub(r'[ \t]+', ' ', line).strip()
                     for line in text.replace('\u00ad', '').splitlines())
    text = re.sub(r'\n{3,}', '\n\n', text).strip()
    if len(re.sub(r'[^A-Za-z]', '', text)) < 45:
        return []
    result = []
    start = 0
    while start < len(text):
        end = min(start + size, len(text))
        if end < len(text):
            boundary = text.rfind('\n', start + size // 2, end)
            if boundary < 0:
                boundary = text.rfind(' ', start + size // 2, end)
            if boundary > start:
                end = boundary
        result.append(text[start:end].strip())
        if end == len(text):
            break
        start = max(start + 1, end - overlap)
    return result


def line_chunks(text, size=CHUNK_CHARACTERS):
    """Yield bounded text and 1-based inclusive source line spans.

    Boundaries depend on line contents so an inserted card does not shift every
    later chunk in otherwise identical model decks. Overlap preserves adjacent
    cards/table headings; no nonblank source line is omitted. Very long lines
    are split without fabricating line numbers.
    """
    lines = [line.rstrip() for line in text.splitlines()]
    start = 0
    while start < len(lines):
        if len(lines[start]) > size:
            line = lines[start]
            for offset in range(0, len(line), size):
                yield line[offset:offset + size], start + 1, start + 1
            start += 1
            continue
        end = start
        length = 0
        while end < len(lines):
            line = lines[end]
            added = len(line) + (1 if end > start else 0)
            if length + added > size:
                break
            length += added
            end += 1
            count = end - start
            anchor = int.from_bytes(hashlib.blake2s(line.encode('utf-8'), digest_size=2).digest(), 'big') & 15 == 0
            if count >= TEXT_MAX_LINES or (count >= TEXT_MIN_LINES and anchor):
                break
        if end == start:
            raise ValueError('Unable to advance text chunk boundary')
        # Trim only blank edge lines, preserving indentation and fixed columns.
        first, last = start, end
        while first < last and not lines[first].strip():
            first += 1
        while last > first and not lines[last - 1].strip():
            last -= 1
        if first < last:
            yield '\n'.join(lines[first:last]), first + 1, last
        if end == len(lines):
            break
        start = max(start + 1, end - TEXT_OVERLAP_LINES)


def discover(corpus, output=None):
    """Walk only permitted folders; never follow links outside the corpus."""
    corpus = corpus.resolve()
    if not corpus.is_dir():
        raise ValueError(f'Dataset folder does not exist: {corpus}')
    if corpus.name.lower() in EXCLUDED_DIRECTORIES:
        raise ValueError('Answer, evaluator and tool folders cannot be used as the corpus')
    output = output.resolve() if output is not None else None
    files = []
    for directory, names, filenames in os.walk(corpus, followlinks=False):
        folder = Path(directory)
        names[:] = sorted(name for name in names
                          if name.lower() not in EXCLUDED_DIRECTORIES
                          and not (folder / name).is_symlink()
                          and (output is None or (folder / name).resolve() != output))
        for name in sorted(filenames):
            path = folder / name
            if path.suffix.lower() not in FORMATS or path.is_symlink():
                continue
            # Answer/evaluator files are excluded even when placed at the root.
            if path.stem.lower() in EXCLUDED_DIRECTORIES:
                continue
            files.append(path)
    if not files:
        raise ValueError('No supported source files found (PDF, Markdown, JSON, BDF or F06)')
    return sorted(files, key=lambda path: path.relative_to(corpus).as_posix())


def inventory(files, corpus):
    result = []
    for path in files:
        stat = path.stat()
        # This cache needs identities and timestamps, not private folder names.
        key = hashlib.sha256(path.relative_to(corpus).as_posix().encode()).hexdigest()
        result.append([key, stat.st_size, stat.st_mtime_ns])
    return hashlib.sha256(json.dumps([BUILDER_CONFIG, result], separators=(',', ':')).encode()).hexdigest()


def inspect_pdf(path, corpus):
    digest = hashlib.sha256(path.read_bytes()).hexdigest()
    text = subprocess.run(['pdftotext', '-layout', str(path), '-'], check=True,
                          capture_output=True).stdout.decode('utf-8', 'replace')
    info = subprocess.run(['pdfinfo', str(path)], check=True, capture_output=True, text=True).stdout
    match = re.search(r'^Pages:\s+(\d+)', info, re.M)
    if match is None:
        raise ValueError(f'Cannot read PDF page count: {path.name}')
    pages = int(match.group(1))
    split = text.split('\f')
    if len(split) > pages and not split[-1].strip():
        split.pop()
    if len(split) != pages:
        raise ValueError(f'PDF page count mismatch: {path.name}')
    identifier = (path.stem.split('_')[0] if re.match(r'^[A-Z]{3}-\d{3}_', path.name)
                  else 'BLD-' + digest[:10])
    collection = 'building-details' if path.parent.name == 'Grandlund' else 'technical-manuals'
    title = path.stem.replace('_', ' ')
    doc = {'id': identifier, 'filename': path.name, 'title': title, 'collection': collection,
           'pages': pages, 'sha256': digest, 'format': 'pdf',
           '_sourceKey': hashlib.sha256(path.relative_to(corpus).as_posix().encode()).hexdigest(),
           '_sourcePath': path.relative_to(corpus).as_posix()}
    rows = []
    for number, page in enumerate(split, 1):
        for part, chunk in enumerate(chunks(page), 1):
            rows.append({'id': f'{identifier}-p{number}-{part}', 'documentId': identifier,
                         'filename': path.name, 'title': title, 'page': number, 'part': part,
                         'text': chunk, 'collection': collection, 'format': 'pdf',
                         '_sourceKey': doc['_sourceKey'], '_sourcePath': doc['_sourcePath']})
    return doc, rows


def inspect_text(path, corpus, collection):
    raw = path.read_bytes()
    text = raw.decode('utf-8-sig', 'replace')
    source = path.relative_to(corpus).as_posix()
    identifier = 'TXT-' + hashlib.sha256(source.encode()).hexdigest()[:16]
    format_name = path.suffix.lower()[1:]
    title = source.replace('_', ' ')
    line_count = len(text.splitlines())
    doc = {'id': identifier, 'filename': source, 'sourcePath': source, 'title': title,
           'collection': collection, 'pages': 1, 'sha256': hashlib.sha256(raw).hexdigest(),
           'format': format_name, 'lineStart': 1, 'lineEnd': line_count}
    rows = []
    for part, (body, first, last) in enumerate(line_chunks(text), 1):
        rows.append({'id': f'{identifier}-l{first}-{last}-{part}', 'documentId': identifier,
                     'filename': source, 'sourcePath': source, 'format': format_name,
                     'title': title, 'page': 1, 'part': part, 'lineStart': first,
                     'lineEnd': last, 'text': body, 'collection': collection})
    return doc, rows


def inspect_source(args):
    path, corpus, collection = args
    return inspect_pdf(path, corpus) if path.suffix.lower() == '.pdf' else inspect_text(path, corpus, collection)


def deduplicate(documents, rows):
    """Preserve PDF IDs and pool identical text with all provenance aliases."""
    seen_ids = collections.Counter(doc['id'] for doc in documents)
    seen_names = collections.Counter(doc['filename'] for doc in documents)
    document_map = {}
    for doc in documents:
        if seen_ids[doc['id']] > 1:
            # Arbitrary consortium folders can contain copies of the same PDF.
            suffix = doc['_sourceKey'][:12]
            original = doc['id']
            doc['id'] += '-' + suffix
            document_map[(original, doc['_sourceKey'])] = doc['id']
        doc.pop('_sourceKey', None)
        source_path = doc.pop('_sourcePath', None)
        if source_path and seen_names[doc['filename']] > 1:
            doc['filename'] = source_path
            doc['sourcePath'] = source_path
    result = []
    by_content = {}
    for row in rows:
        replacement = document_map.get((row['documentId'], row.pop('_sourceKey', None)))
        if replacement is not None:
            row['id'] = row['id'].replace(row['documentId'], replacement, 1)
            row['documentId'] = replacement
        source_path = row.pop('_sourcePath', None)
        if source_path and seen_names[row['filename']] > 1:
            row['filename'] = source_path
            row['sourcePath'] = source_path
        if row['format'] == 'pdf':
            result.append(row)
            continue
        key = row['format'] + '\0' + row['text']
        location = {name: row[name] for name in ('documentId', 'sourcePath', 'lineStart', 'lineEnd')}
        if key in by_content:
            by_content[key]['sources'].append(location)
        else:
            row['id'] = 'TEXT-' + hashlib.sha256(key.encode()).hexdigest()[:20]
            row['sources'] = [location]
            by_content[key] = row
            result.append(row)
    if len({doc['id'] for doc in documents}) != len(documents):
        raise ValueError('Source document IDs are not unique')
    return result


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


def file_sha256(path):
    digest = hashlib.sha256()
    with path.open('rb') as handle:
        for block in iter(lambda: handle.read(1024 * 1024), b''):
            digest.update(block)
    return digest.hexdigest()


def cached_index_is_valid(path, manifest):
    """Detect truncation or changed compressed bytes without inflating the index."""
    return (path.stat().st_size == manifest.get('indexBytes')
            and file_sha256(path) == manifest.get('indexSha256'))


def build(corpus, output, ensure=False):
    corpus = corpus.resolve()
    output = output.resolve()
    files = discover(corpus, output)
    fingerprint = inventory(files, corpus)
    manifest_path = output / 'corpus-manifest.json'
    index_path = output / 'rag-index.json.gz'
    if ensure and index_path.is_file() and manifest_path.is_file():
        try:
            existing = json.loads(manifest_path.read_text())
            if (existing.get('sourceFingerprint') == fingerprint
                    and existing.get('version') == INDEX_VERSION
                    and cached_index_is_valid(index_path, existing)):
                return existing, False
        except (OSError, ValueError):
            pass
    collection = 'simulation-documents' if any(path.suffix.lower() in {'.bdf', '.f06'} for path in files) else 'reference-documents'
    documents, rows = [], []
    with concurrent.futures.ThreadPoolExecutor(max_workers=5) as pool:
        for doc, passages in pool.map(inspect_source, ((path, corpus, collection) for path in files)):
            documents.append(doc)
            rows.extend(passages)
    source_passage_count = len(rows)
    rows = deduplicate(documents, rows)
    if not rows:
        raise ValueError('The supported source files contain no indexable passages')
    postings = collections.defaultdict(list)
    lengths = []
    for index, row in enumerate(rows):
        body = terms(row['text'])
        # Repeated geometry must not receive a frequency boost for each alias.
        names = {row['filename']}
        names.update(source['sourcePath'] for source in row.get('sources', []))
        title_terms = set(terms(' '.join(sorted(names))))
        counts = collections.Counter(body)
        for token in title_terms:
            counts[token] += 2
        lengths.append(len(body) + 2 * len(title_terms))
        for token, frequency in counts.items():
            postings[token].extend([index, frequency])
    revision_input = [BUILDER_CONFIG, [[path.relative_to(corpus).as_posix(), doc['sha256']]
                                     for path, doc in zip(files, documents)]]
    revision = hashlib.sha256(json.dumps(revision_input, separators=(',', ':')).encode()).hexdigest()[:16]
    pdf_documents = [doc for doc in documents if doc['format'] == 'pdf']
    manifest = {
        **BUILDER_CONFIG,
        'revision': revision,
        'builtAt': datetime.datetime.now(datetime.timezone.utc).isoformat(timespec='seconds'),
        'method': 'BM25',
        'documents': documents,
        'documentCount': len(documents),
        'pdfDocumentCount': len(pdf_documents),
        'textDocumentCount': len(documents) - len(pdf_documents),
        'pageCount': sum(doc['pages'] for doc in pdf_documents),
        'textLineCount': sum(doc.get('lineEnd', 0) for doc in documents),
        'passageCount': len(rows),
        'sourcePassageCount': source_passage_count,
        'deduplicatedPassageCount': source_passage_count - len(rows),
        'collections': dict(collections.Counter(doc['collection'] for doc in documents)),
        'sourceFingerprint': fingerprint,
        'tokenization': 'Unicode-folded lexical terms; English and Spanish stopwords. No embedding or model calls.',
        'textProvenance': 'Exact text deduplication retains every source path and inclusive line span in sources. Fixed-width columns are preserved.',
    }
    payload = {'manifest': manifest, 'passages': rows, 'lengths': lengths,
               'averageLength': sum(lengths) / len(lengths), 'postings': dict(postings)}
    output.mkdir(parents=True, exist_ok=True)
    encoded = json.dumps(payload, ensure_ascii=False, separators=(',', ':')).encode()
    compressed = gzip.compress(encoded, mtime=0)
    atomic_write(index_path, compressed)
    # Integrity fields live in the sidecar only to avoid a self-referential hash
    # inside the compressed payload. All corpus metadata is the same in both.
    manifest['indexBytes'] = len(compressed)
    manifest['indexSha256'] = hashlib.sha256(compressed).hexdigest()
    atomic_write(manifest_path, (json.dumps(manifest, ensure_ascii=False, indent=2) + '\n').encode())
    return manifest, True


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('corpus', type=Path, help='Folder containing private source documents')
    parser.add_argument('--output', type=Path, default=Path('data'), help='Private generated-index folder')
    parser.add_argument('--ensure', '--check-or-build', action='store_true',
                        help='Reuse the index when the permitted source paths, sizes and timestamps are unchanged')
    args = parser.parse_args()
    try:
        manifest, rebuilt = build(args.corpus, args.output, args.ensure)
    except (OSError, ValueError, subprocess.SubprocessError) as error:
        parser.exit(1, f'Index build failed: {error}\n')
    summary = {key: value for key, value in manifest.items()
               if key not in {'documents', 'sourceFingerprint', 'excludedDirectories'}}
    print(json.dumps({'rebuilt': rebuilt, **summary}, indent=2))
    print('Index bytes:', (args.output / 'rag-index.json.gz').stat().st_size)


if __name__ == '__main__':
    main()
