/**
 * detemplate: converts untagged JavaScript template literals to string concatenation.
 *
 * Why: ServiceNow's .jsdbx processor expands dollar-brace expressions in UI Scripts
 * before the browser sees them, which silently breaks template literals.
 *
 * Usage:  node tools/detemplate.js <in.js> <out.js>
 * Needs the "acorn" parser (npm install, see package.json).
 */
const acorn = require('acorn');
const fs = require('fs');
const quote = (s) => "'" + s.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\n/g, '\\n').replace(/\r/g, '\\r').replace(/\t/g, '\\t').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029') + "'";
const SIMPLE = new Set(['Identifier', 'MemberExpression', 'CallExpression', 'Literal', 'ThisExpression', 'ChainExpression']);
function walk(node, visit, parent) {
  if (!node || typeof node.type !== 'string') return;
  visit(node, parent);
  for (const key of Object.keys(node)) {
    const v = node[key];
    if (Array.isArray(v)) v.forEach((c) => c && typeof c.type === 'string' && walk(c, visit, node));
    else if (v && typeof v.type === 'string') walk(v, visit, node);
  }
}
function convertOnce(src) {
  const ast = acorn.parse(src, { ecmaVersion: 'latest', sourceType: 'script', allowHashBang: true });
  const leaves = [];
  walk(ast, (n, p) => {
    if (n.type !== 'TemplateLiteral' || (p && p.type === 'TaggedTemplateExpression')) return;
    let nested = false;
    n.expressions.forEach((e) => walk(e, (m, mp) => { if (m.type === 'TemplateLiteral' && !(mp && mp.type === 'TaggedTemplateExpression')) nested = true; }));
    if (!nested) leaves.push(n);
  });
  if (!leaves.length) return null;
  leaves.sort((a, b) => b.start - a.start);
  let out = src;
  for (const n of leaves) {
    if (!n.expressions.length && n.quasis[0].value.cooked.includes('\n')) {
      const lineStart = src.lastIndexOf('\n', n.start) + 1;
      const indent = src.slice(lineStart).match(/^\s*/)[0];
      const lines = n.quasis[0].value.cooked.split('\n');
      const code = '[\n' + lines.map((l) => indent + '    ' + quote(l)).join(',\n') + '\n' + indent + "].join('\\n')";
      out = out.slice(0, n.start) + code + out.slice(n.end);
      continue;
    }
    const parts = [];
    n.quasis.forEach((q, i) => {
      const text = q.value.cooked;
      if (text || i === 0) parts.push({ str: true, code: quote(text) });
      if (i < n.expressions.length) {
        const e = n.expressions[i];
        const code = src.slice(e.start, e.end);
        parts.push({ str: false, code: SIMPLE.has(e.type) ? code : '(' + code + ')' });
      }
    });
    // Drop a leading '' when a single expression is followed by a non-empty string.
    if (parts.length >= 3 && parts[0].code === "''" && !parts[1].str && parts[2].str && n.expressions.length === 1) parts.shift();
    let code = parts.length === 1 ? parts[0].code : parts.map((p) => p.code).join(' + ');
    if (parts.length > 1) code = '(' + code + ')';
    out = out.slice(0, n.start) + code + out.slice(n.end);
  }
  return out;
}
function detemplate(source) {
  let src = source;
  for (let i = 0; i < 50; i++) { const next = convertOnce(src); if (next === null) break; src = next; }
  return src;
}
module.exports = { detemplate };
if (require.main === module) {
  const out = detemplate(fs.readFileSync(process.argv[2], 'utf8'));
  fs.writeFileSync(process.argv[3], out);
  console.log('Converted. Remaining dollar-brace sequences:', (out.match(/\$\{/g) || []).length);
}
