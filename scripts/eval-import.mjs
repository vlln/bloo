import { readFile } from 'node:fs/promises'
import { parseArgs } from 'node:util'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { importEvents, writeImports } from './eval/import.mjs'

const { values } = parseArgs({ options: { input: { type: 'string' }, out: { type: 'string' } } })
if (!values.input) throw new Error('--input <export.json> required')
const cases = importEvents(JSON.parse(await readFile(resolve(values.input), 'utf8')))
const output = await writeImports(cases, values.out, resolve(dirname(fileURLToPath(import.meta.url)), '..'))
console.log(`已脱敏 ${cases.length} 个 turn → ${output}；仍须人工复核，未标注 TODO 不可运行。`)
