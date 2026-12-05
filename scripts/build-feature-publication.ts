/** Export explicitly selected public research into a static, content-addressed directory. */
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

function selectFields(record: Record<string, unknown>, fields: string[]) {
  return Object.fromEntries(fields.filter(field => Object.hasOwn(record, field)).map(field => {
    const value = record[field];
    const scalar = (item: unknown) => item === null || ['string','number','boolean'].includes(typeof item);
    if (!scalar(value) && !(Array.isArray(value) && value.every(scalar))) {
      throw new Error('Unsupported public field: ' + field);
    }
    return [field, value];
  }));
}

const {values} = parseArgs({ options: {
  source: {type:'string'}, output: {type:'string'}, day: {type:'string'},
  code: {type:'string',multiple:true}, surge: {type:'boolean'},
} });
const {source, output, day, code = []} = values;
if (!source || !output || !day || !/^\d{4}-\d{2}-\d{2}$/.test(day) || (!code.length && !values.surge)) {
  throw new Error('Specify --source, --output, --day and explicit --code selections or --surge');
}

const installation = fileURLToPath(new URL('../', import.meta.url));
function resolvedPath(path: string): string {
  return existsSync(path) ? realpathSync(path) : join(resolvedPath(dirname(path)), basename(path));
}
const sourcePath = realpathSync(source);
const outputPath = resolvedPath(resolve(output));
const allowedOutputs = [
  join(installation, 'featured-data'),
  join(installation, 'public-data', 'featured-local'),
].map(resolvedPath);
if (['user-data','data','workspace','credentials'].some(dir => {
  const rel=relative(join(installation,dir),sourcePath);
  return rel===''||(!isAbsolute(rel)&&rel!=='..'&&!rel.startsWith('..'+sep));
})) throw new Error('Do not publish private account or workspace data');
if (sourcePath === outputPath) throw new Error('Feature input and output must be separate');
if (!allowedOutputs.includes(outputPath)) {
  throw new Error('Output must be featured-data or public-data/featured-local');
}


const catalogPath = join(outputPath, 'catalog.json');
const previous = existsSync(catalogPath)
  ? JSON.parse(readFileSync(catalogPath, 'utf8')) as {publishedAt: string; files: {path: string; sha256: string}[]}
  : {publishedAt: '', files: []};
const files = new Map(previous.files.filter(f=>!f.path.startsWith('rankings/')).map(file => [file.path, file]));
let publishedAt = previous.publishedAt;

function readSource(path: string) {
  const file = realpathSync(join(sourcePath, path));
  const position = relative(sourcePath, file);
  if (isAbsolute(position) || position === '..' || position.startsWith('..' + sep)) {
    throw new Error('Publication input must be inside the production workspace');
  }
  return JSON.parse(readFileSync(file, 'utf8'));
}

function publish(path: string, value: unknown) {
  const bytes = Buffer.from(JSON.stringify(value) + '\n');
  const target = join(outputPath, path);
  mkdirSync(dirname(target), { recursive: true });
  const temporary = target + '.' + randomUUID() + '.tmp';
  writeFileSync(temporary, bytes, { flag: 'wx' });
  renameSync(temporary, target);
  return createHash('sha256').update(bytes).digest('hex');
}

const objects: { path: string; content: unknown }[] = [];
if(values.surge){
  const path='surge-picks/'+day+'.json';
  const board=readSource(path);
  if(board.date!==day||board.version!=='v1'||board.coverage?.status!=='complete'||
    !(board.coverage.expected>0&&board.coverage.valid/board.coverage.expected>=.95)||
    !Array.isArray(board.stocks)||!Array.isArray(board.picks)||board.picks.length>10||
    new Set(board.picks).size!==board.picks.length)throw Error('Invalid surge board');
  const pools='date pool code name round_id rank status priority priority_date vr k score support_score ma_score time_score volume_score hb s1_status s2_status t_star p_star close entry_date basis hmax gain drawdown base_score deduction ma10_count ma10_obs_left'.split(' ');
  const stocks=board.stocks.map((s:Record<string,unknown>)=>{
    if(typeof s.code!=='string'||!/^\d{6}\.(SH|SZ)$/.test(s.code))throw Error('Invalid surge code');
    return {
      ...selectFields(s,'code name round events price change gap volumeRatio category reason since streak'.split(' ')),
      ...Object.fromEntries(['first','main'].filter(k=>s[k]).map(k=>[k,selectFields(s[k] as Record<string,unknown>,pools)])),
    };
  });
  if(board.picks.some((code:string)=>!stocks.some((s:Record<string,unknown>)=>s.code===code)))throw Error('Unknown surge pick');
  objects.push({path,content:{...selectFields(board,['date','generated','version','picks']),
    coverage:selectFields(board.coverage,['valid','expected','status','ratio','missing','reason']),stocks}});
  publishedAt=new Date().toISOString();
}
for (const codeId of new Set(code)) {
  if (!/^\d{6}\.(SH|SZ|BJ)$/.test(codeId)) throw new Error('Invalid stock code: ' + codeId);
  const path = 'stocks/' + codeId + '.json';
  const item = readSource(path);
  if (item.code !== codeId) throw new Error('Invalid stock profile: ' + codeId);
  for (const field of ['analysis','publicOperationAdvice','strategy']) {
    if (item[field] != null && typeof item[field] !== 'string') throw new Error('Expected text: ' + field);
  }
  const fields = selectFields(item,['name','asOf','analysis','publicOperationAdvice']);
  if (!Object.hasOwn(fields, 'publicOperationAdvice') && Object.hasOwn(item, 'strategy')) {
    fields.publicOperationAdvice = item.strategy;
  }
  objects.push({ path, content: { code:codeId, ...fields } });
}
for (const object of objects) {
  files.set(object.path, { path: object.path, sha256: publish(object.path, object.content) });
}
publish('catalog.json', { schema: 2, publishedAt: publishedAt || day+'T00:00:00+08:00', files:[...files.values()] });
console.log(files.size + ' published feature files prepared');
