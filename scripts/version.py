"""Chives product versions. Standard library only."""
import argparse, datetime, json, os, re, tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
FILES = ('VERSION','package.json','CHANGELOG.md')

def number(value):
    if not re.fullmatch(r'(?:0|[1-9][0-9]?)\.(?:0|[1-9][0-9]?)\.(?:0|[1-9][0-9]{0,2})',value):
        raise ValueError('非法产品版本 '+value[:40])
    return tuple(map(int,value.split('.')))

def validate(read):
    v,p,c = (read(f) for f in FILES)
    v=v.strip()
    rows=[line.split('|')[1:-1] for line in c.splitlines() if line.startswith('| `')]
    keys=[number(row[0].strip().strip('`')) for row in rows]
    if (not keys or keys!=sorted(set(keys),reverse=True) or keys[0]!=number(v)
        or any(len(row)!=4 or not all(x.strip() for x in row) for row in rows)
        or json.loads(p)['version']!=v or re.findall(r'^当前本地产品版本：\*\*(.*?)\*\*$',c,re.M)!=[v]):
        raise ValueError('VERSION、根包与版本历史不一致，或历史重复、缺项、乱序')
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

def bump(root,a):
    lock=root/'.version-lock'
    lock.mkdir()
    try:
        old={f:(root/f).read_text('utf8') for f in FILES}
        v,rows=validate(old.__getitem__)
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
        new=dict(zip(FILES,[target+'\n',json.dumps(package,ensure_ascii=False,indent=2)+'\n',log]))
        validate(new.__getitem__)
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
    b=sub.add_parser('bump')
    b.add_argument('kind',choices=('major','minor','patch'))
    for field in ('expected','change','migration','verify'):b.add_argument('--'+field,required=True)
    b.add_argument('--owner-approved')
    args=parser.parse_args()
    if args.cmd=='check':print(check(ROOT))
    else:bump(ROOT,args)
