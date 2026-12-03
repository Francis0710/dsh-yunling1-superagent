import fs from 'node:fs'
const src = fs.readFileSync('superagent-bundle/lib/client.js', 'utf8')
const cr = src.match(/var COMPUTER_RE = (\/[^\n]+\/i)/)
const tr = src.match(/var COMPUTER_TASK_RE = (\/[^\n]+\/i)/)
const COMPUTER_RE = eval(cr[1]); const TASK = eval(tr[1])
const isComputer = (c) => (c.taskTitle && TASK.test(c.taskTitle)) || (c.title && TASK.test(c.title)) || (c.status === 'tool' && COMPUTER_RE.test((c.action || '').split(' · ')[0]))
const cases = [
  ['write file', { status: 'tool', action: 'write · docs/a.md' }, false],
  ['bash', { status: 'tool', action: 'bash · ls' }, false],
  ['gui tool', { status: 'tool', action: 'computer_click · x=10,y=20' }, true],
  ['nested gui tool', { status: 'tool', action: 'browser_open · http://x' }, true],
  ['computer task', { status: 'thinking', action: '思考中', taskTitle: '电脑操作：截图并描述界面' }, true],
  ['office task', { status: 'thinking', action: '思考中', taskTitle: '把 Excel 转成 PDF' }, true],
  ['plain code task', { status: 'tool', action: 'bash · ls', taskTitle: '重构登录模块' }, false],
]
let ok = true
for (const [name, c, want] of cases) {
  const got = !!isComputer(c)
  console.log((got === want ? 'PASS' : 'FAIL') + ' ' + name + ' => ' + got)
  if (got !== want) ok = false
}
process.exit(ok ? 0 : 1)
