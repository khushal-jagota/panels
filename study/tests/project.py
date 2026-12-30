"""The application project, not the current checkout, owns target membership."""
from pathlib import Path
import os,subprocess,sys,tempfile
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
import project
def git(*args):
    return subprocess.check_output(['git',*args],text=True).strip()
def save():
    git('add','ios')
    git('-c','user.name=Preview','-c','user.email=test@example.org','commit','-qm','Fixture')
    return git('rev-parse','HEAD')
with tempfile.TemporaryDirectory() as tmp:
    os.chdir(tmp)
    git('init','-q')
    root=Path('ios/Sources')
    root.mkdir(parents=True)
    spec=Path('ios/project.yml')
    spec.write_text("""targets:
  Panels:
    type: application
    sources:
      - path: Sources
        excludes: [Skip]
      - path: Art
        buildPhase: resources
  Tests:
    sources: [Tests]
""")
    for path in ('Sources/Old.swift','Sources/Skip/A.swift','Tests/A.swift','Art/A.swift','More/New.swift'):
        f=Path('ios')/path
        f.parent.mkdir(exist_ok=True)
        f.write_text('struct Example {}')
    before=save()
    (root/'Old.swift').rename(root/'Moved here.swift')
    spec.write_text(spec.read_text().replace('      - path: Art','      - More\n      - path: Art'))
    after=save()
    (root/'Moved here.swift').unlink()
    assert project.sources(before)==['ios/Sources/Old.swift']
    assert project.sources(after)==['ios/More/New.swift','ios/Sources/Moved here.swift']
    assert project.sources()==['ios/More/New.swift']
    print('Project membership passed for two revisions and a local deletion.')
