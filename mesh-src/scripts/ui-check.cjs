const { chromium } = require('playwright')

async function main() {
  const url = process.argv[2] || 'https://app.example.com'
  const out = process.argv[3] || '/tmp/mesh-ui.png'

  const browser = await chromium.launch({ args: ['--no-sandbox'] })
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } })
  const response = await page.goto(url, { waitUntil: 'networkidle', timeout: 60000 })
  const status = response ? response.status() : 0

  await page.waitForSelector('.glass-card', { timeout: 20000 })
  const cards = await page.locator('.glass-card').count()
  const createButton = await page.getByRole('button', { name: '创建房间' }).count()

  const styles = await page.evaluate(() => {
    const card = document.querySelector('.glass-card')
    const computed = card ? getComputedStyle(card) : null
    const root = getComputedStyle(document.documentElement)
    const filter = computed
      ? computed.backdropFilter || computed.webkitBackdropFilter || 'none'
      : ''
    return {
      backdropFilter: filter,
      background: computed ? computed.backgroundColor : '',
      borderRadius: computed ? computed.borderRadius : '',
      glassBg: root.getPropertyValue('--glass-bg').trim(),
      glassBlur: root.getPropertyValue('--glass-blur').trim(),
      glassBorder: root.getPropertyValue('--glass-border').trim(),
    }
  })

  await page.screenshot({ path: out, fullPage: true })
  await browser.close()

  console.log('UI_RESULT ' + JSON.stringify({ url, status, cards, createButton, styles, screenshot: out }))
}

main().catch((error) => {
  console.log('UI_RESULT ' + JSON.stringify({ error: String(error && error.stack ? error.stack : error) }))
  process.exit(1)
})
