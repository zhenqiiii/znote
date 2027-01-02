import mermaid from 'mermaid'

// This entry point runs only in the sandboxed diagram frame.
mermaid.startOnLoad = false
let serial = 0

async function draw(source: string, dark: boolean) {
  const limit = 50000
  if (!source.trim()) return { error: '请输入 Mermaid 图表代码' }
  if (source.length > limit) return { error: '图表代码超过 5 万字符，已保留源码' }
  mermaid.initialize({
    startOnLoad: false,
    securityLevel: 'strict',
    suppressErrorRendering: true,
    maxTextSize: limit,
    theme: 'base',
    themeVariables: {
      darkMode: dark,
      background: dark ? '#1b1d20' : '#ffffff',
      primaryColor: dark ? '#203f39' : '#e4f5f0',
      primaryTextColor: dark ? '#f0f2f2' : '#202525',
      primaryBorderColor: dark ? '#70d5bb' : '#157968',
      lineColor: dark ? '#b6bfc3' : '#596560',
      edgeLabelBackground: dark ? '#1b1d20' : '#ffffff',
    },
    flowchart: { padding: 22, rankSpacing: 80, nodeSpacing: 58, curve: 'monotoneX' },
    htmlLabels: false,
    fontFamily: 'system-ui, sans-serif',
  })
  const container = document.createElement('div')
  document.body.append(container)
  try {
    const { svg } = await mermaid.render('diagram-' + ++serial, source, container)
    const root = new DOMParser().parseFromString(svg, 'image/svg+xml').documentElement
    if (!(root instanceof SVGSVGElement)) throw new Error()
    return { svg, width: Math.ceil(root.viewBox.baseVal.width) }
  } catch (error) {
    const line = error instanceof Error && /on line (\d+)/i.exec(error.message)
    return {
      error: line ? '请检查 Mermaid 第 ' + line[1] + ' 行的语法' : '无法绘制图表，请检查 Mermaid 源码',
    }
  } finally {
    container.remove()
  }
}

window.addEventListener('message', async ({ source, data, ports }) => {
  if (source !== parent || !ports[0] || typeof data?.text !== 'string') return
  ports[0].postMessage(await draw(data.text, data.dark))
  ports[0].close()
})
