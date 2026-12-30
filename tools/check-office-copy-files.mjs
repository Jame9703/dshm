#!/usr/bin/env node
/**
 * Offline integration check outside the dependency-free CI suite.
 * Requires Python 3 with openpyxl, python-pptx and python-docx.
 * DSHM_OFFICE_PYTHON selects the interpreter (default python3).
 * node tools/check-office-copy-files.mjs [--self-test]
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';

const { pythonCode } = createRequire(import.meta.url)('../hostcore/app/dshm-office-content.cjs');
const python = process.env.DSHM_OFFICE_PYTHON || 'python3';

// The harness and the actual host program travel on stdin, never in a Windows command
// line. Each execution gets the same argv layout as python -c code action file payload.
const harness = String.raw`
import contextlib, errno, hashlib, io, json, os, shutil, sys, tempfile
from pathlib import Path
from unittest.mock import patch
from openpyxl import Workbook, load_workbook
from pptx import Presentation
from pptx.util import Inches
from docx import Document

def require(ok, label):
    if not ok:
        raise AssertionError(label)

def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()

def make(path):
    values = ['Line' + str(i) for i in range(1,25)]
    if path.suffix == '.xlsx':
        doc = Workbook()
        doc.active.title = 'QA'
        values[2] = '=1+2'
        for value in values:
            doc.active.append([value])
    elif path.suffix == '.pptx':
        doc = Presentation()
        for value in values:
            slide = doc.slides.add_slide(doc.slide_layouts[6])
            box = slide.shapes.add_textbox(Inches(1), Inches(1), Inches(6), Inches(1))
            box.text = value
    else:
        doc = Document()
        for value in values:
            doc.add_paragraph(value)
    doc.save(path)
    return values

def read_values(path):
    if path.suffix == '.xlsx':
        book = load_workbook(path, data_only=False)
        require(book.sheetnames == ['QA'] and book.active['A3'].data_type == 'f', 'formula type')
        return [row[0] for row in book.active.values]
    if path.suffix == '.pptx':
        return [s.shapes[0].text for s in Presentation(path).slides]
    return [p.text for p in Document(path).paragraphs]

def call(program, action, path, payload, denied=None):
    old_link, old_temp = os.link, tempfile.mkstemp
    attempts, temps = [], []
    def link(src, dest, *args, **kwargs):
        attempts.append(Path(dest).name)
        if denied:
            raise OSError(getattr(errno, denied), denied)
        return old_link(src, dest, *args, **kwargs)
    def temporary(*args, **kwargs):
        fd, name = old_temp(*args, **kwargs)
        temps.append(Path(name))
        return fd, name
    output = io.StringIO()
    argv = ['-c', action, str(path), json.dumps(payload, ensure_ascii=False)]
    with patch.object(sys, 'argv', argv), patch.object(os, 'link', link), \
         patch.object(tempfile, 'mkstemp', temporary), contextlib.redirect_stdout(output):
        try:
            exec(program, {'__name__':'__main__'})
        except SystemExit as stop:
            require(stop.code == 0, 'host exit')
    result = json.loads(output.getvalue())
    require(not any(t.exists() for t in temps), 'temporary orphan')
    if action == 'edit' and path.suffix == '.xlsx' and temps:
        require(temps[0].name.endswith('.tmp.xlsx'), 'temporary extension')
    if denied:
        require(attempts, 'missing link attempt')
    return result

def verify_soft_breaks(program):
    from pptx.util import Pt
    from pptx.oxml.xmlchemy import OxmlElement
    deck=Presentation()
    slide=deck.slides.add_slide(deck.slide_layouts[6])
    frame=slide.shapes.add_textbox(Inches(1), Inches(1), Inches(3), Inches(2)).text_frame
    cell=slide.shapes.add_table(1,1,Inches(1), Inches(4), Inches(5), Inches(2)).table.cell(0,0)
    for paragraph in [frame.paragraphs[0],cell.text_frame.paragraphs[0]]:
        run=paragraph.add_run()
        run.text='标题'
        run.font.bold=True
        run.font.size=Pt(22)
        paragraph.add_line_break()
        run=paragraph.add_run()
        run.text='说明'
        run.font.italic=True
    field=frame.add_paragraph()
    node=OxmlElement('a:fld')
    node.set('type','slidenum')
    text=OxmlElement('a:t')
    text.text='1'
    node.append(text)
    field._p.append(node)
    path=Path.cwd()/'multiline.pptx'
    deck.save(path)
    page=call(program,'read',path,{'page':0})
    require(page['ok'] and [i['value'] for i in page['items']]==['标题\n说明','1','标题\n说明'],'line break read')
    require(page['items'][1]['readOnly'],'field protection')
    edits=[{'id':page['items'][n]['id'],'value':v} for n,v in [(0,'改后\n第二行\n\n新行'),(2,'仅一行')]]
    out=call(program,'edit',path,{'version':page['version'],'changes':edits})
    require(out['ok'] and sha(path)==page['version'],'line break save')
    slide=Presentation(out['path']).slides[0]
    p=slide.shapes[0].text_frame.paragraphs[0]
    require(p.text=='改后\v第二行\v\v新行','line break roundtrip')
    require(p.runs[0].font.bold and p.runs[0].font.size==Pt(22) and p.runs[1].font.italic,'line styles')
    require(slide.shapes[1].table.cell(0,0).text=='仅一行','cell break removal')

def run(raw):
    program = compile(raw, '<host office processor>', 'exec')
    previous = os.getcwd()
    with tempfile.TemporaryDirectory(prefix='office-copy-files-') as root:
        try:
            os.chdir(root)
            for ext in ['xlsx', 'pptx', 'docx']:
                path = Path.cwd() / ('QA data.' + ext)
                original = make(path)
                version = sha(path)
                pages = [call(program, 'read', path, {'page': i}) for i in [0,1]]
                require(all(p['ok'] and p['version'] == version and p['total'] == 24 for p in pages), 'read pages')
                rows = pages[0]['items'] + pages[1]['items']
                require([r['value'] for r in rows] == original, 'source values')
                def edit(changes, denied=None):
                    return call(program, 'edit', path, {'version':version, 'changes':changes}, denied)
                changes = [{'id': rows[0]['id'], 'value':'Changed first'}, {'id': rows[23]['id'], 'value':'Changed last'}]
                if ext == 'xlsx':
                    require(rows[2]['readOnly'], 'formula readOnly')
                    invalid = edit(changes + [{'id':rows[2]['id'],'value':'wrong'}])
                    require(not invalid['ok'] and invalid['code']=='invalid', 'formula edit accepted')
                # An actual source update invalidates the revision. No candidate is published.
                prior = path.read_bytes()
                path.write_bytes(prior + b'changed')
                stale = edit(changes)
                require(not stale['ok'] and stale['code']=='stale', 'stale revision')
                require(path.read_bytes() == prior + b'changed', 'stale source altered')
                path.write_bytes(prior)
                first = path.with_name(path.stem + ' (edited)' + path.suffix)
                require(not first.exists(), 'invalid edit produced a file')
                first.write_bytes(b'keep this existing copy')
                keep = {first:sha(first), path:version}
                cases = ['EPERM', None]
                if ext == 'xlsx':
                    cases += ['EACCES','EXDEV','EOPNOTSUPP','ENOSYS']
                for i, denied in enumerate(cases, 2):
                    changes[0]['value'] = 'First ' + str(i)
                    result = edit(changes, denied)
                    require(all(p.is_file() and sha(p)==v for p,v in keep.items()), 'prior copy overwritten')
                    require(result['ok'], 'save ' + str(denied) + ' ' + ext + ': ' + str(result.get('error','')))
                    copy = path.with_name(path.stem + ' (edited ' + str(i) + ')' + path.suffix)
                    require(Path(result['path']) == copy and sha(copy)==result['version'], 'copy path or digest')
                    expected = original[:]
                    expected[0], expected[23] = changes[0]['value'], changes[1]['value']
                    require(read_values(copy)==expected, 'roundtrip values or formula')
                    keep[copy] = sha(copy)
                failed = edit(changes,'ENOSPC')
                require(not failed['ok'], 'non-capability error fell through')
                # zipfile also calls copyfileobj while building the temporary package.
                # Simulate a short write only on the host's final exclusive copy.
                original_copy = shutil.copyfileobj
                def corrupt(source, destination, length=0):
                    if isinstance(getattr(destination, 'name', None), str) and ' (edited ' in destination.name:
                        destination.write(source.read(64))
                    else:
                        original_copy(source, destination, length)
                with patch.object(shutil, 'copyfileobj', corrupt):
                    damaged = edit(changes,'EPERM')
                require(not damaged['ok'] and damaged['code']=='processing', 'corrupt copy accepted')
                require(set(Path.cwd().glob('*.'+ext))==set(keep), 'unexpected publication')
                require(all(p.is_file() and sha(p)==v for p,v in keep.items()), 'original or prior copy changed')
            verify_soft_breaks(program)
        finally:
            os.chdir(previous)

run(processor)
`;

const driver = 'import json,sys; harness,processor=json.load(sys.stdin);exec(harness)';
function execute(code) {
  const result = spawnSync(python, ['-B', '-X', 'utf8', '-c', driver], {
    input: JSON.stringify([harness,code]), encoding:'utf8', windowsHide:true, timeout:90000
  });
  if (result.error) throw result.error;
  if (/ModuleNotFoundError/.test(result.stderr)) {
    throw new Error('Set DSHM_OFFICE_PYTHON to a Python 3 interpreter with openpyxl, python-pptx and python-docx');
  }
  return result;
}

const normal=execute(pythonCode);
assert.equal(normal.status,0,normal.stderr);
if (process.argv.includes('--self-test')) {
  const mutations=[
    ["'value':ppt_text(paragraph)","'value':paragraph.text",'line break read'],
    ["suffix='.tmp'+suffix","suffix=suffix+'.tmp'",'temporary extension'],
    ['if error.errno not in (errno.EPERM,','if error.errno not in (','save EPERM xlsx'],
    ["open(candidate,'xb')","open(candidate,'wb')",'prior copy overwritten'],
    ['if saved_version!=digest(temporary):','if False:','corrupt copy accepted']
  ];
  for (const [from,to,reason] of mutations) {
    const mutant=pythonCode.replace(from,to);
    assert.notEqual(mutant,pythonCode,from);
    const result=execute(mutant);
    assert.notEqual(result.status,0,reason);
    assert.ok(result.stderr.includes('AssertionError: '+reason),result.stderr);
  }
  console.log('自测检出 '+mutations.length+' 项变异');
}
console.log('PASS Office 副本文件：XLSX、PPTX、DOCX 跨页回读、公式保护、过期版本、重名、硬链接回退与损坏清理');
