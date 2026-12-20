// Markdown always stores the original palette, regardless of the current theme.
export const colors = [
  ['红色', '#cd493d', '#ffdcd9'],
  ['橙色', '#cb6a1b', '#ffe1c2'],
  ['黄色', '#a58012', '#ffefa7'],
  ['绿色', '#218575', '#cef0dc'],
  ['蓝色', '#316ec5', '#d3e7ff'],
  ['紫色', '#8357b6', '#e7dbff'],
] as const

// A browser can serialize the same inline color as either a hex or an RGB value.
const palette = new Map<string, string>()
for (const [, ink, highlight] of colors) {
  for (const hex of [ink, highlight]) {
    const rgb = hex
      .slice(1)
      .match(/../g)!
      .map((pair) => parseInt(pair, 16))
    palette.set(hex, hex)
    palette.set('rgb(' + rgb.join(',') + ')', hex)
  }
}

export function paletteAttributes(style: string) {
  const attributes: Record<string, string> = {}
  for (const declaration of style.toLowerCase().replace(/\s/g, '').split(';')) {
    const [property, value] = declaration.split(':')
    const key = palette.get(value)
    if (key && property === 'color') attributes['data-ink'] = key
    if (key && property === 'background-color') attributes['data-highlight'] = key
  }
  return attributes
}
