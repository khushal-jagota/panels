"""Refuse silent substitute views. Run for every build, including local edits."""
import re
from pathlib import Path
# Implementations and adapters, not substitutes for absent content.
implemented={'BarIcon','SaveErrorLine','RegularStaffSelectableText','RegularStaffSectionTitle',
             'ReviewStudy','ScreenTextEntryScope','FocusSlice','CollectionHost','Unsupported'}
def validate(folder):
    audited=[]
    for f in sorted(folder.glob('*.swift')):
        source=f.read_text()
        # Support views must start at file scope. Count both view factories and
        # named View conformances, including the isolation files on retry.
        for m in re.finditer(r'(?m)^(?:@\w+ +)?(?:func ([A-Z]\w*)[^\n]*?->\s*some View\s*|struct (\w+)(?:<[^\n]*>)?\s*:\s*View\s*)\{',source):
            name=m[1] or m[2]
            if name in implemented:continue
            block=source[m.end():]
            end=re.search(r'\n(?=\S)',block)
            if end:block=block[:end.start()]
            if not any(k in block for k in ('Unsupported(', '⚠', 'previewNotice(')):
                raise ValueError(f'{f.name} • {name} has no visible warning')
            audited.append(name)
    return audited
if __name__=='__main__':
    import sys
    print(len(validate(Path(sys.argv[1]))),'guarded view declarations')
