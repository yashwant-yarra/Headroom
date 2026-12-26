// Compresses the built scripts, styles and engine, which the server sends as they are to browsers that take them.
import { globSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { promisify } from 'node:util'
import { brotliCompress, constants, gzip } from 'node:zlib'

const br = promisify(brotliCompress)
const gz = promisify(gzip)
await Promise.all(globSync('dist/**/*.{js,css,wasm,svg}').map(async (file) => {
  const data = await readFile(file)
  await Promise.all([
    br(data, { params: { [constants.BROTLI_PARAM_SIZE_HINT]: data.length } }).then((out) => writeFile(`${file}.br`, out)),
    gz(data, { level: 9 }).then((out) => writeFile(`${file}.gz`, out)),
  ])
}))
