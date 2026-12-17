// Validate a public declarative strategy before passing it to the local scanner.
import {readFileSync} from 'node:fs';
import {fundStrategySchema} from '../apps/server/src/strategies/catalog.js';
const rows=JSON.parse(readFileSync(0,'utf8'));
if(!Array.isArray(rows)||rows.length!==1)throw Error('需独立扫描单个发行版');
const s=fundStrategySchema.parse(rows[0]);
if(!s.mechanical&&!s.composite&&!s.nativeParameters)throw Error('缺少独立策略');
const {id,executor,mechanical,composite,nativeParameters,cadence,reviewFocus}=s;
process.stdout.write(JSON.stringify([{id,executor,mechanical,composite,nativeParameters,cadence,reviewFocus:{metrics:reviewFocus.metrics}}]));
