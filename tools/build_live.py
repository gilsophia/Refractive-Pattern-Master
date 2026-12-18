"""Compile the offline ScriptUI preview renderer on Windows."""
from pathlib import Path
import os, subprocess, sys
SCRIPTS = Path(__file__).resolve().parents[1] / 'scripts'

def build(destination):
    csc = Path(os.environ['WINDIR']) / 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'
    dest = Path(destination).resolve()
    dest.mkdir(parents=True, exist_ok=True)
    subprocess.run([str(csc), '/nologo', '/target:winexe', '/platform:x64', '/optimize+',
                    '/r:System.Drawing.dll', '/resource:refraction_core.jsx,core',
                    '/resource:live_preview.js,renderer', '/out:' + str(dest / 'ZGPreview.exe'),
                    'LivePreview.cs'], cwd=SCRIPTS, check=True)

if __name__ == '__main__':
    build(sys.argv[1] if len(sys.argv)>1 else SCRIPTS)

