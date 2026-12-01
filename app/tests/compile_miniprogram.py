from pathlib import Path
import json, subprocess

project=Path(__file__).resolve().parents[2]/'小程序'
compiler=Path(r'D:\微信web开发者工具\code\package.nw\node_modules\wcc-exec')
output=Path(__file__).resolve().parents[1]/'verification'
output.mkdir(exist_ok=True)
files=[str(p.relative_to(project)).replace('\\','/') for p in project.rglob('*.wxml')]
results=[]
for name,args in [
    ('wxml',[str(compiler/'wcc.exe'),'-o',str(output/'compiled-wxml.js')]+files),
    ('wxss',[str(compiler/'wcsc.exe'),'-o',str(output/'compiled-wxss.js'),'app.wxss']+
        [str(p.relative_to(project)).replace('\\','/') for p in project.rglob('*.wxss') if p.name != 'app.wxss'])]:
    r=subprocess.run(args,cwd=project,capture_output=True)
    results.append({'compiler':name,'exit_code':r.returncode,'stderr':r.stderr.decode('utf-8','replace')})
    if r.returncode:print(r.stderr.decode('utf-8','replace'))
    assert r.returncode==0, results[-1]
app=json.loads((project/'app.json').read_text(encoding='utf-8'))
for page in app['pages']:
    for ext in ('.js','.wxml','.json'):assert (project/(page+ext)).exists(),page+ext
for tab in app['tabBar']['list']:
    for key in ('iconPath','selectedIconPath'):assert (project/tab[key]).exists()
(output/'miniprogram-build.json').write_text(json.dumps({'pages':len(app['pages']),'appid':json.loads((project/'project.config.json').read_text(encoding='utf-8'))['appid'],'compilers':results},ensure_ascii=False,indent=2),encoding='utf-8')
print('Native mini-program: 10 pages, WXML and WXSS compilation passed')
