import unittest

from runner import Failure, inspect_log, sync_positions


LOG = 'Output written on main.xdv (1 page, 120 bytes).\n'
SYNC = '''SyncTeX Version:1
Input:1:/work/source/sections/0001.tex
Input:2:
Output:pdf
Magnification:1000
Unit:1
X Offset:0
Y Offset:0
Content:
!150
{1
[1,2:65782,131564:0,0,0
h2,5:65782,131564:0,0,0
]
!60
}1
Postamble:
Count:4
!25
Post scriptum:
'''


class FinalLogTests(unittest.TestCase):
    def test_requires_final_output(self):
        with self.assertRaisesRegex(Failure, 'output'):
            inspect_log('LaTeX completed.\n', 0, True)

    def test_successful_exit_can_still_block(self):
        for code, warning in [
            ('glyph', 'Missing character: There is no U+F0000 in font Example.'),
            ('asset', "LaTeX Warning: File `figure.png' not found."),
            ('reference', "LaTeX Warning: Reference `example' on page 1 undefined."),
            ('unstable', 'LaTeX Warning: Label(s) may have changed. Rerun to get cross-references right.')
        ]:
            with self.subTest(code=code), self.assertRaisesRegex(Failure, code):
                inspect_log(warning + '\n' + LOG, 0, True)

    def test_reports_overflow_and_keeps_safe_error_line(self):
        self.assertTrue(inspect_log('Overfull \\hbox (10pt too wide)\n' + LOG, 0, True))
        with self.assertRaises(Failure) as failure:
            inspect_log('! Undefined control sequence.\nl.42 Private text.\n', 1, True)
        self.assertEqual((failure.exception.code, failure.exception.line), ('tex', 42))


class SyncTests(unittest.TestCase):
    def test_maps_only_named_snapshot_sources(self):
        positions = sync_positions(SYNC, {'sections/0001.tex': 3}, 1)
        self.assertEqual(positions, [dict(file='sections/0001.tex', line=2, page=1, x=1.0, y=2.0)])

    def test_rejects_noninventory_paths_and_partial_output(self):
        for text, pages in [
            (SYNC.replace('/work/source/sections/0001.tex', '/home/user/private.tex'), 1),
            (SYNC.replace('/work/source/sections/0001.tex', '/work/source/../sections/0001.tex'), 1),
            (SYNC.replace('}1\n', ''), 1),
            (SYNC.replace('Post scriptum:', ''), 1),
            (SYNC, 2),
        ]:
            with self.subTest(pages=pages), self.assertRaisesRegex(Failure, 'output'):
                sync_positions(text, {'sections/0001.tex': 3}, pages)

    def test_discards_known_generated_auxiliary_inputs(self):
        aux = SYNC.replace('Input:2:', 'Input:2:/work/source/main.aux')
        self.assertEqual(len(sync_positions(aux, {'sections/0001.tex': 3}, 1, {'main.aux'})), 1)
        with self.assertRaisesRegex(Failure, 'output'):
            sync_positions(aux, {'sections/0001.tex': 3}, 1)


if __name__ == '__main__':
    unittest.main()
