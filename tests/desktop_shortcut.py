import plistlib
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from scripts import desktop_shortcut as link


class DesktopShortcut(unittest.TestCase):
    def test_formats_and_conflicts(self):
        for platform, suffix in [('darwin','webloc'), ('win32','url'), ('linux','desktop')]:
            with self.subTest(platform=platform), tempfile.TemporaryDirectory() as tmp, \
                    patch.object(sys,'platform',platform), patch.object(link.subprocess,'run'):
                folder=Path(tmp)
                (folder/'runtime').mkdir()
                with patch.object(link,'ROOT',folder):
                    p=link.create(8888,folder)
                    self.assertEqual(p.name,'Chives.老韭菜.'+suffix)
                    self.assertEqual(p,link.create(8888,folder))
                    if platform=='darwin':
                        self.assertEqual(plistlib.loads(p.read_bytes())['URL'],'http://127.0.0.1:8888/')
                    else:
                        self.assertIn('URL=http://127.0.0.1:8888/',p.read_text('utf-16' if platform=='win32' else 'utf8'))
                    p.write_text('existing')
                    with self.assertRaises(FileExistsError):
                        link.create(8888,folder)
                    self.assertEqual(p.read_text(),'existing')
                    with self.assertRaises(ValueError):
                        link.create(0,folder)


if __name__=='__main__':
    unittest.main()
