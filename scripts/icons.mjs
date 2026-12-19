import { PNG } from 'pngjs'
import { readFile, mkdir, writeFile } from 'node:fs/promises'

// All sizes are powers of two. Average premultiplied channels so translucent
// pixels along the rounded corners retain the same color at small sizes.
function shrink({ data, width }) {
  const size = width / 2
  const result = new PNG({ width: size, height: size })
  for (let i = 0; i < size * size; ++i) {
    const a = (Math.floor(i / size) * 2 * width + (i % size) * 2) * 4
    const b = a + width * 4
    const alpha = data[a + 3] + data[a + 7] + data[b + 3] + data[b + 7]
    result.data[4 * i + 3] = Math.round(alpha / 4)
    if (!alpha) continue
    for (let c = 0; c < 3; ++c)
      result.data[4 * i + c] = Math.round(
        (data[a + c] * data[a + 3] +
          data[a + 4 + c] * data[a + 7] +
          data[b + c] * data[b + 3] +
          data[b + 4 + c] * data[b + 7]) /
          alpha,
      )
  }
  return result
}

export async function buildIcons() {
  await mkdir('.build', { recursive: true })
  let current = PNG.sync.read(await readFile('assets/Znote.png'))
  if (current.width !== 1024 || current.height !== 1024) throw Error('应用图标需要 1024 × 1024 像素')
  const png = new Map()
  while (current.width >= 16) {
    png.set(current.width, PNG.sync.write(current))
    current = shrink(current)
  }
  await writeFile('.build/brand.png', png.get(64))

  const icons = [16, 32, 64, 128, 256]
  const directory = Buffer.alloc(6 + icons.length * 16)
  directory.writeUInt16LE(1, 2)
  directory.writeUInt16LE(icons.length, 4)
  let offset = directory.length
  const images = icons.map((size, i) => {
    const index = 6 + i * 16
    const data = png.get(size)
    directory[index] = directory[index + 1] = size % 256
    directory.writeUInt16LE(1, index + 4)
    directory.writeUInt16LE(32, index + 6)
    directory.writeUInt32LE(data.length, index + 8)
    directory.writeUInt32LE(offset, index + 12)
    offset += data.length
    return data
  })
  await writeFile('.build/Znote.ico', Buffer.concat([directory, ...images]))

  if (process.platform === 'darwin') {
    await mkdir('.build/Znote.iconset', { recursive: true })
    for (const size of [16, 32, 128, 256, 512])
      for (const scale of [1, 2]) {
        const name = 'icon_' + size + 'x' + size + (scale === 2 ? '@2x' : '') + '.png'
        await writeFile('.build/Znote.iconset/' + name, png.get(size * scale))
      }
  }
}
