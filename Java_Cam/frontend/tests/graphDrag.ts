import {expect, type Locator} from '@playwright/test'

// Measure in screen pixels so the same assertion exercises both renderers at any zoom.
export async function dragGraphNode(node:Locator, dx:number, dy:number, edge:Locator) {
  const page = node.page()
  await node.scrollIntoViewIfNeeded()
  const start = await node.boundingBox()
  if (!start) throw new Error('待拖动的节点不可见')
  const before = await edge.getAttribute('d')
  const x = start.x + start.width / 2, y = start.y + start.height / 2
  await page.mouse.move(x,y)
  await page.mouse.down()
  try {
    // React Flow begins tracking after its click threshold. Compare two positions
    // inside the same active drag to measure movement independent of that threshold.
    const lead = dy >= 0 ? -12 : 12
    await page.mouse.move(x,y+lead,{steps:6})
    await expect.poll(async () => Math.abs((await node.boundingBox())!.y-start.y)).toBeGreaterThan(3)
    const held = (await node.boundingBox())!
    await page.mouse.move(x+dx,y+dy,{steps:6})
    await expect.poll(async () => {
      const box = await node.boundingBox()
      return box ? Math.max(Math.abs(box.x-held.x-dx),Math.abs(box.y-held.y-(dy-lead))) : Infinity
    }).toBeLessThan(2)
    await expect.poll(() => edge.getAttribute('d')).not.toBe(before)
  } finally {
    await page.mouse.up()
  }
}
