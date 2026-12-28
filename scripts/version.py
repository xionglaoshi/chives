"""Chives product versions. Standard library only."""
import argparse, datetime, hashlib, json, os, re, tempfile
import xml.etree.ElementTree as ET
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
CORE = ('VERSION','package.json','CHANGELOG.md')
FILES = (*CORE,'README.md')
START = '<!-- chives:versions:start -->'
END = '<!-- chives:versions:end -->'

def render_readme(text, version, rows):
    if text.count(START)!=1 or text.count(END)!=1 or text.index(START)>text.index(END):
        raise ValueError('README 自动版本区标记缺失、重复或顺序错误')
    lines=[START, '', f'<p align="center">AI 模拟炒股平台 · 本地版 {version}</p>',
           '', '## 最近更新', '']
    for tag,day,change,_ in rows[:3]:
        summary=change.partition('。迁移：')[0].strip()
        lines.append(f'- {tag.strip()} · {day.strip()} · {summary}')
    lines.extend(['',f'[查看全部 {len(rows)} 条版本记录](CHANGELOG.md)', '', END])
    return text[:text.index(START)]+'\n'.join(lines)+text[text.index(END)+len(END):]


def readme_brief(root):
    """Prepare an editorial task for the Agent already managing this release."""
    text=(root/'README.md').read_text('utf8')
    return {
        'base': hashlib.sha256(text.encode()).hexdigest(),
        'version': core_history(lambda f:(root/f).read_text('utf8'))[0],
        'instructions': [
            '根据本次实际变更核对 README。面向首次使用者，用一个具体问题解释用途、优势、机制和限制。',
            '逐项检查工作台设置、交易规则、费用、公开边界、安装与支持范围。只修改受影响的段落。',
            '用仓库内 SVG 讲解机制，不用前端截图。同步修改有变化的图，检查渲染和替代文字。',
            '保留自动版本区标记。返回 JSON，base 沿用本次摘要，markdown 为完整修订稿。正文无变化可直接升版。',
        ],
        'sources': ['README.md','CHANGELOG.md','INSTALL.md','docs/Agent接入.md',
                    'apps/web/src/components/SettingsNav.tsx','apps/server/src/strategies/fund-limits.ts',
                    'apps/server/src/strategies/fund-evolution.ts','docs/Bot创建开发记录.md'],
        'diagrams': re.findall(r'!\[[^\]]*\]\((docs/readme/[^)]+[.]svg)\)',text),
    }

def reviewed_text(old, draft):
    if draft is None:
        return old
    data=json.loads(Path(draft).read_text('utf8'))
    if data['base']!=hashlib.sha256(old.encode()).hexdigest():
        raise ValueError('README 已被修改，请重新核对模型修订稿')
    return data['markdown']

def check_diagrams(text,read):
    images=re.findall(r'!\[([^\]]*)\]\(([^)]+)\)',text)
    if not images:
        raise ValueError('README 缺少工作原理图')
    for alt,path in images:
        if not alt.strip() or not re.fullmatch(r'docs/readme/[a-zA-Z0-9_-]+[.]svg',path):
            raise ValueError('原理图需要本地 SVG 文件和替代文字')
        svg=ET.fromstring(read(path))
        if svg.tag!='{http://www.w3.org/2000/svg}svg' or not svg.get('viewBox') or not svg.findtext('{*}title'):
            raise ValueError('SVG 需要标题和 viewBox '+path)

def number(value):
    if not re.fullmatch(r'(?:0|[1-9][0-9]?)\.(?:0|[1-9][0-9]?)\.(?:0|[1-9][0-9]{0,2})',value):
        raise ValueError('非法产品版本 '+value[:40])
    return tuple(map(int,value.split('.')))

def core_history(read):
    v,p,c = (read(f) for f in CORE)
    v=v.strip()
    rows=[line.split('|')[1:-1] for line in c.splitlines() if line.startswith('| `')]
    keys=[number(row[0].strip().strip('`')) for row in rows]
    if (not keys or keys!=sorted(set(keys),reverse=True) or keys[0]!=number(v)
        or any(len(row)!=4 or not all(x.strip() for x in row) for row in rows)
        or json.loads(p)['version']!=v or re.findall(r'^当前本地产品版本：\*\*(.*?)\*\*$',c,re.M)!=[v]):
        raise ValueError('VERSION、根包与版本历史不一致，或历史重复、缺项、乱序')
    return v,rows

def validate(read):
    v,rows=core_history(read)
    text=read('README.md')
    if text!=render_readme(text,v,rows):
        raise ValueError('README 版本或更新摘要落后，请运行 python scripts/version.py sync-readme')
    check_diagrams(text,read)
    return v,rows

def check(root):
    return validate(lambda f:(root/f).read_text('utf8'))[0]

def advance(v,kind):
    x,y,z=number(v)
    if kind=='major':x,y,z=x+1,0,0
    elif kind=='minor' or z==999:y,z=y+1,0
    else:z+=1
    result=f'{x}.{y}.{z}'
    number(result)
    return result

def write(path,text):
    with tempfile.NamedTemporaryFile('w',encoding='utf8',dir=path.parent,delete=False,newline='\n') as f:
        f.write(text)
    os.chmod(f.name,path.stat().st_mode & 0o777)
    os.replace(f.name,path)

def sync_readme(root):
    lock=root/'.version-lock'
    lock.mkdir()
    try:
        ver,rows=core_history(lambda f:(root/f).read_text('utf8'))
        path=root/'README.md'
        old=path.read_text('utf8')
        updated=render_readme(old,ver,rows)
        check_diagrams(updated,lambda name:(root/name).read_text('utf8'))
        if updated!=old:
            write(path,updated)
        print(check(root))
    finally:
        lock.rmdir()

def bump(root,a):
    lock=root/'.version-lock'
    lock.mkdir()
    try:
        old={f:(root/f).read_text('utf8') for f in FILES}
        v,rows=core_history(old.__getitem__)
        if a.expected!=v:raise ValueError('基线已改变，请重新核对本批次')
        target=advance(v,a.kind)
        if a.kind=='major' and a.owner_approved!=target:raise ValueError('升大版本须先取得熊翔明确指令并填写目标版本')
        for field in (a.change,a.verify,a.migration):
            if not field.strip() or any(c in field for c in '|\n\r'):raise ValueError('请输入非空单行内容，不含竖线')
        day=datetime.datetime.now(datetime.timezone(datetime.timedelta(hours=8))).date()
        reason='（修订号进位）' if a.kind=='patch' and v.endswith('.999') else ''
        line=f'| `{target}` | {day} | {a.change}{reason}。迁移：{a.migration} | {a.verify} |'
        log=old[FILES[2]].replace('**'+v+'**','**'+target+'**',1).replace('| `'+v+'`',line+'\n| `'+v+'`',1)
        package=json.loads(old[FILES[1]])
        package['version']=target
        new=dict(zip(CORE,[target+'\n',json.dumps(package,ensure_ascii=False,indent=2)+'\n',log]))
        _,history=core_history(new.__getitem__)
        edited=reviewed_text(old['README.md'],getattr(a,'readme_draft',None))
        new['README.md']=render_readme(edited,target,history)
        validate(lambda name:new[name] if name in new else (root/name).read_text('utf8'))
        try:
            for f in reversed(FILES):write(root/f,new[f])
            print(check(root))
        except BaseException:
            for f in FILES:
                if (root/f).read_text('utf8')!=old[f]:write(root/f,old[f])
            raise
    finally:lock.rmdir()

if __name__=='__main__':
    parser=argparse.ArgumentParser()
    sub=parser.add_subparsers(required=True,dest='cmd')
    sub.add_parser('check')
    sub.add_parser('sync-readme')
    sub.add_parser('readme-brief')
    b=sub.add_parser('bump')
    b.add_argument('kind',choices=('major','minor','patch'))
    for field in ('expected','change','migration','verify'):b.add_argument('--'+field,required=True)
    b.add_argument('--owner-approved')
    b.add_argument('--readme-draft',type=Path)
    args=parser.parse_args()
    if args.cmd=='check':print(check(ROOT))
    elif args.cmd=='sync-readme':sync_readme(ROOT)
    elif args.cmd=='readme-brief':print(json.dumps(readme_brief(ROOT),ensure_ascii=False,indent=2))
    else:bump(ROOT,args)
