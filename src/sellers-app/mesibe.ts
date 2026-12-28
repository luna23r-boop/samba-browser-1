// 메시브 판매처 계정 표에서 켜져 있는 계정의 이름·아이디만 읽는다(읽기 전용, 비밀번호·키 칸은 고르지 않는다)
import { spawn } from 'node:child_process'
import type { MesibeAccount } from '../shared/sellers'

const PYTHON = '/home/luna2/samba-wave/backend/.venv/bin/python'
const SCRIPT = `
import asyncio, asyncpg, json
env = {}
for l in open('/home/luna2/samba-wave/backend/.env', encoding='utf-8'):
    if '=' in l and not l.lstrip().startswith('#'):
        k, v = l.strip().split('=', 1); env[k.lower()] = v.strip('"\\'')
async def main():
    url = env.get('database_url')
    if url:
        c = await asyncpg.connect(url.replace('+asyncpg', ''), timeout=10)
    else:
        g = lambda s: env.get('write_db_' + s) or env.get('db_' + s)
        c = await asyncpg.connect(host=g('host'), port=int(g('port') or 5432), user=g('user'), password=g('password'), database=g('name'), timeout=10)
    async with c.transaction(readonly=True):
        await c.execute("set local statement_timeout='10s'")
        rows = await c.fetch("select market_type, account_label, seller_id from samba_market_account where is_active and tenant_id='tnt_luna' order by market_type, account_label")
    print(json.dumps([dict(r) for r in rows]))
asyncio.run(main())
`

export function readMesibeAccounts(): Promise<MesibeAccount[]> {
  return new Promise((resolve, reject) => {
    const p = spawn('wsl.exe', ['-e', PYTHON, '-I', '-'], { windowsHide: true, timeout: 40_000 })
    let out = ''
    p.stdout.on('data', (b: Buffer) => (out += b.toString('utf8')))
    p.on('error', () => reject(new Error('메시브에 연결하지 못했어요')))
    p.on('close', (code) => {
      try {
        if (code !== 0) throw new Error()
        resolve(JSON.parse(out) as MesibeAccount[])
      } catch {
        reject(new Error('메시브 계정을 읽지 못했어요. 잠시 뒤 다시 눌러 주세요'))
      }
    })
    p.stdin.end(SCRIPT)
  })
}
