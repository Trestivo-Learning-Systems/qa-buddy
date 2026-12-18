"""Overlay QA Buddy on a verified Node 22 JCA intake archive, preserving all other entries."""
from pathlib import Path
import json
import shutil
import sys
import zipfile

source, target = map(Path, sys.argv[1:])
module = Path(__file__).resolve().parent
entries = {'src/functions/qaBuddy.js': module / 'qaBuddy.js',
           'src/qa-buddy/relay.mjs': module / 'relay.mjs'}
if target.exists():
    raise ValueError('Use a new output archive')
with zipfile.ZipFile(source) as original, zipfile.ZipFile(target, 'x', compression=zipfile.ZIP_DEFLATED) as result:
    package = json.loads(original.read('package.json'))
    if package.get('main') != 'src/functions/*.js' or package.get('type') == 'module':
        raise ValueError('Unexpected intake package layout')
    for dep in ['functions', 'storage-blob', 'identity']:
        original.getinfo('node_modules/@azure/' + dep + '/package.json')
    for path in ['contact', 'contactWorker', 'contactReconciliation']:
        original.getinfo('src/functions/' + path + '.js')
    for item in original.infolist():
        if item.filename not in entries:
            with original.open(item) as inp, result.open(item, 'w') as out:
                shutil.copyfileobj(inp, out)
    for name, path in entries.items():
        result.write(path, name)
with zipfile.ZipFile(source) as original, zipfile.ZipFile(target) as result:
    if set(result.namelist()) != set(original.namelist()) | entries.keys():
        raise ValueError('Unexpected archive inventory')
    for name in result.namelist():
        expected = entries[name].read_bytes() if name in entries else original.read(name)
        if result.read(name) != expected:
            raise ValueError('Unexpected archive change')
print('All existing intake files preserved and support modules verified.')
