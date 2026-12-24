import {render,cleanup} from '@testing-library/react';
import {afterEach,expect,it} from 'vitest';
import {MarkdownDocument} from '../src/components/MarkdownDocument';
afterEach(cleanup);
it('renders table headings, responsive cells and the steps of this exact revision',()=>{
 const {container,rerender}=render(<MarkdownDocument>{'# 标题\n\n**观察。** 条件\n\n|步骤|数据|\n|---|---|\n|初筛|**20**|\n|确认|30|'}</MarkdownDocument>);
 expect(container.querySelector('td[data-column="数据"] strong')?.textContent).toBe('20');
 expect(container.querySelectorAll('.sd-flow strong')).toHaveLength(2);
 expect(container.querySelector('.sd-stage')).toBeTruthy();
 rerender(<MarkdownDocument>{'## 新版本'}</MarkdownDocument>);
 expect(container.querySelector('table')).toBeNull();
 expect(container.querySelector('.sd-flow')).toBeNull();
});
it('isolates SVG as images and blocks embedded HTML and remote image requests',()=>{
 const {container}=render(<MarkdownDocument>{'~~~svg\n<svg xmlns="http://www.w3.org/2000/svg"><circle r="2"/></svg>\n~~~\n\n![外部](https://example.org/test.png)\n\n<script>alert(1)</script>\n\n[参考](https://example.org)'}</MarkdownDocument>);
 expect(container.querySelectorAll('img')).toHaveLength(1);
 expect(container.querySelector('img')?.src).toMatch(/^data:image\/svg\+xml/);
 expect(container.querySelector('script,svg')).toBeNull();
 expect(container.querySelector('a')?.rel).toContain('noopener');
});
it('formats arbitrary new documents without a Bot ID or a catalog lookup',()=>{
 const {container}=render(<MarkdownDocument>{'# 独立研究\n\n> **假设**成立\n\n- [x] 核验\n- [ ] 复查\n\n~~~python\nprint(12)\n~~~\n\n~~旧规则~~'}</MarkdownDocument>);
 expect(container.querySelector('h1')?.textContent).toBe('独立研究');
 expect(container.querySelector('blockquote strong')?.textContent).toBe('假设');
 expect(container.querySelectorAll('input[type=checkbox]:disabled')).toHaveLength(2);
 expect(container.querySelector('pre code.language-python')?.textContent).toContain('print(12)');
 expect(container.querySelector('del')?.textContent).toBe('旧规则');
});
