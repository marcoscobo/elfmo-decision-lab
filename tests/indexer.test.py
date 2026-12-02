"""Synthetic public fixtures verify private dataset ingestion without sharing it."""

import gzip
import importlib.util
import json
import os
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch


SCRIPT = Path(__file__).resolve().parents[1] / 'scripts' / 'build_rag.py'
SPEC = importlib.util.spec_from_file_location('build_rag', SCRIPT)
indexer = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(indexer)


class IndexerTests(unittest.TestCase):
    def test_tabular_chunks_preserve_all_lines_and_bound_size(self):
        lines = [f'GRID    {number:8d}        0  {number:8.2f}  0.00000  0.00000'
                 for number in range(160)]
        source = '\n'.join(lines)
        seen = set()
        for body, first, last in indexer.line_chunks(source):
            self.assertLessEqual(len(body), indexer.CHUNK_CHARACTERS)
            self.assertEqual(body, '\n'.join(lines[first - 1:last]))
            seen.update(range(first, last + 1))
        self.assertEqual(seen, set(range(1, len(lines) + 1)))

    def test_numeric_tables_and_oversized_lines_are_not_dropped(self):
        oversized = '1234567890' * 700
        source = '  1.2000    3.4000\n' + oversized + '\n  0.0001    5.6000'
        result = list(indexer.line_chunks(source))
        self.assertTrue(all(len(body) <= indexer.CHUNK_CHARACTERS for body, _, _ in result))
        recovered = ''.join(body for body, first, last in result if first == last == 2)
        self.assertEqual(recovered, oversized)
        self.assertTrue(any('  1.2000    3.4000' in body for body, _, _ in result))
        self.assertTrue(any('  0.0001    5.6000' in body for body, _, _ in result))

    def test_content_boundaries_resynchronise_after_an_inserted_card(self):
        lines = [f'GRID    {number:8d}        0  {number:8.2f}  0.00000  0.00000'
                 for number in range(600)]
        original = {body for body, _, _ in indexer.line_chunks('\n'.join(lines))}
        changed = {body for body, _, _ in indexer.line_chunks('\n'.join(lines[:22] + ['$ changed card'] + lines[22:]))}
        self.assertGreater(len(original & changed) / len(original), 0.8)

    def test_generic_text_only_dataset_deduplicates_without_losing_provenance(self):
        with tempfile.TemporaryDirectory() as temporary:
            folder = Path(temporary)
            corpus, output = folder / 'sources', folder / 'index'
            for case in ('case_01', 'case_02'):
                path = corpus / case / 'model.bdf'
                path.parent.mkdir(parents=True)
                path.write_text('BEGIN BULK\nGRID    1001            1.2000  0.0000  0.0000\nENDDATA\n')
            (corpus / 'README.md').write_text('Model units: length in mm, mass in tonnes, time in seconds.\n')
            manifest, rebuilt = indexer.build(corpus, output)
            self.assertTrue(rebuilt)
            self.assertEqual(manifest['documentCount'], 3)
            self.assertEqual(manifest['pdfDocumentCount'], 0)
            self.assertEqual(manifest['textDocumentCount'], 3)
            self.assertEqual(manifest['pageCount'], 0)
            self.assertEqual(manifest['sourcePassageCount'], 3)
            self.assertEqual(manifest['passageCount'], 2)
            payload = json.loads(gzip.decompress((output / 'rag-index.json.gz').read_bytes()))
            shared = next(row for row in payload['passages'] if row['format'] == 'bdf')
            self.assertEqual({source['sourcePath'] for source in shared['sources']},
                             {'case_01/model.bdf', 'case_02/model.bdf'})
            self.assertEqual(len({doc['id'] for doc in manifest['documents']}), 3)
            self.assertEqual(shared['lineStart'], 1)
            self.assertEqual(shared['lineEnd'], 3)
            self.assertIn('grid', payload['postings'])
            self.assertNotIn(str(corpus), json.dumps(payload))

    def test_expected_answers_tools_and_external_symlinks_are_excluded(self):
        with tempfile.TemporaryDirectory() as temporary:
            folder = Path(temporary)
            corpus, output = folder / 'sources', folder / 'index'
            corpus.mkdir()
            (corpus / 'guide.md').write_text('Permitted reference information for a generic machine.\n')
            (corpus / 'answer_key.json').write_text('{"secret": "do not include"}')
            for directory in ('answer_key', 'GoLdEn', 'tools', 'expected_answers', 'evaluator'):
                path = corpus / directory / 'nested'
                path.mkdir(parents=True)
                (path / 'labels.md').write_text('forbiddenlabelsentinel')
            outside = folder / 'outside.json'
            outside.write_text('{"forbiddenlabelsentinel": true}')
            (corpus / 'linked.json').symlink_to(outside)
            (corpus / 'linked-folder').symlink_to(folder)
            manifest, _ = indexer.build(corpus, output)
            self.assertEqual(manifest['documentCount'], 1)
            payload = gzip.decompress((output / 'rag-index.json.gz').read_bytes()).decode()
            self.assertNotIn('forbiddenlabelsentinel', payload)
            self.assertNotIn('do not include', payload)

    def test_ensure_reuses_fresh_index_and_rebuilds_changed_sources_or_configuration(self):
        with tempfile.TemporaryDirectory() as temporary:
            folder = Path(temporary)
            corpus, output = folder / 'sources', folder / 'generated'
            corpus.mkdir()
            source = corpus / 'guide.md'
            source.write_text('Machine pressure limit is 12 bar.\n')
            initial, _ = indexer.build(corpus, output, ensure=True)
            index_mtime = (output / 'rag-index.json.gz').stat().st_mtime_ns
            unchanged, rebuilt = indexer.build(corpus, output, ensure=True)
            self.assertFalse(rebuilt)
            self.assertEqual(initial['revision'], unchanged['revision'])
            self.assertEqual(index_mtime, (output / 'rag-index.json.gz').stat().st_mtime_ns)
            source.write_text('Machine pressure limit is 15 bar.\n')
            timestamp = source.stat().st_mtime_ns + 1_000_000
            os.utime(source, ns=(timestamp, timestamp))
            updated, rebuilt = indexer.build(corpus, output, ensure=True)
            self.assertTrue(rebuilt)
            self.assertNotEqual(initial['revision'], updated['revision'])
            with patch.dict(indexer.BUILDER_CONFIG, {'tokenizationVersion': 999}):
                changed_builder, rebuilt = indexer.build(corpus, output, ensure=True)
                self.assertTrue(rebuilt)
                self.assertNotEqual(updated['revision'], changed_builder['revision'])

    def test_ensure_repairs_truncated_or_same_size_corrupted_index(self):
        with tempfile.TemporaryDirectory() as temporary:
            folder = Path(temporary)
            corpus, output = folder / 'sources', folder / 'index'
            corpus.mkdir()
            (corpus / 'guide.md').write_text('Machine pressure limit is 12 bar.\n')
            expected, _ = indexer.build(corpus, output, ensure=True)
            path = output / 'rag-index.json.gz'
            for corruption in ('truncated', 'changed'):
                raw = bytearray(path.read_bytes())
                if corruption == 'truncated':
                    raw = raw[:len(raw) // 2]
                else:
                    raw[len(raw) // 2] ^= 1
                path.write_bytes(raw)
                repaired, rebuilt = indexer.build(corpus, output, ensure=True)
                self.assertTrue(rebuilt, corruption)
                self.assertEqual(repaired['revision'], expected['revision'])
                self.assertTrue(indexer.cached_index_is_valid(path, repaired))
                self.assertEqual(json.loads(gzip.decompress(path.read_bytes()))['manifest']['documentCount'], 1)
                _, rebuilt = indexer.build(corpus, output, ensure=True)
                self.assertFalse(rebuilt)

    def test_duplicate_pdf_names_and_ids_have_unambiguous_relative_locations(self):
        with tempfile.TemporaryDirectory() as temporary:
            folder = Path(temporary)
            corpus, output = folder / 'sources', folder / 'index'
            for name in ('first', 'second'):
                path = corpus / name / 'ABC-001_manual.pdf'
                path.parent.mkdir(parents=True)
                path.write_bytes(b'%PDF synthetic ' + name.encode())
            def run(command, **kwargs):
                if command[0] == 'pdfinfo':
                    return SimpleNamespace(stdout='Pages: 1\n')
                return SimpleNamespace(stdout=b'A sufficiently descriptive machine manual has clear pressure and temperature operating limits.\f')
            with patch.object(indexer.subprocess, 'run', side_effect=run):
                manifest, _ = indexer.build(corpus, output)
            self.assertEqual(len({doc['id'] for doc in manifest['documents']}), 2)
            self.assertEqual({doc['filename'] for doc in manifest['documents']},
                             {'first/ABC-001_manual.pdf', 'second/ABC-001_manual.pdf'})
            payload = json.loads(gzip.decompress((output / 'rag-index.json.gz').read_bytes()))
            self.assertEqual(len({row['id'] for row in payload['passages']}), 2)
            self.assertTrue(all('_sourceKey' not in row for row in payload['passages']))

    def test_empty_or_unsupported_folder_has_a_clear_error(self):
        with tempfile.TemporaryDirectory() as temporary:
            folder = Path(temporary)
            with self.assertRaisesRegex(ValueError, 'No supported source files'):
                indexer.build(folder, folder / 'index')


if __name__ == '__main__':
    unittest.main()
