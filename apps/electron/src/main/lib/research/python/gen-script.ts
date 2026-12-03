/** 生成 analyze-script.ts：bun run apps/electron/src/main/lib/research/python/gen-script.ts */
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
const src = readFileSync(join(import.meta.dir, 'analyze.py'), 'utf8')
writeFileSync(join(import.meta.dir, 'analyze-script.ts'), `/** 自动生成，勿手改：内容来自 analyze.py（gen-script.ts） */\nexport const ANALYZE_PY = ${JSON.stringify(src)}\n`)
