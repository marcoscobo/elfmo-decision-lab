import csv
import gzip
import importlib.util
import json
import tempfile
import unittest
from pathlib import Path

SPEC = importlib.util.spec_from_file_location('build_golden', Path(__file__).parents[1] / 'scripts/build_golden.py')
builder = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(builder)


class GoldenBuilderTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.root = Path(self.temporary.name) / 'datasets'
        self.root.mkdir()
        self.output = Path(self.temporary.name) / 'private-index'

    def tearDown(self):
        self.temporary.cleanup()

    def write_csv(self, directory='Goldens', name='golden_dataset_synthetic.csv'):
        folder = self.root / directory
        folder.mkdir(parents=True, exist_ok=True)
        source = folder / name
        with source.open('w', encoding='utf-8-sig', newline='') as handle:
            writer = csv.DictWriter(handle, fieldnames=['question', 'answer', 'generated_answer', 'binary_label'])
            writer.writeheader()
            writer.writerow({'question': 'What is the synthetic operating limit?', 'answer': 'The limit is 120 units.\nUse the lower limit in cold weather.', 'generated_answer': 'Do not import this previous candidate.', 'binary_label': 'historical-label'})
            writer.writerow({'question': 'Which colour means ready?', 'answer': 'The synthetic indicator is blue.'})
        return source

    def archive(self):
        return json.loads(gzip.decompress((self.output / 'golden-datasets.json.gz').read_bytes()))

    def test_csv_import_keeps_references_private_and_ignores_previous_outputs(self):
        self.write_csv()
        manifest, rebuilt = builder.build(self.root, self.output)
        archive = self.archive()
        self.assertTrue(rebuilt)
        self.assertEqual(len(archive['datasets']), 1)
        dataset = archive['datasets'][0]
        self.assertEqual(dataset['name'], 'Synthetic')
        self.assertEqual(dataset['questionCount'], 2)
        self.assertIn('\n', dataset['questions'][0]['referenceAnswer'])
        self.assertNotIn('generated_answer', json.dumps(archive))
        self.assertNotIn('historical-label', json.dumps(archive))
        self.assertNotIn('previous candidate', json.dumps(archive))
        self.assertNotIn('referenceAnswer', json.dumps(manifest))
        self.assertNotIn('questions', json.dumps(manifest))
        self.assertEqual(len({q['id'] for q in dataset['questions']}), 2)

    def test_only_dedicated_top_level_golden_folder_is_enabled(self):
        enabled = self.write_csv('gOlDeNs')
        self.write_csv('Siemens/golden', 'do-not-enable.csv')
        self.write_csv('Other/Goldens', 'nested-do-not-enable.csv')
        outside = self.root.parent / 'outside.csv'
        outside.write_text('question,answer\nPrivate hidden question?,Hidden reference\n')
        (self.root / 'gOlDeNs' / 'linked.csv').symlink_to(outside)
        (self.root / 'gOlDeNs' / 'linked-directory').symlink_to(self.root / 'Siemens', target_is_directory=True)
        self.assertEqual(builder.discover(self.root), [enabled.resolve()])
        manifest, _ = builder.build(self.root, self.output)
        self.assertEqual(len(manifest['datasets']), 1)

    def test_goldens_directory_itself_can_be_the_input(self):
        source = self.write_csv()
        manifest, _ = builder.build(source.parent, self.output)
        self.assertEqual(manifest['datasets'][0]['sourceFile'], source.name)
        self.assertEqual(manifest['datasets'][0]['questionCount'], 2)

    def test_missing_dedicated_folder_produces_an_empty_valid_archive(self):
        manifest, rebuilt = builder.build(self.root, self.output)
        self.assertTrue(rebuilt)
        self.assertEqual(manifest['datasets'], [])
        self.assertEqual(self.archive()['datasets'], [])

    def test_reuse_detects_source_changes_and_both_forms_of_archive_corruption(self):
        source = self.write_csv()
        first, _ = builder.build(self.root, self.output, True)
        _, rebuilt = builder.build(self.root, self.output, True)
        self.assertFalse(rebuilt)
        archive = self.output / 'golden-datasets.json.gz'
        archive.write_bytes(archive.read_bytes()[:20])
        _, rebuilt = builder.build(self.root, self.output, True)
        self.assertTrue(rebuilt)
        content = bytearray(archive.read_bytes())
        content[-10] ^= 1
        archive.write_bytes(content)
        _, rebuilt = builder.build(self.root, self.output, True)
        self.assertTrue(rebuilt)
        source.write_text(source.read_text(encoding='utf-8-sig').replace('120 units', '110 units'), encoding='utf-8')
        changed, rebuilt = builder.build(self.root, self.output, True)
        self.assertTrue(rebuilt)
        self.assertNotEqual(first['revision'], changed['revision'])

    def test_json_and_jsonl_use_the_same_question_reference_contract(self):
        folder = self.root / 'Goldens'
        folder.mkdir()
        (folder / 'fixture.json').write_text(json.dumps({'name': 'Synthetic named set', 'questions': [{'id': 'example-1', 'question': 'What is the test value?', 'referenceAnswer': 'Only a synthetic reference.'}]}))
        (folder / 'fixture.jsonl').write_text(json.dumps({'question': 'Which test mode is enabled?', 'answer': 'The demonstration mode.'}) + '\n')
        manifest, _ = builder.build(self.root, self.output)
        self.assertEqual(len(manifest['datasets']), 2)
        self.assertEqual(sum(dataset['questionCount'] for dataset in manifest['datasets']), 2)
        self.assertEqual(self.archive()['datasets'][0]['questions'][0]['id'], 'example-1')

    def test_invalid_rows_and_duplicate_ids_fail_instead_of_silently_disappearing(self):
        folder = self.root / 'Goldens'
        folder.mkdir()
        file = folder / 'invalid.json'
        file.write_text(json.dumps([{'question': 'Synthetic question?', 'answer': ''}]))
        with self.assertRaisesRegex(ValueError, 'Row 1: answer'):
            builder.build(self.root, self.output)
        file.write_text(json.dumps([{'id': 'same', 'question': 'Question one?', 'answer': 'A'}, {'id': 'same', 'question': 'Question two?', 'answer': 'B'}]))
        with self.assertRaisesRegex(ValueError, 'duplicate question id'):
            builder.build(self.root, self.output)
        self.assertFalse((self.output / 'golden-datasets.json.gz').exists())


if __name__ == '__main__':
    unittest.main()
